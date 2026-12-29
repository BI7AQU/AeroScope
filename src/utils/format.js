const INTEGER_FORMAT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

export function formatNumber(value, digits = 0) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  if (digits > 0) {
    return Number(value).toLocaleString('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
  }
  return INTEGER_FORMAT.format(Math.round(Number(value)));
}

export function formatSigned(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const rounded = Math.round(Number(value));
  if (rounded === 0) return '0';
  return `${rounded > 0 ? '+' : '−'}${formatNumber(Math.abs(rounded))}`;
}

export function formatFlightLevel(altitude) {
  if (altitude == null || !Number.isFinite(altitude)) return null;
  const level = Math.round(altitude / 100);
  return `FL${String(level).padStart(3, '0')}`;
}

export function formatAltitude(ac) {
  if (!ac) return '—';
  if (ac.onGround === true) return '地面';
  if (ac.altitude == null) return '—';
  return `${formatNumber(ac.altitude)} ft`;
}

/** Short altitude for map labels: GND / FL350 / 8,000 ft. */
export function compactAltitude(ac) {
  if (!ac) return '';
  if (ac.onGround === true) return 'GND';
  if (ac.altitude == null) return '—';
  if (ac.altitude >= 18000) return formatFlightLevel(ac.altitude);
  return `${formatNumber(ac.altitude)} ft`;
}

export function formatHeading(track) {
  if (track == null || !Number.isFinite(Number(track))) return '—';
  const rounded = Math.round(Number(track)) % 360;
  return `${String(rounded).padStart(3, '0')}°`;
}

export function formatRate(rate) {
  if (rate == null || !Number.isFinite(Number(rate))) return '0';
  if (rate >= 100) return formatNumber(rate);
  return Number(rate).toFixed(1).replace(/\.0$/, '');
}

/** @returns {'ground'|'climb'|'descend'|'level'|'unknown'} */
export function trendOf(ac) {
  if (!ac) return 'unknown';
  if (ac.onGround === true) return 'ground';
  if (ac.verticalRate == null) return 'unknown';
  if (ac.verticalRate >= 64) return 'climb';
  if (ac.verticalRate <= -64) return 'descend';
  return 'level';
}

export function ageText(timestamp, now = Date.now()) {
  if (!timestamp) return '—';
  const diff = Math.max(0, now - timestamp);
  if (diff < 1500) return '刚刚';
  if (diff < 60000) return `${Math.floor(diff / 1000)} 秒前`;
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
  return '—';
}

export function durationShort(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '0 秒';
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分`;
}

const pad2 = (value) => String(value).padStart(2, '0');

export function formatTimeHms(timestamp) {
  if (!timestamp) return '—:—:—';
  const d = new Date(timestamp);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function clockParts(timestamp) {
  const d = new Date(timestamp);
  const offsetMinutes = -d.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '−';
  const abs = Math.abs(offsetMinutes);
  const offsetHours = Math.floor(abs / 60);
  const offsetRem = abs % 60;
  const tz = `UTC${sign}${offsetHours}${offsetRem ? `:${pad2(offsetRem)}` : ''}`;
  return {
    time: `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`,
    date: `${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAYS[d.getDay()]}`,
    tz,
  };
}
