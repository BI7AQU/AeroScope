import fs from 'node:fs';
import path from 'node:path';

/**
 * Offline airport dataset: large/medium airports in China (incl. Hong Kong,
 * Macao, Taiwan) with runway geometry, generated once from the public-domain
 * OurAirports data into server/data/airports.json so the map layer works
 * without any network access.
 */
export class AirportService {
  constructor({ dataFile } = {}) {
    this.airports = [];
    this.runwayCount = 0;
    try {
      const raw = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
      this.airports = Array.isArray(raw.airports) ? raw.airports : [];
      this.runwayCount = this.airports.reduce((sum, a) => sum + (a.runways?.length || 0), 0);
    } catch (error) {
      console.warn('[airports] dataset unavailable:', error?.message);
    }
  }

  get ready() {
    return this.airports.length > 0;
  }

  /**
   * Airports inside a bounding box (WGS-84, padded). Runway arrays are only
   * attached when `withRunways` is true to keep zoomed-out payloads small.
   */
  inBbox({ minLat, minLon, maxLat, maxLon, withRunways = false, limit = 400 } = {}) {
    if (!this.ready) return [];
    const result = [];
    for (const ap of this.airports) {
      if (ap.lat < minLat || ap.lat > maxLat || ap.lon < minLon || ap.lon > maxLon) continue;
      result.push(withRunways ? ap : { ...ap, runways: undefined });
      if (result.length >= limit) break;
    }
    return result;
  }
}
