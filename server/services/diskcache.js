import fs from 'node:fs';
import path from 'node:path';

/**
 * Tiny write-through JSON disk cache. All lookup results (aircraft info,
 * routes, logos, settings) live under server/data so the app keeps working
 * offline and never re-fetches something it has already seen.
 */
export class DiskCache {
  constructor(dir) {
    this.dir = dir;
    this.map = new Map();
    this.dirty = false;
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, `${path.basename(dir)}.json`);
    this.load();
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const [key, value] of Object.entries(parsed)) {
          this.map.set(key, value);
        }
      }
    } catch {
      // Missing or corrupted cache file: start empty.
    }
  }

  get(key) {
    return this.map.get(key) ?? null;
  }

  set(key, value) {
    this.map.set(key, value);
    this.flush();
  }

  delete(key) {
    if (this.map.delete(key)) this.flush();
  }

  size() {
    return this.map.size;
  }

  flush() {
    // Writes are rare (one per new lookup) and small; write synchronously so
    // the cache is immediately consistent across restarts.
    try {
      const obj = Object.fromEntries(this.map);
      fs.writeFileSync(this.file, JSON.stringify(obj), 'utf8');
    } catch (error) {
      console.error('[cache] write failed:', this.file, error?.message);
    }
  }
}
