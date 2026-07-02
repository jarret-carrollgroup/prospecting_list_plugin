---
name: crs-list-processing
description: >-
  Turn CRS real-estate prospecting exports into skip-trace lists, HubSpot import
  sheets, and Enzo dialer sheets for The Carroll Group. Use this whenever the user
  has a CRS export, a skip-trace / IDI return file, or HubSpot Contacts+Real Estate
  sheets and wants any of: a skip-trace input list, an IDI request, HubSpot import
  CSVs (Contacts + Real Estate), or an Enzo/ViciDial dialer sheet. Trigger on
  mentions of CRS exports, skip tracing, IDI, "skip trace list", "dialer sheet",
  "Enzo", "import into HubSpot", owner lists, or splitting prospect lists by bucket
  — even if the user doesn't name the exact procedure. The skill picks the right
  procedure itself and runs a two-pass HubSpot dedup against Contacts.
---

# CRS List Processing

Three procedures move a property list from raw export to a dialer-ready sheet.
Figure out which one the message calls for, run it, and flag anything that doesn't
parse cleanly rather than guessing.

All deterministic work (parsing, exploding owners, joining, formatting, minting
Real Estate IDs) is done by the bundled scripts in `scripts/`. The HubSpot dedup
is the only step done as live connector calls — the scripts emit a check list, you
run the searches, then re-run the script with a drop list.

## Picking the procedure

| Signal in the request / file | Procedure |
|---|---|
| A raw **CRS export** (has a `DATA_START` marker and a metadata/criteria block on top); user wants a skip-trace / IDI input list | **1** |
| A **skip-trace return** (IDI results: verified names, phones, emails); user wants HubSpot import sheets / Contacts + Real Estate | **2** |
| User wants an **Enzo / dialer sheet**; inputs are the Procedure-2 Contacts + Real Estate CSVs (optionally bucket-tagged) | **3** |

If a message is ambiguous, ask one short question. Don't run a procedure on the
wrong input shape.

## Running scripts

Inputs live in `/mnt/user-data/uploads`; write outputs to `/mnt/user-data/outputs`.
Each script prints a summary and a `FLAGS:` block — surface those flags to the user.

---

## Procedure 1 — CRS export → skip-trace (IDI) input

One row per owner (Owner 1 and Owner 2 each get a row). Entities/trusts (only a
full name, no first/last) go in **First Name** with **Last Name** blank. Always the
property address, repeated on both owner rows — never the mailing/owner address.

**Step 1.** Generate the candidate sheet and the dedup check list:
```
node scripts/proc1_skiptrace_input.js --in <export.csv> --out-dir <out>
```
Produces `skiptrace_input_IDI.csv` and `dedup_check_pass1.json`.

**Step 2 — dedup pass 1 (connector).** For each property in `dedup_check_pass1.json`,
search HubSpot **Contacts** (see "HubSpot dedup" below). Pass 1 matches on **each
owner name** (firstname/lastname) and the **property address** (Contact `address`).
If any owner name OR the address already exists, the whole property is dropped.
Collect the dropped property addresses into `drop_list.json` (a JSON array of
addresses).

**Step 3.** Re-run with the drop list to get the final sheet:
```
node scripts/proc1_skiptrace_input.js --in <export.csv> --out-dir <out> --drop-list drop_list.json
```

**Step 4 — IDI request email.** Draft a short email for the user to send with the
sheet attached. Plain language, no boilerplate: what's attached, row count, columns
(First/Last/Address/City/State/Zip), and that addresses are property addresses. Use
the message tool. Do **not** send it — the user sends it.

---

## Procedure 2 — skip-trace return → HubSpot sheets

Two linked CSVs, joined by a minted Real Estate ID:
- **contacts.csv** — one row per owner: First Name, Last Name, Phone 1, Phone 2,
  Phone 3, Email, Source, Real Estate ID (Source is constant `Cold Outbound`)
- **real_estate.csv** — one row per property: Real Estate ID, Street Address, City,
  State, Zip, Area, Neighborhood, Property Type, Beds, Baths, Sq Ft, Year Built,
  Acreage, Last Sale Amount, Last Sale Date

The RE-ID (`RE-xxxxxxxx`) is minted from the property address and is stable across
runs; it goes on the property row and every owner tied to it. Property details are
joined from the original CRS export by address, so **Procedure 2 needs both files**.
Verified trace name (`NAME:` First/Last) is used on a hit, else the input name.
Phones → `(000) 000-0000`, email lowercased, Zip → first 5. **Area and Neighborhood
are supplied manually per batch** (`--area`, `--neighborhood`); Property Type
defaults to Single Family. **Capitalization is normalized on the output sheets** —
names, street address, city, area, neighborhood and property type are Title-Cased,
State is upper-cased (e.g. `TN`), email stays lower-cased; phones, zip, IDs, numbers
and dates are untouched.

Ask the user for Area and Neighborhood before running if not given.

**Step 1.** Build candidate sheets + the pass-2 check list:
```
node scripts/proc2_hubspot_sheets.js --trace <return.csv> --crs <export.csv> \
    --out-dir <out> --area "<Area>" --neighborhood "<Neighborhood>"
```
The script already does cleanup: drops contacts with no phone, drops Real Estate
rows with no reachable owner, keeps a property if at least one owner has a phone.

**Step 2 — dedup pass 2 (connector).** For each property in `dedup_check_pass2.json`,
search HubSpot **Contacts** matching **every owner name**, **every phone**
(`phone` and `mobilephone`), and the **property address** (Contact `address`). If
any match, the whole property is deleted from both sheets. Collect matched RE-IDs
(or addresses) into `drop_list.json`.

**Step 3.** Re-run with the drop list:
```
node scripts/proc2_hubspot_sheets.js --trace <return.csv> --crs <export.csv> \
    --out-dir <out> --area "<Area>" --neighborhood "<Neighborhood>" --drop-list drop_list.json
```

---

## Procedure 3 — Enzo dialer sheet

One row per property, both owners side by side. Consumes the (already deduped)
Procedure-2 outputs.

Columns: Owner 1 Full Name, Owner 2 Full Name, Owner 1 Phone 1, Owner 1 Phone 2,
Owner 2 Phone 1, Address, City, State, Zip, Area, Neighborhood. Full name = first +
last (entity name for trusts). Phones are **bare 10-digit** (`0000000000`, no
punctuation); Zip is first 5. Capitalization is normalized the same way as the
Procedure 2 sheets (names / address / city / area / neighborhood Title-Cased, State
upper-cased) — idempotent, so re-running on already-normalized input is a no-op.

```
node scripts/proc3_enzo_sheet.js --contacts contacts.csv --real-estate real_estate.csv --out-dir <out>
```

If the Real Estate sheet carries a bucket column (added later by the separate
classifier skill — header like "Opportunity Type" / `dev_opportunity_type`), the
script splits output into one sheet per bucket automatically. With no bucket column
it writes a single `enzo_dialer.csv`.

---

## HubSpot dedup (connector calls)

Use the HubSpot connector against the **Contacts** standard object (account
241925428). The Real Estate and Lead custom objects **cannot be read through the
connector**, which is why address matching is done against the Contact `address`
property, not the Real Estate object.

- **Pass 1** (Procedure 1): match owner names (`firstname`/`lastname`) and property
  `address`.
- **Pass 2** (Procedure 2): match owner names, phones (`phone` and `mobilephone`),
  and property `address`.
- Matching logic is OR: any hit drops the whole property.
- Batch the searches (one filtered search per property, or a small set of OR
  filters) rather than one call per owner. Normalize before comparing — case-
  insensitive names, digits-only phones, street-level address.
- If the connector is unavailable or a search errors, stop and tell the user; do
  not ship an un-deduped list silently.

See `references/field_mapping.md` for the column-alias resolver, RE-ID details,
and exact field handling.

## Style and data realities

- Concise plain language, no boilerplate. Classification/flag reasoning should be
  usable as a cold-call opening line where relevant.
- Delete inapplicable fields rather than leaving placeholder values. Flag data
  gaps; never guess.
- **Acreage from CRS is unusable** (`0.00` or `<1`). The scripts blank it and flag
  it — never trust it; real acreage comes from GIS.
- CRS Parcel ID is TN CAMA format (e.g. `078G F 027.01 000`) — carried as-is, not
  parsed.
- If the script can't resolve the property-address column it stops with a FATAL
  flag — the export header text differs from the alias table; extend
  `ALIASES` in `scripts/crs_common.js` and re-run.
