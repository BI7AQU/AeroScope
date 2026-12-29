import {
  haversineNm,
  initialBearingDeg,
  destinationPointNm,
  normalizeBearing,
} from '../../shared/geo.js';

export { haversineNm, initialBearingDeg, destinationPointNm, normalizeBearing };

const PI = Math.PI;
const A = 6378245.0;
const EE = 0.00669342162296594323;

function outOfChina(lat, lon) {
  return lon < 72.004 || lon > 137.8347 || lat < 0.8293 || lat > 55.8271;
}

function transformLat(x, y) {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * PI) + 320 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}

function transformLon(x, y) {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0;
  return ret;
}

/**
 * Convert WGS-84 (raw ADS-B coordinates) to GCJ-02, which is the datum used by
 * Tencent Maps and AMap tiles inside mainland China. Outside China the conversion
 * is the identity, so worldwide tracks stay at their original WGS-84 position.
 * @returns {[number, number]} [lat, lon]
 */
export function wgs84ToGcj02(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [lat, lon];
  if (outOfChina(lat, lon)) return [lat, lon];

  let dLat = transformLat(lon - 105.0, lat - 35.0);
  let dLon = transformLon(lon - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI);
  dLon = (dLon * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * PI);
  return [lat + dLat, lon + dLon];
}

/**
 * Inverse of wgs84ToGcj02: map a GCJ-02 coordinate (e.g. a click on a GCJ
 * basemap) back to the underlying WGS-84 position. Solved iteratively; two to
 * three rounds converge well below a metre.
 * @returns {[number, number]} [lat, lon]
 */
export function gcj02ToWgs84(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [lat, lon];
  if (outOfChina(lat, lon)) return [lat, lon];

  let wLat = lat;
  let wLon = lon;
  for (let i = 0; i < 3; i += 1) {
    const [gLat, gLon] = wgs84ToGcj02(wLat, wLon);
    wLat += lat - gLat;
    wLon += lon - gLon;
  }
  return [wLat, wLon];
}

const COMPASS_NAMES = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];

export function compassName(deg) {
  if (!Number.isFinite(deg)) return '—';
  const index = Math.round(normalizeBearing(deg) / 45) % 8;
  return COMPASS_NAMES[index];
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

/** Convert decimal degrees to degrees / minutes / seconds, e.g. 32°03′37.1″N. */
export function formatDms(value, axis) {
  if (value == null || !Number.isFinite(value)) return '—';
  const positive = axis === 'lat' ? 'N' : 'E';
  const negative = axis === 'lat' ? 'S' : 'W';
  const hemisphere = value >= 0 ? positive : negative;
  let remaining = Math.abs(value);
  const degrees = Math.floor(remaining);
  remaining = (remaining - degrees) * 60;
  const minutes = Math.floor(remaining);
  const seconds = (remaining - minutes) * 60;
  return `${degrees}°${pad2(minutes)}′${seconds.toFixed(1).padStart(4, '0')}″${hemisphere}`;
}
