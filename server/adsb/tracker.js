import { haversineNm } from '../../shared/geo.js';

const METERS_PER_NM = 1852;
const EMERGENCY_SQUAWKS = new Set(['7500', '7600', '7700']);

function createAircraft(hex, now) {
  return {
    hex,
    callsign: null,
    altitude: null,
    groundSpeed: null,
    track: null,
    lat: null,
    lon: null,
    verticalRate: null,
    squawk: null,
    alert: false,
    emergency: false,
    spi: false,
    onGround: null,
    firstSeen: now,
    lastSeen: now,
    lastPositionAt: null,
    positionCount: 0,
    messageCount: 0,
    trail: [],
  };
}

function cloneTrail(trail) {
  return trail.map((point) => ({ ...point }));
}

/**
 * In-memory aircraft state. Merges BaseStation message types per ICAO hex address,
 * records a bounded position trail, expires stale targets and produces incremental
 * updates for WebSocket broadcast.
 */
export class AircraftTracker {
  constructor({ ttlMs = 300000, trailMax = 90 } = {}) {
    this.ttlMs = ttlMs;
    this.trailMax = trailMax;
    this.aircraft = new Map();
    this._dirty = new Set();
    this._pendingTrail = new Map();
    this._removed = new Set();
  }

  /** Change the stale-target timeout at runtime (settings API). */
  setTtl(ttlMs) {
    if (!Number.isFinite(ttlMs) || ttlMs < 10000 || ttlMs > 7200000) return false;
    this.ttlMs = ttlMs;
    return true;
  }

  /**
   * Attach looked-up static info (registration / type / route) to a target and
   * mark it dirty so the next broadcast includes the enrichment.
   */
  attachInfo(hex, fields) {
    const aircraft = this.aircraft.get(hex);
    if (!aircraft) return false;
    Object.assign(aircraft, fields);
    this._dirty.add(hex);
    return true;
  }

  apply(message, now = Date.now()) {
    if (!message || !message.hex) return null;

    let aircraft = this.aircraft.get(message.hex);
    if (!aircraft) {
      aircraft = createAircraft(message.hex, now);
      this.aircraft.set(message.hex, aircraft);
    }

    aircraft.lastSeen = now;
    aircraft.messageCount += 1;

    if (message.callsign) aircraft.callsign = message.callsign;
    if (message.groundSpeed != null) aircraft.groundSpeed = message.groundSpeed;
    if (message.track != null) aircraft.track = message.track;
    if (message.altitude != null) aircraft.altitude = message.altitude;
    if (message.verticalRate != null) aircraft.verticalRate = message.verticalRate;
    if (message.squawk) aircraft.squawk = message.squawk;

    if (message.onGround !== null && message.onGround !== undefined) {
      aircraft.onGround = message.onGround;
    }
    if (aircraft.onGround === true) {
      aircraft.altitude = 0;
      aircraft.verticalRate = 0;
    }

    if (message.alert !== null && message.alert !== undefined) aircraft.alert = message.alert;
    if (message.emergency !== null && message.emergency !== undefined) aircraft.emergency = message.emergency;
    if (message.spi !== null && message.spi !== undefined) aircraft.spi = message.spi;

    if (message.latitude != null && message.longitude != null) {
      const firstPosition = aircraft.lat == null || aircraft.lon == null;
      const movedMeters = firstPosition
        ? Infinity
        : haversineNm(aircraft.lat, aircraft.lon, message.latitude, message.longitude) * METERS_PER_NM;

      aircraft.lat = message.latitude;
      aircraft.lon = message.longitude;
      aircraft.lastPositionAt = now;
      aircraft.positionCount += 1;

      this._maybeAddTrailPoint(aircraft, movedMeters, now);
    }

    this._dirty.add(aircraft.hex);
    return aircraft;
  }

  _maybeAddTrailPoint(aircraft, movedMeters, now) {
    const trail = aircraft.trail;
    const last = trail[trail.length - 1];
    if (last) {
      // Suppress repeated points while a target is stationary (e.g. parked).
      if (movedMeters < 5 && now - last.ts < 5000) return;
    }

    const point = {
      lat: aircraft.lat,
      lon: aircraft.lon,
      alt: aircraft.altitude ?? 0,
      ts: now,
      gnd: aircraft.onGround === true,
    };
    trail.push(point);
    if (trail.length > this.trailMax) trail.splice(0, trail.length - this.trailMax);

    let pending = this._pendingTrail.get(aircraft.hex);
    if (!pending) {
      pending = [];
      this._pendingTrail.set(aircraft.hex, pending);
    }
    pending.push(point);
    if (pending.length > this.trailMax) pending.splice(0, pending.length - this.trailMax);
  }

  /** Remove targets that have not sent any message for ttlMs. */
  prune(now = Date.now()) {
    let removed = 0;
    for (const [hex, aircraft] of this.aircraft) {
      if (now - aircraft.lastSeen > this.ttlMs) {
        this.aircraft.delete(hex);
        this._dirty.delete(hex);
        this._pendingTrail.delete(hex);
        this._removed.add(hex);
        removed += 1;
      }
    }
    return removed;
  }

  /** Drop every tracked target immediately; they are announced as removed on the next flush. */
  clear() {
    for (const hex of this.aircraft.keys()) {
      this._dirty.delete(hex);
      this._pendingTrail.delete(hex);
      this._removed.add(hex);
    }
    this.aircraft.clear();
    return this._removed.size;
  }

  /** Full state for new WebSocket clients and REST responses. */
  snapshot() {
    return Array.from(this.aircraft.values(), (aircraft) => ({
      ...aircraft,
      trail: cloneTrail(aircraft.trail),
    }));
  }

  /**
   * Return everything changed since the previous flush.
   * `trail` in each upsert contains only the new points (delta), never the full trail.
   */
  flushUpdates() {
    const upserts = [];
    for (const hex of this._dirty) {
      const aircraft = this.aircraft.get(hex);
      if (!aircraft) continue;
      const { trail, ...state } = aircraft;
      const deltaTrail = this._pendingTrail.get(hex) || [];
      this._pendingTrail.delete(hex);
      upserts.push({ ...state, trail: deltaTrail.map((point) => ({ ...point })) });
    }
    this._dirty.clear();

    const removed = Array.from(this._removed);
    this._removed.clear();
    return { upserts, removed };
  }

  getCounts() {
    let withPosition = 0;
    let onGround = 0;
    let emergency = 0;
    let alert = 0;

    for (const aircraft of this.aircraft.values()) {
      if (aircraft.lat != null && aircraft.lon != null) withPosition += 1;
      if (aircraft.onGround === true) onGround += 1;
      if (aircraft.emergency || EMERGENCY_SQUAWKS.has(aircraft.squawk)) emergency += 1;
      if (aircraft.alert) alert += 1;
    }

    const total = this.aircraft.size;
    return {
      total,
      withPosition,
      airborne: total - onGround,
      onGround,
      emergency,
      alert,
    };
  }
}
