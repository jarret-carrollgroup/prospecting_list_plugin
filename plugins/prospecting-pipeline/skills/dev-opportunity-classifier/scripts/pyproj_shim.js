/**
 * Tiny self-contained lon/lat -> Web Mercator (EPSG:3857 / ESRI 102100) transform so the
 * Thompson's Station adapter (which expects inSR=102100) has no external CRS dependency.
 */
const R = 6378137.0;
const rad = (d) => (d * Math.PI) / 180;

export function lonlatToWebmerc(lon, lat) {
  const x = R * rad(lon);
  const y = R * Math.log(Math.tan(Math.PI / 4 + rad(lat) / 2));
  return [x, y];
}
