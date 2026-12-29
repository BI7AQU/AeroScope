import { DiskCache } from './diskcache.js';

const ADSBDB_BASE = 'https://api.adsbdb.com/v0';
const PSP_BASE = 'https://api.planespotters.net/pub/photos/hex';
const PSP_UA = 'AeroScope/1.0 (+https://github.com/BI7AQU/AeroScope)';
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

const MANUFACTURERS = new Set([
  'airbus', 'boeing', 'atr', 'bombardier', 'embraer', 'comac', 'dehavilland',
  'fokker', 'saab', 'antonov', 'ilyushin', 'tupolev', 'sukhoi', 'yakovlev',
  'lockheed', 'mcdonnell', 'douglass', 'gulfstream', 'dassault', 'cessna',
  'beechcraft', 'piper', 'hawker', 'learjet', 'diamond', 'cirrus', 'xian',
  'shanghai', 'harbin',
]);

/**
 * Derive registration / operator / type from a planespotters photo page slug,
 * e.g. "b-8875-chengdu-airlines-airbus-a320-214-wl" — a coarse fallback used
 * only when the primary source is unavailable. Best effort by design.
 */
export function normalizePlanespotters(raw) {
  const photo = raw?.photos?.[0];
  if (!photo?.link || !photo?.thumbnail_large?.src) return { miss: true };
  const tail = String(photo.link.split('/photo/')[1] || '').split('?')[0].split('/').pop();
  if (!tail) return { miss: true };

  // Registration sits at the head of the slug, hyphenated (b-8875) or plain
  // (n123ab); the remainder is operator + manufacturer + model.
  let registration = null;
  let remainder = null;
  const hyphenated = tail.match(/^([a-z]-[a-z0-9]{2,6})-(.+)$/i);
  const plain = hyphenated ? null : tail.match(/^([a-z][a-z0-9]{1,6})-(.+)$/i);
  if (hyphenated) {
    registration = hyphenated[1].toUpperCase();
    remainder = hyphenated[2];
  } else if (plain && /^[a-z]\d/.test(plain[1])) {
    registration = plain[1].toUpperCase();
    remainder = plain[2];
  }
  if (!registration || !remainder) return { miss: true };

  const tokens = remainder.split('-').filter(Boolean);
  if (tokens.length < 2) return { miss: true };

  // Rejoin model suffixes the slug split apart, e.g. "a320" + "214" -> "a320-214".
  const merged = [];
  for (const t of tokens) {
    if (/^\d+$/.test(t) && merged.length && /^[a-z]{1,4}\d*$/i.test(merged[merged.length - 1])) {
      merged[merged.length - 1] = `${merged[merged.length - 1]}-${t}`;
    } else {
      merged.push(t);
    }
  }

  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const manIdx = merged.findIndex((t) => MANUFACTURERS.has(t.toLowerCase()));
  if (manIdx < 0) {
    return { miss: false, registration, owner: merged.map(cap).join(' ') || null, typeLong: null, manufacturer: null, photoUrl: photo.thumbnail_large.src, source: 'planespotters' };
  }
  const owner = merged.slice(0, manIdx).map(cap).join(' ') || null;
  const manufacturer = cap(merged[manIdx]);
  const typeLong = merged.slice(manIdx).map((t) => (/^[a-z]{1,3}\d/.test(t) ? t.toUpperCase() : cap(t))).join(' ');
  return { miss: false, registration, owner, typeLong, manufacturer, photoUrl: photo.thumbnail_large.src, source: 'planespotters' };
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

/** Aircraft info source modes exposed in the settings UI. */
export const INFO_SOURCE_MODES = ['auto', 'adsbdb', 'planespotters', 'custom'];

/**
 * Aircraft info + route lookup service. Sources: adsbdb.com public API (aircraft
 * by ICAO hex, flight route by callsign). FR24/飞常准 are reachable from the UI
 * via direct registration links; their pages cannot be scraped server-side
 * (Cloudflare). Everything is cached on disk for offline reuse.
 *
 * Source selection (settings UI): 'auto' tries adsbdb and degrades to
 * planespotters on network/5xx errors; 'adsbdb' / 'planespotters' pin one
 * source; 'custom' points at an adsbdb-compatible base URL.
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
    this.sourceMode = 'auto';
    this.adsbdbBase = ADSBDB_BASE;
    this.sourceApiUrl = '';
  }

  /**
   * Apply an aircraft-info source preference. Returns the actually applied
   * values (invalid custom URLs degrade to 'auto') so callers can echo them.
   */
  setSource(mode, apiUrl = '') {
    const normalized = INFO_SOURCE_MODES.includes(mode) ? mode : 'auto';
    let url = String(apiUrl || '').trim().replace(/\/+$/, '');
    if (normalized === 'custom') {
      if (!/^https?:\/\/.+/i.test(url)) {
        this.sourceMode = 'auto';
        this.adsbdbBase = ADSBDB_BASE;
        this.sourceApiUrl = '';
        return { mode: this.sourceMode, apiUrl: '' };
      }
      this.adsbdbBase = url;
      this.sourceApiUrl = url;
    } else {
      this.adsbdbBase = ADSBDB_BASE;
      this.sourceApiUrl = '';
    }
    this.sourceMode = normalized;
    return { mode: this.sourceMode, apiUrl: this.sourceApiUrl };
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
    if (this.sourceMode === 'planespotters') {
      entry = await this._lookupAircraftFallback(hex);
    } else {
      try {
        const raw = await fetchJson(`${this.adsbdbBase}/aircraft/${encodeURIComponent(hex)}`);
        entry = { ...normalizeAircraft(raw, hex), fetchedAt: nowMs() };
      } catch (error) {
        if (error?.status === 404 || error?.status === 400) {
          entry = { miss: true, fetchedAt: nowMs() };
        } else if (this.sourceMode === 'adsbdb') {
          // Source pinned to adsbdb: no silent degradation.
          throw error;
        } else {
          // Primary source unavailable (network / 5xx): degrade to planespotters
          // so the UI still shows registration, operator and a photo.
          entry = await this._lookupAircraftFallback(hex);
        }
      }
    }
    this.aircraftCache.set(hex, entry);
    if (!entry.miss) this._emit('aircraft', { hex, info: entry });
  }

  async _lookupAircraftFallback(hex) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      let raw;
      try {
        const res = await fetch(`${PSP_BASE}/${encodeURIComponent(hex)}`, {
          signal: controller.signal,
          headers: { 'user-agent': PSP_UA },
        });
        if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
        raw = await res.json();
      } finally {
        clearTimeout(timer);
      }
      const entry = normalizePlanespotters(raw);
      if (!entry.miss) console.log(`[airinfo] ${hex} served by planespotters fallback`);
      return { ...entry, fetchedAt: nowMs() };
    } catch (fallbackError) {
      console.warn(`[airinfo] ${hex} fallback also failed: ${fallbackError?.message}`);
      throw fallbackError;
    }
  }

  async _lookupRoute(callsign) {
    let entry;
    if (this.sourceMode === 'planespotters') {
      // planespotters has no route endpoint; report a short-lived miss so the
      // UI stops retrying while the pinned source is active.
      entry = { miss: true, fetchedAt: nowMs() };
    } else {
      try {
        const raw = await fetchJson(`${this.adsbdbBase}/callsign/${encodeURIComponent(callsign)}`);
        entry = { ...normalizeRoute(raw, callsign), fetchedAt: nowMs() };
      } catch (error) {
        if (error?.status === 404 || error?.status === 400) {
          entry = { miss: true, fetchedAt: nowMs() };
        } else {
          throw error;
        }
      }
    }
    this.routeCache.set(callsign, entry);
    if (!entry.miss) this._emit('route', { callsign, route: entry });
  }
}
