/**
 * Jet silhouette used by map markers, list rows and the brand mark.
 * Drawn nose-up in a 48×48 viewBox, rotated to the track angle at render time.
 */
export const PLANE_PATH =
  'M24 2.2c1.9 0 3.2 2.9 3.2 7.2v8.1l16.1 9.6c.5.3.7.8.7 1.4v2.3c0 .8-.7 1.3-1.5 1.1l-15.3-4.7v8.6l4.8 3.6c.4.3.6.7.6 1.2v1.7c0 .7-.6 1.2-1.3 1.1L24 41.6l-7.3 1.8c-.7.1-1.3-.4-1.3-1.1v-1.7c0-.5.2-.9.6-1.2l4.8-3.6v-8.6l-15.3 4.7c-.8.2-1.5-.3-1.5-1.1v-2.3c0-.6.2-1.1.7-1.4l16.1-9.6v-8.1c0-4.3 1.3-7.2 3.2-7.2z';

export const SPECIAL_SQUAWKS = Object.freeze({
  7500: '非法干扰',
  7600: '通信失效',
  7700: '紧急状况',
});

export function isEmergency(ac) {
  if (!ac) return false;
  return Boolean(ac.emergency || (ac.squawk && SPECIAL_SQUAWKS[ac.squawk]));
}

export function isAlerting(ac) {
  return Boolean(ac && (isEmergency(ac) || ac.alert));
}

export function squawkStatus(squawk) {
  if (!squawk) return { label: '—', tone: 'muted' };
  if (SPECIAL_SQUAWKS[squawk]) return { label: SPECIAL_SQUAWKS[squawk], tone: 'danger' };
  return { label: '正常', tone: 'normal' };
}

export function isGround(ac) {
  return Boolean(ac && ac.onGround === true);
}

export function hasPosition(ac) {
  return Boolean(ac && ac.lat != null && ac.lon != null && Number.isFinite(ac.lat) && Number.isFinite(ac.lon));
}

/** Altitude colour scale: low = warm, high = cool violet. Ground and emergencies have fixed colours. */
const ALTITUDE_STOPS = [
  [0, [255, 138, 91]],
  [10000, [245, 196, 81]],
  [20000, [94, 230, 168]],
  [30000, [56, 189, 248]],
  [40000, [167, 139, 250]],
];

const EMERGENCY_COLOR = '#ff5c6c';
const GROUND_COLOR = '#93a6c0';
const UNKNOWN_COLOR = '#93a6c0';

function rgbToHex(r, g, b) {
  return `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;
}

export function altitudeColor(ac) {
  if (!ac) return UNKNOWN_COLOR;
  if (isEmergency(ac)) return EMERGENCY_COLOR;
  if (ac.onGround === true) return GROUND_COLOR;
  if (ac.altitude == null || !Number.isFinite(ac.altitude)) return '#38bdf8';
  const alt = Math.max(0, Math.min(40000, ac.altitude));
  for (let i = 0; i < ALTITUDE_STOPS.length - 1; i += 1) {
    const [altA, colorA] = ALTITUDE_STOPS[i];
    const [altB, colorB] = ALTITUDE_STOPS[i + 1];
    if (alt <= altB) {
      const t = (alt - altA) / (altB - altA);
      return rgbToHex(
        colorA[0] + (colorB[0] - colorA[0]) * t,
        colorA[1] + (colorB[1] - colorA[1]) * t,
        colorA[2] + (colorB[2] - colorA[2]) * t,
      );
    }
  }
  return rgbToHex(...ALTITUDE_STOPS[ALTITUDE_STOPS.length - 1][1]);
}

export function hexToRgba(hex, alpha = 1) {
  if (typeof hex !== 'string') return `rgba(147, 166, 192, ${alpha})`;
  let value = hex.replace('#', '');
  if (value.length === 3) value = value.split('').map((c) => c + c).join('');
  const num = Number.parseInt(value, 16);
  if (!Number.isFinite(num)) return `rgba(147, 166, 192, ${alpha})`;
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export const ALTITUDE_LEGEND_GRADIENT =
  'linear-gradient(90deg, #ff8a5b 0%, #f5c451 25%, #5ee6a8 50%, #38bdf8 75%, #a78bfa 100%)';
