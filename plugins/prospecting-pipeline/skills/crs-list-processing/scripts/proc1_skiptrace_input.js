#!/usr/bin/env node
/**
 * Procedure 1 — CRS export  ->  skip-trace (IDI) input sheet.
 *
 * Run TWICE around the HubSpot dedup connector calls:
 *
 *   Pass A (emit candidates + the dedup check list):
 *     node proc1_skiptrace_input.js --in EXPORT.csv --out-dir OUT
 *
 *   ... Claude runs HubSpot dedup pass 1 against Contacts using OUT/dedup_check_pass1.json,
 *       writes the addresses to drop into a drop_list.json ...
 *
 *   Pass B (apply drops, produce final IDI sheet):
 *     node proc1_skiptrace_input.js --in EXPORT.csv --out-dir OUT --drop-list drop_list.json
 *
 * Output columns (IDI spec): First Name, Last Name, Address, City, State, Zip
 * - one row per owner (Owner 1 and Owner 2)
 * - entity/trust -> full name in First Name, Last Name blank
 * - ALWAYS the property address, repeated on both owner rows
 *
 * Note: this is the skip-trace request sheet, not a CRM import sheet, so it is
 * deliberately NOT capitalization-normalized — the values match the CRS export.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as C from "./crs_common.js";

const IDI_COLS = ["First Name", "Last Name", "Address", "City", "State", "Zip"];
const WANTED = ["owner1_full", "owner1_first", "owner1_last",
  "owner2_full", "owner2_first", "owner2_last",
  "prop_address", "prop_city", "prop_state", "prop_zip"];

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--in") a.infile = argv[++i];
    else if (t === "--out-dir") a.outDir = argv[++i];
    else if (t === "--drop-list") a.dropList = argv[++i];
  }
  if (!a.infile || !a.outDir) {
    console.error("usage: node proc1_skiptrace_input.js --in EXPORT.csv --out-dir OUT [--drop-list drop_list.json]");
    process.exit(2);
  }
  return a;
}

function buildOwnerRows(rows, cols) {
  const out = [];
  const check = new Map(); // address_norm -> { address, city, state, zip, names:Set }
  const get = (r, field) => (field in cols ? (r[cols[field]] || "").trim() : "");

  for (const r of rows) {
    const addr = get(r, "prop_address");
    const city = get(r, "prop_city");
    const state = get(r, "prop_state");
    const zc = C.zip5(get(r, "prop_zip"));
    if (!addr) continue; // no property address -> can't skip-trace or dedup; skip
    const anorm = C.normalizeAddress(addr, city, state, zc);
    if (!check.has(anorm)) check.set(anorm, { address: addr, city, state, zip: zc, names: new Set() });
    const slot = check.get(anorm);

    for (const nOwner of [1, 2]) {
      const full = get(r, `owner${nOwner}_full`);
      const first = get(r, `owner${nOwner}_first`);
      const last = get(r, `owner${nOwner}_last`);
      if (!(full || first || last)) continue;
      let fn, ln;
      if (C.isEntity(full, first, last) || (full && !(first || last))) {
        fn = full || C.fullName(first, last);
        ln = "";
      } else {
        fn = first;
        ln = last;
      }
      if (!(fn || ln)) continue;
      out.push({ "First Name": fn, "Last Name": ln, Address: addr, City: city, State: state, Zip: zc, _anorm: anorm });
      slot.names.add(C.nameKey(fn, ln));
    }
  }
  return { idiRows: out, check };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  mkdirSync(args.outDir, { recursive: true });

  const { rows, header } = C.readCrsExport(args.infile);
  const { resolved: cols, unresolved } = C.resolveColumns(header, WANTED);

  const notes = [];
  if (unresolved.includes("prop_address")) {
    notes.push("FATAL: could not resolve a property address column. " +
      "Check the export header and extend ALIASES['prop_address'] in crs_common.js.");
  }
  const softMissing = unresolved.filter((u) => u !== "prop_address");
  if (softMissing.length) notes.push("Unresolved (left blank): " + softMissing.join(", "));

  let { idiRows, check } = buildOwnerRows(rows, cols);

  // Apply dedup drops if provided
  let dropped = new Set();
  if (args.dropList) {
    const drop = JSON.parse(readFileSync(args.dropList, "utf8"));
    const dropset = new Set();
    for (const d of drop) dropset.add(check.has(d) ? d : C.normalizeAddress(d));
    idiRows = idiRows.filter((r) => !dropset.has(r._anorm));
    dropped = dropset;
  }

  const final = idiRows.map((r) => Object.fromEntries(IDI_COLS.map((k) => [k, r[k]])));
  const outCsv = join(args.outDir, "skiptrace_input_IDI.csv");
  C.writeCsv(outCsv, IDI_COLS, final);

  // Emit the dedup check index (only for addresses still present)
  const present = new Set(idiRows.map((r) => r._anorm));
  const checkPayload = [];
  for (const [anorm, slot] of check) {
    if (present.has(anorm)) {
      checkPayload.push({
        address_normalized: anorm,
        address: slot.address, city: slot.city, state: slot.state, zip: slot.zip,
        owner_name_keys: [...slot.names].sort(),
      });
    }
  }
  writeFileSync(join(args.outDir, "dedup_check_pass1.json"), JSON.stringify(checkPayload, null, 2));

  console.log(`Properties read:        ${rows.length}`);
  console.log(`Owner rows written:     ${final.length}`);
  console.log(`Distinct properties:    ${present.size}`);
  if (dropped.size) console.log(`Properties dropped:     ${dropped.size} (from drop list)`);
  console.log(`Output:                 ${outCsv}`);
  console.log(`Dedup check list:       ${join(args.outDir, "dedup_check_pass1.json")}`);
  if (notes.length) {
    console.log("\nFLAGS:");
    for (const n of notes) console.log("  - " + n);
  }
}

main();
