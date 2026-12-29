/**
 * Build server/data/airports.json from the public-domain OurAirports CSVs.
 * Keeps large/medium airports in CN / HK / MO / TW with their runways, so the
 * map layer and runway labels work fully offline.
 *
 * Usage: node scripts/build-airports.mjs .tmp/ourairports/airports.csv .tmp/ourairports/runways.csv
 */
import fs from 'node:fs';
import path from 'node:path';

const [airportsCsv = '.tmp/ourairports/airports.csv', runwaysCsv = '.tmp/ourairports/runways.csv'] =
  process.argv.slice(2);

const KEEP_COUNTRIES = new Set(['CN', 'HK', 'MO', 'TW']);
const KEEP_TYPES = new Set(['large_airport', 'medium_airport']);

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

function readCsv(file) {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
  const header = parseCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const cells = parseCsvLine(line);
    const row = {};
    header.forEach((h, i) => {
      row[h] = cells[i] ?? '';
    });
    return row;
  });
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

const airports = readCsv(airportsCsv);
const runways = readCsv(runwaysCsv);

const runwaysByAirport = new Map();
for (const r of runways) {
  if (r.closed === '1') continue;
  const leLat = num(r.le_latitude_deg);
  const leLon = num(r.le_longitude_deg);
  const heLat = num(r.he_latitude_deg);
  const heLon = num(r.he_longitude_deg);
  if (leLat == null || leLon == null || heLat == null || heLon == null) continue;
  const list = runwaysByAirport.get(r.airport_ident) || [];
  list.push({
    ids: [r.le_ident, r.he_ident].filter(Boolean),
    lengthFt: num(r.length_ft),
    lighted: r.lighted === '1',
    points: [
      [leLon, leLat],
      [heLon, heLat],
    ],
  });
  runwaysByAirport.set(r.airport_ident, list);
}

const kept = [];
for (const a of airports) {
  if (!KEEP_COUNTRIES.has(a.iso_country) || !KEEP_TYPES.has(a.type)) continue;
  const lat = num(a.latitude_deg);
  const lon = num(a.longitude_deg);
  if (lat == null || lon == null) continue;
  const rws = runwaysByAirport.get(a.ident) || [];
  kept.push({
    icao: a.ident || null,
    iata: a.iata_code || null,
    name: a.name || null,
    city: a.municipality || null,
    country: a.iso_country,
    lat,
    lon,
    elevFt: num(a.elevation_ft),
    runways: rws,
  });
}

kept.sort((a, b) => (b.runways?.length || 0) - (a.runways?.length || 0) || (a.icao || '').localeCompare(b.icao || ''));

const outFile = path.resolve('server/data/airports.json');
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify({ source: 'OurAirports (public domain)', generatedAt: new Date().toISOString(), airports: kept }));
console.log(`airports: ${kept.length}, runways: ${kept.reduce((s, a) => s + (a.runways?.length || 0), 0)} -> ${outFile}`);
