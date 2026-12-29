import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AirInfoService, INFO_SOURCE_MODES } from '../server/services/airinfo.js';

function makeService() {
  return new AirInfoService({ dataDir: './.tmp-test-src' });
}

describe('airinfo source selection', () => {
  it('defaults to auto with the built-in adsbdb base', () => {
    const svc = makeService();
    assert.equal(svc.sourceMode, 'auto');
    assert.equal(svc.adsbdbBase, 'https://api.adsbdb.com/v0');
    assert.ok(INFO_SOURCE_MODES.includes('auto'));
  });

  it('accepts a valid custom API base URL and strips trailing slashes', () => {
    const svc = makeService();
    const applied = svc.setSource('custom', 'https://mirror.example.com/v0/');
    assert.deepEqual(applied, { mode: 'custom', apiUrl: 'https://mirror.example.com/v0' });
    assert.equal(svc.adsbdbBase, 'https://mirror.example.com/v0');
    assert.equal(svc.sourceApiUrl, 'https://mirror.example.com/v0');
  });

  it('degrades to auto when the custom URL is not http(s)', () => {
    const svc = makeService();
    const applied = svc.setSource('custom', 'ftp://nope');
    assert.deepEqual(applied, { mode: 'auto', apiUrl: '' });
    assert.equal(svc.adsbdbBase, 'https://api.adsbdb.com/v0');
  });

  it('falls back to auto for unknown modes', () => {
    const svc = makeService();
    const applied = svc.setSource('banana');
    assert.equal(applied.mode, 'auto');
  });

  it('switching away from custom restores the default adsbdb base', () => {
    const svc = makeService();
    svc.setSource('custom', 'https://mirror.example.com/v0');
    svc.setSource('adsbdb', 'https://ignored.example.com');
    assert.equal(svc.sourceMode, 'adsbdb');
    assert.equal(svc.adsbdbBase, 'https://api.adsbdb.com/v0');
    assert.equal(svc.sourceApiUrl, '');
  });

  it('planespotters mode yields a short-lived route miss without network', async () => {
    const svc = makeService();
    svc.setSource('planespotters');
    let fetched = false;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      fetched = true;
      throw new Error('network must not be used in planespotters route mode');
    };
    try {
      await svc._lookupRoute('CES2081');
      const entry = svc.routeCache.get('CES2081');
      assert.equal(entry.miss, true);
      assert.equal(fetched, false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('route lookups hit the custom API base URL', async () => {
    const svc = makeService();
    svc.setSource('custom', 'https://mirror.example.com/v0');
    let requestedUrl = null;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      requestedUrl = url;
      return {
        ok: false,
        status: 404,
      };
    };
    try {
      await svc._lookupRoute('CES2081');
      assert.equal(requestedUrl, 'https://mirror.example.com/v0/callsign/CES2081');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
