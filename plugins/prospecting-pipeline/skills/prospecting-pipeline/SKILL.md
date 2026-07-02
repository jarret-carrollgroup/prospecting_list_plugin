---
name: prospecting-pipeline
description: >
  Orchestrate The Carroll Group's end-to-end prospecting pipeline across Google Drive, Gmail,
  and HubSpot. Watches the shared "Prospecting Lists" Drive folders and moves a list from raw
  CRS export -> IDI-ready skip-trace file (+ drafted IDI email) -> classified, deduped,
  CRM-ready import files for HubSpot (Real Estate + Contacts) and the Enzo dialer. Use when the
  user says "run the prospecting pipeline", drops a CRS export in folder 1, or uploads an IDI
  return to folder 3. Wraps the crs-list-processing and dev-opportunity-classifier skills
  (bundled in this plugin).
---

# Prospecting Pipeline

This skill is an **orchestration layer**. The deterministic CSV work is done by two skills
bundled in this same plugin — do NOT reimplement it:

- **crs-list-processing** — `proc1_skiptrace_input.js`, `proc2_hubspot_sheets.js`,
  `proc3_enzo_sheet.js`, `crs_common.js`
- **dev-opportunity-classifier** — `classify.js`

…plus this skill's own glue script, `scripts/orchestrate_glue.js`.

## Environment setup (do this first, every run)

**1. Confirm Node 18+.** These scripts are plain ES modules and use Node's built-in `fetch`
and CSV handling — there is **no `npm install` step and no external dependency**. Run:

```bash
node --version   # must be v18 or newer
```

If `node` isn't found or reports v17 or older, stop and tell the user to install Node 18+
(any LTS release). Everything else the scripts use is built into Node. (This replaces the old
Python + `requests` setup, which was the #1 setup failure — there is nothing left to install.)

**2. Resolve the bundled scripts by lookup (never hardcode paths).** Use Glob:
- `**/skills/crs-list-processing/scripts/proc1_skiptrace_input.js` (and proc2, proc3)
- `**/skills/dev-opportunity-classifier/scripts/classify.js` — note its **folder** is the
  `--classifier-dir` you pass to the parallel driver below
- `**/skills/prospecting-pipeline/scripts/orchestrate_glue.js`
- `**/skills/prospecting-pipeline/scripts/classify_fast.js`

Any copy of a script works (they are identical wherever installed). Use the scratchpad as the
working dir for all intermediate CSVs.

## Shared Drive folder IDs (Prospecting Lists)

The whole team works out of one shared folder set:

| Folder | ID |
|---|---|
| `1. CRS Export - In Queue` | `1MOl6H3Lab5Waqup5m7C9av0q_8fGGiA3` |
| `2. Ready for IDI` | `1y_ZHFg2gOiD_e54Lhl5smuhlk0hYE4jC` |
| `3. IDI Done - Upload to Claude` | `1bzWt7Yz-VxTAwycDPNFnQ-dtXrTomSdC` |
| `4. Real Estate Ready for Hubspot` | `12FYfoJOjw8yc8RQrUjZCxzGo_7nXIo9F` |
| `5. Contacts Ready for Hubspot` | `1SDbeH_JA9Q8o3pqKp1JsRlAayPMbvTWo` |
| `6. Ready for Enzo` | `1ACuYl4nVmSoBSR_79HanY3YN_CAkdCZA` |
| `Archive` | `1BAc9gdQrQ6lE-v5_0s9hYs_LKgXYoLTg` |

Find the Archive subfolders (`CRS Processed`, `IDI Processed`, `Sent to IDI`) at run time by
searching with parent = the Archive ID and mimeType = the Drive folder type. Capture their IDs.

> If a folder ID ever fails to resolve (folders were recreated), fall back to locating the
> "Prospecting Lists" folder by name and re-reading its children.

## Connector constraints (read before you act)

- **No move / no delete in the Drive connector.** It only copies, creates, downloads, searches.
  "Archiving" means **copy** the file into the Archive subfolder; the original stays in the
  source folder. To avoid reprocessing, **skip any source file whose title already exists in the
  matching Archive subfolder** (CRS vs `CRS Processed`, IDI return vs `IDI Processed`). The
  source folders are not auto-emptied; the user can delete originals manually.
- **CSV uploads must stay CSV.** On every Drive file creation, pass the CSV mime type with
  conversion-to-Google-type disabled and the text content — otherwise Drive turns the CSV into a
  Google Sheet.
- **HubSpot dedup reads Contacts only.** The Real Estate custom object isn't searchable via the
  connector, so dedup is an owner/Contacts dedup used as a proxy for "property already in CRM".
- **classify.js needs outbound HTTPS** to ArcGIS / WFS / geocoding endpoints. If it fails with
  network/egress errors, that's the environment, not the script — stop and tell the user.

## Determining which stage to run

List folders 1 and 3. Run **Stage 1** for each new CSV in folder 1, **Stage 2** for each new
file in folder 3. "New" = title not already in the corresponding Archive subfolder. Each CRS
file is an independent **list**; name all of its outputs after the source file stem.

---

## STAGE 1 — CRS export → IDI-ready file + drafted IDI email

For each new CSV in folder 1:

1. **Download** it and save `<stem>.csv` in the working dir.
2. **Skip-trace input (pass A):** `node <proc1> --in <stem>.csv --out-dir <work>` →
   `skiptrace_input_IDI.csv` + `dedup_check_pass1.json`.
3. **HubSpot dedup pass 1:** read `dedup_check_pass1.json`; batch-search HubSpot Contacts on the
   owner names and property addresses. Any hit ⇒ property already in CRM. Write matched addresses
   to `drop_list.json`.
4. **Skip-trace input (pass B):** rerun proc1 with `--drop-list drop_list.json`. Final IDI file.
5. **Upload** the final file to folder 2 as `<stem>_IDI_Ready.csv` (CSV mime, no conversion).
6. **Draft the IDI email (do NOT send):** to `batchfiletransfer@ididata.com`; subject names the
   list and record count; body states the column order (First Name, Last Name, Address, City,
   State, Zip), the row count, and that all addresses are property addresses. Try to attach the
   CSV; if attachments are unsupported, add a line that the file is in Drive › `2. Ready for IDI`
   to attach before sending.
7. **Archive:** copy the original CRS file → `Archive/CRS Processed`; copy `<stem>_IDI_Ready.csv`
   → `Archive/Sent to IDI`. (Leave the working copy in folder 2 to send.)
8. **Report:** list name, rows in / dropped / IDI rows out, that the draft was created (unsent),
   and that the user should review + attach (if needed) + send.

---

## STAGE 2 — IDI return → classified CRM import files

Ask the user for the **Area** and **Neighborhood** for the list at run start. For each new file
in folder 3:

1. **Download** the IDI return. Find the matching original CRS export in `Archive/CRS Processed`
   (match by stem; if ambiguous, ask) and download it too.
2. **Classify (live GIS, parallel):** use the parallel driver — it reuses the classifier's exact
   logic but runs the GIS calls concurrently (~4× faster on big lists; output is identical):
   `node <classify_fast.js> <crs>.csv <classified>.csv --classifier-dir <dev-opportunity-classifier/scripts>
   [--county williamson|davidson] [--workers 8]`.
   Review the bucket tallies on stderr. Manual-review rows stay in the pipeline (flagged, not
   dropped). If `classify_fast.js` can't be found, fall back to `classify.js` with the same args
   minus `--classifier-dir`/`--workers` (just slower). Lower `--workers` if a GIS host rate-limits.
3. **HubSpot sheets (pass A):** `node <proc2> --trace <return>.csv --crs <crs>.csv --out-dir <work>
   --area "<Area>" --neighborhood "<Neighborhood>"` → `contacts.csv`, `real_estate.csv`,
   `dedup_check_pass2.json`.
4. **HubSpot dedup pass 2:** batch-search HubSpot Contacts on names, phones, and addresses from
   `dedup_check_pass2.json`; write matched real-estate IDs/addresses to `drop_list.json`; rerun
   proc2 with `--drop-list`.
5. **Join buckets + split (glue):** `node <orchestrate_glue.js> --classified <classified>.csv
   --real-estate <work>/real_estate.csv --out-dir <work>` → `real_estate_bucketed.csv` (all rows
   + `Opportunity Type`) and one `real_estate_<bucket>.csv` per bucket. Check FLAGS for unmatched
   rows (address drift).
6. **Enzo sheets:** `node <proc3> --contacts <work>/contacts.csv --real-estate
   <work>/real_estate_bucketed.csv --out-dir <work>` → `enzo_<bucket>.csv` per bucket.
7. **Upload (CSV mime, no conversion):** each `real_estate_<bucket>.csv` → folder 4;
   `contacts.csv` (single file) → folder 5; each `enzo_<bucket>.csv` → folder 6.
8. **Archive:** copy the IDI return → `Archive/IDI Processed`.
9. **Report:** per-bucket counts, contacts count, properties dropped by dedup, any unmatched /
   manual-review flags, and the HubSpot import-order reminder: **import Real Estate first** (keyed
   on the unique `Real Estate ID`), **then Contacts** (associate via `Real Estate ID`).

---

## Notes
- Owner explosion, entity/trust handling, property-address-on-both-rows, RE-ID minting, phone
  formatting, acreage scrubbing, and bucket splitting are all handled inside the bundled scripts —
  trust them; don't post-process their output by hand.
- If proc1/proc2 print a `FATAL` flag about an unresolved property-address column, the CRS export
  uses a header alias not yet known; add it to `crs_common.ALIASES["prop_address"]` and rerun (see
  the crs-list-processing skill).
