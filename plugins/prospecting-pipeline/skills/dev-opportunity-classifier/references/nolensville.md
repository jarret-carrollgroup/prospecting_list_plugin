# Nolensville adapter

**WFS:** `nolensvilletn.interactivegis.com/geoserver/nolensvilletn/wfs`
**Routing:** incorporated `NAME = NOLENSVILLE` → legal zoning = town CD district.
(For UGB-but-unincorporated parcels, use the Williamson adapter for LEGAL zoning and add the town
`new_zoning` as a future caveat — see unincorporated-williamson.md.)

## Query quirk (important)
`GetFeatureInfo` is broken (returns 0 features even where features exist). **Use WFS `GetFeature`
with a tiny (~2 m) bbox** for point-in-polygon. Layers are unadvertised in GetCapabilities but queryable.

## Layers
`new_zoning` (field `new_zone`), `urban_growth_boundary`, `overlay_main_street_village`,
`overlay_special_requirements`, `overlay_hilltop_protection`, `parcels`.

## CD decode (du/ac)
CD-1 = open space → **suppress Subdivision**, flag constrained.
CD-2L = 0.5; CD-2 = 1.1; CD-3L = 2; CD-3 = 4 (dominant residential).
CD-4HV = 6; CD-4 = 12 (mixed-use center); CD-4C = 2 + commercial; CD-OI = office; CDH = hamlet.
**Mixed Use:** CD-4 / CD-4HV / CD-4C / CD-OI, or any parcel in `overlay_main_street_village`.
Newly-annexed default = CD-2L/CD-2.

## Test case
- 7473 Nolensville Rd — unincorporated, county MGA-1 (legal), town future CD-1 + floodplain →
  **Subdivision-with-entitlement-risk** (NOT Mixed Use — the CD designation is future intent only).
