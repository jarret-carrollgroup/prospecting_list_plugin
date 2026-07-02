# Davidson / Metro Nashville adapter

**Host:** `maps.nashville.gov/arcgis/rest/services`
**Routing:** any address in Davidson County (county_hint="davidson" routes here directly).

## Endpoints
- Base zoning: `Zoning_Landuse/Zoning/MapServer/14` — field `ZONE_DESC` (e.g. "R8","RS5","MUL").
- Parcels: `Cadastral/Parcels/MapServer/0` — `APN`, `Acres` (reliable), `LandAppr`/`ImprAppr`, `Zoning`, `LUDesc`.
- Future-intent (NON-binding, upside only): `Planning/CCM/MapServer/2` — `Transect`/`PolicyCode`/`PolicyDesc` ("Maintenance" = stay-as-is).
- Overlays: `Zoning_Landuse/Zoning/MapServer` sublayers (13 = Urban Zoning Overlay).

## Decode rule (the trick — fully encoded, no remaining gap for residential)
- `R<n>` / `RS<n>`: the **numeric suffix is the minimum lot size in THOUSANDS of sqft** —
  `min_lot_ac = n*1000 / 43560`. R8 = 8,000 sf, RS5 = 5,000 sf, R40 = 40,000 sf.
- `RM<n>`: the suffix is **max dwelling units per acre** (RM20 = 20 du/ac), NOT a lot size →
  decoded as density, not min-lot.
- `SP` (Specific Plan): planned district → Manual Review (plan of record).

Mixed-use / commercial (→ Mixed Use bucket): MUN/MUL/MUG/MUI, CL/CS/CA/CF/CN/CC/CT, ON/OL/OG/OR/OP, DTC.
Industrial: IWD/IR/IG. Agricultural: AG / AR2a (AR2a = 2-ac large-lot).

The R/RS/RM suffix rules cover every residential district, so there is **no remaining min-lot
encode gap** for Davidson — non-residential districts don't need a min-lot for bucketing.
Building sqft is not in GIS (assessor chain via APN→account→padctn.org optional; CRS supplies it).

## Test cases
- 2400 Belmont Blvd — R8, 4,659 sf, built 2006 → **Owner Occupant**.
- 365 Natchez — R-6, $8,100 improvement, long tenure → **Infill** (teardown).
