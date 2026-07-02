# Unincorporated Williamson adapter

**Org:** `services8.arcgis.com/hkhKI6Qq7rjvBjZU/`
**Routing:** Williamson County point NOT inside any incorporated `NAME` (CountyMap_gdb/2).

## Endpoints
- Zoning: `CountyMap_gdb/FeatureServer/15` (returns code only).
- Parcels: `Parcels/FeatureServer/0` — `PARCEL_ID`, `SQFT_ASSES`, `AC` (use this for acreage),
  `IMP_VAL`, `OWNER_1`. Fields are coded, not labeled — decode tables needed (CITY/NEIGHBORHD/PROP_TYP).
- Routing: `CountyMap_gdb/FeatureServer/2` (`NAME`). Flood `/25`. Soils `Soils/FeatureServer/0`.

## Min-lot decode (acres)
A=15; RP-5/RD-5=5; RP-1/RD-1=1; SIC=1; MGA-1=1; MGA-H=20,000 sf; H=20,000 sf;
TCA-4 (Triune Character Area-4)=½ ac (or 8,000 sf conservation), multifamily 1 ac / 2 du-ac.
Commercial GC/CC/NC/OI → Mixed Use.

## Future-intent
Special Area Plans layered on base districts: Triune; **Arrington "AV" district** (adopted Mar 2025).
AV is treated as a **reserved manual-review** flag for dimensions — AV draft standards, no public
sewer, poor septic soils, 100-yr floodplain S of SR 96. The full Arrington SAP core geometry test
(~37-parcel village core) is a future refinement; for now AV zoning → Manual Review on density.

## UGB caveat
A point here may also sit in the **Nolensville UGB**. If so, the legal zoning is still COUNTY (what
we bucket on); the town `new_zoning` CD designation is future-intent → write as upside in bucket_reason.

## Arrington AV — geometry test (built)
The Arrington Village SAP is an **adopted mapped zoning district** ("AV", adopted Mar 2025), so
the geometry test is a real point-in-polygon: the zoning point query (`CountyMap_gdb/FeatureServer/15`)
returning **AV** means the parcel is inside the SAP core — no separate hand-drawn boundary needed.
Handling when AV is returned: **suppress Subdivision**, do NOT auto-assign Mixed Use (the mixed-use
program is limited to the SR 96 commercial node, which can't be determined from zoning alone), and
emit **Manual Review** with the SAP caveats (draft AV dimensional standards; no public sewer; poor
septic soils; 100-yr floodplain S of SR 96). If Williamson later publishes a distinct SAP-core or
SR-96-node sub-layer, point the test at it to split node-Mixed-Use from core-residential automatically.
