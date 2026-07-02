#!/usr/bin/env node
/**
 * Procedure 3 — Enzo dialer sheet.
 *
 * Consumes the Procedure-2 outputs (already deduped). One row per property with
 * both owners side by side. If the Real Estate sheet carries a bucket column
 * (added later by the classifier skill), output splits into one sheet per bucket.
 *
 *   node proc3_enzo_sheet.js --contacts contacts.csv --real-estate real_estate.csv --out-dir OUT
 *
 * Columns: Owner 1 Full Name, Owner 2 Full Name, Owner 1 Phone 1, Owner 1 Phone 2,
 *          Owner 2 Phone 1, Address, City, State, Zip, Area, Neighborhood
 * Phones are bare 10-digit (0000000000). Zip is first 5. Names / address / city /
 * area / neighborhood are Title-Cased; State is upper-cased (idempotent — proc2
 * already normalized its outputs, so re-running is a no-op on those).
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import * as C from "./crs_common.js";

const ENZO_COLS = ["Owner 1 Full Name", "Owner 2 Full Name", "Owner 1 Phone 1",
  "Owner 1 Phone 2", "Owner 2 Phone 1", "Address", "City", "State",
  "Zip", "Area", "Neighborhood"];

function safeSlug(s) {
  const cleaned = (s || "").trim().replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned || "unbucketed";
}

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--contacts") a.contacts = argv[++i];
    else if (t === "--real-estate") a.realEstate = argv[++i];
    else if (t === "--out-dir") a.outDir = argv[++i];
  }
  if (!a.contacts || !a.realEstate || !a.outDir) {
    console.error("usage: node proc3_enzo_sheet.js --contacts contacts.csv --real-estate real_estate.csv --out-dir OUT");
    process.exit(2);
  }
  return a;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  mkdirSync(args.outDir, { recursive: true });
  const flags = [];

  const { rows: contacts } = C.readCsv(args.contacts);
  const { rows: reRows, header: reHeader } = C.readCsv(args.realEstate);

  // Detect a bucket column if the classifier added one
  const { resolved: bcols } = C.resolveColumns(reHeader, ["bucket"]);
  const bucketCol = bcols.bucket;

  // Group contacts by Real Estate ID, preserving order (Owner 1, Owner 2, ...)
  const byId = new Map();
  for (const c of contacts) {
    const key = c["Real Estate ID"] || "";
    if (!byId.has(key)) byId.set(key, []);
    byId.get(key).push(c);
  }

  const rowsByBucket = new Map();
  let multiOwner = 0;
  for (const prop of reRows) {
    const rid = prop["Real Estate ID"] || "";
    const owners = byId.get(rid) || [];
    if (!owners.length) continue;
    if (owners.length > 2) multiOwner++;
    const o1 = owners[0];
    const o2 = owners.length > 1 ? owners[1] : null;

    const row = {
      "Owner 1 Full Name": C.titleCase(C.fullName(o1["First Name"] || "", o1["Last Name"] || "")),
      "Owner 2 Full Name": o2 ? C.titleCase(C.fullName(o2["First Name"] || "", o2["Last Name"] || "")) : "",
      "Owner 1 Phone 1": C.formatPhoneBare(o1["Phone 1"] || ""),
      "Owner 1 Phone 2": C.formatPhoneBare(o1["Phone 2"] || ""),
      "Owner 2 Phone 1": o2 ? C.formatPhoneBare(o2["Phone 1"] || "") : "",
      Address: C.titleCase(prop["Street Address"] || ""),
      City: C.titleCase(prop.City || ""),
      State: C.upperState(prop.State || ""),
      Zip: C.zip5(prop.Zip || ""),
      Area: C.titleCase(prop.Area || ""),
      Neighborhood: C.titleCase(prop.Neighborhood || ""),
    };
    const bval = bucketCol ? (prop[bucketCol] || "") : "";
    if (!rowsByBucket.has(bval)) rowsByBucket.set(bval, []);
    rowsByBucket.get(bval).push(row);
  }

  if (multiOwner) {
    flags.push(`${multiOwner} property(ies) had 3+ owners; only the first two are placed ` +
      "side by side in the Enzo layout.");
  }

  const written = [];
  const hasBuckets = bucketCol && [...rowsByBucket.keys()].some((k) => k);
  if (hasBuckets) {
    for (const [bval, rows] of rowsByBucket) {
      const name = `enzo_${safeSlug(bval)}.csv`;
      C.writeCsv(join(args.outDir, name), ENZO_COLS, rows);
      written.push([name, rows.length]);
    }
  } else {
    const rows = [...rowsByBucket.values()].flat();
    C.writeCsv(join(args.outDir, "enzo_dialer.csv"), ENZO_COLS, rows);
    written.push(["enzo_dialer.csv", rows.length]);
  }

  console.log("Enzo sheet(s) written:");
  for (const [name, n] of written) console.log(`  ${name}: ${n} rows`);
  if (bucketCol) console.log(`(split on bucket column: '${bucketCol}')`);
  else console.log("(no bucket column found — single sheet)");
  if (flags.length) {
    console.log("\nFLAGS:");
    for (const fl of flags) console.log("  - " + fl);
  }
}

main();
