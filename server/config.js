import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');
export const APP_VERSION = '1.0.0';

/** Minimal .env loader so the project has no runtime dependency beyond express/ws. */
export function loadDotEnv(file = path.join(ROOT_DIR, '.env')) {
  if (!existsSync(file)) return;
  let content;
  try {
    content = readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    // Real environment variables always win over .env entries.
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function parseInteger(value, fallback, { min = -Infinity, max = Infinity } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.trunc(num);
  if (rounded < min || rounded > max) return fallback;
  return rounded;
}

function parseBoolean(value, fallback = false) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function parseCoordinate(value, limit) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < -limit || num > limit) return null;
  return num;
}

const DATA_DIR = path.join(ROOT_DIR, 'server', 'data');

/** Settings persisted by the web UI take precedence over env/default values. */
function loadSavedSettings() {
  try {
    const raw = readFileSync(path.join(DATA_DIR, 'settings.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveSettings(settings) {
  mkdirSync(DATA_DIR, { recursive: true });
  const file = path.join(DATA_DIR, 'settings.json');
  const current = loadSavedSettings();
  const merged = { ...current, ...settings, savedAt: new Date().toISOString() };
  writeFileSync(file, JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

export function loadConfig({ argv = process.argv.slice(2), env = process.env } = {}) {
  const openBrowser = argv.includes('--open') || parseBoolean(env.OPEN_BROWSER, false);

  const host = (env.HOST || '127.0.0.1').trim() || '127.0.0.1';
  const port = parseInteger(env.PORT, 8090, { min: 0, max: 65535 });

  const envReceiverLat = parseCoordinate(env.RECEIVER_LAT, 90);
  const envReceiverLon = parseCoordinate(env.RECEIVER_LON, 180);
  const envReceiver =
    envReceiverLat !== null && envReceiverLon !== null
      ? { lat: envReceiverLat, lon: envReceiverLon }
      : null;

  const saved = loadSavedSettings();

  const INFO_SOURCE_MODES = ['auto', 'adsbdb', 'planespotters', 'custom'];

  const config = {
    appVersion: APP_VERSION,
    host,
    port,
    openBrowser,
    dataDir: DATA_DIR,
    feedHost: (env.RTL1090_HOST || '127.0.0.1').trim() || '127.0.0.1',
    feedPort: parseInteger(env.RTL1090_PORT, 30003, { min: 1, max: 65535 }),
    aircraftTtlMs: parseInteger(saved.ttlMs, parseInteger(env.AIRCRAFT_TTL_MS, 300000, { min: 10000, max: 3600000 }), {
      min: 10000,
      max: 7200000,
    }),
    trailMax: parseInteger(env.TRAIL_MAX, 90, { min: 10, max: 500 }),
    broadcastIntervalMs: parseInteger(env.BROADCAST_INTERVAL_MS, 750, { min: 250, max: 5000 }),
    receiver: envReceiver,
    receiverSource: envReceiver ? 'env' : null,
    envReceiver,
    infoSource: INFO_SOURCE_MODES.includes(saved.infoSource) ? saved.infoSource : 'auto',
    infoApiUrl: typeof saved.infoApiUrl === 'string' ? saved.infoApiUrl.trim() : '',
  };

  return config;
}
