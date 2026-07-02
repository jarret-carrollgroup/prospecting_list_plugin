# Spring Hill adapter (straddles Maury + Williamson)

**Org:** `services1.arcgis.com/tF0XsRR9ptiKNVW2`
**Routing (authoritative):** SH's own `City_Limits_view/FeatureServer/2`. Do **NOT** route on
`SpringHillParcels` coverage — it's incomplete on the Williamson side (missed 2797 Buckner, which
IS in SH). County `Zones` don't cover SH. Pull Williamson-side structure from Williamson `Parcels/0`.

## Endpoints
- Zoning: `Zoning_Spring_Hill_view/FeatureServer/2` — `Zone`/`Label`, `Overlay`, `Zone_old`, `CON_Z`, `Ord_Res`.
- Parcels: `SpringHillParcels/FeatureServer/0` — `PARCEL_ID`, `GISLINK`, `COUNTY_ID` (60=Maury/94=Williamson),
  `CITY` 701=SH, `ADDRESS` (number LAST), `CALC_ACRE`, `SQFT_ASSES`, `IMP_VAL`, `EFFYRBLT`.
- PD overlay `Planned_Development_view/0`; conditional `Conditionally_Zoned_view/1`.
- Future-intent (NON-binding, upside only): `2015_Comprehensive_Land_Use_Plan_view/3` field `flu1`.
- City limits `City_Limits_view/2`; county boundary `CountyBoundary_view/0`.

## Legal zoning = Camiros UDC
Conventional: AG, R-1..R-6, C-2..C-5, I-1/I-2. Planned: **PZD / TND / PUD / PD → Mixed Use bucket
fires on the legal planned zoning, per-parcel yield = Manual Review** (plan of record / Standards Book).
Commercial C-2..C-5 → Mixed Use.

**AG is restrictive:** PDs are prohibited in AG, and by-right SF is contested (Ord 21-21 failed).
AG needs a straight AG→residential rezone to develop → no auto-Subdivision. AG + intact high-value
home = **Owner Occupant** (with rezone upside noted).

## Encode-once gap — STILL OPEN (do not guess)
Per-district min-lot for AG + R-1..R-6 lives in the full Camiros UDC Article 4 dimensional table,
which is NOT in the amlegal codified text and was not extractable from search. These numbers are
**not encoded** — `_SH_MINLOT_AC` is empty. Until the official Article 4 table is supplied:
- R-1..R-6 parcels return no min-lot → the tree cannot compute a by-right subdivision yield, so
  large R-x parcels will fall to Infill/Owner Occupant with the note "lot table pending". Pull the
  numbers from the city UDC PDF (primary source) and fill `_SH_MINLOT_AC` to close this.
- AG is handled by the **optimistic** AG rule (assume rezone to ~1-ac lots) per user direction,
  so AG still buckets without the table.

## Test cases
- 2797 Buckner Ln — AG, 7.65 ac, 4,932 sf home → **Owner Occupant** (no by-right subdivision in AG).
- Parcel 166 023.00 — PZD (Alexander Farm plan of record, Ord 17-05/20-09) → **Mixed Use**
  (yield = manual review).
