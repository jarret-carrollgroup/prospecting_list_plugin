/**
 * crs_common.js — shared helpers for the crs-list-processing skill.
 *
 * Everything deterministic lives here: locating DATA_START, resolving column
 * names from messy CRS / skip-trace headers, minting stable Real Estate IDs,
 * splitting owners, formatting phones / zips / names, and normalizing
 * capitalization on output sheets.
 *
 * Node 18+ only (uses built-in modules; no npm install required). CSV parsing
 * is a small self-contained RFC-4180 reader/writer so the plugin runs with just
 * `node script.js` on any teammate's machine — same zero-setup story the
 * Python version had, minus the `pip install requests` step.
 *
 * Design notes for whoever edits this:
 * - Real exports vary in their exact header text. We resolve logical fields
 *   (e.g. "owner1_first") to whatever the file actually calls them using the
 *   ALIASES table below. If a field can't be resolved, we DO NOT guess — we
 *   record it in `unresolved` so the caller can flag it loudly.
 * - RE-IDs are a hash of the normalized property address, so the same property
 *   always mints the same ID across runs and across procedures.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

// --------------------------------------------------------------------------
// Column resolution
// --------------------------------------------------------------------------
// Map a logical field name -> list of header aliases (lowercased, punctuation
// stripped) we'll accept. Add to these when a new export uses different text.
// Order doesn't matter; first matching header in the file wins.
export const ALIASES = {
  // --- owner identity (CRS export) ---
  owner1_full:  ["owner name 1", "owner1", "owner 1 name", "ownername1", "owner name", "owner", "owner 1"],
  owner1_first: ["owner 1 first name", "owner1 first", "first name 1", "owner first name", "owner1firstname", "first name"],
  owner1_last:  ["owner 1 last name", "owner1 last", "last name 1", "owner last name", "owner1lastname", "last name"],
  owner2_full:  ["owner name 2", "owner2", "owner 2 name", "ownername2", "second owner name", "owner 2"],
  owner2_first: ["owner 2 first name", "owner2 first", "first name 2", "second owner first name", "owner2firstname", "first name2"],
  owner2_last:  ["owner 2 last name", "owner2 last", "last name 2", "second owner last name", "owner2lastname", "last name2"],

  // --- property address (ALWAYS use this, never mailing) ---
  prop_address: ["property address", "site address", "situs address", "physical address",
                 "property street address", "address", "prop address", "situs"],
  prop_city:    ["property city", "site city", "situs city", "city", "prop city"],
  prop_state:   ["property state", "site state", "situs state", "state", "st", "prop state"],
  prop_zip:     ["property zip", "site zip", "situs zip", "zip", "zip code", "zipcode", "prop zip", "postal code"],

  // --- mailing address (used only to AVOID it; resolved so we can detect it) ---
  mail_address: ["mailing address", "owner address", "mail address", "owner mailing address"],

  // --- property detail (CRS export) ---
  parcel_id:    ["parcel id", "parcel number", "parcel", "apn", "pin", "cama", "parcel id number"],
  prop_type:    ["property type", "land use", "use code", "property use", "prop type", "use"],
  beds:         ["beds", "bedrooms", "br", "no of bedrooms", "bedroom count"],
  baths:        ["baths", "bathrooms", "ba", "no of bathrooms", "bathroom count", "full baths"],
  sqft:         ["sq ft", "sqft", "square feet", "living area", "building sqft", "gla", "finished sqft", "total sqft"],
  year_built:   ["year built", "yr built", "yearbuilt", "actual year built", "effective year built"],
  acreage:      ["acreage", "acres", "acre", "lot acres", "land acres", "deeded acres"],
  last_sale_amt:["last sale amount", "sale amount", "sale price", "last sale price", "sales price", "last sales price"],
  last_sale_dt: ["last sale date", "sale date", "last sales date", "transfer date", "deed date"],

  // --- skip-trace (IDI) return fields ---
  trace_first:  ["name first", "name: first", "first name", "verified first name", "trace first", "name_first"],
  trace_last:   ["name last", "name: last", "last name", "verified last name", "trace last", "name_last"],
  trace_in_first:["input first name", "in first name", "submitted first name", "request first name", "first name"],
  trace_in_last: ["input last name", "in last name", "submitted last name", "request last name", "last name"],
  trace_address: ["input address", "submitted address", "request address", "address", "property address"],
  phone1:       ["phone 1", "phone1", "phone", "primary phone", "phone number 1", "best phone"],
  phone2:       ["phone 2", "phone2", "secondary phone", "phone number 2"],
  phone3:       ["phone 3", "phone3", "phone number 3", "tertiary phone"],
  email:        ["email", "email 1", "email address", "primary email"],
  bucket:       ["bucket", "opportunity type", "dev_opportunity_type", "dev opportunity type", "segment"],
};

/** Lowercase, strip punctuation/extra space for fuzzy header matching. */
export function norm(s) {
  return (s || "").toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
}

/**
 * header : array of actual column names from the file
 * wanted : array of logical field names to resolve
 * returns { resolved, unresolved }
 *   resolved   : { logical_field: actual_header }
 *   unresolved : [logical_field, ...] that we couldn't find
 */
export function resolveColumns(header, wanted) {
  const normHeader = new Map();
  for (const h of header) normHeader.set(norm(h), h);
  const resolved = {};
  const unresolved = [];
  const used = new Set();
  for (const field of wanted) {
    let hit = null;
    for (const alias of ALIASES[field] || []) {
      const na = norm(alias);
      if (normHeader.has(na) && !used.has(normHeader.get(na))) {
        hit = normHeader.get(na);
        break;
      }
    }
    if (hit) {
      resolved[field] = hit;
      used.add(hit);
    } else {
      unresolved.push(field);
    }
  }
  return { resolved, unresolved };
}

// --------------------------------------------------------------------------
// CSV engine (self-contained, RFC-4180: quoted fields, embedded commas /
// quotes / newlines, CRLF or LF, UTF-8 BOM tolerant)
// --------------------------------------------------------------------------
function parseCsvText(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // strip BOM
  const records = [];
  let field = "";
  let row = [];
  let inQuotes = false;
  const n = text.length;
  let i = 0;
  while (i < n) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"') { inQuotes = true; i++; continue; }
    if (ch === ",") { row.push(field); field = ""; i++; continue; }
    if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      row.push(field); field = ""; records.push(row); row = []; i++; continue;
    }
    if (ch === "\n") {
      row.push(field); field = ""; records.push(row); row = []; i++; continue;
    }
    field += ch; i++;
  }
  if (field !== "" || row.length > 0) { row.push(field); records.push(row); }
  return records;
}

function recordsToDicts(records) {
  if (records.length === 0) return { rows: [], header: [] };
  const header = records[0];
  const rows = [];
  for (const r of records.slice(1)) {
    if (!r.some((v) => (v || "").trim() !== "")) continue; // skip fully-empty rows
    const o = {};
    header.forEach((h, j) => { o[h] = r[j] !== undefined ? r[j] : ""; });
    rows.push(o);
  }
  return { rows, header };
}

function csvEscape(v) {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

// --------------------------------------------------------------------------
// CRS export reading (skip metadata, start at DATA_START)
// --------------------------------------------------------------------------
/**
 * Returns { rows, header } where rows are objects keyed by the real header.
 * Finds the DATA_START marker line; the line AFTER it is the column header.
 * If no marker is found, assumes the file is a plain CSV (header = row 0).
 */
export function readCrsExport(path) {
  let text = readFileSync(path, "utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const lines = text.split(/\r\n|\r|\n/);
  let startIdx = null;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].toUpperCase().includes("DATA_START")) { startIdx = i + 1; break; }
  }
  const block = startIdx === null ? text : lines.slice(startIdx).join("\n");
  return recordsToDicts(parseCsvText(block));
}

export function readCsv(path) {
  const text = readFileSync(path, "utf8");
  return recordsToDicts(parseCsvText(text));
}

export function writeCsv(path, fieldnames, rows) {
  const out = [fieldnames.map(csvEscape).join(",")];
  for (const r of rows) {
    out.push(fieldnames.map((k) => csvEscape(r[k] !== undefined ? r[k] : "")).join(","));
  }
  writeFileSync(path, out.join("\r\n") + "\r\n", "utf8");
}

// --------------------------------------------------------------------------
// Real Estate ID
// --------------------------------------------------------------------------
/** Canonical form for hashing + matching. Uppercased, spaces collapsed. */
export function normalizeAddress(addr, city = "", state = "", zip_ = "") {
  const parts = [addr || "", city || "", state || "", zip_ ? zip5(zip_) : ""];
  let joined = parts.filter((p) => p).join(" ");
  joined = joined.toUpperCase().replace(/[^A-Za-z0-9 ]/g, "");
  return joined.replace(/\s+/g, " ").trim();
}

/** Stable RE-xxxxxxxx from the normalized property address. */
export function mintReId(addr, city = "", state = "", zip_ = "") {
  const key = normalizeAddress(addr, city, state, zip_);
  const h = createHash("sha1").update(key, "utf8").digest("hex").slice(0, 8).toUpperCase();
  return `RE-${h}`;
}

// --------------------------------------------------------------------------
// Owner logic
// --------------------------------------------------------------------------
export const ENTITY_HINTS = [
  " LLC", " L L C", " INC", " TRUST", " TR ", " TRUSTEE", " ESTATE",
  " LP", " LLP", " LTD", " CO ", " COMPANY", " CORP", " CHURCH",
  " PARTNERSHIP", " FOUNDATION", " ASSOCIATION", " HOLDINGS",
  " PROPERTIES", " ENTERPRISES", " GROUP", " FAMILY TRUST", " REVOCABLE",
  " ET AL", " ETAL",
];

/**
 * An owner is an entity/trust if there is a full name but no usable
 * first/last split, or the full name contains an entity keyword.
 */
export function isEntity(fullNameStr, first = "", last = "") {
  const full = (fullNameStr || "").trim();
  if (first.trim() || last.trim()) {
    // has a person split — but a trust keyword still wins
    const padded = ` ${full.toUpperCase()} `;
    return ENTITY_HINTS.some((h) => padded.includes(h)) && !(first.trim() && last.trim());
  }
  if (!full) return false;
  const padded = ` ${full.toUpperCase()} `;
  return ENTITY_HINTS.some((h) => padded.includes(h));
}

export function fullName(first, last, entity = "") {
  if (entity && entity.trim()) return entity.trim();
  return [(first || "").trim(), (last || "").trim()].filter((p) => p).join(" ");
}

// --------------------------------------------------------------------------
// Formatters
// --------------------------------------------------------------------------
export function digits(s) {
  return (s || "").replace(/\D/g, "");
}

/** (000) 000-0000 ; returns '' if not a 10-digit number. */
export function formatPhoneIdi(s) {
  let d = digits(s);
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  if (d.length !== 10) return "";
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6, 10)}`;
}

/** 0000000000 ; returns '' if not a 10-digit number. */
export function formatPhoneBare(s) {
  let d = digits(s);
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  return d.length === 10 ? d : "";
}

export function zip5(s) {
  const d = digits(s);
  return d ? d.slice(0, 5) : (s || "").trim().slice(0, 5);
}

export function lowerEmail(s) {
  return (s || "").trim().toLowerCase();
}

// --------------------------------------------------------------------------
// Capitalization normalization (output sheets)
// --------------------------------------------------------------------------
// CRS / skip-trace data usually arrives in ALL CAPS. Title-case human-readable
// text fields on the output sheets. Known acronyms (LLC, INC, directionals…)
// stay uppercase; ordinals like 1ST/2ND are left intact.
const KEEP_UPPER = new Set([
  "LLC", "L.L.C.", "INC", "LP", "LLP", "LTD", "LC", "PLLC", "PC", "PA",
  "II", "III", "IV", "V", "USA", "US", "NE", "NW", "SE", "SW",
]);

function titleCasePart(part) {
  if (!part) return part;
  const up = part.toUpperCase();
  if (KEEP_UPPER.has(up)) return up;
  if (/^\d/.test(part)) return part.toLowerCase(); // 1st, 2nd, 42, 42a
  return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
}

/**
 * Title-case a name/address/locality string. Splits on whitespace, and within
 * a token on hyphens and apostrophes, so "MARY-JANE O'BRIEN" -> "Mary-Jane
 * O'Brien" and "123 MAIN ST NW" -> "123 Main St NW". Empty in -> empty out.
 */
export function titleCase(s) {
  if (s === null || s === undefined) return "";
  const str = String(s).trim();
  if (!str) return "";
  return str
    .split(/\s+/)
    .map((word) => word.split(/([-'])/).map((p) => (p === "-" || p === "'" ? p : titleCasePart(p))).join(""))
    .join(" ");
}

/** 2-letter (or longer) state code -> uppercase, trimmed. */
export function upperState(s) {
  return (s || "").trim().toUpperCase();
}

// --------------------------------------------------------------------------
// Acreage reality check
// --------------------------------------------------------------------------
/** CRS acreage comes through as 0.00 or '<1' style junk. Never trust it. */
export function acreageIsUnusable(val) {
  const v = (val || "").trim();
  if (!v) return true;
  if (v.includes("<") || v.includes(">")) return true;
  const cleaned = v.replace(/[^0-9.]/g, "");
  const num = parseFloat(cleaned || "0");
  if (Number.isNaN(num)) return true;
  return num === 0.0;
}

/** Normalized key for name matching/dedup. */
export function nameKey(first, last) {
  return norm(`${first} ${last}`);
}
