# Brentwood adapter

**Host:** `maps.brentwoodtn.gov/arcgis/rest/services` (own server)
**Routing:** Williamson incorporated `NAME = BRENTWOOD`. County `Zones` does NOT cover it.

## Endpoints
- Zoning: `Datasets/AdministrativeAreas/MapServer/9` — field `Zoning` (e.g. "R-2").
- Parcels: `Datasets/LandRecords/MapServer/2` (acreage field varies: Acres/CALC_ACRE/GIS_ACRES).
- In-house geocoder: `…/CompositeLocator`.

## Min-lot decode (acres) — note these are LARGE
AR = 3; R-1 = 2; R-2 = 1; OSRD = clustered (yield governed by open-space set-aside — verify plan).
Commercial C-1..C-4 → Mixed Use (C-4 Town Center is the most mixed-use).

Brentwood's large minimums matter: a 36-ac OSRD parcel still yields a real subdivision count.

## Test case
- Sunset Rd parcel — OSRD, 36.3 ac vacant → **Subdivision**.
