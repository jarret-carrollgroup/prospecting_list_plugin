# Franklin adapter

**Org:** `services1.arcgis.com/du2kAhlOU8gWyWb5`
**Routing:** Williamson incorporated `NAME = FRANKLIN`. County `Zones` does NOT cover it.

## Endpoints
- Parcel: `Parcels_ZoningMap` — `PARCEL_ID`, `PROP_STREE` (address "806 LIBERTY PK"), `CALC_ACRE`, owner, values.
- Base zoning: `ZoningBaseDistricts_Old` — field `ZONECLASS` (null in outer/annexed areas).
- Overlays: `NewZoning`.
- **Envision Franklin** future-intent: `Design_Concepts` — `DCABBREV`/`DEFINITION`. An adopted
  design concept is part of the regulatory map → **counts** as a Mixed-Use trigger (NOT speculation).

## Decode
Base min-lot (sqft): R-1=20,000; R-2=15,000; R-3=9,000; R-4=7,500; R-5=6,000; R-6=5,000. CC = mixed.
Commercial CC/GC/OR/CI → Mixed Use.

**Design concepts that ARE mixed-use** (→ Mixed Use): FD (Factory District), MS (Main Street),
NMU (Neighborhood Mixed-Use).
**Design concepts that are residential** (→ NOT a mixed-use trigger, upside note only):
MR (Mixed Residential), CR (Compact Residential), NG (Neighborhood Green).

## Test cases
- 209 Old Liberty Pk — R-2 base + **Factory District** concept → **Mixed Use**.
- 208 E Main — CC + **Main Street** → **Mixed Use**.
- 806/810 Liberty Pk — R-3 + **Mixed Residential** → residential bucket (MR is not a mixed-use trigger).
