<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import TopBar from './components/TopBar.vue';
import AircraftList from './components/AircraftList.vue';
import AircraftDetail from './components/AircraftDetail.vue';
import MapView from './components/MapView.vue';
import SettingsModal from './components/SettingsModal.vue';
import { useRadar } from './composables/useRadar.js';
import { haversineNm } from './utils/geo.js';
import { ALTITUDE_LEGEND_GRADIENT, isEmergency } from './utils/aircraft.js';

const SETTINGS_KEY = 'aeroscope.settings.v1';
const PROVIDER_KEYS = ['tencent', 'amap', 'osm', 'esri'];
const DEFAULT_SETTINGS = Object.freeze({
  // AMap serves a light beige road network; Tencent's standard style is a dark
  // night-style basemap, so AMap gives the expected "light map" by default.
  provider: 'amap',
  darkTiles: false,
  showLabels: true,
  showRings: true,
  showTrail: true,
  showAllTrails: false,
  showAirports: true,
  airportCode: 'iata',
  receiverLat: null,
  receiverLon: null,
});

function loadSettings() {
  const defaults = { ...DEFAULT_SETTINGS };
  try {
    const raw = window.localStorage.getItem(SETTINGS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaults;

    const merged = { ...defaults };
    if (PROVIDER_KEYS.includes(parsed.provider)) merged.provider = parsed.provider;
    for (const key of [
      'darkTiles',
      'showLabels',
      'showRings',
      'showTrail',
      'showAllTrails',
      'showAirports',
    ]) {
      if (typeof parsed[key] === 'boolean') merged[key] = parsed[key];
    }
    if (parsed.airportCode === 'icao' || parsed.airportCode === 'iata') {
      merged.airportCode = parsed.airportCode;
    }
    if (
      Number.isFinite(parsed.receiverLat) &&
      Number.isFinite(parsed.receiverLon) &&
      Math.abs(parsed.receiverLat) <= 90 &&
      Math.abs(parsed.receiverLon) <= 180
    ) {
      merged.receiverLat = parsed.receiverLat;
      merged.receiverLon = parsed.receiverLon;
    }
    return merged;
  } catch {
    return defaults;
  }
}

const { aircraft, stats, feed, server, wsState, revision, now } = useRadar();

const settings = reactive(loadSettings());
const settingsOpen = ref(false);
const pickMode = ref(false);
const viewportWidth = ref(window.innerWidth);
const isMobile = ref(window.innerWidth < 1024);
const listOpen = ref(!isMobile.value);
const selectedHex = ref(null);
const mapRef = ref(null);

const autoSelected = ref(false);
let userDismissed = false;

const selectedAircraft = computed(() =>
  selectedHex.value ? aircraft.value[selectedHex.value] || null : null,
);

// While the mobile list sheet is open the detail sheet stays hidden.
const isDetailVisible = computed(
  () => Boolean(selectedAircraft.value) && !(isMobile.value && listOpen.value),
);

const panelWidth = computed(() => (viewportWidth.value >= 1280 ? 336 : 296));

const insets = computed(() => {
  if (isMobile.value) return { left: 0, right: 0 };
  return {
    left: listOpen.value ? panelWidth.value + 16 : 0,
    right: isDetailVisible.value ? panelWidth.value + 16 : 0,
  };
});

const stageStyle = computed(() => ({
  '--left-inset': `${insets.value.left}px`,
  '--right-inset': `${insets.value.right}px`,
  '--panel-width': `${panelWidth.value}px`,
}));

const receiver = computed(() => {
  if (Number.isFinite(settings.receiverLat) && Number.isFinite(settings.receiverLon)) {
    return { lat: settings.receiverLat, lon: settings.receiverLon, source: 'custom' };
  }
  const rx = server.value?.receiver;
  if (rx && Number.isFinite(rx.lat) && Number.isFinite(rx.lon)) {
    return { lat: rx.lat, lon: rx.lon, source: server.value.receiverSource || 'server' };
  }
  return null;
});

function pickInitialAircraft() {
  const located = Object.values(aircraft.value).filter(
    (ac) => ac.lat != null && ac.lon != null,
  );
  if (!located.length) return null;

  const airborne = located.filter((ac) => ac.onGround !== true && !isEmergency(ac));
  const pool = airborne.length ? airborne : located;
  const rx = receiver.value;

  if (rx) {
    return pool
      .slice()
      .sort(
        (a, b) =>
          haversineNm(rx.lat, rx.lon, a.lat, a.lon) -
          haversineNm(rx.lat, rx.lon, b.lat, b.lon),
      )[0];
  }

  return pool.slice().sort((a, b) => (b.altitude ?? 0) - (a.altitude ?? 0))[0] || null;
}

// Refresh selection validity and choose a sensible first target on desktop once
// data arrives, so the detail panel is populated without requiring a click.
watch(revision, () => {
  if (selectedHex.value && !aircraft.value[selectedHex.value]) {
    selectedHex.value = null;
  }

  if (
    !autoSelected.value &&
    !isMobile.value &&
    !userDismissed &&
    !selectedHex.value &&
    stats.value.total > 0
  ) {
    const best = pickInitialAircraft();
    if (best) {
      selectedHex.value = best.hex;
      autoSelected.value = true;
    }
  }
});

function onMapSelect(hex) {
  if (!hex) return;
  selectedHex.value = hex;
  autoSelected.value = true;
  userDismissed = false;
}

function onPickFromList(hex) {
  selectedHex.value = hex;
  autoSelected.value = true;
  userDismissed = false;
  if (isMobile.value) listOpen.value = false;
  nextTick(() => {
    mapRef.value?.focusOn(hex, { center: false });
  });
}

function closeDetail() {
  selectedHex.value = null;
  userDismissed = true;
}

function deselect() {
  if (!selectedHex.value) return;
  selectedHex.value = null;
  userDismissed = true;
}

function focusSelected() {
  if (selectedHex.value) mapRef.value?.focusOn(selectedHex.value, { center: true });
}

function toggleList() {
  listOpen.value = !listOpen.value;
}

function closeList() {
  listOpen.value = false;
}

function persistSettings() {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Persisting preferences is optional.
  }
}

function toggleDarkTiles() {
  settings.darkTiles = !settings.darkTiles;
  persistSettings();
}

// The UI chrome keeps its dark artwork in both modes; the sun/moon toggle only
// switches the basemap (tile style + map overlays), never the panel colors.

function startReceiverPick() {
  settingsOpen.value = false;
  pickMode.value = true;
}

function cancelReceiverPick() {
  pickMode.value = false;
}

function onReceiverPick(pos) {
  pickMode.value = false;
  if (!pos || !Number.isFinite(pos.lat) || !Number.isFinite(pos.lon)) return;
  settings.receiverLat = pos.lat;
  settings.receiverLon = pos.lon;
  persistSettings();
  nextTick(() => mapRef.value?.focusReceiver());
}

function applySettings(next) {
  const before = receiver.value;
  const beforeLat = before?.lat ?? null;
  const beforeLon = before?.lon ?? null;

  const { ttlMs, infoSource, infoApiUrl, ...rest } = next;
  Object.assign(settings, rest);
  persistSettings();
  settingsOpen.value = false;

  // TTL and the aircraft-info source are server-side settings: persist via the
  // API (the server keeps them in server/data/settings.json across restarts).
  const serverUpdate = {};
  if (Number.isFinite(ttlMs) && ttlMs !== server.value?.ttlMs) serverUpdate.ttlMs = ttlMs;
  if (
    infoSource !== undefined &&
    (infoSource !== server.value?.infoSource || (infoApiUrl || '') !== (server.value?.infoApiUrl || ''))
  ) {
    serverUpdate.infoSource = infoSource;
    serverUpdate.infoApiUrl = infoApiUrl || '';
  }
  if (Object.keys(serverUpdate).length) {
    fetch('/api/settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(serverUpdate),
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data) => {
        if (server.value && data) {
          if (data.ttlMs != null) server.value.ttlMs = data.ttlMs;
          server.value.infoSource = data.infoSource;
          server.value.infoApiUrl = data.infoApiUrl;
        }
      })
      .catch((error) => console.warn('[settings] 服务端设置同步失败:', error?.message));
  }

  const after = receiver.value;
  const coordsChanged = (after?.lat ?? null) !== beforeLat || (after?.lon ?? null) !== beforeLon;
  if (coordsChanged && after) {
    nextTick(() => mapRef.value?.focusReceiver());
  }
}

function handleResize() {
  const width = window.innerWidth;
  viewportWidth.value = width;
  const mobile = width < 1024;
  if (mobile !== isMobile.value) {
    isMobile.value = mobile;
    listOpen.value = !mobile;
  }
}

function handleKeydown(event) {
  if (event.key !== 'Escape') return;
  if (pickMode.value) {
    pickMode.value = false;
    return;
  }
  if (settingsOpen.value) {
    settingsOpen.value = false;
    return;
  }
  if (isMobile.value && listOpen.value) {
    listOpen.value = false;
    return;
  }
  if (selectedHex.value) closeDetail();
}

onMounted(() => {
  window.addEventListener('resize', handleResize);
  window.addEventListener('keydown', handleKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener('resize', handleResize);
  window.removeEventListener('keydown', handleKeydown);
});
</script>

<template>
  <div class="app-shell">
    <TopBar
      :stats="stats"
      :feed="feed"
      :server="server"
      :ws-state="wsState"
      :now="now"
      :list-open="listOpen"
      @toggle-list="toggleList"
      @open-settings="settingsOpen = true"
    />

    <main class="map-stage" :style="stageStyle">
      <MapView
        ref="mapRef"
        :aircraft="aircraft"
        :revision="revision"
        :selected-hex="selectedHex"
        :settings="settings"
        :receiver="receiver"
        :inset-left="insets.left"
        :inset-right="insets.right"
        :pick-mode="pickMode"
        @select="onMapSelect"
        @dismiss="deselect"
        @toggle-dark="toggleDarkTiles"
        @receiver-pick="onReceiverPick"
        @cancel-pick="cancelReceiverPick"
      />

      <AircraftList
        :class="{ 'is-open': listOpen }"
        :aircraft="aircraft"
        :stats="stats"
        :feed="feed"
        :server="server"
        :ws-state="wsState"
        :receiver="receiver"
        :selected-hex="selectedHex"
        :code-mode="settings.airportCode"
        :now="now"
        :is-mobile="isMobile"
        @pick="onPickFromList"
        @close="closeList"
      />

      <Transition name="detail">
        <AircraftDetail
          v-if="isDetailVisible && selectedAircraft"
          :class="{ 'is-mobile': isMobile }"
          :aircraft="selectedAircraft"
          :receiver="receiver"
          :settings="settings"
          :now="now"
          @close="closeDetail"
          @focus="focusSelected"
        />
      </Transition>

      <div v-if="!isMobile" class="alt-legend" aria-label="高度配色图例">
        <div class="legend-top">
          <span class="legend-title">高度配色</span>
          <span class="legend-unit">ALT · ft</span>
        </div>
        <div class="legend-body">
          <span class="legend-ground"><i></i>地面</span>
          <div class="legend-scale">
            <div class="legend-bar" :style="{ background: ALTITUDE_LEGEND_GRADIENT }"></div>
            <div class="legend-ticks">
              <span>0</span><span>10k</span><span>20k</span><span>30k</span><span>40k+</span>
            </div>
          </div>
        </div>
      </div>

      <Transition name="fade">
        <div
          v-if="wsState === 'reconnecting'"
          class="ws-banner"
          :style="{ left: `calc(50% + ${(insets.left - insets.right) / 2}px)` }"
          role="status"
        >
          <span class="banner-spinner" aria-hidden="true"></span>
          与本地服务的实时连接已断开，正在自动重连…
        </div>
      </Transition>

      <SettingsModal
        v-if="settingsOpen"
        :settings="settings"
        :server="server"
        :feed="feed"
        @close="settingsOpen = false"
        @save="applySettings"
        @pick-receiver="startReceiverPick"
      />
    </main>
  </div>
</template>
