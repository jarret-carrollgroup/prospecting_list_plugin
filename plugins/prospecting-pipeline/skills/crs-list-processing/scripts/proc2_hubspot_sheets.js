#!/usr/bin/env node
/**
 * Procedure 2 — skip-trace return  ->  two linked HubSpot import sheets.
 *
 * Run TWICE around the HubSpot dedup connector calls:
 *
 *   Pass A:
 *     node proc2_hubspot_sheets.js --trace RETURN.csv --crs EXPORT.csv \
 *         --out-dir OUT --area "Arrington" --neighborhood "Village Core"
 *
 *   ... Claude runs HubSpot dedup pass 2 against Contacts using OUT/dedup_check_pass2.json
 *       (owner names + every phone + property address), writes matched RE-IDs (or
 *       addresses) into drop_list.json ...
 *
 *   Pass B:
 *     node proc2_hubspot_sheets.js --trace RETURN.csv --crs EXPORT.csv \
 *         --out-dir OUT --area "Arrington" --neighborhood "Village Core" \
 *         --drop-list drop_list.json
 *
 * Outputs:
 *   contacts.csv      First Name, Last Name, Phone 1, Phone 2, Phone 3, Email, Source, Real Estate ID
 *   real_estate.csv   Real Estate ID, Street Address, City, State, Zip, Area, Neighborhood,
 *                     Property Type, Beds, Baths, Sq Ft, Year Built, Acreage,
 *                     Last Sale Amount, Last Sale Date
 *
 * Capitalization: human-text fields on BOTH sheets are Title-Cased (names, street
 * address, city, area, neighborhood, property type). State is upper-cased; email is
 * lower-cased; phones, zip, ids, numbers and dates are left as-is.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as C from "./crs_common.js";

const CONTACT_COLS = ["First Name", "Last Name", "Phone 1", "Phone 2", "Phone 3", "Email", "Source", "Real Estate ID"];
const SOURCE_VALUE = "Cold Outbound";
const RE_COLS = ["Real Estate ID", "Street Address", "City", "State", "Zip", "Area", "Neighborhood",
  "Property Type", "Beds", "Baths", "Sq Ft", "Year Built", "Acreage",
  "Last Sale Amount", "Last Sale Date"];

const CRS_WANTED = ["prop_address", "prop_city", "prop_state", "prop_zip", "prop_type",
  "beds", "baths", "sqft", "year_built", "acreage", "last_sale_amt", "last_sale_dt"];
const TRACE_WANTED = ["trace_in_first", "trace_in_last", "trace_first", "trace_last",
  "trace_address", "phone1", "phone2", "phone3", "email"];

function parseArgs(argv) {
  const a = { area: "", neighborhood: "", propertyTypeDefault: "Single Family" };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--trace") a.trace = argv[++i];
    else if (t === "--crs") a.crs = argv[++i];
    else if (t === "--out-dir") a.outDir = argv[++i];
    else if (t === "--area") a.area = argv[++i];
    else if (t === "--neighborhood") a.neighborhood = argv[++i];
    else if (t === "--property-type-default") a.propertyTypeDefault = argv[++i];
    else if (t === "--drop-list") a.dropList = argv[++i];
  }
  if (!a.trace || !a.crs || !a.outDir) {
    console.error('usage: node proc2_hubspot_sheets.js --trace RETURN.csv --crs EXPORT.csv --out-dir OUT [--area "A"] [--neighborhood "N"] [--drop-list drop_list.json]');
    process.exit(2);
  }
  return a;
}

function buildCrsIndex(rows, cols) {
  const idx = new Map(); // street_norm -> property dict
  const g = (r, f) => (f in cols ? (r[cols[f]] || "").trim() : "");
  for (const r of rows) {
    const addr = g(r, "prop_address");
    if (!addr) continue;
    const city = g(r, "prop_city");
    const state = g(r, "prop_state");
    const zc = C.zip5(g(r, "prop_zip"));
    const reId = C.mintReId(addr, city, state, zc);
    idx.set(C.normalizeAddress(addr), {
      re_id: reId, addr, city, state, zip: zc,
      prop_type: g(r, "prop_type"), beds: g(r, "beds"), baths: g(r, "baths"),
      sqft: g(r, "sqft"), year_built: g(r, "year_built"),
      acreage_raw: g(r, "acreage"),
      last_sale_amt: g(r, "last_sale_amt"), last_sale_dt: g(r, "last_sale_dt"),
    });
  }
  return idx;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  mkdirSync(args.outDir, { recursive: true });
  const flags = [];

  const { rows: crsRows, header: crsHeader } = C.readCrsExport(args.crs);
  const { resolved: crsCols, unresolved: crsUnres } = C.resolveColumns(crsHeader, CRS_WANTED);
  const crsIdx = buildCrsIndex(crsRows, crsCols);
  if (crsUnres.includes("prop_address")) flags.push("FATAL: no property address column in CRS export; cannot join details.");
  const soft = crsUnres.filter((u) => u !== "prop_address");
  if (soft.length) flags.push("CRS detail columns unresolved (left blank): " + soft.join(", "));

  const { rows: traceRows, header: traceHeader } = C.readCsv(args.trace);
  const { resolved: tcols, unresolved: tunres } = C.resolveColumns(traceHeader, TRACE_WANTED);
  if (tunres.includes("trace_address")) flags.push("FATAL: no address column in skip-trace return; cannot tie owners to properties.");

  const g = (r, c, f) => (f in c ? (r[c[f]] || "").trim() : "");

  // Build contacts from trace rows, grouped by property
  const contacts = [];
  let unmatched = 0;
  for (const r of traceRows) {
    const tAddr = g(r, tcols, "trace_address");
    if (!tAddr) continue;
    const prop = crsIdx.get(C.normalizeAddress(tAddr));
    if (!prop) { unmatched++; continue; }
    // name: verified on a hit, else input
    const vf = g(r, tcols, "trace_first");
    const vl = g(r, tcols, "trace_last");
    let fn, ln;
    if (vf || vl) { fn = vf; ln = vl; }
    else { fn = g(r, tcols, "trace_in_first"); ln = g(r, tcols, "trace_in_last"); }
    const p1 = C.formatPhoneIdi(g(r, tcols, "phone1"));
    const p2 = C.formatPhoneIdi(g(r, tcols, "phone2"));
    const p3 = C.formatPhoneIdi(g(r, tcols, "phone3"));
    contacts.push({
      "First Name": C.titleCase(fn), "Last Name": C.titleCase(ln),
      "Phone 1": p1, "Phone 2": p2, "Phone 3": p3,
      Email: C.lowerEmail(g(r, tcols, "email")),
      Source: SOURCE_VALUE,
      "Real Estate ID": prop.re_id,
      _re_id: prop.re_id,
      _name_key: C.nameKey(fn, ln),
      _phones: [p1, p2, p3].filter((p) => p),
    });
  }

  if (unmatched) flags.push(`${unmatched} skip-trace row(s) had no matching CRS property address (skipped).`);

  // Cleanup: drop contacts with no phone
  let kept = contacts.filter((c) => c._phones.length);

  // Property kept only if >=1 owner has a phone (i.e. still has a contact)
  let reIdsWithOwner = new Set(kept.map((c) => c._re_id));

  // Apply dedup-pass-2 drop list (RE-IDs and/or addresses)
  const dropIds = new Set();
  if (args.dropList) {
    for (const d of JSON.parse(readFileSync(args.dropList, "utf8"))) {
      if (typeof d === "string" && d.toUpperCase().startsWith("RE-")) {
        dropIds.add(d.toUpperCase());
      } else {
        const p = crsIdx.get(C.normalizeAddress(d));
        if (p) dropIds.add(p.re_id);
      }
    }
  }
  if (dropIds.size) {
    kept = kept.filter((c) => !dropIds.has(c._re_id));
    reIdsWithOwner = new Set(kept.map((c) => c._re_id));
  }

  // Build Real Estate rows for surviving properties
  const reRows = [];
  let acreageFlagged = 0;
  for (const prop of crsIdx.values()) {
    const rid = prop.re_id;
    if (!reIdsWithOwner.has(rid)) continue; // no reachable owner -> drop property
    const acreage = C.acreageIsUnusable(prop.acreage_raw) ? "" : prop.acreage_raw;
    if (acreage === "") acreageFlagged++;
    reRows.push({
      "Real Estate ID": rid,
      "Street Address": C.titleCase(prop.addr),
      City: C.titleCase(prop.city),
      State: C.upperState(prop.state),
      Zip: prop.zip,
      Area: C.titleCase(args.area),
      Neighborhood: C.titleCase(args.neighborhood),
      "Property Type": C.titleCase(prop.prop_type || args.propertyTypeDefault),
      Beds: prop.beds, Baths: prop.baths, "Sq Ft": prop.sqft,
      "Year Built": prop.year_built, Acreage: acreage,
      "Last Sale Amount": prop.last_sale_amt, "Last Sale Date": prop.last_sale_dt,
    });
  }
  if (acreageFlagged) {
    flags.push(`Acreage blanked as unusable on ${acreageFlagged} property row(s) ` +
      "(CRS acreage is 0.00 / '<1' junk — never trust it; pull real acreage from GIS).");
  }

  // Write outputs
  C.writeCsv(join(args.outDir, "contacts.csv"), CONTACT_COLS,
    kept.map((c) => Object.fromEntries(CONTACT_COLS.map((k) => [k, c[k]]))));
  C.writeCsv(join(args.outDir, "real_estate.csv"), RE_COLS, reRows);

  // Emit dedup pass-2 check list, grouped per surviving property
  const byProp = new Map();
  for (const c of kept) {
    if (!byProp.has(c._re_id)) byProp.set(c._re_id, { name_keys: new Set(), phones: new Set() });
    const slot = byProp.get(c._re_id);
    slot.name_keys.add(c._name_key);
    for (const p of c._phones) slot.phones.add(p);
  }
  const reById = new Map(reRows.map((r) => [r["Real Estate ID"], r]));
  const check = [];
  for (const [rid, slot] of byProp) {
    const r = reById.get(rid) || {};
    check.push({
      real_estate_id: rid,
      address: r["Street Address"] || "", city: r.City || "",
      state: r.State || "", zip: r.Zip || "",
      owner_name_keys: [...slot.name_keys].sort(),
      phones: [...slot.phones].sort(),
    });
  }
  writeFileSync(join(args.outDir, "dedup_check_pass2.json"), JSON.stringify(check, null, 2));

  console.log(`Skip-trace rows:        ${traceRows.length}`);
  console.log(`Contacts (with phone):  ${kept.length}`);
  console.log(`Properties kept:        ${reRows.length}`);
  if (dropIds.size) console.log(`Properties dropped:     ${dropIds.size} (dedup pass 2)`);
  console.log(`Outputs:                contacts.csv, real_estate.csv`);
  console.log(`Dedup check list:       dedup_check_pass2.json`);
  if (flags.length) {
    console.log("\nFLAGS:");
    for (const fl of flags) console.log("  - " + fl);
    writeFileSync(join(args.outDir, "proc2_flags.txt"), flags.join("\n") + "\n");
  }
}

main();
