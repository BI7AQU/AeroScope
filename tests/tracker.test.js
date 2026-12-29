import test from 'node:test';
import assert from 'node:assert/strict';
import { AircraftTracker } from '../server/adsb/tracker.js';
import { parseBaseStationLine } from '../server/adsb/parser.js';

function line(type, overrides = {}, hex = '780A1B') {
  const fields = new Array(22).fill('');
  fields[0] = 'MSG';
  fields[1] = String(type);
  fields[2] = '111';
  fields[3] = '11111';
  fields[4] = hex;
  fields[5] = '111111';
  fields[6] = '2026/12/29';
  fields[7] = '15:30:00.000';
  fields[8] = '2026/12/29';
  fields[9] = '15:30:00.000';
  for (const [index, value] of Object.entries(overrides)) fields[Number(index)] = String(value);
  return fields.join(',');
}

function applyLine(tracker, text, now) {
  const msg = parseBaseStationLine(text);
  assert.ok(msg, `line should parse: ${text}`);
  return tracker.apply(msg, now);
}

test('merges message types 1/3/4/6 into one aircraft', () => {
  const tracker = new AircraftTracker();
  const t0 = 1_800_000_000_000;

  applyLine(tracker, line(1, { 10: 'CES2817' }), t0);
  applyLine(tracker, line(3, { 11: '35000', 14: '32.1', 15: '118.8', 21: '0' }), t0 + 1000);
  applyLine(tracker, line(4, { 11: '35000', 12: '452', 13: '95.5', 16: '-1024' }), t0 + 2000);
  applyLine(tracker, line(6, { 17: '7700', 19: '-1' }), t0 + 3000);

  const snapshot = tracker.snapshot();
  assert.equal(snapshot.length, 1);
  const ac = snapshot[0];
  assert.equal(ac.hex, '780A1B');
  assert.equal(ac.callsign, 'CES2817');
  assert.equal(ac.altitude, 35000);
  assert.equal(ac.lat, 32.1);
  assert.equal(ac.lon, 118.8);
  assert.equal(ac.groundSpeed, 452);
  assert.equal(ac.track, 95.5);
  assert.equal(ac.verticalRate, -1024);
  assert.equal(ac.squawk, '7700');
  assert.equal(ac.emergency, true);
  assert.equal(ac.onGround, false);
  assert.equal(ac.messageCount, 4);
  assert.equal(ac.firstSeen, t0);
  assert.equal(ac.lastSeen, t0 + 3000);
  assert.equal(ac.positionCount, 1);
  assert.equal(ac.lastPositionAt, t0 + 1000);
  assert.equal(ac.trail.length, 1);

  assert.deepEqual(tracker.getCounts(), {
    total: 1,
    withPosition: 1,
    airborne: 1,
    onGround: 0,
    emergency: 1,
    alert: 0,
  });
});

test('surface messages set on-ground and clear altitude/vertical rate; takeoff restores airborne', () => {
  const tracker = new AircraftTracker();
  const t0 = 1_800_000_000_000;

  applyLine(tracker, line(2, { 12: '16', 13: '270', 14: '31.742', 15: '118.862', 21: '1' }), t0);
  let ac = tracker.snapshot()[0];
  assert.equal(ac.onGround, true);
  assert.equal(ac.altitude, 0);
  assert.equal(ac.verticalRate, 0);
  assert.equal(ac.groundSpeed, 16);
  assert.equal(tracker.getCounts().onGround, 1);
  assert.equal(tracker.getCounts().airborne, 0);

  applyLine(tracker, line(3, { 11: '5000', 14: '31.75', 15: '118.87', 21: '0' }), t0 + 1000);
  applyLine(tracker, line(4, { 11: '5000', 12: '180', 13: '90', 16: '1536' }), t0 + 2000);
  ac = tracker.snapshot()[0];
  assert.equal(ac.onGround, false);
  assert.equal(ac.altitude, 5000);
  assert.equal(ac.verticalRate, 1536);
  assert.equal(tracker.getCounts().airborne, 1);
  assert.equal(tracker.getCounts().onGround, 0);
});

test('squawk 7500/7600/7700 counts as emergency even without the emergency flag', () => {
  const tracker = new AircraftTracker();
  applyLine(tracker, line(6, { 17: '7600' }), 1000);
  assert.equal(tracker.getCounts().emergency, 1);
  assert.equal(tracker.snapshot()[0].emergency, false);
});

test('trail delta protocol: snapshot has full trail, updates carry only new points', () => {
  const tracker = new AircraftTracker({ trailMax: 10 });
  const baseTime = 1_800_000_000_000;
  let lat = 32.0;
  for (let i = 0; i < 3; i += 1) {
    applyLine(tracker, line(3, { 11: '30000', 14: lat.toFixed(5), 15: '118.8', 21: '0' }), baseTime + i * 1000);
    lat += 0.01;
  }

  const snapshot = tracker.snapshot();
  assert.equal(snapshot[0].trail.length, 3);

  const first = tracker.flushUpdates();
  assert.equal(first.removed.length, 0);
  assert.equal(first.upserts.length, 1);
  assert.equal(first.upserts[0].trail.length, 3);
  assert.equal(first.upserts[0].lat, 32.02);
  assert.ok(!('_dirty' in first.upserts[0]));

  // Nothing changed: next flush is empty.
  const second = tracker.flushUpdates();
  assert.equal(second.upserts.length, 0);
  assert.equal(second.removed.length, 0);

  applyLine(tracker, line(3, { 11: '30100', 14: '32.031', 15: '118.8', 21: '0' }), baseTime + 3000);
  applyLine(tracker, line(4, { 11: '30100', 12: '430', 13: '5' }), baseTime + 3500);

  const third = tracker.flushUpdates();
  assert.equal(third.upserts.length, 1);
  assert.equal(third.upserts[0].trail.length, 1, 'only the newly added point is sent');
  assert.equal(third.upserts[0].trail[0].alt, 30100);
  assert.equal(third.upserts[0].callsign, null);
  assert.equal(third.upserts[0].groundSpeed, 430);

  // The full trail in the snapshot now has 4 points.
  assert.equal(tracker.snapshot()[0].trail.length, 4);
});

test('trail is capped to trailMax and stationary repeated positions are throttled', () => {
  const tracker = new AircraftTracker({ trailMax: 4 });
  const baseTime = 1_800_000_000_000;

  for (let i = 0; i < 8; i += 1) {
    applyLine(tracker, line(3, { 11: '30000', 14: (32 + i * 0.01).toFixed(5), 15: '118.8', 21: '0' }), baseTime + i * 1000);
  }
  assert.equal(tracker.snapshot()[0].trail.length, 4);
  const flush = tracker.flushUpdates();
  assert.equal(flush.upserts[0].trail.length, 4);

  // Stationary target at the same spot within 5 seconds does not add trail points.
  const tracker2 = new AircraftTracker();
  applyLine(tracker2, line(3, { 11: '30000', 14: '32.0', 15: '118.8', 21: '0' }), baseTime);
  applyLine(tracker2, line(3, { 11: '30000', 14: '32.0', 15: '118.8', 21: '0' }), baseTime + 1000);
  applyLine(tracker2, line(3, { 11: '30000', 14: '32.0', 15: '118.8', 21: '0' }), baseTime + 2000);
  assert.equal(tracker2.snapshot()[0].trail.length, 1);
  // After 5 s a stationary position report is recorded again.
  applyLine(tracker2, line(3, { 11: '30000', 14: '32.0', 15: '118.8', 21: '0' }), baseTime + 7000);
  assert.equal(tracker2.snapshot()[0].trail.length, 2);
});

test('prune expires stale aircraft and reports them once as removed', () => {
  const tracker = new AircraftTracker({ ttlMs: 5000 });
  applyLine(tracker, line(3, { 11: '30000', 14: '32.0', 15: '118.8', 21: '0' }, '780A1B'), 1000);
  applyLine(tracker, line(3, { 11: '31000', 14: '32.5', 15: '118.9', 21: '0' }, '780B2C'), 4000);
  tracker.flushUpdates();

  assert.equal(tracker.prune(6000), 0, 'exactly ttlMs old is not expired yet');
  assert.equal(tracker.prune(6001), 1);
  assert.equal(tracker.aircraft.size, 1);
  assert.equal(tracker.aircraft.has('780A1B'), false);

  const updates = tracker.flushUpdates();
  assert.deepEqual(updates.removed, ['780A1B']);
  assert.equal(updates.upserts.length, 0);
  assert.equal(tracker.flushUpdates().removed.length, 0);
});

test('aircraft without a position is tracked but not counted as positioned', () => {
  const tracker = new AircraftTracker();
  applyLine(tracker, line(1, { 10: 'TEST123' }, 'ABCDEF'), 1000);
  applyLine(tracker, line(5, { 11: '12000' }, 'ABCDEF'), 2000);
  const snapshot = tracker.snapshot();
  assert.equal(snapshot.length, 1);
  assert.equal(snapshot[0].callsign, 'TEST123');
  assert.equal(snapshot[0].altitude, 12000);
  assert.equal(snapshot[0].lat, null);
  assert.equal(snapshot[0].trail.length, 0);
  assert.deepEqual(tracker.getCounts(), {
    total: 1,
    withPosition: 0,
    airborne: 1,
    onGround: 0,
    emergency: 0,
    alert: 0,
  });
});

test('snapshot returns copies that callers cannot mutate into tracker state', () => {
  const tracker = new AircraftTracker();
  applyLine(tracker, line(3, { 11: '30000', 14: '32.0', 15: '118.8', 21: '0' }), 1000);
  const snap = tracker.snapshot();
  snap[0].callsign = 'HACKED';
  snap[0].trail[0].lat = 0;
  const fresh = tracker.snapshot()[0];
  assert.equal(fresh.callsign, null);
  assert.equal(fresh.trail[0].lat, 32);
});

