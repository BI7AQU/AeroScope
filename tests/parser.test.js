import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBaseStationLine } from '../server/adsb/parser.js';

function makeLine(type, overrides = {}) {
  const fields = new Array(22).fill('');
  fields[0] = 'MSG';
  fields[1] = String(type);
  fields[2] = '111';
  fields[3] = '11111';
  fields[4] = '780A1B';
  fields[5] = '111111';
  fields[6] = '2026/12/29';
  fields[7] = '15:30:00.000';
  fields[8] = '2026/12/29';
  fields[9] = '15:30:00.000';
  for (const [index, value] of Object.entries(overrides)) fields[Number(index)] = String(value);
  return fields.join(',');
}

test('parses MSG,3 airborne position from a real-world style line', () => {
  const line =
    'MSG,3,496,211,4CA2D6,10057,2008/11/28,14:53:50.594,2008/11/28,14:58:51.153,,37000,,,51.45735,-1.02826,,,0,0,0,0';
  const msg = parseBaseStationLine(line);
  assert.ok(msg);
  assert.equal(msg.messageType, 3);
  assert.equal(msg.hex, '4CA2D6');
  assert.equal(msg.altitude, 37000);
  assert.equal(msg.latitude, 51.45735);
  assert.equal(msg.longitude, -1.02826);
  assert.equal(msg.onGround, false);
  assert.equal(msg.groundSpeed, null);
  assert.equal(msg.verticalRate, null);
});

test('parses MSG,1 callsign and normalises whitespace/case', () => {
  const msg = parseBaseStationLine(makeLine(1, { 10: ' ces 2817 ' }));
  assert.equal(msg.callsign, 'CES2817');
  assert.equal(msg.altitude, null);
  assert.equal(msg.latitude, null);
});

test('MSG,1 example without callsign still yields a valid record', () => {
  const line =
    'MSG,1,145,256,7404F2,11267,2008/11/28,23:48:18.611,2008/11/28,23:53:19.161,RJA1118,,,,,,,,,,,';
  const msg = parseBaseStationLine(line);
  assert.equal(msg.callsign, 'RJA1118');
  assert.equal(msg.hex, '7404F2');
});

test('parses MSG,2 surface position and on-ground flag', () => {
  const msg = parseBaseStationLine(
    makeLine(2, { 12: '18', 13: '76.4', 14: '31.74201', 15: '118.86202', 21: '1' }),
  );
  assert.equal(msg.messageType, 2);
  assert.equal(msg.groundSpeed, 18);
  assert.equal(msg.track, 76.4);
  assert.equal(msg.latitude, 31.74201);
  assert.equal(msg.longitude, 118.86202);
  assert.equal(msg.onGround, true);
  assert.equal(msg.altitude, null);
});

test('supports the legacy 23-field MSG,2 variant (shifted columns)', () => {
  const line =
    'MSG,2,496,603,400CB6,13168,2008/10/13,12:24:32.414,2008/10/13,12:28:52.074,,,0,76.4,258.3,54.05735,-4.38826,,,,,,0';
  assert.equal(line.split(',').length, 23);
  const msg = parseBaseStationLine(line);
  assert.equal(msg.groundSpeed, 76.4);
  assert.equal(msg.track, 258.3);
  assert.equal(msg.latitude, 54.05735);
  assert.equal(msg.longitude, -4.38826);
  assert.equal(msg.onGround, false);
});

test('parses MSG,4 velocities, H suffix and 360 track wrap', () => {
  const msg = parseBaseStationLine(
    makeLine(4, {
      11: '35000H',
      12: '450.5',
      13: '360',
      16: '-1024H',
    }),
  );
  assert.equal(msg.altitude, 35000);
  assert.equal(msg.groundSpeed, 450.5);
  assert.equal(msg.track, 0);
  assert.equal(msg.verticalRate, -1024);
  assert.equal(msg.latitude, null);
});

test('parses MSG,6 squawk and -1 flag values (dump1090-fa style)', () => {
  const msg = parseBaseStationLine(
    makeLine(6, { 17: '7700', 18: '0', 19: '-1', 20: '-1' }),
  );
  assert.equal(msg.squawk, '7700');
  assert.equal(msg.alert, false);
  assert.equal(msg.emergency, true);
  assert.equal(msg.spi, true);
});

test('default flag zeros on MSG,3 do not clear squawk flags', () => {
  const msg = parseBaseStationLine(
    makeLine(3, { 11: '30000', 14: '32.01', 15: '118.8', 18: '0', 19: '0', 20: '0' }),
  );
  assert.equal(msg.squawk, null);
  assert.equal(msg.alert, null);
  assert.equal(msg.emergency, null);
  assert.equal(msg.spi, null);
});

test('rejects non-MSG records, malformed lines and invalid values', () => {
  assert.equal(parseBaseStationLine(''), null);
  assert.equal(parseBaseStationLine('STA,,5,179,400AE7,10103,2008/11/28,14:58:51.153,2008/11/28,14:58:51.153,RM'), null);
  assert.equal(parseBaseStationLine('hello world'), null);
  assert.equal(parseBaseStationLine('MSG,9,1,1,780A1B,1,a,b,c,d,,,,,,,,,,,,,,'), null);
  assert.equal(parseBaseStationLine('MSG,3,1,1,ZZZZZZ,1,a,b,c,d,,35000,,,32.0,118.8,,,0,0,0,0'), null);
  assert.equal(parseBaseStationLine(null), null);
});

test('rejects implausible coordinates, (0,0), speeds and altitudes', () => {
  const badLat = parseBaseStationLine(makeLine(3, { 11: '30000', 14: '91.0', 15: '118.8' }));
  assert.equal(badLat.latitude, null);
  assert.equal(badLat.longitude, null);

  const zero = parseBaseStationLine(makeLine(3, { 11: '30000', 14: '0', 15: '0' }));
  assert.equal(zero.latitude, null);

  const badAlt = parseBaseStationLine(makeLine(3, { 11: '999999', 14: '32.0', 15: '118.8' }));
  assert.equal(badAlt.altitude, null);
  assert.equal(badAlt.latitude, 32.0);

  const badSpeed = parseBaseStationLine(makeLine(4, { 12: '-5', 13: '-10', 16: '0' }));
  assert.equal(badSpeed.groundSpeed, null);
  assert.equal(badSpeed.track, 350);
  assert.equal(badSpeed.verticalRate, 0);
});

test('invalid callsign or squawk is dropped without dropping the rest of the record', () => {
  const msg = parseBaseStationLine(
    makeLine(6, { 10: 'CES@123', 17: '78A0', 19: '-1' }),
  );
  assert.equal(msg.callsign, null);
  assert.equal(msg.squawk, null);
  assert.equal(msg.emergency, true);
});

test('pads missing trailing fields on shortened records', () => {
  const msg = parseBaseStationLine('MSG,5,1,1,780A1B,1,2026/12/29,15:30:00.000,2026/12/29,15:30:00.000,,34000');
  assert.equal(msg.messageType, 5);
  assert.equal(msg.altitude, 34000);
  assert.equal(msg.squawk, null);
});
