---
name: dev-opportunity-classifier
description: >-
  Classify each real-estate / Real Estate record into one of four cold-outreach development
  buckets — Infill, Subdivision, Mixed Use, or Owner Occupant — by pulling current LEGAL zoning
  and acreage live from county/city GIS and applying an ordered decision tree. Use this whenever
  the user has a property list, parcels, a CRS export, or HubSpot Real Estate records and wants
  them segmented / bucketed by development opportunity, "opportunity type", dev_opportunity_type,
  or "which buyer story should the rep lead with" — even if they don't name the four buckets.
  Covers Metro Nashville/Davidson and Williamson County jurisdictions (unincorporated Williamson,
  Brentwood, Franklin, Nolensville, Thompson's Station, Spring Hill).
---

# Dev-Opportunity Classifier

Takes a list of real-estate records and writes **one** value per record: the development
opportunity bucket. Every record stays dialable — the bucket only decides which buyer story the
rep leads with. Classification runs **fully automated**: records in, buckets out, no per-record
human classification. Manual-review flags are *reserved exceptions* for genuine data gaps (a
planned district with no published plan of record, draft dimensional standards, a jurisdiction
with no queryable GIS), never the normal path. Design toward minimizing them.

## The two facts you must get from GIS, not CRS

A CRS export is the structure-data foundation and is **accurate for structure** (building sqft,
beds/baths, year built, last sale, land/improvement values, address, parcel ID). But **two CRS
fields are unusable and must come from GIS**:

- **Zoning** — CRS zoning is wrong. Pull legal zoning from the jurisdiction's GIS adapter.
- **Acreage** — CRS acreage is `0.00` / `<1`, garbage. Pull acreage from the GIS adapter.

Believe the geometry over the mailing address, every time.

## Workflow

Run `node scripts/classify.js input.csv output.csv` (it auto-detects and skips the CRS metadata
preamble, mapping the real CRS headers: Parcel ID, Property Address, Total Square Footage, Year
Built, Last Sale Date, Improvement Value, Land Value). Pass `--county williamson|davidson` to
set the routing hint for the whole list. It then:

1. **Geocode pass** — geocode every address → centroid (ArcGIS World GeocodeServer
   `findAddressCandidates`), stored only for the radius median.
2. **Route** — run the incorporated-areas test to pick the jurisdiction adapter. The mailing
   city is NOT reliable; a "Thompsons Station" or "Franklin" address is routinely something else.
   See **Routing** below.
3. **Query the adapter** — one point query for legal zoning, one for acreage. Adapters live in
   `scripts/gis_adapters.js`; per-jurisdiction endpoint docs + decode tables in `references/`.
4. **Run the decision tree** (below), stop at first match, append the output columns.
5. **Write CSV out** keyed on Parcel ID, original columns preserved.

For an offline / no-network run (e.g. testing the tree on supplied zoning), pass `--offline` and
include `adapter`, `gis_zoning`, `gis_acreage` columns (plus `design_concept` for Franklin,
`in_main_street_overlay` for Nolensville, and optional `_lat`/`_lon` for the radius median).

If you need to understand or extend a specific adapter, read that jurisdiction's file in
`references/`. Do not rebuild GIS access on browser scraping — it's slow and fragile at scale.
One fast point query per record per layer.

## Core logic — ordered decision tree (STOP at first match)

**1. Mixed Use** — fires when **any** of:
   - the parcel's **current legal zoning** is commercial / mixed-use, OR
   - it sits inside an **adopted mixed-use overlay or design concept that is part of the
     regulatory map** (e.g. Franklin Envision `Design_Concepts`, Nolensville
     `overlay_main_street_village`), OR
   - it's a **planned district whose adopted plan mandates a mixed-use program** (e.g. Spring
     Hill PZD/TND). The bucket fires on the legal mixed-use zoning; per-parcel yield is
     **manual-review** (plan of record) — see Planned Districts below.

**2. Subdivision** — residential parcel (or agricultural, treated **optimistically** as if a
   rezone to ~1-ac lots is achievable) where estimated yield is **more than 4 lots** (5+).
   Yield ≈ acreage ÷ min-lot, or acreage × density. **Suppress** for open-space / conservation
   districts (Nolensville CD-1, "Natural" areas) and flag constrained in the reason.

**3. Infill** — not a subdivision, and **ALL THREE** of these signals are true (every one must
   be present; if any single signal is missing or its data can't be resolved, the record does
   NOT qualify as Infill and falls through to Owner Occupant):
   - primary-structure sqft **< 75%** of the **1-mile-radius neighborhood median**, AND
   - **year built before 2010**, AND
   - ownership tenure **≥ 20 years**.
   Nearby teardown activity (very low improvement value) is noted as support, not required.

**4. Owner Occupant** — everything else. "A house that works as a house" (residual; in practice
   a newer, larger, or recently-purchased home that does not trip all three Infill signals).

**Reserved 5th value — Manual Review** — emitted only for genuine data gaps: unknown/unresolvable
   zoning, or a planned district with no published plan of record (Thompson's Station TC/SP/PN).

### THE NO-SPECULATION RULE (critical)

Never assign Mixed Use — or any development bucket — from a **non-binding comprehensive-plan
future land use** alone. That includes Spring Hill `flu1`, a Thompson's Station General Plan
placetype, and a town's future/UGB zoning on a parcel whose **legal** zoning is still county.
Those are **upside only** → write them into `bucket_reason`, never into the bucket itself.

The distinction that matters: an **adopted overlay / design concept that is part of the
regulatory map COUNTS** (it's enforceable zoning). A **non-binding plan/FLU map DOES NOT.**

### Planned districts → manual-review for density

PZD / TND / PUD / PD (Spring Hill) and TC / SP / PN (Thompson's Station) have no published
queryable plan of record. Route and zone them automatically, assign the bucket from the legal
district, then set in `bucket_reason`:
`dimensional_basis = "<district> planned district (plan of record <ord #s>) / manual review"`.

## Routing — which adapter to use

1. Geocode → centroid.
2. **Incorporated-areas test (authoritative).** Williamson:
   `CountyMap_gdb/FeatureServer/2` field `NAME`. Spring Hill straddles two counties — use SH's
   own `City_Limits_view/2`, or both counties' incorporated layers.
3. County `Zones` layers do **NOT** cover incorporated cities (Brentwood, Franklin, Thompson's
   Station, Spring Hill) — use the city's own zoning service.
4. Nolensville's adapter also fires for parcels inside the **Nolensville UGB** (not just town
   limits); for UGB parcels, bucket on the **county legal** zoning and flag the town `new_zoning`
   future designation as the entitlement caveat (no-speculation rule).

### Adapter-selection table

| Jurisdiction | When it applies | Reference file |
|---|---|---|
| Davidson / Metro Nashville | Address in Davidson County | `references/davidson.md` |
| Unincorporated Williamson | Williamson, not in any incorporated `NAME` | `references/unincorporated-williamson.md` |
| Brentwood | Incorporated `NAME = BRENTWOOD` | `references/brentwood.md` |
| Franklin | Incorporated `NAME = FRANKLIN` | `references/franklin.md` |
| Nolensville | Town limits OR Nolensville UGB | `references/nolensville.md` |
| Thompson's Station | Incorporated `NAME = THOMPSONS STATION` | `references/thompsons-station.md` |
| Spring Hill | Inside SH `City_Limits_view/2` (Maury + Williamson) | `references/spring-hill.md` |

## Output

Append three columns; everything else on the record is a read-only input. CSV headers are the
**display labels**; the internal field names are in parentheses.

- **"Opportunity Type"** (`opportunity_type`) — `Infill` | `Subdivision` | `Mixed Use` |
  `Owner Occupant` | `Manual Review`.
- **"Opportunity Type Reason"** (`opportunity_type_reason`) — a one-line rep talking point.
  **Write it as a cold-call opener**: explicit enough that a rep can read it aloud to start the
  call. Put upside (future intent) and any manual-review flag here.
- **"Percentage of Neighborhood Median Sqft"** (`percentage_of_neighborhood_median_sqft`) — the
  underbuilt % used for the Infill test (blank when no 1-mile median could be computed).

Reason examples (tone target):
- Subdivision: `12.4 ac of R-1 (2-ac min) — yields ~6 lots; owner held since 1998.`
- Infill: `1,040 sf vs 1-mi median 2,300 sf (45%); built 1956; owner 24 yrs. Value is in the dirt.`
- Mixed Use: `Mixed Use by adopted overlay/concept: Envision Factory District — by-right, not a future-plan guess.`
- Manual Review: `TC planned district — density/use from plan of record, not in GIS. Manual review.`

## Neighborhood grouping

The Infill median is computed over a **1-mile geographic radius** around each parcel (NOT the CRS
subdivision field and NOT the Real Estate Area/Neighborhood property — those don't align). Each
record's median heated sqft = the median of all improved records within 1 mile, computed at
runtime, **ephemeral, never stored**. Requires a centroid per record (geocoded in the live pass).
`scripts/metrics.js` (`radiusMedianSqft`) handles it; radius is tunable via `--radius`.

## Style / data realities

- Concise plain language, no boilerplate. `bucket_reason` reads as a cold-call opener.
- Delete inapplicable fields rather than leaving placeholders. **Flag data gaps; never guess.**
- CRS acreage AND CRS zoning are unusable — both come from GIS. CRS structure data is fine.
- Believe the geometry over the mailing address, every time.

## Network requirement

The adapters make live HTTPS calls to public ArcGIS REST and WFS endpoints (county/city GIS) and
to `geocode.arcgis.com`. The runtime environment must allow outbound network to those hosts. If
calls fail with network/egress errors, the environment's outbound network is the cause, not the
skill.
