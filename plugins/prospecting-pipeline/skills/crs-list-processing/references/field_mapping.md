# Field mapping & handling reference

Read this when a file's headers don't resolve, when you need to confirm how a
field is handled, or when extending the skill to a new export format.

## Column resolution

Exports vary in their exact header text, so the scripts resolve **logical fields**
to whatever the file actually calls them, using the `ALIASES` table in
`scripts/crs_common.js`. Matching is case-insensitive and ignores punctuation.

If a needed column isn't found:
- The **property address** is required. If it can't be resolved, the script stops
  with a `FATAL` flag. Open `crs_common.js`, add the real header text to
  `ALIASES["prop_address"]`, and re-run.
- Other fields resolve to blank and are listed under `FLAGS:` (e.g. "Unresolved
  (left blank): beds, baths"). Decide whether that's acceptable for the batch.

To verify the resolver against a real export, check the first printed summary —
"Properties read" and "Owner rows written" should be sane for the file size.

### Logical fields the scripts look for

CRS export: `owner1_full`, `owner1_first`, `owner1_last`, `owner2_full`,
`owner2_first`, `owner2_last`, `prop_address`, `prop_city`, `prop_state`,
`prop_zip`, `parcel_id`, `prop_type`, `beds`, `baths`, `sqft`, `year_built`,
`acreage`, `last_sale_amt`, `last_sale_dt`. (`mail_address` is resolved only so it
can be deliberately avoided — never output the mailing address.)

Skip-trace (IDI) return: `trace_in_first`, `trace_in_last` (the input name we
submitted, used as fallback), `trace_first`, `trace_last` (the verified `NAME:`),
`trace_address` (echoed input address — the join key back to the property),
`phone1`, `phone2`, `phone3`, `email`.

Real Estate sheet (Procedure 3 input): a `bucket` column is recognized from headers
like "Opportunity Type", `dev_opportunity_type`, "Bucket", or "Segment".

## Owner / entity logic

- A person with both first and last → First Name + Last Name.
- An entity/trust (only a full name, no usable first/last split, or a name
  containing an entity keyword like LLC, TRUST, INC, ESTATE, LP, CHURCH,
  PROPERTIES, HOLDINGS, ET AL) → full name in **First Name**, **Last Name blank**.
- Keyword list lives in `ENTITY_HINTS` in `crs_common.js`; add to it if real data
  shows entity types it misses.

## Real Estate ID

`mint_re_id(address, city, state, zip)` = `RE-` + first 8 hex of SHA-1 of the
normalized address (uppercased, punctuation stripped, spaces collapsed). The same
property always mints the same ID, so IDs are stable across runs and shared between
the property row and its owner rows. The return file is joined to CRS properties on
the **street-level** normalized address, which tolerates minor formatting
differences between the export and the trace return.

## Formatting rules

| Field | Rule |
|---|---|
| Phone (Procedures 1–2) | `(000) 000-0000`; leading US `1` stripped; non-10-digit → blank |
| Phone (Procedure 3, Enzo) | bare `0000000000`; non-10-digit → blank |
| Email | lowercased, trimmed |
| Zip | first 5 digits |
| Acreage | blanked if `0.00`, `<1`, `>`, or empty — flagged, never trusted |
| Property Type | falls back to "Single Family" when blank |
| Names / address / city / area / neighborhood / property type | Title-Cased on the Procedure 2 & 3 output sheets |
| State | upper-cased on output (e.g. `TN`) |
| Parcel ID | carried as-is (TN CAMA format); not parsed |

## Cleanup (Procedure 2)

Applied automatically, in order:
1. Drop contacts with no phone.
2. Keep a property only if at least one owner still has a phone.
3. Drop Real Estate rows with no reachable owner.

A skip-trace row whose address matches no CRS property is skipped and counted in
the flags — usually a sign the return address text drifted from the export; check
those by hand.

## Dedup passes (connector)

Both passes hit the HubSpot **Contacts** object only (custom objects aren't
connector-readable). The scripts emit a check list; you run the searches and feed
back a `drop_list.json`.

- **Pass 1** (`dedup_check_pass1.json`): per property, `owner_name_keys` +
  `address`. Match owner names (`firstname`/`lastname`) or `address`.
- **Pass 2** (`dedup_check_pass2.json`): per property, `owner_name_keys` + `phones`
  + `address`. Match names, phones (`phone`/`mobilephone`), or `address`.
- Any single hit drops the entire property. `drop_list.json` accepts property
  addresses or `RE-` IDs.
