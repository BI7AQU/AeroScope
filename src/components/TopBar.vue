<script setup>
import { computed } from 'vue';
import AppIcon from './AppIcon.vue';
import PlaneGlyph from './PlaneGlyph.vue';
import { clockParts, formatRate } from '../utils/format.js';

const props = defineProps({
  stats: { type: Object, required: true },
  feed: { type: Object, required: true },
  server: { type: Object, required: true },
  wsState: { type: String, default: 'connecting' },
  now: { type: Number, default: () => Date.now() },
  listOpen: { type: Boolean, default: false },
});

defineEmits(['toggle-list', 'open-settings']);

const clock = computed(() => clockParts(props.now));

const status = computed(() => {
  const target = `${props.feed?.host || '127.0.0.1'}:${props.feed?.port || 30003}`;

  if (props.wsState !== 'open') {
    const reconnecting = props.wsState === 'reconnecting';
    return {
      tone: reconnecting ? 'warn' : 'warn',
      label: reconnecting ? 'WebSocket 重连中' : '正在连接本地服务',
      short: reconnecting ? '服务重连' : '连接中',
      target: 'AeroScope Server',
    };
  }

  const state = props.feed?.state;
  if (state === 'connected') {
    return {
      tone: 'ok',
      label: 'rtl1090 已连接',
      short: '已连接',
      target,
    };
  }
  if (state === 'connecting') {
    const retrying = (props.feed?.attempts || 0) > 0;
    return {
      tone: 'warn',
      label: retrying ? 'rtl1090 重连中' : '正在连接 rtl1090',
      short: retrying ? '重连中' : '连接中',
      target,
    };
  }
  return {
    tone: 'bad',
    label: 'rtl1090 未连接',
    short: '未连接',
    target,
  };
});

const statCells = computed(() => [
  {
    key: 'total',
    label: '航空器',
    value: props.stats.total ?? 0,
    alert: (props.stats.emergency || 0) > 0,
    title: (props.stats.emergency || 0) > 0 ? `其中 ${props.stats.emergency} 架处于紧急状态` : '当前追踪的航空器数量',
  },
  { key: 'air', label: '空中', value: props.stats.airborne ?? 0, title: '当前在空中的航空器' },
  { key: 'ground', label: '地面', value: props.stats.onGround ?? 0, title: '当前在地面的航空器' },
  { key: 'rate', label: '报文/秒', value: formatRate(props.stats.messagesPerSecond || 0), title: '最近 5 秒解析的 BaseStation 报文平均速率' },
]);
</script>

<template>
  <header class="topbar">
    <div class="brand" aria-label="AeroScope ADS-B 实时空域">
      <div class="brand-mark" aria-hidden="true">
        <span class="brand-ring"></span>
        <PlaneGlyph :heading="42" />
      </div>
      <div class="brand-copy">
        <div class="brand-name">AeroScope</div>
        <div class="brand-sub">ADS-B 实时空域态势</div>
      </div>
    </div>

    <div
      class="feed-pill"
      :class="`tone-${status.tone}`"
      :title="status.target"
      role="status"
      aria-live="polite"
    >
      <span class="feed-dot" aria-hidden="true"></span>
      <span class="feed-short">{{ status.short }}</span>
      <span class="feed-copy">
        <b>{{ status.label }}</b>
        <small>{{ status.target }}</small>
      </span>
    </div>

    <div class="topstats" aria-label="实时统计">
      <div v-for="cell in statCells" :key="cell.key" class="topstat" :title="cell.title">
        <span class="topstat-label">
          {{ cell.label }}
          <i v-if="cell.alert" class="topstat-alert" aria-hidden="true"></i>
        </span>
        <b>{{ cell.value }}</b>
      </div>
    </div>

    <div class="top-actions">
      <button
        type="button"
        class="top-list-btn"
        :class="{ 'is-active': listOpen }"
        :aria-expanded="listOpen"
        aria-label="显示或隐藏目标列表"
        @click="$emit('toggle-list')"
      >
        <AppIcon name="list" :size="17" />
        <span>目标</span>
        <b>{{ stats.total ?? 0 }}</b>
      </button>

      <div class="clock" aria-label="当前时间">
        <b>{{ clock.time }}</b>
        <span>{{ clock.date }} · {{ clock.tz }}</span>
      </div>

      <button
        type="button"
        class="icon-button top-settings"
        title="显示与地图设置"
        aria-label="显示与地图设置"
        @click="$emit('open-settings')"
      >
        <AppIcon name="settings" :size="20" />
      </button>
    </div>
  </header>
</template>
