import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PhotoService } from '../server/services/photo.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aeroscope-photos-'));
}

test('photo service serves a previously cached file without network', async () => {
  const dir = tempDir();
  const svc = new PhotoService({ dir });
  const jpeg = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.alloc(200, 0x11),
  ]);
  fs.writeFileSync(path.join(dir, '780A1B.jpg'), jpeg);

  assert.equal(svc.has('780a1b'), true);
  const buf = await svc.get('780A1B', null);
  assert.equal(Buffer.compare(buf, jpeg), 0);
  assert.equal(svc.contentType(buf), 'image/jpeg');
});

test('photo service rejects bad hex, non-https urls and non-image payloads', async () => {
  const svc = new PhotoService({ dir: tempDir() });
  assert.equal(await svc.get('nothex!', 'https://example.com/a.jpg'), null);
  assert.equal(await svc.get('780A1B', null), null);
  assert.equal(await svc.get('780A1B', 'http://insecure.example.com/a.jpg'), null);
  assert.equal(await svc.get('780A1B', 'https://localhost/a.jpg'), null);

  // A non-image payload must not be cached or returned.
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    arrayBuffer: async () => new TextEncoder().encode('<html>not an image</html>'),
  });
  try {
    assert.equal(await svc.get('780A1B', 'https://example.com/a.jpg'), null);
    assert.equal(svc.has('780A1B'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('photo service fetches and caches a valid png', async () => {
  const dir = tempDir();
  const svc = new PhotoService({ dir });
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    Buffer.alloc(150, 0x22),
  ]);
  let fetches = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetches += 1;
    return { ok: true, arrayBuffer: async () => png };
  };
  try {
    const buf = await svc.get('780A1C', 'https://photos.example.com/a.png');
    assert.equal(fetches, 1);
    assert.equal(Buffer.compare(buf, png), 0);
    assert.equal(svc.contentType(buf), 'image/png');
    assert.equal(svc.has('780A1C'), true);

    // Second call is served from disk, no extra network hit.
    const again = await svc.get('780A1C', 'https://photos.example.com/a.png');
    assert.equal(fetches, 1);
    assert.equal(Buffer.compare(again, png), 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
