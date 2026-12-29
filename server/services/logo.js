import fs from 'node:fs';
import path from 'node:path';

const KIWI_LOGO_URL = 'https://images.kiwi.com/airlines/64/{CODE}.png';
const FETCH_TIMEOUT_MS = 8000;
const VALID_CODE = /^[A-Za-z0-9]{2,3}$/;

/**
 * Airline logos by IATA/ICAO code, fetched from the public Kiwi.com logo CDN
 * on first use and stored under server/data/logos for offline reuse.
 */
export class LogoService {
  constructor({ dir } = {}) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.inflight = new Map();
  }

  /** Return a PNG buffer for a code, or null when unavailable. */
  async get(rawCode) {
    const code = String(rawCode || '').toUpperCase();
    if (!VALID_CODE.test(code)) return null;

    const file = path.join(this.dir, `${code}.png`);
    try {
      const cached = fs.readFileSync(file);
      if (cached.length > 100) return cached;
    } catch {
      // Not cached yet: fetch below.
    }

    if (this.inflight.has(code)) return this.inflight.get(code);
    const promise = this._fetch(code, file).finally(() => this.inflight.delete(code));
    this.inflight.set(code, promise);
    return promise;
  }

  async _fetch(code, file) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(KIWI_LOGO_URL.replace('{CODE}', code), {
        signal: controller.signal,
        redirect: 'follow',
      });
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 100) return null;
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
}
