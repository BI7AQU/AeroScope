<script setup>
import { computed, nextTick, ref, watch } from 'vue';
import AppIcon from './AppIcon.vue';
import PlaneGlyph from './PlaneGlyph.vue';
import { airlineForCallsign, airlineMetaForCallsign, formatCallsign } from '../data/airlines.js';
import {
  altitudeColor,
  hexToRgba,
  isAlerting,
  isEmergency,
  isGround,
} from '../utils/aircraft.js';
import { initialBearingDeg, haversineNm } from '../utils/geo.js';
import {
  ageText,
  formatAltitude,
  formatNumber,
  trendOf,
} from '../utils/format.js';

const props = defineProps({
  aircraft: { type: Object, required: true },
  stats: { type: Object, required: true },
  feed: { type: Object, required: true },
  server: { type: Object, required: true },
  wsState: { type: String, default: 'connecting' },
  receiver: { type: Object, default: null },
  selectedHex: { type: String, default: null },
  codeMode: { type: String, default: 'iata' },
  now: { type: Number, default: () => Date.now() },
  isMobile: { type: Boolean, default: false },
});

const emit = defineEmits(['pick', 'close']);

const query = ref('');
const filter = ref('all');
const sortBy = ref('smart');
const listBody = ref(null);

const SORT_OPTIONS = [
  { value: 'smart', label: '智能排序' },
  { value: 'distance', label: '距离最近' },
  { value: 'altitude', label: '高度最高' },
  { value: 'callsign', label: '呼号 A–Z' },
  { value: 'recent', label: '最近更新' },
];

const items = computed(() =>
  Object.values(props.aircraft).map((ac) => {
    const ground = isGround(ac);
    let distNm = null;
    let bearing = null;
    if (props.receiver && ac.lat != null && ac.lon != null) {
      distNm = haversineNm(props.receiver.lat, props.receiver.lon, ac.lat, ac.lon);
      bearing = initialBearingDeg(props.receiver.lat, props.receiver.lon, ac.lat, ac.lon);
    }
    const emergency = isEmergency(ac);
    const alerting = isAlerting(ac);
    return {
      ac,
      ground,
      emergency,
      alerting,
      color: altitudeColor(ac),
      distNm,
      bearing,
      operator: airlineForCallsign(ac.callsign),
    };
  }),
);

const tabs = computed(() => [
  { key: 'all', label: '全部', count: items.value.length },
  { key: 'air', label: '空中', count: items.value.filter((item) => !item.ground).length },
  { key: 'ground', label: '地面', count: items.value.filter((item) => item.ground).length },
  { key: 'alert', label: '告警', count: items.value.filter((item) => item.alerting).length },
]);

/** Airline logo via the server's disk-cached proxy (works offline once seen). */
function logoUrl(ac) {
  const iata = ac.airlineIata || airlineMetaForCallsign(ac.callsign)?.iata || null;
  return iata ? `/api/logo/${encodeURIComponent(iata)}.png` : null;
}

function onLogoError(event) {
  event.target?.classList?.add('is-broken');
}

function altValue(item) {
  if (item.ground) return -1;  return item.ac.altitude == null ? -2 : item.ac.altitude;
}

function byText(a, b) {
  return a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true });
}

function compareItems(a, b) {
  switch (sortBy.value) {
    case 'distance':
      if (a.distNm != null && b.distNm != null && a.distNm !== b.distNm) return a.distNm - b.distNm;
      if (a.distNm != null && b.distNm == null) return -1;
      if (a.distNm == null && b.distNm != null) return 1;
      if (altValue(a) !== altValue(b)) return altValue(b) - altValue(a);
      return byText(a.ac.hex, b.ac.hex);
    case 'altitude':
      if (altValue(a) !== altValue(b)) return altValue(b) - altValue(a);
      return byText(a.ac.hex, b.ac.hex);
    case 'callsign':
      return byText(a.ac.callsign || a.ac.hex, b.ac.callsign || b.ac.hex);
    case 'recent':
      if (a.ac.lastSeen !== b.ac.lastSeen) return (b.ac.lastSeen || 0) - (a.ac.lastSeen || 0);
      return byText(a.ac.hex, b.ac.hex);
    case 'smart':
    default: {
      const urgentA = a.emergency ? 0 : a.alerting ? 1 : 2;
      const urgentB = b.emergency ? 0 : b.alerting ? 1 : 2;
      if (urgentA !== urgentB) return urgentA - urgentB;
      if (a.distNm != null && b.distNm != null && a.distNm !== b.distNm) return a.distNm - b.distNm;
      if (a.distNm != null && b.distNm == null) return -1;
      if (a.distNm == null && b.distNm != null) return 1;
      if (altValue(a) !== altValue(b)) return altValue(b) - altValue(a);
      return byText(a.ac.hex, b.ac.hex);
    }
  }
}

const filtered = computed(() => {
  const q = query.value.trim().toUpperCase();
  let list = items.value;

  if (filter.value === 'air') list = list.filter((item) => !item.ground);
  else if (filter.value === 'ground') list = list.filter((item) => item.ground);
  else if (filter.value === 'alert') list = list.filter((item) => item.alerting);

  if (q) {
    list = list.filter((item) => {
      const { ac } = item;
      return (
        (ac.callsign || '').toUpperCase().includes(q) ||
        ac.hex.includes(q) ||
        (ac.squawk || '').includes(q) ||
        (item.operator || '').toUpperCase().includes(q)
      );
    });
  }

  return list.slice().sort(compareItems);
});

const hasAny = computed(() => items.value.length > 0);
const feedTarget = computed(() => `${props.feed?.host || '127.0.0.1'}:${props.feed?.port || 30003}`);
const retrying = computed(() => props.wsState === 'reconnecting' || (props.feed?.attempts || 0) > 0);

const warningText = computed(() => {
  if (!hasAny.value) return '';
  if (props.wsState !== 'open') return '与本地服务的实时连接已断开，正在自动重连…';
  if (props.feed?.state !== 'connected') return 'rtl1090 连接中断，正在自动重连；当前显示最近收到的数据';
  return '';
});

const recentText = computed(() => {
  if (!props.feed?.lastMessageAt) return '';
  if (props.feed?.state !== 'connected') return '数据可能已过期';
  return `最近报文 ${ageText(props.feed.lastMessageAt, props.now)}`;
});

function rowStyle(item) {
  return {
    '--c': item.color,
    '--c-soft': hexToRgba(item.color, 0.13),
    '--c-line': hexToRgba(item.color, 0.3),
  };
}

function displayCallsign(ac) {
  return formatCallsign(ac.callsign, props.codeMode) || ac.hex;
}

function subtitle(item) {
  const { ac } = item;
  if (!ac.callsign) return `识别中 · ${ac.hex}`;
  return item.operator ? `${item.operator} · ${ac.hex}` : `ICAO ${ac.hex}`;
}

function metricLine(item) {
  const parts = [];
  if (item.ac.groundSpeed != null) parts.push(`${formatNumber(item.ac.groundSpeed)} kt`);
  if (item.distNm != null) parts.push(`${item.distNm.toFixed(1)} nm`);
  return parts.length ? parts.join(' · ') : '—';
}

function trendIcon(item) {
  const trend = trendOf(item.ac);
  if (trend === 'climb') return 'arrowUpRight';
  if (trend === 'descend') return 'arrowDownRight';
  if (trend === 'level') return 'arrowRight';
  return null;
}

function clearFilters() {
  query.value = '';
  filter.value = 'all';
}

function pick(hex) {
  emit('pick', hex);
}

watch(
  () => props.selectedHex,
  async (hex) => {
    if (!hex || !listBody.value) return;
    await nextTick();
    const row = listBody.value.querySelector(`[data-hex="${hex}"]`);
    if (row && typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  },
);
</script>

<template>
  <aside class="panel left-panel" :class="{ 'is-mobile': isMobile }" aria-label="空域目标列表">
    <div class="panel-head left-head">
      <div class="panel-title">
        <span class="eyebrow">Live Traffic</span>
        <h2>空域目标 <span class="count-badge">{{ items.length }}</span></h2>
      </div>
      <button
        type="button"
        class="icon-button panel-close"
        aria-label="收起目标列表"
        title="收起列表"
        @click="emit('close')"
      >
        <AppIcon name="chevronDownSmall" :size="18" />
      </button>
    </div>

    <div class="search-field">
      <AppIcon name="search" :size="16" />
      <input
        v-model="query"
        type="search"
        inputmode="search"
        autocomplete="off"
        spellcheck="false"
        placeholder="搜索呼号、ICAO 地址、应答机…"
        aria-label="搜索航空器"
      />
      <button
        v-if="query"
        type="button"
        class="search-clear"
        aria-label="清除搜索"
        @click="query = ''"
      >
        <AppIcon name="close" :size="13" />
      </button>
    </div>

    <div class="filter-tabs" role="tablist" aria-label="筛选航空器">
      <button
        v-for="tab in tabs"
        :key="tab.key"
        type="button"
        role="tab"
        class="filter-tab"
        :class="{
          'is-active': filter === tab.key,
          'is-alert': tab.key === 'alert' && tab.count > 0,
        }"
        :aria-selected="filter === tab.key"
        @click="filter = tab.key"
      >
        {{ tab.label }}<span>{{ tab.count }}</span>
      </button>
    </div>

    <div class="list-toolbar">
      <span class="list-caption">
        {{ filtered.length }} 个目标<template v-if="recentText"> · {{ recentText }}</template>
      </span>
      <label class="sort-control">
        <span class="visually-hidden">排序方式</span>
        <select v-model="sortBy" aria-label="排序方式">
          <option v-for="option in SORT_OPTIONS" :key="option.value" :value="option.value">
            {{ option.label }}
          </option>
        </select>
        <AppIcon name="chevronDownSmall" :size="14" />
      </label>
    </div>

    <div ref="listBody" class="list-body">
      <div v-if="warningText" class="list-warning" role="status">
        <AppIcon name="alert" :size="14" />
        <span>{{ warningText }}</span>
      </div>

      <div v-if="!hasAny" class="empty-state">
        <div class="empty-radar" :class="{ 'is-paused': wsState !== 'open' }" aria-hidden="true">
          <span class="empty-radar-sweep"></span>
          <span class="empty-radar-ring"></span>
          <span class="empty-radar-plane"><PlaneGlyph :heading="38" /></span>
        </div>

        <template v-if="wsState !== 'open'">
          <h3>正在重连本地服务</h3>
          <p>AeroScope 后端暂时不可用，页面会持续自动重连，无需手动刷新。</p>
        </template>
        <template v-else-if="feed.state !== 'connected'">
          <h3>等待 rtl1090 数据</h3>
          <p>
            无法连接 <code>{{ feedTarget }}</code>，系统会自动重试。请确认 rtl1090 已启动，并在
            30003 端口输出 BaseStation 报文。
          </p>
          <div class="empty-meta">
            <span class="pulse-dot"></span>
            {{
              retrying
                ? `正在重连 · 第 ${Math.max(feed.attempts || 1, 1)} 次尝试`
                : '正在建立连接…'
            }}
          </div>
          <p class="empty-hint">
            可先运行 <code>npm run probe</code> 验证 30003 端口数据流能否正常解析。
          </p>
        </template>
        <template v-else>
          <h3>已连接，监听中</h3>
          <p>
            数据源 <code>{{ feedTarget }}</code> 已连接，尚未收到航空器报文。等待信号进入覆盖范围…
          </p>
          <div class="empty-meta">
            <span class="pulse-dot"></span>
            监听 BaseStation 数据流
          </div>
        </template>
      </div>

      <template v-else>
        <TransitionGroup v-if="filtered.length" name="list" tag="div" class="ac-list">
          <button
            v-for="item in filtered"
            :key="item.ac.hex"
            type="button"
            class="ac-row"
            :class="{
              'is-selected': item.ac.hex === selectedHex,
              'is-emergency': item.emergency,
              'is-alert': item.ac.alert && !item.emergency,
              'is-ground': item.ground,
            }"
            :style="rowStyle(item)"
            :data-hex="item.ac.hex"
            :aria-pressed="item.ac.hex === selectedHex"
            @click="pick(item.ac.hex)"
          >
            <span class="row-glyph">
              <PlaneGlyph :heading="item.ac.track ?? 0" />
              <img
                v-if="logoUrl(item.ac)"
                class="row-logo"
                :src="logoUrl(item.ac)"
                alt=""
                loading="lazy"
                @error="onLogoError"
              />
            </span>

            <span class="row-main">
              <span class="row-title">
                <span class="row-cs">{{ displayCallsign(item.ac) }}</span>
                <span v-if="item.emergency" class="mini-tag is-danger">紧急</span>
                <span v-else-if="item.ac.alert" class="mini-tag is-warn">告警</span>
              </span>
              <span class="row-sub">{{ subtitle(item) }}</span>
            </span>

            <span class="row-side">
              <span class="row-alt">
                <b>{{ formatAltitude(item.ac) }}</b>
                <AppIcon
                  v-if="trendIcon(item)"
                  :name="trendIcon(item)"
                  :size="14"
                  class="trend-icon"
                  :class="`trend-${trendOf(item.ac)}`"
                />
              </span>
              <span class="row-metrics">{{ metricLine(item) }}</span>
            </span>
          </button>
        </TransitionGroup>

        <div v-else class="empty-state is-compact">
          <div class="empty-icon"><AppIcon name="search" :size="22" /></div>
          <h3>没有匹配的航空器</h3>
          <p>试试其他呼号、ICAO 地址，或清除当前筛选条件。</p>
          <button type="button" class="btn btn-ghost btn-small" @click="clearFilters">
            清除筛选
          </button>
        </div>
      </template>
    </div>
  </aside>
</template>
