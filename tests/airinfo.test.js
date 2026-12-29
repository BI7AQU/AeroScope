import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { AirInfoService, normalizeAircraft, normalizeRoute } from '../server/services/airinfo.js';
import { AirportService } from '../server/services/airports.js';

function withFetchStub(stub, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  return Promise.resolve(fn()).finally(() => {
    globalThis.fetch = original;
  });
}

test('normalizeAircraft maps adsbdb fields', () => {
  const raw = {
    response: {
      aircraft: {
        type: '737NG 800/W',
        icao_type: 'B738',
        manufacturer: 'Boeing',
        registration: 'B-1447',
        registered_owner: 'Hebei Airlines',
        registered_owner_operator_flag_code: 'HBH',
        url_photo_thumbnail: null,
      },
    },
  };
  const info = normalizeAircraft(raw, '78116B');
  assert.equal(info.registration, 'B-1447');
  assert.equal(info.icaoType, 'B738');
  assert.equal(info.typeLong, '737NG 800/W');
  assert.equal(info.operatorIcao, 'HBH');
  assert.equal(info.miss, false);

  assert.equal(normalizeAircraft({ response: {} }, 'XXX').miss, true);
});

test('normalizeRoute maps origin/destination with IATA and ICAO codes', () => {
  const raw = {
    response: {
      flightroute: {
        callsign_icao: 'CES6543',
        callsign_iata: 'MU6543',
        airline: { icao: 'CES', iata: 'MU', name: 'China Eastern Airlines' },
        origin: {
          iata_code: 'PVG',
          icao_code: 'ZSPD',
          name: 'Shanghai Pudong International Airport',
          municipality: 'Shanghai (Pudong)',
          latitude: 31.1434,
          longitude: 121.805,
        },
        destination: {
          iata_code: 'DAT',
          icao_code: 'ZBDT',
          name: 'Datong Yungang Airport',
          municipality: 'Datong',
          latitude: 40.0616,
          longitude: 113.48,
        },
      },
    },
  };
  const route = normalizeRoute(raw, 'CES6543');
  assert.equal(route.callsign, 'CES6543');
  assert.equal(route.callsignIata, 'MU6543');
  assert.equal(route.airline.iata, 'MU');
  assert.equal(route.origin.icao, 'ZSPD');
  assert.equal(route.destination.iata, 'DAT');
  assert.equal(normalizeRoute({}, 'ZZZ').miss, true);
});

test('AirInfoService caches lookups on disk and skips fresh entries', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aeroscope-airinfo-'));
  let calls = 0;
  const stub = async () => {
    calls += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        response: {
          aircraft: { registration: 'B-1447', icao_type: 'B738', type: '737NG 800/W' },
        },
      }),
    };
  };

  await withFetchStub(stub, async () => {
    const service = new AirInfoService({ dataDir });
    const events = [];
    service.on('aircraft', (payload) => events.push(payload));
    service.requestAircraft('78116B');
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(calls, 1);
    assert.equal(events.length, 1);
    assert.equal(events[0].hex, '78116B');
    assert.equal(events[0].info.registration, 'B-1447');

    // Fresh cached entry: a second service instance must not hit the network.
    const second = new AirInfoService({ dataDir });
    second.requestAircraft('78116B');
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(calls, 1);
    assert.equal(second.getCachedAircraft('78116B').registration, 'B-1447');
  });

  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('AirportService returns airports within bbox and can strip runways', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aeroscope-ap-'));
  const file = path.join(dataDir, 'airports.json');
  fs.writeFileSync(
    file,
    JSON.stringify({
      airports: [
        {
          icao: 'ZSNJ',
          iata: 'NKG',
          name: 'Nanjing Lukou International Airport',
          city: 'Nanjing',
          country: 'CN',
          lat: 31.742,
          lon: 118.862,
          runways: [{ ids: ['06', '24'], points: [[118.8, 31.7], [118.9, 31.8]] }],
        },
        {
          icao: 'ZSPD',
          iata: 'PVG',
          name: 'Shanghai Pudong',
          city: 'Shanghai',
          country: 'CN',
          lat: 31.14,
          lon: 121.8,
          runways: [],
        },
      ],
    }),
  );

  const service = new AirportService({ dataFile: file });
  assert.equal(service.ready, true);

  const aroundNanjing = service.inBbox({ minLat: 31.0, maxLat: 32.0, minLon: 118.0, maxLon: 119.5, withRunways: true });
  assert.equal(aroundNanjing.length, 1);
  assert.equal(aroundNanjing[0].icao, 'ZSNJ');
  assert.equal(aroundNanjing[0].runways.length, 1);

  const noRunways = service.inBbox({ minLat: 31.0, maxLat: 32.0, minLon: 118.0, maxLon: 119.5, withRunways: false });
  assert.equal(noRunways[0].runways, undefined);

  const shanghai = service.inBbox({ minLat: 31.0, maxLat: 31.3, minLon: 121.5, maxLon: 122.0, withRunways: true });
  assert.equal(shanghai[0].iata, 'PVG');

  fs.rmSync(dataDir, { recursive: true, force: true });
});
