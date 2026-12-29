import { DiskCache } from './diskcache.js';

const ADSBDB_BASE = 'https://api.adsbdb.com/v0';
const AIRCRAFT_TTL_MS = 30 * 24 * 3600 * 1000; // registrations/types are static
const AIRCRAFT_MISS_TTL_MS = 24 * 3600 * 1000;
const ROUTE_TTL_MS = 30 * 60 * 1000; // a callsign's route can change between legs
const ROUTE_MISS_TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10000;
const REQUEUE_AFTER_ERROR_MS = 15000;

function nowMs() {
  return Date.now();
}

function isFresh(entry, ttl, missTtl) {
  if (!entry) return false;
  const age = nowMs() - entry.fetchedAt;
  const limit = entry.miss ? missTtl : ttl;
  return age < limit;
}

async function fetchJson(url, { timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { accept: 'application/json', 'user-agent': 'AeroScope-ADSB-Radar/1.0' },
    });
    if (!res.ok) {
      const error = new Error(`HTTP ${res.status}`);
      error.status = res.status;
      throw error;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Normalize an adsbdb /aircraft response into the fields the UI needs. */
export function normalizeAircraft(raw, hex) {
  const a = raw?.response?.aircraft;
  if (!a || typeof a !== 'object') return { miss: true };
  return {
    miss: false,
    registration: a.registration || null,
    icaoType: a.icao_type || null,
    typeLong: a.type || null,
    manufacturer: a.manufacturer || null,
    owner: a.registered_owner || null,
    ownerCountry: a.registered_owner_country_iso_name || null,
    operatorIcao: a.registered_owner_operator_flag_code || null,
    photoUrl: a.url_photo_thumbnail || a.url_photo || null,
  };
}

/** Normalize an adsbdb /callsign response into a route object. */
export function normalizeRoute(raw, callsign) {
  const fr = raw?.response?.flightroute;
  if (!fr || typeof fr !== 'object' || !fr.origin || !fr.destination) return { miss: true };
  const airport = (a) => ({
    iata: a.iata_code || null,
    icao: a.icao_code || null,
    name: a.name || null,
    city: a.municipality || null,
    country: a.country_name || null,
    lat: Number.isFinite(a.latitude) ? a.latitude : null,
    lon: Number.isFinite(a.longitude) ? a.longitude : null,
  });
  return {
    miss: false,
    callsign: fr.callsign_icao || callsign,
    callsignIata: fr.callsign_iata || null,
    airline: {
      icao: fr.airline?.icao || null,
      iata: fr.airline?.iata || null,
      name: fr.airline?.name || null,
    },
    origin: airport(fr.origin),
    destination: airport(fr.destination),
  };
}

/**
 * Aircraft info + route lookup service. Sources: adsbdb.com public API (aircraft
 * by ICAO hex, flight route by callsign). FR24/飞常准 are reachable from the UI
 * via direct registration links; their pages cannot be scraped server-side
 * (Cloudflare). Everything is cached on disk for offline reuse.
 */
export class AirInfoService {
  constructor({ dataDir } = {}) {
    this.aircraftCache = new DiskCache(`${dataDir}/aircraft`);
    this.routeCache = new DiskCache(`${dataDir}/routes`);
    this.queue = [];
    this.queued = new Set();
    this.retryAfter = new Map(); // hex/callsign -> earliest retry ts
    this.running = false;
    this.listeners = new Set();
  }

  on(event, fn) {
    this.listeners.add({ event, fn });
    return () => this.listeners.delete({ event, fn });
  }

  _emit(event, payload) {
    for (const l of this.listeners) {
      if (l.event === event) {
        try {
          l.fn(payload);
        } catch {
          // Listener errors must never break the feed.
        }
      }
    }
  }

  /** Queue an aircraft info lookup if no fresh cached value exists. */
  requestAircraft(hex) {
    if (!hex || this.queued.has(hex)) return;
    const cached = this.aircraftCache.get(hex);
    if (isFresh(cached, AIRCRAFT_TTL_MS, AIRCRAFT_MISS_TTL_MS)) return;
    const retryAt = this.retryAfter.get(`a:${hex}`) || 0;
    if (nowMs() < retryAt) return;
    this.queued.add(hex);
    this.queue.push({ kind: 'aircraft', key: hex });
    this._pump();
  }

  /** Queue a route lookup for a callsign. */
  requestRoute(callsign) {
    if (!callsign || this.queued.has(`r:${callsign}`)) return;
    const cached = this.routeCache.get(callsign);
    if (isFresh(cached, ROUTE_TTL_MS, ROUTE_MISS_TTL_MS)) return;
    const retryAt = this.retryAfter.get(`r:${callsign}`) || 0;
    if (nowMs() < retryAt) return;
    this.queued.add(`r:${callsign}`);
    this.queue.push({ kind: 'route', key: callsign });
    this._pump();
  }

  getCachedAircraft(hex) {
    const entry = this.aircraftCache.get(hex);
    return entry && !entry.miss ? entry : null;
  }

  getCachedRoute(callsign) {
    const entry = this.routeCache.get(callsign);
    return entry && !entry.miss ? entry : null;
  }

  async _pump() {
    if (this.running) return;
    this.running = true;
    while (this.queue.length) {
      const job = this.queue.shift();
      try {
        if (job.kind === 'aircraft') await this._lookupAircraft(job.key);
        else await this._lookupRoute(job.key);
      } catch (error) {
        const backoff = error?.status === 429 || (error?.status || 0) >= 500 ? 60000 : REQUEUE_AFTER_ERROR_MS;
        this.retryAfter.set(job.kind === 'aircraft' ? `a:${job.key}` : `r:${job.key}`, nowMs() + backoff);
        console.warn(`[airinfo] ${job.kind} ${job.key} failed: ${error?.message}`);
      }
      this.queued.delete(job.kind === 'aircraft' ? job.key : `r:${job.key}`);
      if (this.queue.length) await new Promise((r) => setTimeout(r, 300));
    }
    this.running = false;
  }

  async _lookupAircraft(hex) {
    let entry;
    try {
      const raw = await fetchJson(`${ADSBDB_BASE}/aircraft/${encodeURIComponent(hex)}`);
      entry = { ...normalizeAircraft(raw, hex), fetchedAt: nowMs() };
    } catch (error) {
      if (error?.status === 404 || error?.status === 400) {
        entry = { miss: true, fetchedAt: nowMs() };
      } else {
        throw error;
      }
    }
    this.aircraftCache.set(hex, entry);
    if (!entry.miss) this._emit('aircraft', { hex, info: entry });
  }

  async _lookupRoute(callsign) {
    let entry;
    try {
      const raw = await fetchJson(`${ADSBDB_BASE}/callsign/${encodeURIComponent(callsign)}`);
      entry = { ...normalizeRoute(raw, callsign), fetchedAt: nowMs() };
    } catch (error) {
      if (error?.status === 404 || error?.status === 400) {
        entry = { miss: true, fetchedAt: nowMs() };
      } else {
        throw error;
      }
    }
    this.routeCache.set(callsign, entry);
    if (!entry.miss) this._emit('route', { callsign, route: entry });
  }
}
