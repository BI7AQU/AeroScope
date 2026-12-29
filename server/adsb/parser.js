/**
 * Parser for SBS-1 / BaseStation ASCII messages ("MSG,...") as emitted by
 * rtl1090, dump1090 and compatible receivers on TCP port 30003.
 *
 * Standard layout (22 comma-separated fields, 1-based field numbers):
 *  1 MSG            2 transmission type (1-8)   3 session id        4 aircraft id
 *  5 hex ident      6 flight id                 7 generated date    8 generated time
 *  9 logged date   10 logged time              11 callsign         12 altitude (ft)
 * 13 ground speed  14 track                    15 latitude         16 longitude
 * 17 vertical rate 18 squawk                   19 alert            20 emergency
 * 21 SPI           22 on-ground
 *
 * Field values are tolerant: empty strings, "-1" as true (dump1090-fa), a trailing
 * "H" on altitudes, and a known 23-field MSG,2 variant from early SBS receivers.
 */

const HEX_RE = /^[0-9A-F]{6}$/;
const SQUAWK_RE = /^[0-7]{4}$/;
const CALLSIGN_RE = /^[A-Z0-9]{2,12}$/;
const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
const MAX_LINE_LENGTH = 4096;

function parseNumber(raw) {
  if (raw == null) return null;
  let value = String(raw).trim();
  if (!value) return null;
  // dump1090-fa marks GNSS altitudes / vertical rates with a trailing "H".
  if (value.endsWith('H') || value.endsWith('h')) value = value.slice(0, -1);
  if (!NUMBER_RE.test(value)) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/** @returns {boolean|null} null when the field is blank or unrecognised. */
function parseFlag(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  if (value === '1' || value === '-1' || value === 'true') return true;
  if (value === '0' || value === 'false') return false;
  return null;
}

function cleanCallsign(raw) {
  if (raw == null) return null;
  const value = String(raw).replace(/\s+/g, '').toUpperCase();
  if (!value) return null;
  return CALLSIGN_RE.test(value) ? value : null;
}

function validCoordinates(latRaw, lonRaw) {
  const lat = parseNumber(latRaw);
  const lon = parseNumber(lonRaw);
  if (lat == null || lon == null) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  // Receivers occasionally emit 0,0 when no position fix is available.
  if (lat === 0 && lon === 0) return null;
  return {
    lat: Math.round(lat * 1e6) / 1e6,
    lon: Math.round(lon * 1e6) / 1e6,
  };
}

function parseAltitude(raw) {
  const value = parseNumber(raw);
  if (value == null || value < -2000 || value > 100000) return null;
  return Math.round(value);
}

function parseSpeed(raw) {
  const value = parseNumber(raw);
  if (value == null || value < 0 || value > 2000) return null;
  return Math.round(value * 10) / 10;
}

function parseTrack(raw) {
  const value = parseNumber(raw);
  if (value == null || value < -360 || value > 360) return null;
  const normalized = ((value % 360) + 360) % 360;
  return Math.round(normalized * 10) / 10;
}

function parseVerticalRate(raw) {
  const value = parseNumber(raw);
  if (value == null || value < -30000 || value > 30000) return null;
  return Math.round(value);
}

function parseSquawk(raw) {
  const value = String(raw ?? '').trim();
  return SQUAWK_RE.test(value) ? value : null;
}

/**
 * Parse a single line from port 30003.
 * @param {string} line
 * @returns {object|null} parsed message, or null when the line is not a usable MSG record.
 */
export function parseBaseStationLine(line) {
  if (typeof line !== 'string') return null;
  const text = line.trim();
  if (!text || text.length > MAX_LINE_LENGTH) return null;

  const fields = text.split(',');
  if (fields[0] !== 'MSG' || fields.length < 6) return null;

  const messageType = Number.parseInt(fields[1], 10);
  if (!Number.isInteger(messageType) || messageType < 1 || messageType > 8) return null;

  const hex = String(fields[4] ?? '').trim().toUpperCase();
  if (!HEX_RE.test(hex)) return null;

  // Compatibility: some early SBS-1 software wrote MSG,2 surface messages with 23
  // fields, shifting speed/track/lat/lon/... by one column. Normalise when the
  // standard columns do not contain a valid coordinate pair but the shifted ones do.
  if (messageType === 2 && fields.length >= 23) {
    if (!validCoordinates(fields[14], fields[15]) && validCoordinates(fields[15], fields[16])) {
      fields.splice(12, 1);
    }
  }

  const field = (index) => (index < fields.length ? fields[index] : '');

  const message = {
    messageType,
    hex,
    callsign: null,
    altitude: null,
    groundSpeed: null,
    track: null,
    latitude: null,
    longitude: null,
    verticalRate: null,
    squawk: null,
    alert: null,
    emergency: null,
    spi: null,
    onGround: null,
  };

  // Callsign is normally only present in MSG,1 (and occasionally MSG,2).
  if (messageType === 1 || messageType === 2) {
    message.callsign = cleanCallsign(field(10));
  }

  // Altitude (Mode C, feet).
  if (messageType === 3 || messageType === 4 || messageType === 5 || messageType === 7) {
    message.altitude = parseAltitude(field(11));
  }

  // Ground speed and track: surface position (2) and airborne velocity (4).
  if (messageType === 2 || messageType === 4) {
    message.groundSpeed = parseSpeed(field(12));
    message.track = parseTrack(field(13));
  }

  // Position: surface (2) and airborne (3) messages.
  if (messageType === 2 || messageType === 3) {
    const pos = validCoordinates(field(14), field(15));
    if (pos) {
      message.latitude = pos.lat;
      message.longitude = pos.lon;
    }
  }

  if (messageType === 4) {
    message.verticalRate = parseVerticalRate(field(16));
  }

  if (messageType === 2 || messageType === 3) {
    message.onGround = parseFlag(field(21));
  }

  // Squawk and transponder flags. MSG,6 is the canonical carrier; some receivers
  // attach them to other MSG types, in which case a valid squawk must be present
  // (guard against default "0,0,0" flags on ordinary position messages).
  const squawk = parseSquawk(field(17));
  if (messageType === 6 || squawk) {
    message.squawk = squawk;
    message.alert = parseFlag(field(18));
    message.emergency = parseFlag(field(19));
    message.spi = parseFlag(field(20));
  }

  return message;
}
