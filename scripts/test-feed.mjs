#!/usr/bin/env node
/**
 * AeroScope 数据流探测：连接 rtl1090（或任意 BaseStation/SBS 输出）的 TCP 端口，
 * 监听一段时间并统计报文解析结果，用于在浏览器之前先验证数据链路。
 *
 * 用法: node scripts/test-feed.mjs [host] [port] [秒数]
 *   默认: node scripts/test-feed.mjs 127.0.0.1 30003 8
 */
import net from 'node:net';
import { parseBaseStationLine } from '../server/adsb/parser.js';

const args = process.argv.slice(2);
const host = args[0] || '127.0.0.1';
const port = Number(args[1]) || 30003;
const seconds = Math.min(60, Math.max(2, Number(args[2]) || 8));

const TYPE_NAMES = {
  1: 'MSG,1 呼号 (Callsign)',
  2: 'MSG,2 地面位置',
  3: 'MSG,3 空中位置',
  4: 'MSG,4 速度/航向',
  5: 'MSG,5 地面高度',
  6: 'MSG,6 空中高度',
  7: 'MSG,7 高度(无位置)',
  8: 'MSG,8 状态',
};

console.log('');
console.log('  ============================================================');
console.log(`  AeroScope 数据流探测  ->  ${host}:${port}  (监听 ${seconds} 秒)`);
console.log('  ============================================================');
console.log('  等待 rtl1090 输出数据...\n');

const socket = net.connect({ host, port });
socket.setEncoding('utf8');
socket.setNoDelay(true);

let buffer = '';
let connected = false;
let lines = 0;
let parsed = 0;
let ignored = 0;
let bytes = 0;
const byType = new Map();
const aircraft = new Map(); // hex -> { callsign, altitude, lat, lon, speed, track, msgs }
const badLines = [];

socket.on('connect', () => {
  connected = true;
  console.log(`  [OK] 已连接 ${host}:${port}，等待报文...\n`);
});

socket.on('error', (err) => {
  console.log(`  [失败] 无法连接 ${host}:${port} — ${err.message}`);
  console.log('  请检查:');
  console.log('    1. rtl1090 是否已启动，SBS/BaseStation 输出端口是否为 30003');
  console.log('    2. 防火墙是否放行（远程主机需在 rtl1090 设置中开启 TCP 服务）');
  console.log('');
  process.exit(1);
});

function summarizeAndExit() {
  socket.destroy();

  if (!connected) return;

  console.log('  ---------------- 统计结果 ----------------');
  console.log(`  收到字节      : ${bytes.toLocaleString()}`);
  console.log(`  报文行数      : ${lines}`);
  console.log(`  成功解析      : ${parsed}`);
  console.log(`  无法解析      : ${ignored}`);
  if (lines > 0) {
    console.log(`  吞吐          : ${(lines / seconds).toFixed(1)} 行/秒`);
  }

  if (byType.size) {
    console.log('');
    console.log('  报文类型分布:');
    for (const [type, count] of [...byType.entries()].sort((a, b) => b[1] - a[1])) {
      const name = TYPE_NAMES[type] || `MSG,${type}`;
      console.log(`    ${name.padEnd(22)} : ${count}`);
    }
  }

  console.log('');
  console.log(`  识别到的航空器: ${aircraft.size} 架`);
  const sample = [...aircraft.values()].slice(0, 10);
  if (sample.length) {
    console.log('');
    console.log('  样例 (最多 10 架):');
    console.log(
      '  ' +
        [
          'ICAO',
          '呼号',
          '高度ft',
          '纬度',
          '经度',
          '速度kt',
          '航向',
          '报文数',
        ].map((s) => s.padEnd(10)).join(''),
    );
    for (const ac of sample) {
      const row = [
        ac.hex,
        ac.callsign || '-',
        ac.altitude != null ? String(ac.altitude) : '-',
        ac.lat != null ? ac.lat.toFixed(4) : '-',
        ac.lon != null ? ac.lon.toFixed(4) : '-',
        ac.speed != null ? String(ac.speed) : '-',
        ac.track != null ? String(ac.track) : '-',
        String(ac.msgs),
      ];
      console.log('  ' + row.map((s) => s.padEnd(10)).join(''));
    }
  }

  if (badLines.length) {
    console.log('');
    console.log('  无法解析的行样例 (最多 5 条):');
    for (const l of badLines) console.log(`    ${l.slice(0, 110)}`);
  }

  console.log('');
  if (parsed > 0 && aircraft.size > 0) {
    console.log('  [结论] 数据解析正常 ✔  可直接用 start.bat 启动后在网页查看。');
    console.log('');
    process.exit(0);
  } else if (parsed > 0) {
    console.log('  [结论] 数据可解析，但尚未识别到带位置的航空器（可能刚启动，稍后再试）。');
    console.log('');
    process.exit(0);
  } else if (lines > 0) {
    console.log('  [结论] 收到数据但无法解析，请把上面的“无法解析行样例”反馈给开发者。');
    console.log('');
    process.exit(1);
  } else {
    console.log('  [结论] 连接成功但没有收到任何数据 — rtl1090 侧没有输出（需有飞机信号）。');
    console.log('');
    process.exit(1);
  }
}

socket.on('data', (chunk) => {
  bytes += Buffer.byteLength(chunk);
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    let line = buffer.slice(0, idx);
    buffer = buffer.slice(idx + 1);
    line = line.replace(/\r$/, '').trim();
    if (!line) continue;
    lines += 1;

    const msg = parseBaseStationLine(line);
    if (!msg) {
      ignored += 1;
      if (badLines.length < 5) badLines.push(line);
      continue;
    }
    parsed += 1;
    byType.set(msg.messageType, (byType.get(msg.messageType) || 0) + 1);

    let ac = aircraft.get(msg.hex);
    if (!ac) {
      ac = { hex: msg.hex, callsign: null, altitude: null, lat: null, lon: null, speed: null, track: null, msgs: 0 };
      aircraft.set(msg.hex, ac);
    }
    ac.msgs += 1;
    if (msg.callsign) ac.callsign = msg.callsign;
    if (msg.altitude != null) ac.altitude = msg.altitude;
    if (msg.latitude != null) ac.lat = msg.latitude;
    if (msg.longitude != null) ac.lon = msg.longitude;
    if (msg.groundSpeed != null) ac.speed = msg.groundSpeed;
    if (msg.track != null) ac.track = msg.track;
  }
});

setTimeout(() => summarizeAndExit(), seconds * 1000);
