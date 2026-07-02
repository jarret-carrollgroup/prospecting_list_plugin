# Prospecting Pipeline

End-to-end real-estate prospecting pipeline for The Carroll Group. Turns a CRS export into an
IDI skip-trace request, then into classified, deduped, CRM-ready import files for HubSpot
(Real Estate + Contacts) and the Enzo dialer — orchestrated over the shared "Prospecting Lists"
Google Drive folders, with Gmail and HubSpot.

## What's inside

Three skills:

- **prospecting-pipeline** — the orchestrator. Runs the two human-in-the-loop stages, drives
  Google Drive / Gmail / HubSpot, and ties the other two skills together.
- **crs-list-processing** — builds the IDI skip-trace file, the HubSpot Contacts + Real Estate
  import sheets, and the Enzo dialer sheets.
- **dev-opportunity-classifier** — classifies each property into one of four development buckets
  (Infill, Subdivision, Mixed Use, Owner Occupant) using live county/city zoning + acreage.

## How it works

Two stages, each kicked off by a teammate:

**Stage 1 — `1. CRS Export - In Queue` → `2. Ready for IDI`**
Drop a CRS export in folder 1 and say *"run the prospecting pipeline"*. It produces the
IDI-ready skip-trace file (owners split, property addresses, HubSpot dedup applied), uploads it
to folder 2, drafts the IDI email in Gmail (you review and send), and archives copies.

**Stage 2 — `3. IDI Done - Upload to Claude` → folders 4 / 5 / 6**
After IDI returns the skip-traced file, drop it in folder 3 and run the pipeline again, giving
the **Area** and **Neighborhood** for that list. It classifies every property, applies a second
HubSpot dedup, and writes:
- per-bucket Real Estate files → `4. Real Estate Ready for Hubspot`
- one combined Contacts file → `5. Contacts Ready for Hubspot`
- per-bucket Enzo dialer files → `6. Ready for Enzo`

**HubSpot import order:** import Real Estate first (keyed on the unique `Real Estate ID`), then
Contacts (which associate to their property via the same `Real Estate ID`).

## Requirements

Each teammate needs:

1. **Node.js 18 or newer** installed (any current LTS). The scripts are plain ES modules that
   use Node's built-in `fetch` and CSV handling — **there is no `npm install` step and no
   external dependency**. They run with just `node <script>.js`. (Node 18+ is the only reason
   the old Python + `requests` setup is gone — nothing left to install or break.)
2. **Connectors** authenticated in Cowork (each person connects their own accounts):
   - **Google Drive** — read/write access to the shared "Prospecting Lists" folder.
   - **Gmail** — to draft the IDI request (drafts only; nothing is auto-sent).
   - **HubSpot** — to dedup against existing Contacts.

## Notes & limitations

- The whole team shares one "Prospecting Lists" folder set; the folder IDs are built into the
  orchestrator skill. If those folders are ever recreated, the IDs must be updated in the skill.
- The Google Drive connector cannot move or delete files. "Archiving" copies a file into the
  Archive subfolder and leaves the original in place; the source folders are not auto-emptied.
  Reprocessing is avoided by skipping files already present in the Archive.
- The classifier makes live calls to public county/city GIS services and requires outbound
  internet access.
- Scheduling is intentionally not included — runs are kicked off manually per list.
