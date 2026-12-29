import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePlanespotters } from '../server/services/airinfo.js';

describe('normalizePlanespotters fallback', () => {
  const base = {
    photos: [
      {
        link: 'https://www.planespotters.net/photo/1914314/b-8875-chengdu-airlines-airbus-a320-214-wl?utm_source=api',
        thumbnail_large: { src: 'https://t.plnspttrs.net/00298/1914314_00453c012e_280.jpg', size: { width: 420, height: 280 } },
      },
    ],
  };

  it('parses registration, operator and type from the photo slug', () => {
    const n = normalizePlanespotters(base);
    assert.equal(n.miss, false);
    assert.equal(n.registration, 'B-8875');
    assert.equal(n.owner, 'Chengdu Airlines');
    assert.equal(n.manufacturer, 'Airbus');
    assert.equal(n.typeLong, 'Airbus A320-214 Wl');
    assert.equal(n.photoUrl, 'https://t.plnspttrs.net/00298/1914314_00453c012e_280.jpg');
    assert.equal(n.source, 'planespotters');
  });

  it('normalizes US registrations without hyphen', () => {
    const n = normalizePlanespotters({
      photos: [{ link: 'https://www.planespotters.net/photo/1/n123ab-cessna-172-skyhawk', thumbnail_large: { src: 'https://t.plnspttrs.net/x.jpg' } }],
    });
    assert.equal(n.registration, 'N123AB');
    assert.equal(n.manufacturer, 'Cessna');
    assert.equal(n.owner, null);
  });

  it('returns miss when no photo, but keeps partial data without a manufacturer token', () => {
    assert.equal(normalizePlanespotters({ photos: [] }).miss, true);
    const n = normalizePlanespotters({
      photos: [{ link: 'https://www.planespotters.net/photo/2/b-8875-xxx-yyy', thumbnail_large: { src: 'x' } }],
    });
    assert.equal(n.miss, false);
    assert.equal(n.registration, 'B-8875');
    assert.equal(n.owner, 'Xxx Yyy');
    assert.equal(n.manufacturer, null);
  });
});
