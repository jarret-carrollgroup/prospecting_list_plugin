/**
 * Routing: geocode an address to a centroid, then decide which jurisdiction adapter
 * to use via the authoritative incorporated-areas test. Mailing city is NOT trusted.
 *
 * Uses Node's built-in fetch (Node 18+) — no `requests`/axios dependency.
 */
const GEOCODER =
  "https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates";

// Williamson County incorporated-areas polygon layer (NAME field).
const WILLIAMSON_INCORP =
  "https://services8.arcgis.com/hkhKI6Qq7rjvBjZU/arcgis/rest/services/CountyMap_gdb/FeatureServer/2";
// Spring Hill straddles Maury + Williamson, so it has its own city-limits layer.
const SPRING_HILL_CITY_LIMITS =
  "https://services1.arcgis.com/tF0XsRR9ptiKNVW2/arcgis/rest/services/City_Limits_view/FeatureServer/2";

const TIMEOUT = 25000;

async function getJson(url, params) {
  const u = new URL(url);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT);
  try {
    const res = await fetch(u, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${u.origin}${u.pathname}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Return [lon, lat] for an address, or null if not found. */
export async function geocode(address) {
  const data = await getJson(GEOCODER, { f: "json", singleLine: address, maxLocations: 1, outFields: "*" });
  const cands = data.candidates || [];
  if (!cands.length) return null;
  const loc = cands[0].location;
  return [loc.x, loc.y];
}

/** Run an ArcGIS point-intersect query, return the first attributes object or null. */
async function pointQuery(layerUrl, lon, lat, outFields = "*", inSr = 4326) {
  const data = await getJson(layerUrl + "/query", {
    geometry: `${lon},${lat}`,
    geometryType: "esriGeometryPoint",
    inSR: inSr,
    spatialRel: "esriSpatialRelIntersects",
    outFields,
    returnGeometry: "false",
    f: "json",
  });
  const feats = data.features || [];
  return feats.length ? feats[0].attributes : null;
}

/** Return the incorporated-area NAME the point falls in, or null (unincorporated). */
export async function incorporatedNameWilliamson(lon, lat) {
  const attrs = await pointQuery(WILLIAMSON_INCORP, lon, lat, "NAME");
  if (!attrs) return null;
  const name = (attrs.NAME || "").trim().toUpperCase();
  return name || null;
}

/** True if the point is inside Spring Hill city limits (covers both counties). */
export async function inSpringHill(lon, lat) {
  const attrs = await pointQuery(SPRING_HILL_CITY_LIMITS, lon, lat, "*");
  return attrs !== null;
}

const WILLIAMSON_CITY_TO_ADAPTER = {
  BRENTWOOD: "brentwood",
  FRANKLIN: "franklin",
  NOLENSVILLE: "nolensville",
  "THOMPSONS STATION": "thompsons_station",
  "SPRING HILL": "spring_hill",
};

/**
 * Decide the adapter key for a centroid.
 *
 * countyHint: optional "davidson" | "williamson". If davidson, route there directly.
 * Returns one of: davidson, brentwood, franklin, nolensville, thompsons_station,
 * spring_hill, unincorporated_williamson.
 */
export async function route(lon, lat, countyHint = null) {
  if (countyHint === "davidson") return "davidson";

  // Spring Hill straddles counties — test its own limits first.
  if (await inSpringHill(lon, lat)) return "spring_hill";

  const name = await incorporatedNameWilliamson(lon, lat);
  if (name && name in WILLIAMSON_CITY_TO_ADAPTER) return WILLIAMSON_CITY_TO_ADAPTER[name];

  // Not in any incorporated Williamson city. May still be in the Nolensville UGB —
  // the nolensville adapter re-checks the UGB. Default: unincorporated Williamson.
  return "unincorporated_williamson";
}
