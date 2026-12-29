<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import AppIcon from './AppIcon.vue';
import PlaneGlyph from './PlaneGlyph.vue';
import { airlineForCallsign, airlineMetaForCallsign, formatCallsign, resolveAirlineIata } from '../data/airlines.js';
import { airlineLogoUrl } from '../data/airlineLogos.js';
import {
  SPECIAL_SQUAWKS,
  altitudeColor,
  hexToRgba,
  isEmergency,
  isGround,
  squawkStatus,
} from '../utils/aircraft.js';
import {
  compassName,
  formatDms,
  haversineNm,
  initialBearingDeg,
} from '../utils/geo.js';
import {
  ageText,
  durationShort,
  formatFlightLevel,
  formatHeading,
  formatNumber,
  formatSigned,
  formatTimeHms,
  trendOf,
} from '../utils/format.js';

const props = defineProps({
  aircraft: { type: Object, required: true },
  receiver: { type: Object, default: null },
  settings: { type: Object, default: () => ({}) },
  now: { type: Number, default: () => Date.now() },
});

const emit = defineEmits(['close', 'focus']);

const ac = computed(() => props.aircraft);
const ground = computed(() => isGround(ac.value));
const emergency = computed(() => isEmergency(ac.value));
const accent = computed(() => altitudeColor(ac.value));
const operator = computed(() => {
  const a = ac.value;
  if (a.airlineName) return a.airlineName;
  const meta = airlineMetaForCallsign(a.callsign);
  return meta?.name || airlineForCallsign(a.callsign) || null;
});

const heroLogo = computed(() => airlineLogoUrl(resolveAirlineIata(ac.value)));

const info = computed(() => {
  const a = ac.value;
  return {
    reg: a.reg || null,
    icaoType: a.acType || null,
    typeLong: a.acTypeLong || null,
    manufacturer: a.manufacturer || null,
    owner: a.owner || null,
    photoUrl: a.photoUrl || null,
  };
});

/* Fallback entries (planespotters) lack the ICAO type code; show the model
   segment of the long name instead, e.g. "Airbus A320-214" -> "A320-214". */
const shortType = computed(() => {
  const t = (info.value.typeLong || '').split(/\s+/).filter(Boolean);
  const manIdx = t.findIndex((x) => /^(airbus|boeing|embraer|comac|atr|bombardier)/i.test(x));
  return manIdx >= 0 ? t[manIdx + 1] || null : null;
});

const hasInfo = computed(() => Boolean(info.value.reg || info.value.icaoType));

const route = computed(() => {
  const r = ac.value.route;
  return r && r.origin && r.destination ? r : null;
});

const routePending = computed(() => {
  const a = ac.value;
  return !route.value && Boolean(a.callsign && (a.airlineIcao || a.operatorIcao || a.reg));
});

const routeAirline = computed(() => {
  const name = route.value?.airline?.name || ac.value.airlineName || operator.value;
  const flightNo =
    route.value?.callsignIata ||
    formatCallsign(ac.value.callsign, props.settings?.airportCode) ||
    ac.value.callsign;
  return { name, flightNo };
});

const heroCallsign = computed(
  () => formatCallsign(ac.value.callsign, props.settings?.airportCode) || ac.value.hex,
);

const airportCode = computed(() => (props.settings?.airportCode === 'icao' ? 'icao' : 'iata'));

function codeFor(airport) {
  if (!airport) return null;
  return airportCode.value === 'icao' ? airport.icao || airport.iata : airport.iata || airport.icao;
}

const fr24Url = computed(() =>
  info.value.reg ? `https://www.flightradar24.com/data/aircraft/${encodeURIComponent(info.value.reg)}` : null,
);

/** VariFlight searches by flight number, not by registration. */
const variflightUrl = computed(() => {
  const flightNo = formatCallsign(ac.value.callsign, 'iata');
  if (!flightNo) return null;
  const d = new Date();
  const fdate = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `https://www.variflight.com/flight/fnum/${encodeURIComponent(flightNo)}.html?AE71649A58c77&fdate=${fdate}`;
});
const hasPosition = computed(() => ac.value.lat != null && ac.value.lon != null);

const accentStyle = computed(() => ({
  '--ac': accent.value,
  '--ac-soft': hexToRgba(accent.value, 0.2),
  '--ac-glow': hexToRgba(accent.value, 0.42),
  '--ac-line': hexToRgba(accent.value, 0.34),
}));

const phase = computed(() => {
  if (ground.value) return { label: '地面', tone: 'ground' };
  if (ac.value.altitude != null || hasPosition.value) return { label: '飞行中', tone: 'air' };
  return { label: '识别中', tone: 'neutral' };
});

const altitude = computed(() => {
  const a = ac.value;
  if (ground.value) return { value: 'GND', unit: '地面', sub: '地面滑行 / 停放' };
  if (a.altitude == null) return { value: '—', unit: '', sub: '等待高度报文' };
  return {
    value: formatNumber(a.altitude),
    unit: 'ft',
    sub: formatFlightLevel(a.altitude) || '气压高度',
  };
});

const trend = computed(() => {
  const key = trendOf(ac.value);
  const vr = ac.value.verticalRate;
  if (key === 'climb') {
    return { key, icon: 'arrowUpRight', label: '爬升', text: `${formatSigned(vr)} fpm`, show: true };
  }
  if (key === 'descend') {
    return { key, icon: 'arrowDownRight', label: '下降', text: `${formatSigned(vr)} fpm`, show: true };
  }
  if (key === 'level') {
    return {
      key,
      icon: 'arrowRight',
      label: '平飞',
      text: vr == null ? '0 fpm' : `${formatSigned(vr)} fpm`,
      show: true,
    };
  }
  return { key, icon: null, label: '', text: '', show: false };
});

const emergencyText = computed(() => {
  if (!emergency.value) return '';
  const special = SPECIAL_SQUAWKS[ac.value.squawk];
  return special ? `紧急代码 ${ac.value.squawk} · ${special}` : '紧急状态';
});

const relative = computed(() => {
  const a = ac.value;
  if (!hasPosition.value) {
    return { available: false, text: '尚未收到位置报文，无法计算相对位置' };
  }
  if (!props.receiver) {
    return { available: false, text: '设置接收机位置后可计算距离与方位' };
  }
  const distNm = haversineNm(props.receiver.lat, props.receiver.lon, a.lat, a.lon);
  const bearing = initialBearingDeg(props.receiver.lat, props.receiver.lon, a.lat, a.lon);
  return {
    available: true,
    distNm,
    bearing,
    text: `距离接收站 ${distNm.toFixed(1)} nm · 方位 ${formatHeading(bearing)} ${compassName(bearing)}`,
  };
});

const metrics = computed(() => {
  const a = ac.value;
  const squawk = squawkStatus(a.squawk);
  const pos = hasPosition.value;

  return [
    {
      key: 'speed',
      label: '地速',
      value: a.groundSpeed != null ? formatNumber(a.groundSpeed) : '—',
      unit: a.groundSpeed != null ? 'kt' : '',
      sub: a.groundSpeed != null ? `${formatNumber(a.groundSpeed * 1.852)} km/h` : '等待速度报文',
      tone: '',
    },
    {
      key: 'heading',
      label: '航向',
      value: a.track != null ? formatHeading(a.track) : '—',
      unit: '',
      sub: a.track != null ? `${compassName(a.track)} · 地面航迹` : '等待航向报文',
      tone: '',
    },
    {
      key: 'vr',
      label: '垂直速率',
      value: ground.value ? '0' : a.verticalRate != null ? formatSigned(a.verticalRate) : '—',
      unit: !ground.value && a.verticalRate != null ? 'fpm' : '',
      sub: ground.value ? '地面滑行' : a.verticalRate != null ? trend.value.label || '—' : '等待速度报文',
      tone: `trend-${trend.value.key}`,
    },
    {
      key: 'squawk',
      label: '应答机',
      value: a.squawk || '—',
      unit: '',
      sub: a.squawk ? squawk.label : '未收到应答机报文',
      tone: squawk.tone === 'danger' ? 'is-danger' : '',
    },
    {
      key: 'lat',
      label: '纬度',
      value: pos ? `${Math.abs(a.lat).toFixed(4)}° ${a.lat >= 0 ? 'N' : 'S'}` : '—',
      unit: '',
      sub: pos ? formatDms(a.lat, 'lat') : '等待位置报文',
      tone: 'is-mono',
    },
    {
      key: 'lon',
      label: '经度',
      value: pos ? `${Math.abs(a.lon).toFixed(4)}° ${a.lon >= 0 ? 'E' : 'W'}` : '—',
      unit: '',
      sub: pos ? formatDms(a.lon, 'lon') : '等待位置报文',
      tone: 'is-mono',
    },
  ];
});

const profile = computed(() => {
  const a = ac.value;
  const trail = Array.isArray(a.trail) ? a.trail : [];
  const points = trail
    .filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon))
    .map((p) => ({ ts: p.ts, alt: Number.isFinite(p.alt) ? p.alt : a.altitude ?? 0 }))
    .slice(-60);

  if (points.length < 2) return { ready: false, count: points.length };

  const values = points.map((p) => p.alt);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const rawSpan = max - min;
  const span = Math.max(rawSpan, 800);
  const mid = (max + min) / 2;
  const lo = mid - span * 0.82;
  const hi = mid + span * 0.82;

  const W = 300;
  const H = 78;
  const padX = 5;
  const top = 10;
  const bottom = 68;

  const coords = points.map((p, index) => ({
    x: padX + (index / (points.length - 1)) * (W - padX * 2),
    y: bottom - ((p.alt - lo) / (hi - lo)) * (bottom - top),
  }));

  const line = coords
    .map((c, index) => `${index === 0 ? 'M' : 'L'}${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ');
  const first = coords[0];
  const last = coords[coords.length - 1];
  const area = `${line} L${last.x.toFixed(1)} ${bottom} L${first.x.toFixed(1)} ${bottom} Z`;
  const durationMs = points[points.length - 1].ts - points[0].ts;

  return {
    ready: true,
    line,
    area,
    end: last,
    count: points.length,
    periodText: durationShort(durationMs),
    spanText:
      rawSpan < 32
        ? '高度保持平稳'
        : `高度范围 ${formatNumber(min)} – ${formatNumber(max)} ft`,
  };
});

const copied = ref(false);
let copyTimer = null;

watch(
  () => ac.value.hex,
  () => {
    copied.value = false;
    if (copyTimer) {
      clearTimeout(copyTimer);
      copyTimer = null;
    }
  },
);

async function copyHex() {
  const text = ac.value.hex;
  let ok = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      ok = true;
    }
  } catch {
    ok = false;
  }
  if (!ok) {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.left = '-9999px';
      document.body.appendChild(area);
      area.select();
      ok = document.execCommand('copy');
      document.body.removeChild(area);
    } catch {
      ok = false;
    }
  }
  if (ok) {
    copied.value = true;
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copied.value = false;
      copyTimer = null;
    }, 1600);
  }
}

onBeforeUnmount(() => {
  if (copyTimer) clearTimeout(copyTimer);
});
</script>

<template>
  <aside
    class="panel detail-panel"
    :class="{ 'is-emergency': emergency }"
    :style="accentStyle"
    aria-label="航空器详情"
  >
    <div class="detail-hero">
      <div class="hero-top">
        <span class="eyebrow"><i class="eyebrow-dot"></i>选定目标</span>
        <div class="hero-actions">
          <button
            type="button"
            class="icon-button hero-btn"
            :class="{ 'is-done': copied }"
            :title="copied ? '已复制 ICAO 地址' : '复制 ICAO 地址'"
            :aria-label="copied ? '已复制 ICAO 地址' : '复制 ICAO 地址'"
            @click="copyHex"
          >
            <AppIcon :name="copied ? 'check' : 'copy'" :size="15" />
          </button>
          <button
            type="button"
            class="icon-button hero-btn"
            title="关闭详情"
            aria-label="关闭详情"
            @click="emit('close')"
          >
            <AppIcon name="close" :size="16" />
          </button>
        </div>
      </div>

      <div class="hero-identity">
        <div class="hero-glyph" aria-hidden="true">
          <PlaneGlyph :heading="ac.track ?? 0" />
          <img
            v-if="heroLogo"
            class="hero-logo"
            :src="heroLogo"
            alt=""
            @error="($event.target)?.classList?.add('is-broken')"
          />
        </div>
        <div class="hero-names">
          <h2 class="hero-callsign">{{ heroCallsign }}</h2>
          <p class="hero-operator">{{ operator ? `${operator} · ` : '' }}ICAO {{ ac.hex }}</p>
        </div>
        <span class="phase-chip" :class="`phase-${phase.tone}`"><i></i>{{ phase.label }}</span>
      </div>

      <div class="hero-altitude">
        <div class="alt-main">
          <span class="alt-number">{{ altitude.value }}</span>
          <span v-if="altitude.unit" class="alt-unit">{{ altitude.unit }}</span>
        </div>
        <div class="alt-side">
          <span class="alt-sub">{{ altitude.sub }}</span>
          <span v-if="trend.show" class="trend-pill" :class="`trend-${trend.key}`">
            <AppIcon :name="trend.icon" :size="14" />
            <b>{{ trend.label }}</b>
            <span>{{ trend.text }}</span>
          </span>
        </div>
      </div>

      <div class="hero-tags">
        <span v-if="emergency" class="tag-pill is-danger">
          <AppIcon name="alert" :size="12" />{{ emergencyText }}
        </span>
        <span v-else-if="ac.alert" class="tag-pill is-warn">应答机告警</span>
        <span v-if="ac.spi" class="tag-pill is-warn">IDENT</span>
        <span v-if="!emergency && !ac.alert && !ac.spi" class="tag-pill is-neutral">
          ADS-B 实时追踪
        </span>
      </div>
    </div>

    <div class="detail-body">
      <div class="relative-strip" :class="{ 'is-available': relative.available }">
        <AppIcon name="radio" :size="15" />
        <span>{{ relative.text }}</span>
      </div>

      <section v-if="hasInfo || operator" class="airinfo-card" aria-label="航空器档案">
        <div class="airinfo-grid">
          <div class="airinfo-item">
            <span class="metric-label">机型</span>
            <div class="metric-value"><b>{{ info.icaoType || shortType || '—' }}</b></div>
            <span class="metric-sub">{{ info.typeLong || info.manufacturer || '等待档案数据' }}</span>
          </div>
          <div class="airinfo-item">
            <span class="metric-label">注册号</span>
            <div class="metric-value is-mono"><b>{{ info.reg || '—' }}</b></div>
            <span class="metric-sub">{{ info.reg ? 'ICAO 档案已匹配' : '等待档案数据' }}</span>
          </div>
          <div class="airinfo-item">
            <span class="metric-label">运营人</span>
            <div class="metric-value is-text"><b>{{ operator || info.owner || '—' }}</b></div>
            <span class="metric-sub">{{ info.owner && operator && info.owner !== operator ? info.owner : info.manufacturer || '' }}</span>
          </div>
        </div>
        <img
          v-if="info.photoUrl"
          class="airinfo-photo"
          :src="info.photoUrl"
          alt="航空器照片"
          loading="lazy"
          @error="($event) => $event.target.classList.add('is-hidden')"
        />
      </section>

      <section v-if="route" class="route-card" aria-label="航线信息">
        <div class="route-head">
          <span class="profile-title">航线</span>
          <span class="route-flight">
            <img
              v-if="heroLogo"
              class="route-logo"
              :src="heroLogo"
              alt=""
              loading="lazy"
              @error="($event.target)?.classList?.add('is-hidden')"
            />
            {{ routeAirline.name || '' }} {{ routeAirline.flightNo || '' }}
          </span>
        </div>
        <div class="route-ports">
          <div class="route-port">
            <b class="route-code">{{ codeFor(route.origin) || '—' }}</b>
            <span class="route-name">{{ route.origin.city || route.origin.name || '出发机场' }}</span>
          </div>
          <span class="route-arrow" aria-hidden="true">
            <AppIcon name="arrowRight" :size="16" />
          </span>
          <div class="route-port is-dest">
            <b class="route-code">{{ codeFor(route.destination) || '—' }}</b>
            <span class="route-name">{{ route.destination.city || route.destination.name || '到达机场' }}</span>
          </div>
        </div>
        <div v-if="fr24Url || variflightUrl" class="route-links">
          <span class="route-links-hint">外部查询：</span>
          <a v-if="fr24Url" :href="fr24Url" target="_blank" rel="noopener noreferrer" title="按注册号查询机队动态">FR24</a>
          <a v-if="variflightUrl" :href="variflightUrl" target="_blank" rel="noopener noreferrer" title="按航班号查询起降动态">飞常准</a>
        </div>
      </section>
      <div v-else-if="routePending" class="route-card route-card--pending" role="status">
        <span class="profile-title">航线</span>
        <span class="route-pending-text"><span class="pulse-dot"></span> 正在查询起降机场…</span>
      </div>

      <div class="metric-grid">
        <div v-for="m in metrics" :key="m.key" class="metric-card" :class="m.tone">
          <span class="metric-label">{{ m.label }}</span>
          <div class="metric-value">
            <b>{{ m.value }}</b><span v-if="m.unit">{{ m.unit }}</span>
          </div>
          <span class="metric-sub">{{ m.sub }}</span>
        </div>
      </div>

      <section class="profile-card" aria-label="高度剖面">
        <div class="profile-head">
          <span class="profile-title">高度剖面</span>
          <span class="profile-meta">{{ profile.ready ? profile.periodText : '最近航迹' }}</span>
        </div>
        <template v-if="profile.ready">
          <svg class="profile-chart" viewBox="0 0 300 78" aria-hidden="true">
            <defs>
              <linearGradient id="alt-profile-gradient" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" :stop-color="accent" stop-opacity="0.34" />
                <stop offset="100%" :stop-color="accent" stop-opacity="0" />
              </linearGradient>
            </defs>
            <line x1="0" y1="10" x2="300" y2="10" class="profile-grid" />
            <line x1="0" y1="39" x2="300" y2="39" class="profile-grid" />
            <line x1="0" y1="68" x2="300" y2="68" class="profile-grid" />
            <path :d="profile.area" fill="url(#alt-profile-gradient)" />
            <path
              :d="profile.line"
              fill="none"
              :stroke="accent"
              stroke-width="1.8"
              stroke-linejoin="round"
              stroke-linecap="round"
              vector-effect="non-scaling-stroke"
            />
            <circle
              :cx="profile.end.x"
              :cy="profile.end.y"
              r="3"
              :fill="accent"
              stroke="#07101c"
              stroke-width="1.5"
              vector-effect="non-scaling-stroke"
            />
          </svg>
          <div class="profile-foot">
            <span>{{ profile.spanText }}</span>
            <span>{{ profile.count }} 个位置点</span>
          </div>
        </template>
        <div v-else class="profile-empty">
          <AppIcon name="signal" :size="18" />
          <span>正在积累航迹点，稍后显示高度变化…</span>
        </div>
      </section>
    </div>

    <div class="detail-footer">
      <div class="detail-foot-row">
        <span>首次发现 <b>{{ formatTimeHms(ac.firstSeen) }}</b></span>
        <span>最后更新 <b>{{ ageText(ac.lastSeen, now) }}</b></span>
        <span>报文 <b>{{ formatNumber(ac.messageCount) }}</b></span>
      </div>
      <button type="button" class="btn btn-primary detail-focus-btn" @click="emit('focus')">
        <AppIcon name="crosshair" :size="16" />
        在地图上居中显示
      </button>
    </div>
  </aside>
</template>
