/**
 * GIS adapters, one per jurisdiction.
 *
 * Each jurisdiction has:
 *   decode<J>(zoneCode)  -> ParcelZoning  (PURE, no network — the decode tables; testable offline)
 *   fetch<J>(lon, lat)   -> [zoneCode, acreage, extra]  (LIVE point queries, async)
 *
 * The decision tree in classify.js consumes the normalized ParcelZoning object. Keeping decode
 * separate from fetch means the real IP (the per-district min-lot / density / mixed-use tables)
 * is testable without hitting the network.
 *
 * ParcelZoning fields:
 *   legal_zoning, kind ("mixed_use"|"residential"|"open_space"|"agricultural"|"commercial"
 *   |"industrial"|"planned"|"unknown"), min_lot_ac, density_du_ac, is_mixed_use, is_planned,
 *   plan_of_record, overlay, future_intent, notes[]
 */
import { lonlatToWebmerc } from "./pyproj_shim.js";

const TIMEOUT = 25000;
const SQFT_PER_AC = 43560.0;

export function pz(legalZoning, kind, {
  min_lot_ac = null, density_du_ac = null, is_mixed_use = false, is_planned = false,
  plan_of_record = null, overlay = null, future_intent = null, notes = null,
} = {}) {
  return {
    legal_zoning: legalZoning, kind, min_lot_ac, density_du_ac, is_mixed_use, is_planned,
    plan_of_record, overlay, future_intent, notes: notes || [],
  };
}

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

async function pointQuery(layerUrl, lon, lat, outFields = "*", inSr = 4326) {
  const data = await getJson(layerUrl + "/query", {
    geometry: `${lon},${lat}`, geometryType: "esriGeometryPoint", inSR: inSr,
    spatialRel: "esriSpatialRelIntersects", outFields, returnGeometry: "false", f: "json",
  });
  const feats = data.features || [];
  return feats.length ? feats[0].attributes : null;
}

const num = (v) => {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : null;
};

// ---------------------------------------------------------------------------
// DAVIDSON / METRO NASHVILLE
// Nashville R/RS districts encode the min lot size in the numeric suffix (sqft).
// ---------------------------------------------------------------------------
const DAVIDSON_BASE = "https://maps.nashville.gov/arcgis/rest/services/Zoning_Landuse/Zoning/MapServer/14";
const DAVIDSON_PARCELS = "https://maps.nashville.gov/arcgis/rest/services/Cadastral/Parcels/MapServer/0";

const DAV_MIXED = new Set(["MUN", "MUL", "MUG", "MUI", "MUN-A", "MUL-A", "MUG-A",
  "CL", "CS", "CA", "CF", "CN", "CC", "CT", "ON", "OL", "OG", "OR", "OP", "DTC", "DT"]);
const DAV_INDUSTRIAL = new Set(["IWD", "IR", "IG", "IND"]);
const DAV_AG = new Set(["AG", "AR2A"]);

export function decodeDavidson(zoneCode) {
  const z = (zoneCode || "").trim().toUpperCase();
  if (DAV_MIXED.has(z)) return pz(z, "mixed_use", { is_mixed_use: true });
  if (DAV_INDUSTRIAL.has(z)) return pz(z, "industrial");
  if (z.startsWith("SP")) {
    return pz(z, "planned", {
      is_planned: true, plan_of_record: "Metro Specific Plan (SP) — plan of record",
      notes: ["SP density/use from the adopted Specific Plan — manual review."],
    });
  }
  if (DAV_AG.has(z)) return pz(z, "agricultural", { min_lot_ac: 2.0 });
  let m = z.match(/^(R|RS)-?(\d+(?:\.\d+)?)/);
  if (m) return pz(z, "residential", { min_lot_ac: (parseFloat(m[2]) * 1000) / SQFT_PER_AC });
  m = z.match(/^RM-?(\d+(?:\.\d+)?)/);
  if (m) return pz(z, "residential", { density_du_ac: parseFloat(m[1]) });
  return pz(z, "unknown", { notes: ["Davidson district not in decode table."] });
}

export async function fetchDavidson(lon, lat) {
  const zattr = await pointQuery(DAVIDSON_BASE, lon, lat, "ZONE_DESC");
  const pattr = await pointQuery(DAVIDSON_PARCELS, lon, lat, "Acres,APN");
  const zone = zattr ? zattr.ZONE_DESC : null;
  const acreage = pattr && pattr.Acres ? num(pattr.Acres) : null;
  return [zone, acreage, {}];
}

// ---------------------------------------------------------------------------
// UNINCORPORATED WILLIAMSON
// ---------------------------------------------------------------------------
const WILL_ZONING = "https://services8.arcgis.com/hkhKI6Qq7rjvBjZU/arcgis/rest/services/CountyMap_gdb/FeatureServer/15";
const WILL_PARCELS = "https://services8.arcgis.com/hkhKI6Qq7rjvBjZU/arcgis/rest/services/Parcels/FeatureServer/0";

const WILL_MINLOT_AC = {
  A: 15.0, "RP-5": 5.0, "RD-5": 5.0, "RP-1": 1.0, "RD-1": 1.0,
  SIC: 1.0, "MGA-1": 1.0,
  "MGA-H": 20000 / SQFT_PER_AC, H: 20000 / SQFT_PER_AC,
  "TCA-4": 0.5,
};
const WILL_COMMERCIAL = new Set(["GC", "CC", "NC", "OI"]);

export function decodeUnincorporatedWilliamson(zoneCode) {
  const z = (zoneCode || "").trim().toUpperCase();
  if (z === "AV") {
    return pz(z, "planned", {
      is_planned: true, plan_of_record: "Arrington Village SAP (AV) — adopted Mar 2025",
      notes: ["AV dimensional standards manual review; no public sewer, poor septic soils, 100-yr floodplain S of SR 96."],
    });
  }
  if (WILL_COMMERCIAL.has(z)) return pz(z, "commercial", { is_mixed_use: true });
  if (z in WILL_MINLOT_AC) return pz(z, "residential", { min_lot_ac: WILL_MINLOT_AC[z] });
  return pz(z, "unknown", { notes: ["Williamson district not decoded — add to min-lot table."] });
}

export async function fetchUnincorporatedWilliamson(lon, lat) {
  const zattr = await pointQuery(WILL_ZONING, lon, lat, "*");
  const pattr = await pointQuery(WILL_PARCELS, lon, lat, "AC,SQFT_ASSES,IMP_VAL,OWNER_1");
  let zone = null;
  if (zattr) {
    for (const k of ["ZONING", "ZONE", "ZONE_CODE", "ZONECODE", "DISTRICT"]) {
      if (zattr[k]) { zone = zattr[k]; break; }
    }
  }
  const acreage = pattr && pattr.AC ? num(pattr.AC) : null;
  return [zone, acreage, { parcel: pattr || {} }];
}

// ---------------------------------------------------------------------------
// BRENTWOOD
// ---------------------------------------------------------------------------
const BRENT_ZONING = "https://maps.brentwoodtn.gov/arcgis/rest/services/Datasets/AdministrativeAreas/MapServer/9";
const BRENT_PARCELS = "https://maps.brentwoodtn.gov/arcgis/rest/services/Datasets/LandRecords/MapServer/2";

const BRENT_MINLOT_AC = { AR: 3.0, "R-1": 2.0, "R-2": 1.0 };
const BRENT_MIXED = new Set(["C-1", "C-2", "C-3", "C-4"]); // C-4 Town Center is the most mixed-use

export function decodeBrentwood(zoneCode) {
  const z = (zoneCode || "").trim().toUpperCase();
  if (z === "OSRD") {
    return pz(z, "residential", {
      min_lot_ac: 1.0,
      notes: ["OSRD clustered — yield governed by open-space set-aside, verify plan."],
    });
  }
  if (BRENT_MIXED.has(z)) return pz(z, "commercial", { is_mixed_use: true });
  if (z in BRENT_MINLOT_AC) return pz(z, "residential", { min_lot_ac: BRENT_MINLOT_AC[z] });
  return pz(z, "unknown", { notes: ["Brentwood district not decoded."] });
}

export async function fetchBrentwood(lon, lat) {
  const zattr = await pointQuery(BRENT_ZONING, lon, lat, "Zoning");
  const pattr = await pointQuery(BRENT_PARCELS, lon, lat, "*");
  const zone = zattr ? zattr.Zoning : null;
  let acreage = null;
  if (pattr) {
    for (const k of ["Acres", "ACRES", "CALC_ACRE", "GIS_ACRES"]) {
      if (pattr[k]) { acreage = num(pattr[k]); break; }
    }
  }
  return [zone, acreage, {}];
}

// ---------------------------------------------------------------------------
// FRANKLIN
// ---------------------------------------------------------------------------
const FRANK_PARCELS = "https://services1.arcgis.com/du2kAhlOU8gWyWb5/arcgis/rest/services/Parcels_ZoningMap/FeatureServer/0";
const FRANK_BASE = "https://services1.arcgis.com/du2kAhlOU8gWyWb5/arcgis/rest/services/ZoningBaseDistricts_Old/FeatureServer/0";
const FRANK_DESIGN = "https://services1.arcgis.com/du2kAhlOU8gWyWb5/arcgis/rest/services/Design_Concepts/FeatureServer/0";

const FRANK_MINLOT_SF = { "R-1": 20000, "R-2": 15000, "R-3": 9000, "R-4": 7500, "R-5": 6000, "R-6": 5000 };
const FRANK_COMMERCIAL = new Set(["CC", "GC", "OR", "CI"]);
// Design concepts that ARE mixed-use (adopted regulatory map -> counts):
const FRANK_MIXED_DC = new Set(["FD", "MS", "NMU"]);
// Design concepts that are residential (NOT a mixed-use trigger): MR, CR, NG

export function decodeFranklin(zoneCode, designConcept = null) {
  const z = (zoneCode || "").trim().toUpperCase();
  const dc = (designConcept || "").trim().toUpperCase();
  if (FRANK_MIXED_DC.has(dc)) return pz(z || dc, "mixed_use", { is_mixed_use: true, overlay: `Envision design concept ${dc}` });
  if (FRANK_COMMERCIAL.has(z)) return pz(z, "commercial", { is_mixed_use: true });
  if (z in FRANK_MINLOT_SF) {
    const out = pz(z, "residential", { min_lot_ac: FRANK_MINLOT_SF[z] / SQFT_PER_AC });
    if (dc) out.future_intent = `Envision design concept ${dc} (residential — upside)`;
    return out;
  }
  if (!z && dc) {
    return pz(dc, "residential", {
      future_intent: `Envision design concept ${dc}`,
      notes: ["Base ZONECLASS null (outer/annexed) — confirm base district."],
    });
  }
  return pz(z, "unknown", { notes: ["Franklin district not decoded."] });
}

export async function fetchFranklin(lon, lat) {
  const zattr = await pointQuery(FRANK_BASE, lon, lat, "ZONECLASS");
  const dattr = await pointQuery(FRANK_DESIGN, lon, lat, "DCABBREV,DEFINITION");
  const pattr = await pointQuery(FRANK_PARCELS, lon, lat, "CALC_ACRE,PROP_STREE");
  const zone = zattr ? zattr.ZONECLASS : null;
  const dc = dattr ? dattr.DCABBREV : null;
  const acreage = pattr && pattr.CALC_ACRE ? num(pattr.CALC_ACRE) : null;
  return [zone, acreage, { design_concept: dc }];
}

// ---------------------------------------------------------------------------
// NOLENSVILLE (town WFS; for INCORPORATED parcels legal zoning = town CD)
// ---------------------------------------------------------------------------
const NOLEN_WFS = "https://nolensvilletn.interactivegis.com/geoserver/nolensvilletn/wfs";

const NOLEN_DENSITY = { "CD-2L": 0.5, "CD-2": 1.1, "CD-3L": 2.0, "CD-3": 4.0, "CD-4HV": 6.0, "CD-4": 12.0, "CD-4C": 2.0 };
const NOLEN_MIXED = new Set(["CD-4", "CD-4HV", "CD-4C", "CD-OI"]);

export function decodeNolensville(zoneCode, inMainStreetOverlay = false) {
  const z = (zoneCode || "").trim().toUpperCase();
  if (z === "CD-1") {
    return pz(z, "open_space", { notes: ["CD-1 open space/conservation — Subdivision suppressed; constrained."] });
  }
  if (z === "CDH") {
    return pz(z, "residential", { density_du_ac: null, notes: ["CDH hamlet holding — verify plan before yield."] });
  }
  if (inMainStreetOverlay || NOLEN_MIXED.has(z)) {
    const ov = inMainStreetOverlay ? "Main Street Village overlay" : null;
    return pz(z, "mixed_use", { is_mixed_use: true, overlay: ov, density_du_ac: NOLEN_DENSITY[z] ?? null });
  }
  if (z in NOLEN_DENSITY) return pz(z, "residential", { density_du_ac: NOLEN_DENSITY[z] });
  return pz(z, "unknown", { notes: ["Nolensville CD district not decoded."] });
}

/** WFS GetFeature with a tiny bbox (GetFeatureInfo is broken on this server). */
async function wfsPoint(layer, lon, lat, prop) {
  const d = 0.00002; // ~2m
  const bbox = `${lon - d},${lat - d},${lon + d},${lat + d},EPSG:4326`;
  const data = await getJson(NOLEN_WFS, {
    service: "WFS", version: "2.0.0", request: "GetFeature",
    typeName: `nolensvilletn:${layer}`, outputFormat: "application/json",
    bbox, srsName: "EPSG:4326",
  });
  const feats = data.features || [];
  return feats.length ? feats[0].properties[prop] : null;
}

export async function fetchNolensville(lon, lat) {
  const zone = await wfsPoint("new_zoning", lon, lat, "new_zone");
  const inMsv = (await wfsPoint("overlay_main_street_village", lon, lat, "id")) !== null;
  // acreage not on this WFS reliably; caller backfills from county parcels if needed
  return [zone, null, { in_main_street_overlay: inMsv }];
}

// ---------------------------------------------------------------------------
// THOMPSON'S STATION
// ---------------------------------------------------------------------------
const TS_ZONING = "https://services5.arcgis.com/87JVFQUjjFiLK0OL/arcgis/rest/services/Public_Zoning_Map/FeatureServer/284";

const TS_DENSITY = { T2: 0.125, D1: 1.0, D2: 1.5, D3: 3.0, T3: 3.0, NC: 12.0 };
const TS_MIXED = new Set(["T4", "T4O", "T5", "NC", "CC"]);
const TS_PLANNED = new Set(["TC", "SP", "PN"]);
const TS_PDP = new Set(["D2", "D3", "T3", "T4", "T4O", "T5"]);

export function decodeThompsonsStation(zoneCode) {
  const z = (zoneCode || "").trim().toUpperCase();
  if (TS_PLANNED.has(z)) {
    const full = z === "TC" ? "Transect Community" : z;
    return pz(z, "planned", {
      is_planned: true, plan_of_record: `${full} planned district (plan of record / manual review)`,
      notes: ["Density/use from approved Planned District plan — not in GIS."],
    });
  }
  if (TS_MIXED.has(z)) {
    const out = pz(z, "mixed_use", { is_mixed_use: true, density_du_ac: TS_DENSITY[z] ?? null });
    out.notes.push("Sewer is a hard gate (much of TS unsewered); confirm SAL.");
    return out;
  }
  if (z in TS_DENSITY) {
    const out = pz(z, "residential", { density_du_ac: TS_DENSITY[z] });
    if (TS_PDP.has(z)) out.notes.push("PDP (Planned Development Plan) mandatory — can't plat by-right at scale.");
    out.notes.push("Sewer is a hard gate (much of TS unsewered); confirm SAL.");
    return out;
  }
  return pz(z, "unknown", { notes: ["TS district not decoded."] });
}

export async function fetchThompsonsStation(lon, lat) {
  // TS service expects Web Mercator (102100).
  const [x, y] = lonlatToWebmerc(lon, lat);
  const zattr = await pointQuery(TS_ZONING, x, y, "Zoning_Class,Zoning,Zoning_Full_Class,parcel_id", 102100);
  let zone = null;
  if (zattr) zone = zattr.Zoning_Class || zattr.Zoning;
  // acreage from county parcels (TS parcel_id matches county GISLINK)
  return [zone, null, { zattr: zattr || {} }];
}

// ---------------------------------------------------------------------------
// SPRING HILL (straddles Maury + Williamson)
// ---------------------------------------------------------------------------
const SH_ZONING = "https://services1.arcgis.com/tF0XsRR9ptiKNVW2/arcgis/rest/services/Zoning_Spring_Hill_view/FeatureServer/2";

const SH_PLANNED = new Set(["PZD", "TND", "PUD", "PD"]);
const SH_COMMERCIAL = new Set(["C-2", "C-3", "C-4", "C-5"]);
// Per-district min-lot table for AG + R-1..R-6 is an encode-once gap (Camiros UDC Article 4).
const SH_MINLOT_AC = {}; // TODO: encode from full UDC Article 4 dimensional table

export function decodeSpringHill(zoneCode) {
  const z = (zoneCode || "").trim().toUpperCase();
  if (SH_PLANNED.has(z)) {
    return pz(z, "planned", {
      is_planned: true, is_mixed_use: true,
      plan_of_record: `${z} planned district (plan of record / manual review)`,
      notes: ["Per-parcel yield from the planned-district Standards Book — manual review."],
    });
  }
  if (SH_COMMERCIAL.has(z)) return pz(z, "commercial", { is_mixed_use: true });
  if (z === "AG") {
    return pz(z, "agricultural", {
      min_lot_ac: SH_MINLOT_AC.AG ?? null,
      notes: ["AG: PDs prohibited, by-right SF contested (Ord 21-21 failed) — needs AG->residential rezone."],
    });
  }
  if (z.startsWith("R-")) {
    return pz(z, "residential", {
      min_lot_ac: SH_MINLOT_AC[z] ?? null,
      notes: SH_MINLOT_AC[z] ? [] : ["Min lot from Camiros UDC Article 4 — encode once for yield."],
    });
  }
  return pz(z, "unknown", { notes: ["Spring Hill district not decoded."] });
}

export async function fetchSpringHill(lon, lat) {
  const zattr = await pointQuery(SH_ZONING, lon, lat, "Zone,Label,Overlay,Ord_Res");
  let zone = null;
  if (zattr) zone = zattr.Zone || zattr.Label;
  return [zone, null, { zattr: zattr || {} }];
}

// Dispatch tables ----------------------------------------------------------
export const DECODE = {
  davidson: decodeDavidson,
  unincorporated_williamson: decodeUnincorporatedWilliamson,
  brentwood: decodeBrentwood,
  franklin: decodeFranklin,
  nolensville: decodeNolensville,
  thompsons_station: decodeThompsonsStation,
  spring_hill: decodeSpringHill,
};
export const FETCH = {
  davidson: fetchDavidson,
  unincorporated_williamson: fetchUnincorporatedWilliamson,
  brentwood: fetchBrentwood,
  franklin: fetchFranklin,
  nolensville: fetchNolensville,
  thompsons_station: fetchThompsonsStation,
  spring_hill: fetchSpringHill,
};
