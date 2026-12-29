<script setup>
import { onMounted, reactive, ref } from 'vue';
import AppIcon from './AppIcon.vue';

const props = defineProps({
  settings: { type: Object, required: true },
  server: { type: Object, required: true },
  feed: { type: Object, required: true },
});

const emit = defineEmits(['close', 'save', 'pick-receiver']);

const cacheState = ref('idle');

/** Full reset: server disk caches + tracked targets + persisted config,
    then wipe local UI preferences and reload for a clean state. */
async function clearCache() {
  cacheState.value = 'working';
  try {
    const res = await fetch('/api/cache/clear', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) {
      window.localStorage.removeItem('aeroscope.settings.v1');
      window.location.reload();
      return;
    }
    cacheState.value = 'error';
  } catch {
    cacheState.value = 'error';
  }
}

function initialCoord(override, fallback) {
  const value = override != null ? override : fallback;
  return value == null || !Number.isFinite(value) ? '' : String(value);
}

const PROVIDER_KEYS = ['tencent', 'amap', 'osm', 'esri'];

const draft = reactive({
  provider: PROVIDER_KEYS.includes(props.settings.provider) ? props.settings.provider : 'tencent',
  showLabels: Boolean(props.settings.showLabels),
  showRings: Boolean(props.settings.showRings),
  showTrail: Boolean(props.settings.showTrail),
  showAllTrails: Boolean(props.settings.showAllTrails),
  showAirports: Boolean(props.settings.showAirports),
  airportCode: props.settings.airportCode === 'icao' ? 'icao' : 'iata',
  ttlSec: String(Math.round((props.server?.ttlMs || 300000) / 1000)),
  infoSource: ['auto', 'adsbdb', 'planespotters', 'custom'].includes(props.server?.infoSource)
    ? props.server.infoSource
    : 'auto',
  infoApiUrl: String(props.server?.infoApiUrl || ''),
  receiverLat: initialCoord(props.settings.receiverLat, props.server.receiver?.lat),
  receiverLon: initialCoord(props.settings.receiverLon, props.server.receiver?.lon),
});

const error = ref('');
const dialogEl = ref(null);

const serverReceiver = () => {
  const rx = props.server?.receiver;
  return rx && Number.isFinite(rx.lat) && Number.isFinite(rx.lon) ? rx : null;
};

function useServerReceiver() {
  const rx = serverReceiver();
  if (!rx) return;
  draft.receiverLat = String(rx.lat);
  draft.receiverLon = String(rx.lon);
  error.value = '';
}

function resetDefaults() {
  draft.provider = 'amap';
  draft.showLabels = true;
  draft.showRings = true;
  draft.showTrail = true;
  draft.showAllTrails = false;
  draft.showAirports = true;
  draft.airportCode = 'iata';
  draft.ttlSec = String(Math.round((props.server?.ttlMs || 300000) / 1000));
  draft.infoSource = 'auto';
  draft.infoApiUrl = '';
  const rx = serverReceiver();
  draft.receiverLat = rx ? String(rx.lat) : '';
  draft.receiverLon = rx ? String(rx.lon) : '';
  error.value = '';
}

function save() {
  error.value = '';
  const latText = String(draft.receiverLat ?? '').trim();
  const lonText = String(draft.receiverLon ?? '').trim();

  let receiverLat = null;
  let receiverLon = null;

  if (latText || lonText) {
    if (!latText || !lonText) {
      error.value = '请同时填写纬度与经度，或将两项都留空以使用服务端配置。';
      return;
    }
    const lat = Number(latText);
    const lon = Number(lonText);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      error.value = '纬度需为 −90 到 90 之间的数字，例如 32.0603。';
      return;
    }
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
      error.value = '经度需为 −180 到 180 之间的数字，例如 118.7969。';
      return;
    }
    receiverLat = Math.round(lat * 1e6) / 1e6;
    receiverLon = Math.round(lon * 1e6) / 1e6;
  }

  const ttlText = String(draft.ttlSec ?? '').trim();
  let ttlMs = null;
  if (ttlText) {
    const sec = Number(ttlText);
    if (!Number.isFinite(sec) || sec < 30 || sec > 7200) {
      error.value = '目标超时需为 30–7200 之间的秒数。';
      return;
    }
    ttlMs = Math.round(sec * 1000);
  }

  let infoApiUrl = String(draft.infoApiUrl ?? '').trim();
  if (draft.infoSource === 'custom' && !/^https?:\/\/.+/i.test(infoApiUrl)) {
    error.value = '自定义 API 需填写 http(s) 开头的接口地址，例如 https://api.adsbdb.com/v0。';
    return;
  }
  if (draft.infoSource !== 'custom') infoApiUrl = '';

  emit('save', {
    provider: PROVIDER_KEYS.includes(draft.provider) ? draft.provider : 'tencent',
    showLabels: Boolean(draft.showLabels),
    showRings: Boolean(draft.showRings),
    showTrail: Boolean(draft.showTrail),
    showAllTrails: Boolean(draft.showAllTrails),
    showAirports: Boolean(draft.showAirports),
    airportCode: draft.airportCode === 'icao' ? 'icao' : 'iata',
    ttlMs,
    infoSource: draft.infoSource,
    infoApiUrl,
    receiverLat,
    receiverLon,
  });
}

onMounted(() => {
  dialogEl.value?.focus();
});
</script>

<template>
  <Teleport to="body">
    <div class="modal-backdrop" @click.self="emit('close')">
      <div
        ref="dialogEl"
        class="modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabindex="-1"
      >
        <header class="modal-head">
          <div>
            <span class="eyebrow">Preferences</span>
            <h2 id="settings-title">显示与地图设置</h2>
          </div>
          <button
            type="button"
            class="icon-button modal-close"
            aria-label="关闭设置"
            title="关闭"
            @click="emit('close')"
          >
            <AppIcon name="close" :size="18" />
          </button>
        </header>

        <div class="modal-body">
          <section class="settings-section">
            <h3>底图来源</h3>
            <div class="provider-grid" role="radiogroup" aria-label="底图来源">
              <button
                type="button"
                role="radio"
                class="provider-card"
                :class="{ 'is-selected': draft.provider === 'tencent' }"
                :aria-checked="draft.provider === 'tencent'"
                @click="draft.provider = 'tencent'"
              >
                <span class="provider-swatch swatch-tencent" aria-hidden="true"></span>
                <span class="provider-copy">
                  <b>腾讯地图</b>
                </span>
                <span class="provider-radio" aria-hidden="true">
                  <AppIcon v-if="draft.provider === 'tencent'" name="check" :size="12" />
                </span>
              </button>

              <button
                type="button"
                role="radio"
                class="provider-card"
                :class="{ 'is-selected': draft.provider === 'amap' }"
                :aria-checked="draft.provider === 'amap'"
                @click="draft.provider = 'amap'"
              >
                <span class="provider-swatch swatch-amap" aria-hidden="true"></span>
                <span class="provider-copy">
                  <b>高德地图</b>
                </span>
                <span class="provider-radio" aria-hidden="true">
                  <AppIcon v-if="draft.provider === 'amap'" name="check" :size="12" />
                </span>
              </button>

              <button
                type="button"
                role="radio"
                class="provider-card"
                :class="{ 'is-selected': draft.provider === 'osm' }"
                :aria-checked="draft.provider === 'osm'"
                @click="draft.provider = 'osm'"
              >
                <span class="provider-swatch swatch-osm" aria-hidden="true"></span>
                <span class="provider-copy">
                  <b>OSM 标准地图</b>
                </span>
                <span class="provider-radio" aria-hidden="true">
                  <AppIcon v-if="draft.provider === 'osm'" name="check" :size="12" />
                </span>
              </button>

              <button
                type="button"
                role="radio"
                class="provider-card"
                :class="{ 'is-selected': draft.provider === 'esri' }"
                :aria-checked="draft.provider === 'esri'"
                @click="draft.provider = 'esri'"
              >
                <span class="provider-swatch swatch-esri" aria-hidden="true"></span>
                <span class="provider-copy">
                  <b>ESRI 卫星影像</b>
                </span>
                <span class="provider-radio" aria-hidden="true">
                  <AppIcon v-if="draft.provider === 'esri'" name="check" :size="12" />
                </span>
              </button>
            </div>

          </section>

          <section class="settings-section">
            <h3>图层显示</h3>

            <div class="switch-row">
              <div class="switch-copy">
                <b>呼号与高度标签</b>
              </div>
              <button
                type="button"
                class="switch"
                :class="{ 'is-on': draft.showLabels }"
                role="switch"
                :aria-checked="draft.showLabels"
                aria-label="显示呼号与高度标签"
                @click="draft.showLabels = !draft.showLabels"
              >
                <span></span>
              </button>
            </div>

            <div class="switch-row">
              <div class="switch-copy">
                <b>测距环</b>
              </div>
              <button
                type="button"
                class="switch"
                :class="{ 'is-on': draft.showRings }"
                role="switch"
                :aria-checked="draft.showRings"
                aria-label="显示测距环"
                @click="draft.showRings = !draft.showRings"
              >
                <span></span>
              </button>
            </div>

            <div class="switch-row">
              <div class="switch-copy">
                <b>选中目标航迹</b>
              </div>
              <button
                type="button"
                class="switch"
                :class="{ 'is-on': draft.showTrail }"
                role="switch"
                :aria-checked="draft.showTrail"
                aria-label="显示选中目标航迹"
                @click="draft.showTrail = !draft.showTrail"
              >
                <span></span>
              </button>
            </div>

            <div class="switch-row">
              <div class="switch-copy">
                <b>全部航迹</b>
              </div>
              <button
                type="button"
                class="switch"
                :class="{ 'is-on': draft.showAllTrails }"
                role="switch"
                :aria-checked="draft.showAllTrails"
                aria-label="显示全部航迹"
                @click="draft.showAllTrails = !draft.showAllTrails"
              >
                <span></span>
              </button>
            </div>

            <div class="switch-row">
              <div class="switch-copy">
                <b>机场与跑道</b>
              </div>
              <button
                type="button"
                class="switch"
                :class="{ 'is-on': draft.showAirports }"
                role="switch"
                :aria-checked="draft.showAirports"
                aria-label="显示机场与跑道"
                @click="draft.showAirports = !draft.showAirports"
              >
                <span></span>
              </button>
            </div>

            <div class="switch-row">
              <div class="switch-copy"><b>代码格式</b></div>
              <div class="seg-control" role="radiogroup" aria-label="代码格式">
                <button
                  type="button"
                  role="radio"
                  :aria-checked="draft.airportCode === 'iata'"
                  :class="{ 'is-active': draft.airportCode === 'iata' }"
                  @click="draft.airportCode = 'iata'"
                >
                  IATA
                </button>
                <button
                  type="button"
                  role="radio"
                  :aria-checked="draft.airportCode === 'icao'"
                  :class="{ 'is-active': draft.airportCode === 'icao' }"
                  @click="draft.airportCode = 'icao'"
                >
                  ICAO
                </button>
              </div>
            </div>

            <div class="switch-row">
              <div class="switch-copy"><b>目标超时（秒）</b></div>
              <input
                v-model="draft.ttlSec"
                class="ttl-input"
                type="text"
                inputmode="numeric"
                autocomplete="off"
                aria-label="目标超时秒数"
              />
            </div>
          </section>

          <section class="settings-section">
            <h3>档案数据源</h3>
            <div class="seg-control seg-control--wrap" role="radiogroup" aria-label="档案数据来源">
              <button
                type="button"
                role="radio"
                :aria-checked="draft.infoSource === 'auto'"
                :class="{ 'is-active': draft.infoSource === 'auto' }"
                @click="draft.infoSource = 'auto'"
              >
                自动
              </button>
              <button
                type="button"
                role="radio"
                :aria-checked="draft.infoSource === 'adsbdb'"
                :class="{ 'is-active': draft.infoSource === 'adsbdb' }"
                @click="draft.infoSource = 'adsbdb'"
              >
                adsbdb
              </button>
              <button
                type="button"
                role="radio"
                :aria-checked="draft.infoSource === 'planespotters'"
                :class="{ 'is-active': draft.infoSource === 'planespotters' }"
                @click="draft.infoSource = 'planespotters'"
              >
                planespotters
              </button>
              <button
                type="button"
                role="radio"
                :aria-checked="draft.infoSource === 'custom'"
                :class="{ 'is-active': draft.infoSource === 'custom' }"
                @click="draft.infoSource = 'custom'"
              >
                自定义 API
              </button>
            </div>

            <label v-if="draft.infoSource === 'custom'" class="input-field info-api-field">
              <span>接口地址（adsbdb 兼容格式）</span>
              <input
                v-model="draft.infoApiUrl"
                type="text"
                autocomplete="off"
                spellcheck="false"
                placeholder="https://api.adsbdb.com/v0"
                aria-label="自定义档案 API 地址"
              />
            </label>
            <p v-else class="section-hint is-subtle">
              {{ draft.infoSource === 'auto'
                ? '优先 adsbdb，故障时自动降级到 planespotters。'
                : draft.infoSource === 'adsbdb'
                  ? '仅使用 adsbdb，故障时不再降级。'
                  : '仅使用 planespotters（注册号/机型/照片，无航线）。' }}
            </p>
          </section>

          <section class="settings-section">
            <div class="section-title-row">
              <h3>接收机位置</h3>
              <button
                v-if="serverReceiver()"
                type="button"
                class="link-button"
                @click="useServerReceiver"
              >
                使用服务端位置
              </button>
            </div>

            <div class="coord-grid">
              <label class="input-field">
                <span>纬度 Latitude</span>
                <input
                  v-model="draft.receiverLat"
                  type="text"
                  inputmode="decimal"
                  autocomplete="off"
                  aria-label="接收机纬度"
                />
              </label>
              <label class="input-field">
                <span>经度 Longitude</span>
                <input
                  v-model="draft.receiverLon"
                  type="text"
                  inputmode="decimal"
                  autocomplete="off"
                  aria-label="接收机经度"
                />
              </label>
            </div>

            <button type="button" class="btn btn-ghost btn-small pick-receiver-btn" @click="emit('pick-receiver')">
              <AppIcon name="crosshair" :size="14" />
              在地图上选点
            </button>

            <p v-if="error" class="form-error" role="alert">
              <AppIcon name="alert" :size="14" />{{ error }}
            </p>
            <p v-else-if="serverReceiver()" class="section-hint is-subtle">
              服务端配置：{{ serverReceiver().lat.toFixed(4) }}, {{ serverReceiver().lon.toFixed(4) }}
            </p>
          </section>

          <section class="source-card">
            <div class="source-row">
              <span>数据接入</span>
              <b>{{ `${feed.host}:${feed.port}` }}</b>
            </div>
            <div class="source-row">
              <span>目标超时</span>
              <b>{{ Math.round((server.ttlMs || 300000) / 1000) }} 秒无报文后移除</b>
            </div>
            <div class="source-row source-row--action">
              <span>档案缓存</span>
              <button
                type="button"
                class="btn btn-ghost btn-small"
                :disabled="cacheState === 'working'"
                @click="clearCache"
              >
                {{ cacheState === 'working' ? '清理中…' : cacheState === 'done' ? '已清理' : cacheState === 'error' ? '失败，点击重试' : '清理缓存' }}
              </button>
            </div>
            <p class="section-hint is-subtle">清空档案/航线/照片缓存与当前目标列表，配置恢复初始状态，页面将自动刷新。</p>
          </section>
        </div>

        <footer class="modal-foot">
          <button type="button" class="btn btn-ghost modal-reset" @click="resetDefaults">
            恢复默认
          </button>
          <div class="modal-foot-actions">
            <button type="button" class="btn btn-ghost" @click="emit('close')">取消</button>
            <button type="button" class="btn btn-primary" @click="save">应用设置</button>
          </div>
        </footer>
      </div>
    </div>
  </Teleport>
</template>
