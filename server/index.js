import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import express from 'express';
import { WebSocketServer, WebSocket } from 'ws';

import { loadDotEnv, loadConfig, saveSettings, ROOT_DIR, APP_VERSION } from './config.js';
import { AircraftTracker } from './adsb/tracker.js';
import { BaseStationFeed } from './adsb/feed.js';
import { AirInfoService } from './services/airinfo.js';
import { AirportService } from './services/airports.js';
import { PhotoService } from './services/photo.js';

loadDotEnv();
const config = loadConfig();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });

const tracker = new AircraftTracker({
  ttlMs: config.aircraftTtlMs,
  trailMax: config.trailMax,
});

let feed = null;
let startedAt = Date.now();
let broadcastTimer = null;
let heartbeatTimer = null;
let enrichTimer = null;
let shuttingDown = false;

const airInfo = new AirInfoService({ dataDir: config.dataDir });
airInfo.setSource(config.infoSource, config.infoApiUrl);
const airportService = new AirportService({ dataFile: `${config.dataDir}/airports.json` });
const photoService = new PhotoService({ dir: `${config.dataDir}/photos` });

// Looked-up values are attached to tracker aircraft objects so every broadcast
// (snapshot + updates) carries registration / type / airline / route data.
function attachAircraftInfo(hex, info) {
  tracker.attachInfo(hex, {
    reg: info.registration,
    acType: info.icaoType,
    acTypeLong: info.typeLong,
    manufacturer: info.manufacturer,
    owner: info.owner,
    operatorIcao: info.operatorIcao,
    // Photos are served through the disk-cached proxy endpoint; the remote
    // URL stays in the aircraft cache so the endpoint can fetch on demand.
    photoUrl: info.photoUrl ? `/api/photo/${hex}` : null,
  });
}

function attachRoute(callsign, route) {
  for (const aircraft of tracker.aircraft.values()) {
    if (aircraft.callsign === callsign) {
      tracker.attachInfo(aircraft.hex, {
        route: {
          callsign: route.callsign,
          callsignIata: route.callsignIata,
          airline: route.airline,
          origin: route.origin,
          destination: route.destination,
        },
        airlineIata: route.airline?.iata || null,
        airlineIcao: route.airline?.icao || aircraft.operatorIcao || null,
        airlineName: route.airline?.name || aircraft.owner || null,
      });
    }
  }
}

airInfo.on('aircraft', ({ hex, info }) => attachAircraftInfo(hex, info));
airInfo.on('route', ({ callsign, route }) => attachRoute(callsign, route));

function enrichTick() {
  for (const aircraft of tracker.aircraft.values()) {
    if (!aircraft.infoTried) {
      aircraft.infoTried = true;
      // Fresh disk cache (e.g. after a restart) is attached directly; only
      // unknown aircraft go through the network queue.
      const cached = airInfo.getCachedAircraft(aircraft.hex);
      if (cached) attachAircraftInfo(aircraft.hex, cached);
      else airInfo.requestAircraft(aircraft.hex);
    }
    if (aircraft.callsign && aircraft.routeTried !== aircraft.callsign) {
      aircraft.routeTried = aircraft.callsign;
      const cachedRoute = airInfo.getCachedRoute(aircraft.callsign);
      const fresh = cachedRoute && Date.now() - cachedRoute.fetchedAt < 30 * 60 * 1000;
      if (fresh) attachRoute(aircraft.callsign, cachedRoute);
      else airInfo.requestRoute(aircraft.callsign);
    }
  }
}

function getServerMeta() {
  return {
    receiver: config.receiver,
    receiverSource: config.receiverSource,
    envReceiver: config.envReceiver,
    ttlMs: config.aircraftTtlMs,
    trailMax: config.trailMax,
    infoSource: airInfo.sourceMode,
    infoApiUrl: airInfo.sourceApiUrl,
    version: APP_VERSION,
    startedAt,
    source: { host: config.feedHost, port: config.feedPort },
  };
}

function idleFeedStatus() {
  return {
    state: 'connecting',
    host: config.feedHost,
    port: config.feedPort,
    connectedAt: null,
    lastMessageAt: null,
    lastError: null,
    attempts: 0,
    bytesReceived: 0,
    linesReceived: 0,
    parsedMessages: 0,
    ignoredLines: 0,
    messagesPerSecond: 0,
  };
}

function buildStats(now = Date.now()) {
  const feedStatus = feed ? feed.getStatus(now) : idleFeedStatus();
  return {
    ...tracker.getCounts(),
    messagesTotal: feedStatus.parsedMessages,
    ignoredLines: feedStatus.ignoredLines,
    messagesPerSecond: feedStatus.messagesPerSecond,
  };
}

function buildSnapshot() {
  const now = Date.now();
  return {
    aircraft: tracker.snapshot(),
    stats: buildStats(now),
    feed: feed ? feed.getStatus(now) : idleFeedStatus(),
    server: { ...getServerMeta(), now },
  };
}

function sendJson(res, status, payload) {
  res.status(status);
  res.setHeader('Cache-Control', 'no-store');
  res.json(payload);
}

// ---------------------------------------------------------------------------
// REST API
// ---------------------------------------------------------------------------

app.get('/api/health', (req, res) => {
  sendJson(res, 200, {
    ok: true,
    version: APP_VERSION,
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    feedState: feed ? feed.state : 'starting',
  });
});

app.get('/api/status', (req, res) => {
  const now = Date.now();
  sendJson(res, 200, {
    stats: buildStats(now),
    feed: feed ? feed.getStatus(now) : idleFeedStatus(),
    server: { ...getServerMeta(), now },
  });
});

app.get('/api/aircraft', (req, res) => {
  sendJson(res, 200, buildSnapshot());
});

/** Persist UI settings: stale-target timeout and aircraft-info source. */
app.post('/api/settings', (req, res) => {
  const body = req.body || {};
  const update = {};

  if (body.ttlMs !== undefined) {
    const ttlMs = Number(body.ttlMs);
    if (!Number.isFinite(ttlMs) || ttlMs < 30000 || ttlMs > 7200000) {
      sendJson(res, 400, { error: 'ttlMs 必须是 30000–7200000 之间的毫秒数' });
      return;
    }
    const rounded = Math.round(ttlMs);
    tracker.setTtl(rounded);
    config.aircraftTtlMs = rounded;
    update.ttlMs = rounded;
  }

  let applied = null;
  if (body.infoSource !== undefined || body.infoApiUrl !== undefined) {
    const mode = body.infoSource !== undefined ? String(body.infoSource) : airInfo.sourceMode;
    const apiUrl = body.infoApiUrl !== undefined ? String(body.infoApiUrl) : airInfo.sourceApiUrl;
    applied = airInfo.setSource(mode, apiUrl);
    update.infoSource = applied.mode;
    update.infoApiUrl = applied.apiUrl;
  }

  if (!Object.keys(update).length) {
    sendJson(res, 400, { error: '没有可保存的设置项' });
    return;
  }

  try {
    saveSettings(update);
  } catch (error) {
    console.warn('[settings] persist failed:', error?.message);
  }
  sendJson(res, 200, { ok: true, ttlMs: update.ttlMs ?? config.aircraftTtlMs, infoSource: airInfo.sourceMode, infoApiUrl: airInfo.sourceApiUrl });
});

/** Airports inside the current map view (WGS-84 bbox), with runways on demand. */
app.get('/api/airports', (req, res) => {
  const minLat = Number(req.query.minLat);
  const maxLat = Number(req.query.maxLat);
  const minLon = Number(req.query.minLon);
  const maxLon = Number(req.query.maxLon);
  if (![minLat, maxLat, minLon, maxLon].every(Number.isFinite)) {
    sendJson(res, 400, { error: 'minLat/maxLat/minLon/maxLon are required numbers' });
    return;
  }
  const withRunways = req.query.runways === '1';
  const limit = Math.min(Number(req.query.limit) || 400, 800);
  const airports = airportService.inBbox({ minLat, minLon, maxLat, maxLon, withRunways, limit });
  sendJson(res, 200, { count: airports.length, airports });
});

/** Aircraft photo proxy with on-disk cache (offline-friendly). */
app.get('/api/photo/:hex', async (req, res) => {
  const hex = String(req.params.hex || '').toUpperCase();
  const remoteUrl = airInfo.getCachedAircraft(hex)?.photoUrl || null;
  const buf = await photoService.get(hex, remoteUrl);
  if (!buf) {
    sendJson(res, 404, { error: 'photo unavailable' });
    return;
  }
  res.status(200);
  res.setHeader('Content-Type', photoService.contentType(buf));
  res.setHeader('Cache-Control', 'public, max-age=2592000');
  res.send(buf);
});

/** Clear on-disk lookup caches (aircraft profiles, routes, photos), tracked
    targets and per-aircraft enrichment state. */
app.post('/api/cache/clear', (req, res) => {
  const cleared = {};
  for (const dir of ['aircraft', 'routes', 'photos']) {
    const target = path.join(config.dataDir, dir);
    let files = 0;
    try {
      if (fs.existsSync(target)) {
        for (const entry of fs.readdirSync(target)) {
          fs.rmSync(path.join(target, entry), { recursive: true, force: true });
          files += 1;
        }
      }
      cleared[dir] = files;
    } catch (error) {
      console.warn(`[cache] clear ${dir} failed:`, error?.message);
      cleared[dir] = -1;
    }
  }
  const targets = tracker.clear();
  cleared.targets = targets;
  // Reset persisted config (target timeout) back to defaults as well.
  try {
    const settingsPath = path.join(config.dataDir, 'settings.json');
    if (fs.existsSync(settingsPath)) {
      fs.rmSync(settingsPath, { force: true });
      cleared.settings = 1;
    }
    tracker.setTtl(300000);
    config.aircraftTtlMs = 300000;
  } catch (error) {
    console.warn('[cache] clear settings failed:', error?.message);
    cleared.settings = -1;
  }
  const ok = Object.values(cleared).every((n) => n >= 0);
  sendJson(res, ok ? 200 : 500, { ok, cleared });
});

app.use('/api', (req, res) => {
  sendJson(res, 404, { error: 'Not found' });
});

// ---------------------------------------------------------------------------
// Static frontend (dist/) + SPA fallback
// ---------------------------------------------------------------------------

const distDir = path.join(ROOT_DIR, 'dist');
const indexFile = path.join(distDir, 'index.html');

app.use(
  express.static(distDir, {
    index: false,
    setHeaders(res, filePath) {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  }),
);

app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
  if (!existsSync(indexFile)) {
    res
      .status(503)
      .type('text/plain; charset=utf-8')
      .send('AeroScope 前端尚未构建。请先运行 "npm run build"，或直接使用 start.bat / start.sh 一键启动。');
    return;
  }
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(indexFile);
});

// eslint-disable-next-line no-unused-vars
app.use((error, req, res, next) => {
  console.error('[http] request failed:', error?.message || error);
  if (res.headersSent) return;
  sendJson(res, 500, { error: 'Internal server error' });
});

// ---------------------------------------------------------------------------
// WebSocket: snapshot on connect, incremental updates on a fixed tick
// ---------------------------------------------------------------------------

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });
  ws.on('error', () => {});
  try {
    ws.send(JSON.stringify({ type: 'snapshot', data: buildSnapshot() }));
  } catch {
    // The socket may already be closing; nothing to do.
  }
});

function broadcastTick() {
  if (!feed) return;
  const now = Date.now();
  tracker.prune(now);

  const openClients = [];
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) openClients.push(client);
  }

  const { upserts, removed } = tracker.flushUpdates();

  if (!openClients.length) return;

  const payload = JSON.stringify({
    type: 'update',
    data: {
      upserts,
      removed,
      stats: buildStats(now),
      feed: feed.getStatus(now),
      serverTime: now,
    },
  });
  for (const client of openClients) {
    try {
      client.send(payload);
    } catch {
      // Dead connections are cleaned up by the heartbeat / close handler.
    }
  }
}

function startHeartbeat() {
  heartbeatTimer = setInterval(() => {
    for (const client of wss.clients) {
      if (client.isAlive === false) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      try {
        client.ping();
      } catch {
        // Ignore sockets that are going away.
      }
    }
  }, 30000);
  if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resolvePublicUrl() {
  const address = server.address();
  const port = address && typeof address === 'object' ? address.port : config.port;
  const host = config.host;
  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  return { url: `http://${displayHost}:${port}`, port, wildcard: host === '0.0.0.0' || host === '::' };
}

function openBrowser(url) {
  try {
    let child;
    if (process.platform === 'win32') {
      child = spawn('cmd', ['/c', 'start', '', url], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
    } else if (process.platform === 'darwin') {
      child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    } else {
      child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    }
    child.on('error', () => {});
    child.unref();
  } catch {
    // Opening a browser is a convenience; never fail startup because of it.
  }
}

function printBanner(url, wildcard) {
  const receiver = config.receiver
    ? `${config.receiver.lat.toFixed(4)}, ${config.receiver.lon.toFixed(4)}`
    : 'not configured (set it in the web UI)';
  const lines = [
    '',
    `  AeroScope ADS-B Radar  v${APP_VERSION}`,
    '  ------------------------------------------------------------',
    `  Web UI      : ${url}`,
    wildcard ? `  LAN access  : enabled (bound to ${config.host})` : null,
    `  Data source : rtl1090 BaseStation @ ${config.feedHost}:${config.feedPort} (auto reconnect, real data only)`,
    `  Receiver    : ${receiver}`,
    `  Target TTL  : ${Math.round(config.aircraftTtlMs / 1000)} s   Trail points: ${config.trailMax}`,
    '',
    '  Press Ctrl+C to stop.',
    '',
  ].filter(Boolean);
  console.log(lines.join('\n'));
}

function printStartupError(error) {
  console.error('');
  if (error && error.code === 'EADDRINUSE') {
    console.error(`  Cannot start: port ${config.port} is already in use.`);
    console.error('  Close the program using that port, or start with another port, e.g. PORT=8090.');
  } else {
    console.error(`  Failed to start AeroScope: ${error?.message || error}`);
  }
  console.error('');
}

// ---------------------------------------------------------------------------
// Startup / shutdown
// ---------------------------------------------------------------------------

async function start() {
  feed = new BaseStationFeed({
    host: config.feedHost,
    port: config.feedPort,
  });
  feed.on('message', (message) => tracker.apply(message));

  await new Promise((resolve, reject) => {
    const onError = (error) => {
      server.removeListener('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(config.port, config.host);
  });

  startedAt = Date.now();
  feed.start();

  broadcastTimer = setInterval(broadcastTick, config.broadcastIntervalMs);
  if (typeof broadcastTimer.unref === 'function') broadcastTimer.unref();
  enrichTimer = setInterval(enrichTick, 2000);
  if (typeof enrichTimer.unref === 'function') enrichTimer.unref();
  startHeartbeat();

  const { url, wildcard } = resolvePublicUrl();
  printBanner(url, wildcard);
  if (config.openBrowser) openBrowser(url);
}

function shutdown(reason, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (broadcastTimer) clearInterval(broadcastTimer);
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  if (enrichTimer) clearInterval(enrichTimer);
  for (const client of wss.clients) {
    try {
      client.terminate();
    } catch {
      // Ignore.
    }
  }
  try {
    wss.close();
  } catch {
    // Ignore.
  }
  if (feed) feed.stop();
  const finish = () => {
    server.close(() => process.exit(exitCode));
    setTimeout(() => process.exit(exitCode), 1200).unref();
  };
  finish();
}

process.on('SIGINT', () => {
  console.log('\n  Stopping AeroScope...');
  shutdown('SIGINT', 0);
});
process.on('SIGTERM', () => shutdown('SIGTERM', 0));
process.on('uncaughtException', (error) => {
  console.error('[fatal] uncaught exception:', error);
  shutdown('uncaughtException', 1);
});
process.on('unhandledRejection', (reason) => {
  console.error('[fatal] unhandled rejection:', reason);
});

start().catch((error) => {
  printStartupError(error);
  if (feed) feed.stop();
  process.exit(1);
});
