#!/usr/bin/env node
/**
 * Parallel driver for the dev-opportunity-classifier.
 *
 * classify.js makes ~3 live GIS calls per property (geocode + zoning + acreage) one row at a
 * time, so a big list takes minutes. This driver imports the classifier's OWN functions
 * (loadCsv, buildAddress, resolveZoning, classifyRecord) and reuses them unchanged — it only
 * runs the two network passes with bounded concurrency instead of sequentially. Output is
 * therefore identical to classify.js (each row is independent; the neighborhood median is still
 * computed across all rows after geocoding), just much faster on large lists.
 *
 *   node classify_fast.js in.csv out.csv --classifier-dir <.../dev-opportunity-classifier/scripts> \
 *       [--county williamson|davidson] [--radius 1.0] [--workers 8] [--offline]
 *
 * --classifier-dir is the folder containing classify.js / gis_adapters.js / routing.js /
 * metrics.js. The orchestrator resolves it by Glob and passes it in, so this works whether the
 * classifier is bundled in the plugin or installed elsewhere.
 *
 * Requires Node 18+ (built-in fetch); no npm install.
 */
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

/** Run `worker` over `items` with at most `limit` in flight; preserves input order. */
async function mapPool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length || 1) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) break;
      results[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return results;
}

function parseArgs(argv) {
  const a = { county: null, radius: 1.0, offline: false, workers: 8 };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === "--classifier-dir") a.classifierDir = argv[++i];
    else if (t === "--county") a.county = argv[++i];
    else if (t === "--radius") a.radius = parseFloat(argv[++i]);
    else if (t === "--offline") a.offline = true;
    else if (t === "--workers") a.workers = parseInt(argv[++i], 10);
    else pos.push(t);
  }
  a.infile = pos[0];
  a.outfile = pos[1];
  if (!a.infile || !a.outfile) {
    console.error("usage: node classify_fast.js in.csv out.csv --classifier-dir <dir> [--county ...] [--radius 1.0] [--workers 8] [--offline]");
    process.exit(2);
  }
  return a;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const live = !args.offline;

  // Resolve the classifier module. --classifier-dir wins; else assume the sibling skill layout.
  const dir = args.classifierDir
    ? resolve(args.classifierDir)
    : resolve(new URL("../../dev-opportunity-classifier/scripts", import.meta.url).pathname);
  const C = await import(pathToFileURL(resolve(dir, "classify.js")).href);
  const M = await import(pathToFileURL(resolve(dir, "metrics.js")).href);
  const GA = await import(pathToFileURL(resolve(dir, "gis_adapters.js")).href);
  const R = live ? await import(pathToFileURL(resolve(dir, "routing.js")).href) : null;

  const { rows, header } = C.loadCsv(args.infile);
  if (args.county) for (const r of rows) r.county_hint = args.county;

  // Pass 1: geocode in parallel (each row writes only its own _lat/_lon).
  if (live) {
    await mapPool(rows, args.workers, async (r) => {
      if (C.f(r, "_lat") && C.f(r, "_lon")) return;
      let c = null;
      try { c = await R.geocode(C.buildAddress(r)); } catch { c = null; }
      if (c) { r._lon = c[0]; r._lat = c[1]; }
    });
  }

  // Median needs all centroids — compute once, exactly as classify.js does.
  const medians = M.radiusMedianSqft(rows, args.radius);

  // Pass 2: resolve zoning/acreage in parallel (network), keeping input order.
  const resolved = await mapPool(rows, args.workers, async (row) => {
    try {
      const res = await C.resolveZoning(row, live);
      return { pz: res[1], acreage: res[2] };
    } catch (e) {
      return { pz: GA.pz(null, "unknown", { notes: [`GIS error: ${e.message}`] }), acreage: null };
    }
  });

  // Decision tree is pure CPU — run sequentially in order (identical to classify.js).
  const outRows = [];
  for (let i = 0; i < rows.length; i++) {
    const { pz, acreage } = resolved[i];
    const [bucket, pct, reason] = C.classifyRecord(rows[i], pz, acreage, medians.get(i));
    const nw = {};
    for (const [k, v] of Object.entries(rows[i])) if (!k.startsWith("_")) nw[k] = v;
    nw["Opportunity Type"] = bucket;
    nw["Opportunity Type Reason"] = reason;
    nw["Percentage of Neighborhood Median Sqft"] = pct !== null ? `${Math.trunc(pct * 100)}%` : "";
    outRows.push(nw);
  }

  const base = (header && header.length ? header : (rows[0] ? Object.keys(rows[0]) : [])).filter((h) => !h.startsWith("_"));
  const fieldnames = [...base, ...C.OUT_FIELDS.map(([, disp]) => disp)];
  C.writeCsvOut(args.outfile, fieldnames, outRows);

  const counts = {};
  for (const r of outRows) counts[r["Opportunity Type"]] = (counts[r["Opportunity Type"]] || 0) + 1;
  console.error(`Wrote ${outRows.length} records to ${args.outfile} (parallel, ${args.workers} workers)`);
  console.error("Buckets: " + Object.keys(counts).sort().map((k) => `${k}=${counts[k]}`).join(", "));
}

main();
