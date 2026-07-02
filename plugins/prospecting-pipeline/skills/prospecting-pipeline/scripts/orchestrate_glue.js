#!/usr/bin/env node
/**
 * orchestrate_glue.js — the one bit of new logic the prospecting pipeline needs.
 *
 * The crs-list-processing scripts (proc2/proc3) and the dev-opportunity-classifier
 * (classify.js) don't know about each other. This glue:
 *
 *   1. Reads classify.js output (CRS rows + an "Opportunity Type" column) and the
 *      proc2 real_estate.csv.
 *   2. Joins the bucket onto each property by minting the SAME stable RE-ID that
 *      proc2 minted (SHA-1 of the normalized property address), so the match keys
 *      are identical by construction.
 *   3. Writes:
 *        - real_estate_bucketed.csv   all RE rows + an "Opportunity Type" column.
 *                                     Feed THIS to proc3 (its bucket-detection
 *                                     aliases include "opportunity type"), so the
 *                                     Enzo sheets split per bucket.
 *        - real_estate_<bucket>.csv   one file per bucket for HubSpot folder 4.
 *
 * No dependencies. The normalize/mint/zip5 helpers below are copied verbatim from
 * crs_common.js ON PURPOSE — duplicating ~15 lines keeps this script decoupled
 * from the crs-list-processing install path (which carries session UUIDs). If you
 * ever change mintReId in crs_common.js, change it here too or the join breaks.
 *
 * Usage:
 *   node orchestrate_glue.js --classified classified.csv \
 *       --real-estate real_estate.csv --out-dir OUT
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

// --- copied from crs_common.js: must stay byte-identical for RE-IDs to match ---
function norm(s) {
  return (s || "").toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
}
function zip5(s) {
  const d = (s || "").replace(/\D/g, "");
  return d ? d.slice(0, 5) : (s || "").trim().slice(0, 5);
}
function normalizeAddress(addr, city = "", state = "", zip_ = "") {
  const parts = [addr || "", city || "", state || "", zip_ ? zip5(zip_) : ""];
  let joined = parts.filter((p) => p).join(" ");
  joined = joined.toUpperCase().replace(/[^A-Za-z0-9 ]/g, "");
  return joined.replace(/\s+/g, " ").trim();
}
function mintReId(addr, city = "", state = "", zip_ = "") {
  const key = normalizeAddress(addr, city, state, zip_);
  const h = createHash("sha1").update(key, "utf8").digest("hex").slice(0, 8).toUpperCase();
  return `RE-${h}`;
}

// Header aliases for the classifier's CRS-derived columns (subset of crs_common).
const ADDR_ALIASES = {
  prop_address: ["property address", "site address", "situs address", "physical address",
    "property street address", "address", "prop address", "situs"],
  prop_city: ["property city", "site city", "situs city", "city", "prop city"],
  prop_state: ["property state", "site state", "situs state", "state", "st", "prop state"],
  prop_zip: ["property zip", "site zip", "situs zip", "zip", "zip code", "zipcode", "prop zip", "postal code"],
};
const BUCKET_HEADERS = ["opportunity type", "dev_opportunity_type", "dev opportunity type", "bucket"];
const OUT_BUCKET_COL = "Opportunity Type";

function resolve(header, aliases) {
  const normHeader = new Map();
  for (const h of header) normHeader.set(norm(h), h);
  for (const alias of aliases) {
    const na = norm(alias);
    if (normHeader.has(na)) return normHeader.get(na);
  }
  return null;
}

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

function readCsv(path) {
  const recs = parseCsv(readFileSync(path, "utf8"));
  if (!recs.length) return { rows: [], header: [] };
  const header = recs[0];
  const rows = [];
  for (const r of recs.slice(1)) {
    if (!r.some((v) => (v || "").trim() !== "")) continue;
    const o = {};
    header.forEach((h, j) => { o[h] = r[j] !== undefined ? r[j] : ""; });
    rows.push(o);
  }
  return { rows, header };
}

function writeCsv(path, fieldnames, rows) {
  const esc = (v) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const out = [fieldnames.map(esc).join(",")];
  for (const r of rows) out.push(fieldnames.map((k) => esc(r[k] !== undefined ? r[k] : "")).join(","));
  writeFileSync(path, out.join("\r\n") + "\r\n", "utf8");
}

function safeSlug(s) {
  const cleaned = (s || "").trim().replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toLowerCase();
  return cleaned || "unbucketed";
}

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--classified") a.classified = argv[++i];
    else if (t === "--real-estate") a.realEstate = argv[++i];
    else if (t === "--out-dir") a.outDir = argv[++i];
  }
  if (!a.classified || !a.realEstate || !a.outDir) {
    console.error("usage: node orchestrate_glue.js --classified classified.csv --real-estate real_estate.csv --out-dir OUT");
    process.exit(2);
  }
  return a;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  mkdirSync(args.outDir, { recursive: true });
  const flags = [];

  // 1. Build RE-ID -> bucket map from the classifier output.
  const { rows: crows, header: cheader } = readCsv(args.classified);
  const aAddr = resolve(cheader, ADDR_ALIASES.prop_address);
  const aCity = resolve(cheader, ADDR_ALIASES.prop_city);
  const aState = resolve(cheader, ADDR_ALIASES.prop_state);
  const aZip = resolve(cheader, ADDR_ALIASES.prop_zip);
  const aBucket = resolve(cheader, BUCKET_HEADERS);
  if (!aAddr) { console.error("FATAL: no property address column in classified CSV; cannot join."); process.exit(1); }
  if (!aBucket) { console.error("FATAL: no 'Opportunity Type' column in classified CSV; run classify.js first."); process.exit(1); }

  const bucketById = new Map();
  for (const r of crows) {
    const rid = mintReId(r[aAddr] || "", aCity ? (r[aCity] || "") : "",
      aState ? (r[aState] || "") : "", aZip ? (r[aZip] || "") : "");
    bucketById.set(rid, (r[aBucket] || "").trim());
  }

  // 2. Attach bucket to each real_estate row by its existing Real Estate ID.
  const { rows: reRows, header: reHeader } = readCsv(args.realEstate);
  if (!reHeader.includes("Real Estate ID")) { console.error("FATAL: real_estate.csv has no 'Real Estate ID' column."); process.exit(1); }
  const outHeader = [...reHeader, ...(reHeader.includes(OUT_BUCKET_COL) ? [] : [OUT_BUCKET_COL])];
  let unmatched = 0;
  for (const r of reRows) {
    const b = bucketById.get(r["Real Estate ID"] || "") || "";
    if (!b) unmatched++;
    r[OUT_BUCKET_COL] = b;
  }
  if (unmatched) {
    flags.push(`${unmatched} real_estate row(s) had no classifier match ` +
      "(blank bucket - left as 'unbucketed' in split). Check address drift.");
  }

  // 3a. Combined file with bucket column -> feed to proc3 for Enzo split.
  writeCsv(join(args.outDir, "real_estate_bucketed.csv"), outHeader, reRows);

  // 3b. One file per bucket for HubSpot folder 4.
  const byBucket = new Map();
  for (const r of reRows) {
    const key = r[OUT_BUCKET_COL] || "unbucketed";
    if (!byBucket.has(key)) byBucket.set(key, []);
    byBucket.get(key).push(r);
  }
  const written = [];
  for (const [bval, rows] of byBucket) {
    const name = `real_estate_${safeSlug(bval)}.csv`;
    writeCsv(join(args.outDir, name), outHeader, rows);
    written.push([name, rows.length]);
  }

  console.log(`Classified rows:        ${crows.length}`);
  console.log(`Real estate rows:       ${reRows.length}`);
  console.log(`Combined (for proc3):   real_estate_bucketed.csv`);
  console.log("Per-bucket files (folder 4):");
  for (const [name, n] of written.sort((a, b) => a[0].localeCompare(b[0]))) console.log(`  ${name}: ${n} rows`);
  if (flags.length) {
    console.log("\nFLAGS:");
    for (const fl of flags) console.log("  - " + fl);
  }
}

main();
