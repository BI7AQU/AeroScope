import { onBeforeUnmount, onMounted, ref } from 'vue';

const MAX_TRAIL_POINTS = 160;

function emptyStats() {
  return {
    total: 0,
    withPosition: 0,
    airborne: 0,
    onGround: 0,
    emergency: 0,
    alert: 0,
    messagesTotal: 0,
    ignoredLines: 0,
    messagesPerSecond: 0,
  };
}

function emptyFeed() {
  return {
    state: 'connecting',
    host: '127.0.0.1',
    port: 30003,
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

function emptyServer() {
  return {
    receiver: null,
    receiverSource: null,
    envReceiver: null,
    ttlMs: 300000,
    trailMax: 90,
    version: '',
    startedAt: null,
    source: null,
    now: null,
  };
}

function normalizeServer(raw) {
  return { ...emptyServer(), ...(raw || {}) };
}

/**
 * Live connection to the AeroScope server.
 * - WebSocket /ws with automatic reconnect (fresh snapshot on every reconnect).
 * - Aircraft state is kept in a plain reactive object keyed by ICAO hex.
 * - `revision` increments on every snapshot/update so map layers can sync cheaply.
 */
export function useRadar() {
  const aircraft = ref({});
  const stats = ref(emptyStats());
  const feed = ref(emptyFeed());
  const server = ref(emptyServer());
  const wsState = ref('connecting'); // connecting | open | reconnecting
  const revision = ref(0);
  const now = ref(Date.now());

  let socket = null;
  let reconnectTimer = null;
  let clockTimer = null;
  let reconnectAttempt = 0;
  let everOpened = false;
  let stopped = false;

  function applySnapshot(data) {
    const map = {};
    for (const ac of data.aircraft || []) {
      map[ac.hex] = { ...ac, trail: Array.isArray(ac.trail) ? ac.trail : [] };
    }
    aircraft.value = map;
    stats.value = { ...emptyStats(), ...(data.stats || {}) };
    feed.value = { ...emptyFeed(), ...(data.feed || {}) };
    server.value = normalizeServer(data.server);
    wsState.value = 'open';
    now.value = data.server?.now || Date.now();
    revision.value += 1;
  }

  function applyUpdate(data) {
    const map = aircraft.value;
    for (const hex of data.removed || []) {
      if (Object.prototype.hasOwnProperty.call(map, hex)) delete map[hex];
    }

    for (const delta of data.upserts || []) {
      const { trail: deltaTrail, ...state } = delta;
      let ac = map[state.hex];
      if (!ac) {
        ac = { hex: state.hex, trail: [] };
        map[state.hex] = ac;
      }
      Object.assign(ac, state);

      if (Array.isArray(deltaTrail) && deltaTrail.length) {
        if (!Array.isArray(ac.trail)) ac.trail = [];
        const trail = ac.trail;
        // The first update after a snapshot may repeat points already included in
        // the snapshot; timestamps are monotonic, so only newer points are appended.
        let lastTs = trail.length ? trail[trail.length - 1].ts : -Infinity;
        for (const point of deltaTrail) {
          if (point.ts > lastTs) {
            trail.push(point);
            lastTs = point.ts;
          }
        }
        if (trail.length > MAX_TRAIL_POINTS) trail.splice(0, trail.length - MAX_TRAIL_POINTS);
      }
    }

    if (data.stats) stats.value = { ...stats.value, ...data.stats };
    if (data.feed) feed.value = { ...feed.value, ...data.feed };
    now.value = data.serverTime || Date.now();
    revision.value += 1;
  }

  function scheduleReconnect() {
    if (stopped) return;
    wsState.value = 'reconnecting';
    reconnectAttempt += 1;
    const delay = Math.min(5000, 700 * 2 ** Math.min(reconnectAttempt - 1, 3));
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, delay);
  }

  function connect() {
    if (stopped) return;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (!everOpened) wsState.value = 'connecting';

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    let ws;
    try {
      ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
    } catch {
      scheduleReconnect();
      return;
    }
    socket = ws;

    ws.onopen = () => {
      if (socket !== ws) return;
      everOpened = true;
      reconnectAttempt = 0;
      wsState.value = 'open';
    };

    ws.onmessage = (event) => {
      if (socket !== ws) return;
      let payload;
      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }
      if (payload.type === 'snapshot') applySnapshot(payload.data || {});
      else if (payload.type === 'update') applyUpdate(payload.data || {});
    };

    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      if (!stopped) scheduleReconnect();
    };

    ws.onerror = () => {
      if (socket !== ws) return;
      try {
        ws.close();
      } catch {
        // Ignore: close handler schedules the reconnect.
      }
    };
  }

  onMounted(() => {
    stopped = false;
    connect();
    clockTimer = window.setInterval(() => {
      now.value = Date.now();
    }, 1000);
  });

  onBeforeUnmount(() => {
    stopped = true;
    if (clockTimer) window.clearInterval(clockTimer);
    if (reconnectTimer) window.clearTimeout(reconnectTimer);
    if (socket) {
      const ws = socket;
      socket = null;
      ws.onclose = null;
      ws.onerror = null;
      ws.onmessage = null;
      ws.onopen = null;
      try {
        ws.close();
      } catch {
        // Ignore.
      }
    }
  });

  return { aircraft, stats, feed, server, wsState, revision, now };
}
