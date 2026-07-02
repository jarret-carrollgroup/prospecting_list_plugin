# Thompson's Station adapter

**Routing:** Williamson incorporated `NAME = THOMPSONS STATION`. County `Zones` does NOT cover it.
Mailing city is unreliable here — "Franklin" addresses are routinely TS. Believe the geometry.

## Endpoint (note the projection)
Zoning: `services5.arcgis.com/87JVFQUjjFiLK0OL/arcgis/rest/services/Public_Zoning_Map/FeatureServer/284`
Query with **`inSR=102100`** (Web Mercator). Field `Zoning_Class` (or `Zoning`); full name
`Zoning_Full_Class`; `parcel_id` matches county GISLINK format (RE-ID join carries through).

## Density decode (LDO Table 4-1, du/ac)
T2=0.125; D1=1.0; D2=1.5; D3=3.0; T3=3.0; T4/T4O/T5 = per plan; NC=12.
**Mixed Use:** T4/T4O/T5/NC/CC (only if that's the current legal zoning).
**Planned districts TC / SP / PN → Manual Review** (plan of record, not published as a layer).
TC full name = Transect Community.

## Durable caveats (bucket_reason)
- PDP (Planned Development Plan) mandatory for D2/D3/T3/T4/T5 — can't plat by-right at scale.
- **Sewer is a hard gate** — no Sewer Availability Letter = plat denied; much of TS is unsewered.
- Thompson's Station Rd East is LOS F (failing) → big development triggers a Transportation Impact Study.

No public Future Land Use service → TS future-intent is a reserved manual exception; bucketing
still runs fully automated on current legal zoning.

## Test cases
- Parcel 145 01101 — D2, 153.7 ac vacant → **Subdivision** (~230-unit ceiling at 1.5 du/ac).
- 1876 W Harpeth ("Franklin" mailing, actually TS) — TC planned district → **Manual Review**
  (router catches the wrong mailing city via the incorporated test).
