<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import L from 'leaflet';
import AppIcon from './AppIcon.vue';
import { PLANE_PATH, altitudeColor, hexToRgba, isEmergency } from '../utils/aircraft.js';
import { destinationPointNm, gcj02ToWgs84, wgs84ToGcj02 } from '../utils/geo.js';
import { formatCallsign } from '../data/airlines.js';
import { compactAltitude } from '../utils/format.js';

const props = defineProps({
  aircraft: { type: Object, required: true },
  revision: { type: Number, default: 0 },
  selectedHex: { type: String, default: null },
  settings: { type: Object, required: true },
  receiver: { type: Object, default: null },
  insetLeft: { type: Number, default: 0 },
  insetRight: { type: Number, default: 0 },
  pickMode: { type: Boolean, default: false },
});

const emit = defineEmits([
  'select',
  'dismiss',
  'toggle-dark',
  'receiver-pick',
  'cancel-pick',
]);

const VIEW_STORAGE_KEY = 'aeroscope.view.v1';
const RING_RADII_NM = [25, 50, 100];

/**
 * Map providers. `gcj: true` means the tiles are rendered in GCJ-02 (mainland
 * Chinese providers), so WGS-84 aircraft positions must be converted before
 * being drawn. International providers (OSM / ESRI) serve WGS-84 directly.
 */
const PROVIDERS = {
  tencent: {
    name: '腾讯地图',
    // Tencent serves native light and dark cartography: styleid=7 is the plain
    // light style, styleid=2 the night style. styleid=3 is an outdoor-green
    // style whose large sea areas render as dark solid tiles, which read as a
    // "black map" in light mode — never use it as the light basemap.
    url: 'https://rt{s}.map.gtimg.com/tile?z={z}&x={x}&y={-y}&styleid=7&version=1',
    darkUrl: 'https://rt{s}.map.gtimg.com/tile?z={z}&x={x}&y={-y}&styleid=2&version=1',
    nativeDark: true,
    subdomains: ['0', '1', '2', '3'],
    maxZoom: 18,
    gcj: true,
    attribution:
      '&copy; <a href="https://lbs.qq.com/" target="_blank" rel="noopener noreferrer">腾讯地图</a>',
  },
  amap: {
    name: '高德地图',
    url: 'https://wprd0{s}.is.autonavi.com/appmaptile?x={x}&y={y}&z={z}&lang=zh_cn&size=1&scl=1&style=7',
    subdomains: ['1', '2', '3', '4'],
    maxZoom: 18,
    gcj: true,
    attribution:
      '&copy; <a href="https://www.amap.com/" target="_blank" rel="noopener noreferrer">高德地图</a>',
  },
  osm: {
    name: 'OSM 标准地图',
    // FOSSGIS-hosted mirror of the standard OSM cartography; the main
    // tile.openstreetmap.org host is unreachable from some mainland networks.
    url: 'https://tile.openstreetmap.de/{z}/{x}/{y}.png',
    subdomains: [],
    maxZoom: 18,
    gcj: false,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors',
  },
  esri: {
    name: 'ESRI 卫星影像',
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    subdomains: [],
    maxZoom: 18,
    gcj: false,
    attribution:
      'Tiles &copy; <a href="https://www.esri.com/" target="_blank" rel="noopener noreferrer">Esri</a> — Source: Esri, Maxar, Earthstar Geographics',
  },
};

const PROVIDER_KEYS = Object.keys(PROVIDERS);

const mapEl = ref(null);
const lowZoom = ref(false);
const tileWarning = ref(false);
const tileNativeDark = ref(false);

let map = null;
let tileLayer = null;
let currentTileKey = null;
let markerLayer = null;
let ringLayer = null;
let allTrailLayer = null;
let selectedTrailHalo = null;
let selectedTrail = null;
let receiverMarker = null;
let airportLayer = null;
let viewSaveTimer = null;
let tileErrors = 0;
let anyTileLoaded = false;
let didInitialFit = false;

const markerMap = new Map();
const allTrailMap = new Map();

let airportData = [];
let airportFetchedBbox = null;
let airportFetchTimer = null;

const controlsStyle = computed(() => ({ left: `${Math.max(0, props.insetLeft) + 16}px` }));
const warningStyle = computed(() => ({
  left: `calc(50% + ${(props.insetLeft - props.insetRight) / 2}px)`,
}));

function hasPos(ac) {
  return Boolean(ac && ac.lat != null && ac.lon != null && Number.isFinite(ac.lat) && Number.isFinite(ac.lon));
}

/** WGS-84 (ADS-B) -> map position. GCJ-02 conversion only for GCJ basemaps. */
function toDisplay(lat, lon) {
  const provider = PROVIDERS[currentTileKey];
  if (provider && provider.gcj === false) return L.latLng(lat, lon);
  const [gLat, gLon] = wgs84ToGcj02(lat, lon);
  return L.latLng(gLat, gLon);
}

/** Map position -> WGS-84 raw coordinate (inverse of toDisplay). */
function toWgs84(lat, lng) {
  const provider = PROVIDERS[currentTileKey];
  if (provider && provider.gcj === false) return { lat, lon: lng };
  const [wLat, wLon] = gcj02ToWgs84(lat, lng);
  return { lat: wLat, lon: wLon };
}

function getReceiverLatLng() {
  if (!props.receiver) return null;
  if (!Number.isFinite(props.receiver.lat) || !Number.isFinite(props.receiver.lon)) return null;
  return toDisplay(props.receiver.lat, props.receiver.lon);
}

function readSavedView() {
  try {
    const raw = window.localStorage.getItem(VIEW_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      Number.isFinite(parsed.lat) &&
      Number.isFinite(parsed.lng) &&
      Number.isFinite(parsed.zoom) &&
      Math.abs(parsed.lat) <= 90 &&
      Math.abs(parsed.lng) <= 180 &&
      parsed.zoom >= 3 &&
      parsed.zoom <= 18
    ) {
      return parsed;
    }
  } catch {
    // Ignore unavailable or malformed storage.
  }
  return null;
}

function scheduleSaveView() {
  if (!map) return;
  if (viewSaveTimer) window.clearTimeout(viewSaveTimer);
  viewSaveTimer = window.setTimeout(() => {
    viewSaveTimer = null;
    if (!map) return;
    try {
      const center = map.getCenter();
      window.localStorage.setItem(
        VIEW_STORAGE_KEY,
        JSON.stringify({ lat: center.lat, lng: center.lng, zoom: map.getZoom() }),
      );
    } catch {
      // Storage is optional.
    }
  }, 250);
}

// ---------------------------------------------------------------------------
// Base map + overlays
// ---------------------------------------------------------------------------

function setTileLayer(key) {
  if (!map) return;
  const provider = PROVIDERS[key] || PROVIDERS.tencent;
  currentTileKey = key in PROVIDERS ? key : 'tencent';
  // Providers with native dark cartography switch tile URLs; the others rely
  // on the tiles-dark CSS filter to darken their light tiles.
  tileNativeDark.value = Boolean(provider.nativeDark);
  const url =
    props.settings.darkTiles && provider.darkUrl ? provider.darkUrl : provider.url;

  if (tileLayer) {
    // Only removeLayer: Leaflet unsubscribes the layer's zoom events through a
    // once('remove') handler registered in _layerAdd. Calling off() here would
    // strip that handler and leave a zombie tile layer subscribed to zoomanim
    // (crashes _updateLevels -> map.project and slows every zoom animation).
    map.removeLayer(tileLayer);
    tileLayer = null;
  }

  tileErrors = 0;
  anyTileLoaded = false;
  tileWarning.value = false;

  const layer = L.tileLayer(url, {
    subdomains: provider.subdomains,
    minZoom: 3,
    maxZoom: provider.maxZoom,
    attribution: provider.attribution,
    crossOrigin: false,
    keepBuffer: 3,
    updateWhenIdle: false,
  });

  layer.on('tileload', () => {
    if (tileLayer !== layer) return;
    anyTileLoaded = true;
    tileErrors = 0;
    tileWarning.value = false;
  });
  layer.on('tileerror', () => {
    if (tileLayer !== layer) return;
    tileErrors += 1;
    if (!anyTileLoaded && tileErrors >= 5) tileWarning.value = true;
  });

  tileLayer = layer;
  layer.addTo(map);
}

function retryTiles() {
  setTileLayer(currentTileKey || props.settings.provider);
}

function rebuildReceiverLayer() {
  if (!map || !ringLayer) return;

  ringLayer.clearLayers();
  if (receiverMarker) {
    map.removeLayer(receiverMarker);
    receiverMarker = null;
  }

  const rx = getReceiverLatLng();
  if (!rx) return;

  receiverMarker = L.marker(rx, {
    icon: L.divIcon({
      className: 'rx-host',
      html: '<div class="rx"><span class="rx__wave"></span><span class="rx__wave rx__wave--delay"></span><span class="rx__core"></span><span class="rx__label">接收站</span></div>',
      iconSize: [18, 18],
      iconAnchor: [9, 9],
    }),
    interactive: false,
    keyboard: false,
    zIndexOffset: -20,
  });
  receiverMarker.addTo(map);

  if (!props.settings.showRings) return;

  for (const nm of RING_RADII_NM) {
    L.circle(rx, {
      radius: nm * 1852,
      color: '#7dd3fc',
      weight: 1,
      opacity: nm === 100 ? 0.15 : 0.24,
      fillColor: '#38bdf8',
      fillOpacity: 0.012,
      dashArray: '2 8',
      interactive: false,
    }).addTo(ringLayer);

    const labelPos = destinationPointNm(rx.lat, rx.lng, 52, nm);
    L.marker([labelPos.lat, labelPos.lon], {
      icon: L.divIcon({
        className: 'ring-label-host',
        html: `<span class="ring-label">${nm} nm</span>`,
        iconSize: [1, 1],
        iconAnchor: [0, 0],
      }),
      interactive: false,
      keyboard: false,
      zIndexOffset: -100,
    }).addTo(ringLayer);
  }
}

// ---------------------------------------------------------------------------
// Airports layer (nearby airports + runway geometry + runway id labels)
// ---------------------------------------------------------------------------

const AIRPORT_MIN_ZOOM = 7;
const RUNWAY_MIN_ZOOM = 10;
const RUNWAY_LABEL_MIN_ZOOM = 12;

function airportLabelFor(ap) {
  // Only real IATA/ICAO codes; airports without one fall back to their name.
  const iata = /^[A-Z0-9]{3}$/.test(ap.iata || '') ? ap.iata : null;
  const icao = /^[A-Z]{4}$/.test(ap.icao || '') ? ap.icao : null;
  return props.settings.airportCode === 'icao' ? icao || iata : iata || icao;
}

function bboxContains(outer, inner) {
  return (
    outer.minLat <= inner.minLat &&
    outer.maxLat >= inner.maxLat &&
    outer.minLon <= inner.minLon &&
    outer.maxLon >= inner.maxLon
  );
}

function scheduleAirportFetch() {
  if (!map || !props.settings.showAirports) return;
  if (airportFetchTimer) window.clearTimeout(airportFetchTimer);
  airportFetchTimer = window.setTimeout(() => {
    airportFetchTimer = null;
    fetchAirports();
  }, 400);
}

async function fetchAirports() {
  if (!map || !props.settings.showAirports) return;
  const bounds = map.getBounds().pad(0.25);
  const bbox = {
    minLat: bounds.getSouth(),
    maxLat: bounds.getNorth(),
    minLon: bounds.getWest(),
    maxLon: bounds.getEast(),
  };
  if (airportFetchedBbox && bboxContains(airportFetchedBbox, bbox) && airportData.length < 300) {
    renderAirports();
    return;
  }

  try {
    const params = new URLSearchParams({
      minLat: bbox.minLat.toFixed(4),
      maxLat: bbox.maxLat.toFixed(4),
      minLon: bbox.minLon.toFixed(4),
      maxLon: bbox.maxLon.toFixed(4),
      runways: '1',
      limit: '300',
    });
    const res = await fetch(`/api/airports?${params}`);
    if (!res.ok) return;
    const json = await res.json();
    airportData = Array.isArray(json.airports) ? json.airports : [];
    airportFetchedBbox = bbox;
  } catch {
    // Offline or server restarting: keep whatever data we already have.
  }
  renderAirports();
}

function clearAirports() {
  if (airportLayer) airportLayer.clearLayers();
}

function renderAirports() {
  if (!map || !airportLayer) return;
  clearAirports();
  if (!props.settings.showAirports || !airportData.length) return;

  const zoom = map.getZoom();
  const dark = props.settings.darkTiles;
  if (zoom < AIRPORT_MIN_ZOOM) return;

  const runwayColor = dark ? 'rgba(190, 214, 240, 0.85)' : 'rgba(70, 105, 140, 0.8)';
  const labelTone = dark ? 'ap-label--dark' : 'ap-label--light';

  for (const ap of airportData) {
    const center = toDisplay(ap.lat, ap.lon);

    if (zoom >= RUNWAY_MIN_ZOOM && Array.isArray(ap.runways)) {
      for (const rwy of ap.runways) {
        const pts = (rwy.points || []).map(([lon, lat]) => toDisplay(lat, lon));
        if (pts.length !== 2) continue;
        L.polyline(pts, {
          color: runwayColor,
          weight: 2.2,
          opacity: 0.9,
          interactive: false,
        }).addTo(airportLayer);

        if (zoom >= RUNWAY_LABEL_MIN_ZOOM && rwy.ids?.length) {
          const mid = [
            (pts[0].lat + pts[1].lat) / 2,
            (pts[0].lng + pts[1].lng) / 2,
          ];
          L.marker(mid, {
            icon: L.divIcon({
              className: 'rwy-label-host',
              html: `<span class="rwy-label ${labelTone}">${rwy.ids.join('/')}</span>`,
              iconSize: [1, 1],
              iconAnchor: [0, 8],
            }),
            interactive: false,
            keyboard: false,
          }).addTo(airportLayer);
        }
      }
    }

    const name = ap.city || (ap.name || '').replace(/(International|Airport|国?际?机场)/g, '').trim();
    const code = airportLabelFor(ap);
    L.marker(center, {
      icon: L.divIcon({
        className: 'ap-host',
        html: `<span class="ap-pin ${labelTone}"><i class="ap-dot"></i>${
          code ? `<b>${code}</b>` : ''
        }${zoom >= 9 && name ? `<em>${name}</em>` : ''}</span>`,
        iconSize: [1, 1],
        iconAnchor: [0, 0],
      }),
      interactive: false,
      keyboard: false,
      zIndexOffset: -60,
    }).addTo(airportLayer);
  }
}

// ---------------------------------------------------------------------------
// Aircraft markers
// ---------------------------------------------------------------------------

function createMarker(ac, latlng) {
  const icon = L.divIcon({
    className: 'ac-host',
    html: `<div class="ac"><span class="ac__ring"></span><span class="ac__glyph"><svg viewBox="0 0 48 48" aria-hidden="true"><path d="${PLANE_PATH}" fill="currentColor"/></svg></span><span class="ac__tag"><b class="ac__cs"></b><i class="ac__alt"></i></span></div>`,
    iconSize: [36, 36],
    iconAnchor: [18, 18],
  });

  const marker = L.marker(latlng, {
    icon,
    keyboard: false,
    riseOnHover: true,
    bubblingMouseEvents: false,
    zIndexOffset: 0,
  });

  marker.on('click', (event) => {
    if (event.originalEvent) L.DomEvent.stopPropagation(event.originalEvent);
    emit('select', ac.hex);
  });

  marker.addTo(markerLayer);

  const host = marker.getElement();
  const el = host ? host.querySelector('.ac') : null;
  if (!el) return null;

  return {
    marker,
    host,
    el,
    csEl: el.querySelector('.ac__cs'),
    altEl: el.querySelector('.ac__alt'),
    emergency: false,
    z: 0,
  };
}

function removeMarker(hex) {
  const rec = markerMap.get(hex);
  if (!rec) return;
  markerLayer.removeLayer(rec.marker);
  markerMap.delete(hex);
}

function syncMarker(ac) {
  if (!hasPos(ac)) {
    removeMarker(ac.hex);
    return;
  }

  let rec = markerMap.get(ac.hex);
  const latlng = toDisplay(ac.lat, ac.lon);
  if (!rec) {
    rec = createMarker(ac, latlng);
    if (!rec) return;
    markerMap.set(ac.hex, rec);
  } else {
    rec.marker.setLatLng(latlng);
  }

  const color = altitudeColor(ac);
  const emergency = isEmergency(ac);
  const ground = ac.onGround === true;
  const heading = Number.isFinite(ac.track) ? ac.track : 0;

  rec.el.style.setProperty('--hdg', `${heading}deg`);
  rec.el.style.setProperty('--c', color);
  rec.el.style.setProperty('--glow', hexToRgba(color, 0.55));
  rec.el.classList.toggle('is-emergency', emergency);
  rec.el.classList.toggle('is-ground', ground);
  rec.emergency = emergency;

  const callsign = formatCallsign(ac.callsign, props.settings.airportCode) || ac.hex;
  const altText = compactAltitude(ac);
  if (rec.csEl && rec.csEl.textContent !== callsign) rec.csEl.textContent = callsign;
  if (rec.altEl && rec.altEl.textContent !== altText) rec.altEl.textContent = altText;
  if (rec.host) rec.host.dataset.hex = ac.hex;
}

function syncSelection() {
  for (const [hex, rec] of markerMap) {
    const selected = hex === props.selectedHex;
    rec.el.classList.toggle('is-selected', selected);
    const z = selected ? 10000 : rec.emergency ? 800 : 0;
    if (rec.z !== z) {
      rec.z = z;
      rec.marker.setZIndexOffset(z);
    }
  }
}

function syncAllTrails() {
  if (!allTrailLayer) return;

  if (!props.settings.showAllTrails) {
    if (allTrailMap.size) {
      allTrailLayer.clearLayers();
      allTrailMap.clear();
    }
    return;
  }

  for (const ac of Object.values(props.aircraft)) {
    const trail = Array.isArray(ac.trail) ? ac.trail : [];
    let entry = allTrailMap.get(ac.hex);

    if (trail.length < 2) {
      if (entry) {
        allTrailLayer.removeLayer(entry.line);
        allTrailMap.delete(ac.hex);
      }
      continue;
    }

    if (!entry) {
      entry = { line: null, color: null, src: null, converted: [], count: 0 };
      allTrailMap.set(ac.hex, entry);
    }

    // The trail array is mutated in place (points appended / trimmed), so only
    // newly added points need the WGS-84 -> display projection each tick.
    if (entry.src !== trail || trail.length < entry.count) {
      entry.src = trail;
      entry.converted = [];
      entry.count = 0;
    }
    for (let i = entry.count; i < trail.length; i += 1) {
      const p = trail[i];
      if (p && Number.isFinite(p.lat) && Number.isFinite(p.lon)) {
        entry.converted.push(toDisplay(p.lat, p.lon));
      }
    }
    entry.count = trail.length;
    const latlngs = entry.converted;

    const color = altitudeColor(ac);
    const opacity = props.settings.darkTiles ? 0.28 : 0.46;
    if (!entry.line) {
      entry.line = L.polyline(latlngs, {
        color,
        weight: props.settings.darkTiles ? 1.2 : 1.5,
        opacity,
        interactive: false,
      }).addTo(allTrailLayer);
      entry.color = color;
    } else {
      entry.line.setLatLngs(latlngs);
      entry.line.setStyle({ opacity, weight: props.settings.darkTiles ? 1.2 : 1.5 });
      if (entry.color !== color) {
        entry.color = color;
        entry.line.setStyle({ color });
      }
    }
  }

  for (const [hex, entry] of allTrailMap) {
    if (!props.aircraft[hex]) {
      if (entry.line) allTrailLayer.removeLayer(entry.line);
      allTrailMap.delete(hex);
    }
  }
}

function syncSelectedTrail() {
  if (!map || !selectedTrail || !selectedTrailHalo) return;

  const selected = props.selectedHex ? props.aircraft[props.selectedHex] : null;
  const trail =
    selected && Array.isArray(selected.trail)
      ? selected.trail.filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon))
      : [];

  const visible = props.settings.showTrail && selected && trail.length >= 2;
  if (!visible) {
    selectedTrail.setLatLngs([]);
    selectedTrailHalo.setLatLngs([]);
    if (map.hasLayer(selectedTrail)) map.removeLayer(selectedTrail);
    if (map.hasLayer(selectedTrailHalo)) map.removeLayer(selectedTrailHalo);
    return;
  }

  const dark = props.settings.darkTiles;
  const latlngs = trail.map((p) => toDisplay(p.lat, p.lon));
  const trailColor = dark
    ? isEmergency(selected)
      ? '#ffd5da'
      : '#e8f6ff'
    : isEmergency(selected)
      ? '#c81e3a'
      : '#075985';

  // Wide soft casing underneath keeps the track readable over busy tiles.
  selectedTrailHalo.setLatLngs(latlngs);
  selectedTrailHalo.setStyle({
    color: trailColor,
    opacity: dark ? 0.3 : 0.24,
  });

  selectedTrail.setLatLngs(latlngs);
  selectedTrail.setStyle({ color: trailColor });

  if (!map.hasLayer(selectedTrailHalo)) selectedTrailHalo.addTo(map);
  if (!map.hasLayer(selectedTrail)) selectedTrail.addTo(map);
}

// ---------------------------------------------------------------------------
// Sync loop (called whenever the radar state revision changes)
// ---------------------------------------------------------------------------

function syncAll() {
  if (!map) return;

  const seen = new Set();
  for (const ac of Object.values(props.aircraft)) {
    seen.add(ac.hex);
    syncMarker(ac);
  }
  for (const hex of Array.from(markerMap.keys())) {
    if (!seen.has(hex)) removeMarker(hex);
  }

  syncSelection();
  syncSelectedTrail();
  syncAllTrails();
  maybeAutoFit();
}

function maybeAutoFit() {
  if (didInitialFit) return;
  if (Object.values(props.aircraft).some(hasPos)) {
    didInitialFit = true;
    fitAll();
  }
}

// ---------------------------------------------------------------------------
// View helpers
// ---------------------------------------------------------------------------

function visiblePadding() {
  const mobile = window.innerWidth < 1024;
  return {
    left: Math.max(0, props.insetLeft) + (mobile ? 20 : 40),
    right: Math.max(0, props.insetRight) + (mobile ? 20 : 40),
    top: mobile ? 26 : 44,
    bottom: mobile ? 56 : 82,
  };
}

function fitAll() {
  if (!map) return;

  const points = [];
  const rx = getReceiverLatLng();
  if (rx) points.push(rx);
  for (const ac of Object.values(props.aircraft)) {
    if (hasPos(ac)) points.push(toDisplay(ac.lat, ac.lon));
  }
  if (!points.length) return;

  if (points.length === 1) {
    map.setView(points[0], Math.max(map.getZoom(), 8), { animate: true });
    return;
  }

  const pad = visiblePadding();
  map.fitBounds(L.latLngBounds(points), {
    paddingTopLeft: [pad.left, pad.top],
    paddingBottomRight: [pad.right, pad.bottom],
    maxZoom: 9,
    animate: true,
    duration: 0.5,
  });
}

function centerInVisibleArea(latlng, zoom) {
  const mobile = window.innerWidth < 1024;
  const offsetX = (Math.max(0, props.insetLeft) - Math.max(0, props.insetRight)) / 2;
  // On mobile the detail panel becomes a bottom sheet (~66dvh); lift the target
  // into the map strip that remains visible above it.
  const offsetY = mobile ? Math.round((mapEl.value?.clientHeight || 600) * 0.35) : 0;
  const centerPoint = map.project(latlng, zoom).subtract([offsetX, -offsetY]);
  const center = map.unproject(centerPoint, zoom);
  map.setView(center, zoom, { animate: true });
}

function focusOn(hex, { center = false } = {}) {
  if (!map) return;
  const ac = props.aircraft[hex];
  if (!hasPos(ac)) return;

  const latlng = toDisplay(ac.lat, ac.lon);
  const targetZoom = Math.max(map.getZoom(), 7);

  if (center) {
    centerInVisibleArea(latlng, targetZoom);
    return;
  }

  if (map.getZoom() < 7) map.setZoom(7, { animate: false });

  const mobile = window.innerWidth < 1024;
  const mapHeight = mapEl.value?.clientHeight || 600;
  map.panInside(latlng, {
    paddingTopLeft: [Math.max(0, props.insetLeft) + (mobile ? 34 : 60), mobile ? 64 : 54],
    paddingBottomRight: [
      Math.max(0, props.insetRight) + (mobile ? 34 : 60),
      mobile ? Math.round(mapHeight * 0.72) : 96,
    ],
    animate: true,
    duration: 0.45,
  });
}

function focusReceiver() {
  if (!map) return;
  const rx = getReceiverLatLng();
  if (!rx) return;
  centerInVisibleArea(rx, Math.max(map.getZoom(), 8));
}

function zoomIn() {
  if (map) map.zoomIn(1);
}

function zoomOut() {
  if (map) map.zoomOut(1);
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

onMounted(() => {
  const saved = readSavedView();
  const rx = getReceiverLatLng();

  let center = [35.5, 105.0];
  let zoom = 4.5;
  if (saved) {
    center = [saved.lat, saved.lng];
    zoom = saved.zoom;
    didInitialFit = true;
  } else if (rx) {
    center = [rx.lat, rx.lng];
    zoom = 8;
    didInitialFit = true;
  }

  map = L.map(mapEl.value, {
    zoomControl: false,
    attributionControl: false,
    minZoom: 3,
    maxZoom: 18,
    // Integer zoom steps keep tiles 1:1 with their raster (no fractional
    // rescaling), which noticeably reduces jank while zooming.
    zoomSnap: 1,
    wheelPxPerZoomLevel: 120,
    worldCopyJump: true,
    // Trails / range rings render on a single canvas instead of one SVG node
    // per polyline — far cheaper while panning and zooming.
    preferCanvas: true,
    center,
    zoom: Math.round(zoom),
  });

  const attribution = L.control.attribution({ position: 'bottomright', prefix: false }).addTo(map);
  if (typeof attribution.setPrefix === 'function') attribution.setPrefix(false);

  setTileLayer(props.settings.provider);

  // Selected track: a wide translucent casing under a bold solid line —
  // clearly visible on both dark and light basemaps (no dashes).
  selectedTrailHalo = L.polyline([], {
    color: '#e8f6ff',
    weight: 9,
    opacity: 0.28,
    lineCap: 'round',
    lineJoin: 'round',
    interactive: false,
  });
  selectedTrail = L.polyline([], {
    color: '#e8f6ff',
    weight: 3.4,
    opacity: 0.95,
    lineCap: 'round',
    lineJoin: 'round',
    interactive: false,
  });

  allTrailLayer = L.layerGroup().addTo(map);
  ringLayer = L.layerGroup().addTo(map);
  airportLayer = L.layerGroup().addTo(map);
  markerLayer = L.layerGroup().addTo(map);

  rebuildReceiverLayer();

  map.on('click', handleMapClick);
  map.on('zoomend', handleZoomEnd);
  map.on('moveend', scheduleSaveView);
  map.on('moveend', scheduleAirportFetch);
  lowZoom.value = map.getZoom() < 5.5;

  syncAll();
  scheduleAirportFetch();
});

onBeforeUnmount(() => {
  if (viewSaveTimer) window.clearTimeout(viewSaveTimer);
  if (airportFetchTimer) window.clearTimeout(airportFetchTimer);
  viewSaveTimer = null;
  airportFetchTimer = null;
  markerMap.clear();
  allTrailMap.clear();
  if (map) {
    map.off();
    map.remove();
    map = null;
  }
  tileLayer = null;
  markerLayer = null;
  ringLayer = null;
  allTrailLayer = null;
  airportLayer = null;
  airportData = [];
  airportFetchedBbox = null;
  selectedTrailHalo = null;
  selectedTrail = null;
  receiverMarker = null;
});

function handleMapClick(event) {
  if (props.pickMode) {
    if (event && event.latlng) {
      const { lat, lon } = toWgs84(event.latlng.lat, event.latlng.lng);
      emit('receiver-pick', {
        lat: Math.round(lat * 1e6) / 1e6,
        lon: Math.round(lon * 1e6) / 1e6,
      });
    }
    return;
  }
  emit('dismiss');
}

function handleZoomEnd() {
  if (!map) return;
  lowZoom.value = map.getZoom() < 5.5;
  renderAirports();
}

watch(
  () => props.revision,
  () => syncAll(),
);

watch(
  () => props.selectedHex,
  () => {
    syncSelection();
    syncSelectedTrail();
  },
);

watch(
  () => props.settings.provider,
  (key) => {
    if (!map) return;
    if (key === currentTileKey) return;
    setTileLayer(key);
    // GCJ-02 and WGS-84 basemaps project coordinates differently: rebuild the
    // receiver layer and re-project every marker / trail.
    rebuildReceiverLayer();
    syncAll();
    renderAirports();
  },
);

watch(
  () => props.settings.darkTiles,
  () => {
    if (!map) return;
    // Native-dark providers swap tile URLs between light/night styles; the
    // rest just toggle the tiles-dark CSS filter (and overlay styling).
    if (tileNativeDark.value) setTileLayer(currentTileKey);
    renderAirports();
  },
);

watch(
  () => [props.settings.showAirports, props.settings.airportCode],
  ([show]) => {
    if (!map) return;
    if (!show) {
      clearAirports();
      return;
    }
    // Code switch only needs a re-render; toggling on also refetches the view.
    renderAirports();
    scheduleAirportFetch();
    // Marker callsign labels follow the same IATA/ICAO switch.
    syncAll();
  },
);

watch(
  () => [props.receiver?.lat, props.receiver?.lon, props.settings.showRings],
  () => rebuildReceiverLayer(),
);

watch(
  () => [props.settings.showTrail, props.settings.showAllTrails, props.settings.darkTiles],
  () => {
    syncSelectedTrail();
    syncAllTrails();
  },
);

defineExpose({ focusOn, fitAll, focusReceiver, zoomIn, zoomOut });
</script>

<template>
  <div class="map-shell">
    <div
      ref="mapEl"
      class="map-root"
      :class="{
        'tiles-dark': settings.darkTiles && !tileNativeDark,
        'labels-off': !settings.showLabels,
        'zoom-low': lowZoom,
        picking: pickMode,
      }"
      :style="{ '--right-inset': `${insetRight}px` }"
      role="application"
      aria-label="ADS-B 实时地图"
    ></div>

    <div class="map-controls" :style="controlsStyle" role="group" aria-label="地图控制">
      <button type="button" class="map-ctl" title="放大" aria-label="放大" @click="zoomIn">
        <AppIcon name="plus" :size="18" />
      </button>
      <button type="button" class="map-ctl" title="缩小" aria-label="缩小" @click="zoomOut">
        <AppIcon name="minus" :size="18" />
      </button>
      <span class="map-ctl-sep" aria-hidden="true"></span>
      <button
        type="button"
        class="map-ctl"
        :title="settings.darkTiles ? '切换浅色底图' : '切换深色底图'"
        :aria-label="settings.darkTiles ? '切换浅色底图' : '切换深色底图'"
        @click="emit('toggle-dark')"
      >
        <AppIcon :name="settings.darkTiles ? 'sun' : 'moon'" :size="17" />
      </button>
      <button
        type="button"
        class="map-ctl"
        title="适配全部航空器"
        aria-label="适配全部航空器"
        @click="fitAll"
      >
        <AppIcon name="fit" :size="17" />
      </button>
      <button
        type="button"
        class="map-ctl"
        :disabled="!receiver"
        :title="receiver ? '定位接收机' : '尚未设置接收机位置'"
        aria-label="定位接收机"
        @click="focusReceiver"
      >
        <AppIcon name="crosshair" :size="17" />
      </button>
    </div>

    <Transition name="fade">
      <div v-if="pickMode" class="pick-banner" :style="warningStyle" role="status">
        <AppIcon name="crosshair" :size="15" />
        <span>点击地图设置观测站位置</span>
        <button type="button" @click="emit('cancel-pick')">取消</button>
      </div>
    </Transition>

    <Transition name="fade">
      <div v-if="tileWarning" class="tile-warning" :style="warningStyle" role="status">
        <AppIcon name="layers" :size="14" />
        <span>底图瓦片加载失败，仅显示坐标网格与目标</span>
        <button type="button" @click="retryTiles">重试</button>
      </div>
    </Transition>
  </div>
</template>
