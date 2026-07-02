#!/usr/bin/env node
/**
 * Dev-Opportunity Classifier — CSV in, CSV out.
 *
 * Reads a CRS export (auto-detects and skips the metadata preamble), resolves LEGAL zoning +
 * acreage from GIS (or pre-supplied columns in offline mode), runs the ordered decision tree,
 * and appends three columns keyed on Parcel ID:
 *     "Opportunity Type"  "Opportunity Type Reason"  "Percentage of Neighborhood Median Sqft"
 *
 * Usage:
 *   node classify.js input.csv output.csv [--county williamson|davidson] [--radius 1.0]
 *   node classify.js input.csv output.csv --offline   # use adapter/gis_zoning/gis_acreage cols
 *
 * Decision tree (stop at first match):
 *   1 Mixed Use     legal mixed-use zoning / adopted overlay-or-design-concept / mixed-use planned dist
 *   2 Subdivision   residential or (optimistic) agricultural, estimated yield > 4 lots
 *   3 Infill        not a subdivision AND ALL THREE of: sqft < 75% of 1-mi median, built before 2010,
 *                   tenure >= 20 yr   (changed from any-one; every signal must be present)
 *   4 Owner Occupant residual
 *   (Manual Review) reserved 5th value for genuine data gaps (unknown zoning, planned district
 *                   with no published plan of record)
 *
 * Requires Node 18+ (built-in fetch); no npm install.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import * as GA from "./gis_adapters.js";
import * as M from "./metrics.js";
import * as R from "./routing.js";

// internal name -> output (display-label) header
export const OUT_FIELDS = [
  ["opportunity_type", "Opportunity Type"],
  ["opportunity_type_reason", "Opportunity Type Reason"],
  ["percentage_of_neighborhood_median_sqft", "Percentage of Neighborhood Median Sqft"],
];

const INFILL_PCT = 0.75;
const INFILL_YEAR = 2010;
const INFILL_TENURE = 20;
const SUBDIVISION_MIN_LOTS = 4;      // must EXCEED this -> 5+ lots
const AG_OPTIMISTIC_MIN_LOT_AC = 1.0; // treat AG optimistically as if we can subdivide

// CRS export column -> internal field (kept for reference; matches classify.py).
export const CRS_MAP = {
  "Parcel ID": "parcel_id",
  "Total Square Footage": "heated_sqft",
  "Year Built": "year_built",
  "Last Sale Date": "last_sale_date",
  "Improvement Value": "improvement_value",
  "Land Value": "land_value",
  Subdivision: "subdivision",
  "Land Use": "land_use",
};

// number formatting to mirror Python's %g / %.2g
const gfmt = (x) => Number(x).toString();
const sig2 = (x) => Number(Number(x).toPrecision(2)).toString();

/** First non-empty value among the given (case-insensitive) column names, else "". */
export function f(row, ...names) {
  const low = {};
  for (const [k, v] of Object.entries(row)) low[k.toLowerCase()] = v;
  for (const nm of names) {
    const key = nm.toLowerCase();
    if (key in low && low[key] !== null && low[key] !== "") return low[key];
  }
  return "";
}

// --- self-contained CSV reader (keeps this skill independent of crs-list-processing) ---
function parseCsv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const records = [];
  let field = "", row = [], inQuotes = false, i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } inQuotes = false; i++; continue; }
      field += ch; i++; continue;
    }
    if (ch === '"') { inQuotes = true; i++; continue; }
    if (ch === ",") { row.push(field); field = ""; i++; continue; }
    if (ch === "\r") { if (text[i + 1] === "\n") i++; row.push(field); field = ""; records.push(row); row = []; i++; continue; }
    if (ch === "\n") { row.push(field); field = ""; records.push(row); row = []; i++; continue; }
    field += ch; i++;
  }
  if (field !== "" || row.length > 0) { row.push(field); records.push(row); }
  return records;
}

/** Load a CRS export or a plain CSV. Returns { rows, header }. Auto-skips CRS preamble. */
export function loadCsv(path) {
  const raw = parseCsv(readFileSync(path, "utf8"));
  if (!raw.length) return { rows: [], header: [] };
  let hdrIdx = 0;
  for (let i = 0; i < Math.min(raw.length, 60); i++) {
    if (raw[i].includes("Parcel ID") && raw[i].length > 8) { hdrIdx = i; break; }
  }
  const header = raw[hdrIdx];
  const rows = [];
  for (const r of raw.slice(hdrIdx + 1)) {
    if (!r.some((c) => (c || "").trim() !== "")) continue;
    const o = {};
    header.forEach((h, j) => { o[h] = r[j] !== undefined ? r[j] : ""; });
    rows.push(o);
  }
  return { rows, header };
}

export function buildAddress(row) {
  return [
    f(row, "Property Address", "address"),
    f(row, "Property City"),
    `${f(row, "Property State")} ${f(row, "Property Zip")}`.trim(),
  ].filter((p) => p).join(", ");
}

/** Return [adapterKey, parcelZoning, acreage]. Uses row._lat / row._lon if present. Async. */
export async function resolveZoning(row, live) {
  const adapter = (f(row, "adapter") || "").trim().toLowerCase() || null;

  if (!live) {
    const zone = f(row, "gis_zoning");
    const acRaw = f(row, "gis_acreage");
    const acreage = acRaw ? parseFloat(acRaw) : null;
    if (adapter === "franklin") {
      return [adapter, GA.DECODE.franklin(zone, f(row, "design_concept") || null), acreage];
    }
    if (adapter === "nolensville") {
      const inMsv = ["1", "true", "yes"].includes(String(f(row, "in_main_street_overlay")).toLowerCase());
      return [adapter, GA.DECODE.nolensville(zone, inMsv), acreage];
    }
    if (!(adapter in GA.DECODE)) {
      return [adapter, GA.pz(zone, "unknown", { notes: ["No adapter for offline decode."] }), acreage];
    }
    return [adapter, GA.DECODE[adapter](zone), acreage];
  }

  // LIVE
  let lon, lat;
  const rlat = f(row, "_lat"), rlon = f(row, "_lon");
  if (rlat && rlon) { lon = parseFloat(rlon); lat = parseFloat(rlat); }
  else {
    const c = await R.geocode(buildAddress(row));
    if (!c) return [null, GA.pz(null, "unknown", { notes: ["Geocode failed."] }), null];
    [lon, lat] = c;
  }
  const countyHint = (f(row, "county_hint") || "").toLowerCase() || null;
  const key = adapter || (await R.route(lon, lat, countyHint));
  const [zone, acreage, extra] = await GA.FETCH[key](lon, lat);
  if (key === "franklin") return [key, GA.DECODE.franklin(zone, extra.design_concept), acreage];
  if (key === "nolensville") return [key, GA.DECODE.nolensville(zone, extra.in_main_street_overlay || false), acreage];
  return [key, GA.DECODE[key](zone), acreage];
}

/** Run the ordered tree. Return [bucket, pct, reason]. Pure. */
export function classifyRecord(row, parcelZoning, acreage, median) {
  const p = parcelZoning;
  const notes = [...(p.notes || [])];
  const legal = p.legal_zoning || "?";

  // Data gap -> reserved Manual Review.
  if (p.kind === "unknown") {
    return ["Manual Review", null, (`Zoning could not be resolved (${legal}). ` + notes.join(" ")).trim()];
  }

  // 1) MIXED USE
  if (p.is_mixed_use) {
    const basis = p.overlay ? `adopted overlay/concept: ${p.overlay}`
      : p.is_planned ? `planned district ${legal}`
        : `legal zoning ${legal}`;
    let reason = `Mixed Use by ${basis} — by-right, not a future-plan guess.`;
    if (p.is_planned) reason += ` Per-parcel yield = manual review (plan of record: ${p.plan_of_record}).`;
    if (notes.length) reason += " " + notes.join(" ");
    return ["Mixed Use", null, reason.trim()];
  }

  // Planned but not mixed-use -> reserved Manual Review.
  if (p.is_planned) {
    return ["Manual Review", null,
      (`${legal} planned district — density/use from plan of record, not in GIS. Manual review. ${p.plan_of_record || ""}`).trim()];
  }

  // Open space / conservation -> not a play.
  if (p.kind === "open_space") {
    return ["Owner Occupant", null,
      (`${legal} open-space/conservation — Subdivision suppressed, constrained. ` + notes.join(" ")).trim()];
  }

  // 2) SUBDIVISION (residential, or agricultural treated optimistically)
  const pct = M.pctOfMedian(f(row, "heated_sqft"), median);
  if (p.kind === "residential" || p.kind === "agricultural") {
    let minLot, density, agNote;
    if (p.kind === "agricultural") { minLot = AG_OPTIMISTIC_MIN_LOT_AC; density = null; agNote = "optimistic — assumes AG->residential rezone to ~1-ac lots."; }
    else { minLot = p.min_lot_ac; density = p.density_du_ac; agNote = null; }
    const yld = M.subdivisionYield(acreage, minLot, density);
    if (yld && yld > SUBDIVISION_MIN_LOTS) {
      const mathNote = minLot
        ? `${gfmt(parseFloat(acreage))} ac of ${legal} (${sig2(minLot)}-ac min)`
        : `${gfmt(parseFloat(acreage))} ac of ${legal} (~${gfmt(density)} du/ac)`;
      const ten = M.tenureYears(f(row, "last_sale_date"));
      const tenNote = ten ? ` Owner held ${ten} yrs.` : "";
      const fut = p.future_intent ? ` Town future intent: ${p.future_intent} (upside).` : "";
      let reason = `${mathNote} — yields ~${yld} lots.` + tenNote + fut;
      if (agNote) reason += " " + agNote;
      if (notes.length) reason += " " + notes.join(" ");
      return ["Subdivision", pct, reason.trim()];
    }
  }

  // 3) INFILL (not a subdivision; MUST HIT ALL THREE signals)
  if (p.kind === "residential" || p.kind === "agricultural") {
    const yb = M.yearBuiltInt(f(row, "year_built"));
    const ten = M.tenureYears(f(row, "last_sale_date"));
    const td = M.isTeardownSignal(f(row, "improvement_value"));

    const condSqft = pct !== null && pct <= INFILL_PCT;
    const condYear = yb !== null && yb < INFILL_YEAR;
    const condTenure = ten !== null && ten >= INFILL_TENURE;

    if (condSqft && condYear && condTenure) {
      const sigs = [
        `${f(row, "heated_sqft")} sf vs 1-mi median ${Math.trunc(median)} sf (${Math.trunc(pct * 100)}%)`,
        `built ${yb}`,
        `owner ${ten} yrs`,
      ];
      let reason = sigs.join("; ") + ".";
      if (td) reason += " Teardown-level improvement value.";
      reason += " Value is in the dirt.";
      return ["Infill", pct, reason.trim()];
    }
  }

  // 4) OWNER OCCUPANT
  let reason;
  if (p.kind === "agricultural") reason = `${legal} — works as-is; subdivision needs a rezone. ` + notes.join(" ");
  else if (p.kind === "industrial" || p.kind === "commercial") reason = `${legal} — non-residential, no clear residential play.`;
  else reason = `${legal} — a house that works as a house.`;
  return ["Owner Occupant", pct, reason.trim()];
}

function parseArgs(argv) {
  const a = { offline: false, county: null, radius: 1.0 };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--offline") a.offline = true;
    else if (t === "--county") a.county = argv[++i];
    else if (t === "--radius") a.radius = parseFloat(argv[++i]);
    else pos.push(t);
  }
  a.infile = pos[0];
  a.outfile = pos[1];
  if (!a.infile || !a.outfile) {
    console.error("usage: node classify.js input.csv output.csv [--county williamson|davidson] [--radius 1.0] [--offline]");
    process.exit(2);
  }
  return a;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const live = !args.offline;

  const { rows, header } = loadCsv(args.infile);
  if (args.county) for (const r of rows) r.county_hint = args.county;

  // Pass 1: geocode (live) to get centroids for the radius median.
  if (live) {
    for (const r of rows) {
      if (f(r, "_lat") && f(r, "_lon")) continue;
      let c = null;
      try { c = await R.geocode(buildAddress(r)); } catch { c = null; }
      if (c) { r._lon = c[0]; r._lat = c[1]; }
    }
  }

  const medians = M.radiusMedianSqft(rows, args.radius);

  // Pass 2: resolve zoning + classify.
  const outRows = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    let parcelZoning, acreage;
    try {
      const res = await resolveZoning(row, live);
      parcelZoning = res[1]; acreage = res[2];
    } catch (e) {
      parcelZoning = GA.pz(null, "unknown", { notes: [`GIS error: ${e.message}`] });
      acreage = null;
    }
    const [bucket, pct, reason] = classifyRecord(row, parcelZoning, acreage, medians.get(i));
    const nw = {};
    for (const [k, v] of Object.entries(row)) if (!k.startsWith("_")) nw[k] = v;
    nw["Opportunity Type"] = bucket;
    nw["Opportunity Type Reason"] = reason;
    nw["Percentage of Neighborhood Median Sqft"] = pct !== null ? `${Math.trunc(pct * 100)}%` : "";
    outRows.push(nw);
  }

  const base = (header && header.length ? header : (rows[0] ? Object.keys(rows[0]) : [])).filter((h) => !h.startsWith("_"));
  const fieldnames = [...base, ...OUT_FIELDS.map(([, disp]) => disp)];
  writeCsvOut(args.outfile, fieldnames, outRows);

  const counts = {};
  for (const r of outRows) counts[r["Opportunity Type"]] = (counts[r["Opportunity Type"]] || 0) + 1;
  console.error(`Wrote ${outRows.length} records to ${args.outfile}`);
  console.error("Buckets: " + Object.keys(counts).sort().map((k) => `${k}=${counts[k]}`).join(", "));
}

// local writer (display headers; ignore extras) so this skill needs no shared import
export function writeCsvOut(path, fieldnames, rows) {
  const esc = (v) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const out = [fieldnames.map(esc).join(",")];
  for (const r of rows) out.push(fieldnames.map((k) => esc(r[k] !== undefined ? r[k] : "")).join(","));
  writeFileSync(path, out.join("\r\n") + "\r\n", "utf8");
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  main();
}
