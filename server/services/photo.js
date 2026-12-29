import fs from 'node:fs';
import path from 'node:path';

const FETCH_TIMEOUT_MS = 8000;
const MIN_IMAGE_BYTES = 100;
const VALID_HEX = /^[0-9A-F]{6}$/;
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e]);

/**
 * Aircraft photo cache keyed by ICAO hex. Photos come from the adsbdb record
 * (planespotters CDN) and are stored as files under server/data/photos so
 * previously seen aircraft keep working offline and the CDN is hit at most
 * once per airframe.
 */
export class PhotoService {
  constructor({ dir } = {}) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.inflight = new Map();
  }

  /** True when a cached photo file exists on disk. */
  has(hex) {
    const code = String(hex || '').toUpperCase();
    if (!VALID_HEX.test(code)) return false;
    try {
      const cached = fs.statSync(path.join(this.dir, `${code}.jpg`));
      return cached.isFile() && cached.size > MIN_IMAGE_BYTES;
    } catch {
      return false;
    }
  }

  /**
   * Return the cached photo buffer, fetching `remoteUrl` once when needed.
   * Returns null when nothing is cached and no usable remote URL is given.
   */
  async get(hex, remoteUrl) {
    const code = String(hex || '').toUpperCase();
    if (!VALID_HEX.test(code)) return null;

    const file = path.join(this.dir, `${code}.jpg`);
    try {
      const cached = fs.readFileSync(file);
      if (cached.length > MIN_IMAGE_BYTES) return cached;
    } catch {
      // Not cached yet: fetch below.
    }

    const url = String(remoteUrl || '');
    if (!/^https:\/\/[a-z0-9.-]+\/\S+$/i.test(url)) return null;

    if (this.inflight.has(code)) return this.inflight.get(code);
    const promise = this._fetch(code, file, url).finally(() => this.inflight.delete(code));
    this.inflight.set(code, promise);
    return promise;
  }

  async _fetch(code, file, url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: controller.signal, redirect: 'follow' });
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < MIN_IMAGE_BYTES) return null;
      if (!buf.subarray(0, 3).equals(JPEG_MAGIC) && !buf.subarray(0, 3).equals(PNG_MAGIC)) {
        return null;
      }
      try {
        fs.writeFileSync(file, buf);
      } catch {
        // Caching is best-effort; the response is still usable.
      }
      return buf;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  contentType(buf) {
    return buf.subarray(0, 3).equals(PNG_MAGIC) ? 'image/png' : 'image/jpeg';
  }
}
