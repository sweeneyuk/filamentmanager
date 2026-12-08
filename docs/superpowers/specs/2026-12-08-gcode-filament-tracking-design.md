# Filament Manager: saved print files and G-code filament tracking

Date: 8 December 2026
Status: approved by the owner, 8 December 2026
Repository: `sweeneyuk/filamentmanager`, read at commit `6e8c3ca` plus the stale-layer fix on `fix/stale-layer-deduction`

## 1. Intent

The X2D runs in cloud mode, so the app cannot start prints. The owner wants every print's sliced file kept in the app so a reprint is "download, open in Bambu Studio/Handy, print".

Filament was tracked layer by layer so failed prints would be charged for what was actually laid down. That live tracking has produced wrong totals (a 56.74 g print recorded as 213.8 g from a stale `layer_num`; an IDLE blip deducts layers twice). The owner wants the same failed-print accuracy without the live-state bugs: work out per-layer usage from the G-code, deduct once when the print ends.

## 2. Goals, non-goals, anti-goals

**Goals**

- Keep each print's `.gcode.3mf` and offer it as a download from history.
- Deduct filament once per print, at the end, from the G-code: full totals on FINISH; usage up to the last layer reached on FAILED or cancelled.
- Accurate per-filament amounts for multi-colour prints, including flush/purge.
- Survive a server restart mid-print.
- Flag RFID Bambu spools whose app weight disagrees with the AMS remaining %.

**Non-goals**

- Starting or sending prints to the printer (blocked in cloud mode).
- Changing records of prints made before this ships.
- Auto-correcting spool weights from the AMS.
- Backfilling files for old prints.

**Anti-goals** (any of these means it failed)

- A finished print's deduction differs from the slicer total by more than rounding.
- A print is deducted twice, or deducted for layers beyond the plate.
- Tracking silently stops when the file can't be found (there must be a fallback and a log line).

## 3. Constraints

- Node 20 on Alpine in Docker; SQLite via `sqlite3`; files under `server/data` (mounted to `/mnt/fast/apps/filamentmanager`).
- The printer file comes over FTPS (`ftp.js` `findRemotePrintFile`), as today.
- Bambu G-code is relative extrusion (`M83`). Layers are marked `M73 L<n>`, filament swaps `M620 S<n>` / `T<n>`. Checked against a real X2D file: summed extrusion = 18,721 mm = 56.74 g, equal to the slicer total.
- The live "grams used" on Print Status and the Stream Deck read `state.totalGramsDeducted`; keep that field name.

## 4. Approaches

1. **Usage table at start, single deduction at end (chosen).** On print start: download and keep the file, parse the G-code into a per-layer, per-filament grams table. During the print: record the highest layer reached on the archive row; the live gram figure is read from the table, nothing is written to spools. On FINISH/FAILED: deduct once.
2. Parse only at the end. Simpler, but no accurate live figure and nothing to work from if the file is gone by then.
3. Keep live deductions, sourced from the G-code table. Accurate, but keeps the live-state bug class. Rejected.

The owner chose approach 1 on 8 December 2026.

## 5. Design

### 5.1 Saved file

- `startFtpExtraction` downloads the file once to `data/prints/<archiveId>.gcode.3mf` (a `.gcode` if that's what the printer has) and both weight parsing and thumbnail extraction read the local copy. No second download.
- New column `archives.print_file_path`. History card and details panel get a Download button when it's set; the download filename is the print name, sanitised. Served through the existing authenticated static route pattern.
- Deleting an archive deletes its file.

### 5.2 Usage table

- New module `server/gcodeUsage.js`: `parseGcodeUsage(gcodeText, { diameters, densities })` → `{ layers: [{ layer, grams: { [filamentIdx]: g } }], totals: { [filamentIdx]: g } }`. Pure function, unit tested.
- Uses `Metadata/plate_<n>.gcode` for the plate being printed (same plate detection as `extractWeightsFrom3mf`); if the file holds only one plate's G-code, that one.
- Reads `filament_diameter` and `filament_density` from the G-code header; filament index from `M620 S<n>` / `T<n>` (0-based project filament). Extrusion before the first `M73 L1` counts as layer 0 (purge line, prime). Retractions are summed (net extrusion).
- Filament indices map to AMS trays through the existing `syncSlotTrays` / `activeSlotTrays` mapping, keyed by project filament id.
- The table is cached as JSON next to the file (`<archiveId>.usage.json`) so a restart doesn't re-parse.

### 5.3 During the print

- On each message with a valid `layer_num` (stale-layer rule from the fix still applies), store `max_layer_reached` in state and on the archive row (new column, written at most every few layers).
- `state.totalGramsDeducted` (and per-slot figures) = sum of table layers `0..max_layer_reached`. Display only; no spool writes. `processLayerDeductions`, `deductFilamentForTray` live writes, and the end-of-print reconciliation are removed.

### 5.4 End of print

- FINISH: deduct `totals` per filament.
- FAILED or cancelled: deduct table layers `0..max_layer_reached` (the layer in progress counts as done). A cancel stopped before the first layer is charged for layer 0 only (purge and prime line).
- Cancelled prints: Bambu reports a user cancel as `gcode_state: FAILED` with `print_error` 50348044 (0x0300400C). The app does not tell these apart today. Record them with archive status `CANCELLED` so history shows "Cancelled", and deduct exactly as for FAILED. Other `FAILED` prints keep status `FAILED`. Anything that filters or styles by status (history, analytics, Stream Deck) treats `CANCELLED` like `FAILED`.
- One `UPDATE spools` per spool, `archive_spools` rows and `archives.filament_used_g` written from the same numbers.
- Spool run-out / auto-refill: the existing takeover tracking records the layer at which the tray switched; grams for layers before the switch go to the old spool, after it to the new one.
- Guard: a print (archive id) is deducted at most once (`archives.deducted_at` timestamp column, checked before deducting). Fixes the double-deduct on IDLE blips and repeated FINISH messages.

### 5.5 Restart mid-print

- On recovery, load the cached table and `max_layer_reached` from the archive row; carry on. No spool writes happened before the restart, so nothing to reconcile.

### 5.6 Fallback

- No G-code available: use the slicer `used_g` per filament from `slice_info.config` (as today); FAILED or cancelled uses `used_g × progress`. If no file can be found at all, nothing is deducted and the history card shows "usage unknown" so the owner can adjust the spool by hand. Log which source was used and store it on the archive (`usage_source`: `gcode` | `slicer` | `none`).

### 5.7 AMS cross-check

- For trays with a Bambu RFID spool and `remain >= 0`, compare app remaining (`total - used`) with `remain% × tray_weight`. If they differ by more than a threshold (setting, default 10% of the spool), show a warning on that AMS slot and spool card with both figures. Display only.

### 5.8 Behaviour change to note

Spool cards no longer count down during a print; they update when it ends. The live grams figure on Print Status and the Stream Deck still counts up.

## 6. Left to the builder

- Exact UI placement and icon of the Download button and cross-check warning, within the Orbit style.
- How often `max_layer_reached` is written to the database.
- Test fixtures: generate small synthetic G-code; don't commit the owner's 1.4 MB file.
