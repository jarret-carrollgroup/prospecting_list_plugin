/**
 * Deterministic math for the classifier. No network, no GIS — pure functions over CRS
 * structure fields plus the zoning resolved by the adapter.
 */
const EARTH_MILES = 3958.8;

function median(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function haversineMiles(lat1, lon1, lat2, lon2) {
  const p = Math.PI / 180;
  const a = 0.5 - Math.cos((lat2 - lat1) * p) / 2 +
    Math.cos(lat1 * p) * Math.cos(lat2 * p) * (1 - Math.cos((lon2 - lon1) * p)) / 2;
  return 2 * EARTH_MILES * Math.asin(Math.sqrt(a));
}

/**
 * For each record, the median heated sqft of all IMPROVED records (sqft > 0) whose
 * centroid is within radiusMiles. Returns Map<index, median|null>. A record with no
 * coordinates, or no improved neighbors, gets null. Ephemeral — never stored.
 */
export function radiusMedianSqft(records, radiusMiles = 1.0,
  latKey = "_lat", lonKey = "_lon", sqftKey = "heated_sqft") {
  const pts = records.map((r) => {
    const lat = parseFloat(r[latKey]);
    const lon = parseFloat(r[lonKey]);
    const sf = parseFloat(r[sqftKey]);
    return {
      lat: Number.isFinite(lat) ? lat : null,
      lon: Number.isFinite(lon) ? lon : null,
      sf: Number.isFinite(sf) ? sf : 0,
    };
  });

  const out = new Map();
  pts.forEach((pt, i) => {
    if (pt.lat === null || pt.lon === null) { out.set(i, null); return; }
    const neighbors = [];
    for (const q of pts) {
      if (q.lat !== null && q.sf > 0 && haversineMiles(pt.lat, pt.lon, q.lat, q.lon) <= radiusMiles) {
        neighbors.push(q.sf);
      }
    }
    out.set(i, neighbors.length ? median(neighbors) : null);
  });
  return out;
}

/** Primary-structure sqft as a fraction of the neighborhood median (0-1+). */
export function pctOfMedian(sqft, medianVal) {
  if (!medianVal || medianVal <= 0) return null;
  const n = parseFloat(sqft);
  if (!Number.isFinite(n)) return null;
  return Math.round((n / medianVal) * 1000) / 1000;
}

/**
 * Ownership tenure in years. Accepts 'MM/DD/YYYY', ISO 'YYYY-MM-DD', or a 4-digit year.
 * Returns null if unparseable.
 */
export function tenureYears(lastSaleDate, today = null) {
  if (!lastSaleDate) return null;
  const s = String(lastSaleDate).trim();
  const now = today || new Date();
  let yr = null;
  if (s.includes("/")) {
    const parts = s.split("/");
    if (parts.length === 3 && parts[parts.length - 1].length === 4) yr = parseInt(parts[parts.length - 1], 10);
  } else if (s.includes("-") && s.length >= 4) {
    const y = parseInt(s.slice(0, 4), 10);
    yr = Number.isNaN(y) ? null : y;
  } else if (/^\d{4}$/.test(s)) {
    yr = parseInt(s, 10);
  }
  if (!yr) return null;
  return now.getFullYear() - yr;
}

export function yearBuiltInt(yearBuilt) {
  const y = parseInt(parseFloat(yearBuilt), 10);
  if (!Number.isFinite(y)) return null;
  return y > 1700 && y <= new Date().getFullYear() ? y : null;
}

/**
 * Estimated lot/unit yield. Prefer min-lot (acreage / minLotAc); else density
 * (acreage * density). Returns an int floor, or null if neither input is available.
 */
export function subdivisionYield(acreage, minLotAc = null, densityDuAc = null) {
  const ac = parseFloat(acreage);
  if (!Number.isFinite(ac) || ac <= 0) return null;
  if (minLotAc) return Math.floor(ac / parseFloat(minLotAc));
  if (densityDuAc) return Math.floor(ac * parseFloat(densityDuAc));
  return null;
}

export function isTeardownSignal(improvementValue, threshold = 20000) {
  const v = parseFloat(improvementValue || 0);
  if (!Number.isFinite(v)) return false;
  return v <= threshold;
}
