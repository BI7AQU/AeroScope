/**
 * Airline logos bundled at build time (no runtime network access).
 *
 * Sources:
 * - SVG icons: soaring-symbols (MIT), 12 major carriers
 * - PNG icons: Kiwi.com public CDN + Jxck-S/airline-logos collection, the rest
 *
 * import.meta.glob is resolved by Vite at build time, so every logo below
 * ships inside dist/ and works fully offline.
 */
const files = import.meta.glob('../assets/airlines/*.{svg,png}', {
  eager: true,
  query: '?url',
  import: 'default',
});

const BY_IATA = Object.freeze(
  Object.fromEntries(
    Object.entries(files).map(([path, url]) => {
      const code = path.split('/').pop().replace(/\.(svg|png)$/, '').toUpperCase();
      return [code, url];
    }),
  ),
);

/** Local asset URL for an IATA airline code, or null when not bundled. */
export function airlineLogoUrl(iata) {
  if (!iata || typeof iata !== 'string') return null;
  return BY_IATA[iata.toUpperCase()] || null;
}
