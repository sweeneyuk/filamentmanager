# Saved Print Files and G-code Filament Tracking Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep each print's sliced file for download, and deduct filament once per print at the end from the G-code (full on finish, up to the last layer on failed/cancelled), with an AMS cross-check warning.

**Architecture:** Two pure server modules (`gcodeUsage.js` parses G-code into a per-layer usage table; `settleUsage.js` turns table + end state into per-spool grams), one I/O module (`printFile.js`) that saves the file and caches the table, and `mqtt.js` rewired to track `maxLayerReached` and settle once. Client gets a download button, a `CANCELLED` status and a drift flag on AMS slots.

**Tech Stack:** Node 20 (server, CommonJS, `node --test`), sqlite3, adm-zip, basic-ftp; React + Vite client (ESM, `node --test` for `src/**/*.test.js`); Stream Deck plugin (plain JS).

**Spec:** `docs/superpowers/specs/2026-12-08-gcode-filament-tracking-design.md`

## Global Constraints

- Base branch: `fix/stale-layer-deduction` (contains the stale-layer fix and `FM_DATA_DIR` override). All work on it; push to `main` at the end (owner approved pushing to main).
- Keep `state.totalGramsDeducted` as the live grams field name (Print Status and Stream Deck read it).
- Cancel = `gcode_state: 'FAILED'` with `print_error === 50348044`; archive status `'CANCELLED'`.
- Files: `data/prints/<archiveId>.gcode.3mf` (or `.gcode`) and `data/prints/<archiveId>.usage.json`, under `FM_DATA_DIR || server/data`.
- New `archives` columns: `print_file_path TEXT`, `max_layer_reached INTEGER`, `deducted_at DATETIME`, `usage_source TEXT` (`'gcode' | 'slicer' | 'none'`).
- New setting key `ams_drift_threshold_pct`, default 10.
- Records made before this ships are not changed.
- Tests never use the owner's real file; build synthetic G-code / 3MF in the test.

## Review Focus

1. **Multi-plate file where the printer has only one plate's G-code inside** → use `Metadata/plate_<n>.gcode` for the detected plate, else the only `plate_*.gcode`. Test in Task 3.
2. **Print cancelled during preheat (no layer reported)** → charged layer 0 only (purge/prime), status `CANCELLED`. Test in Task 2 and Task 4.
3. **FINISH message received twice, or IDLE → RUNNING blip mid-print** → spool deducted exactly once. Test in Task 4.
4. **Server restart mid-print** → table loaded from cache, `max_layer_reached` from the archive row, single deduction at the end. Test in Task 4.
5. **Spool runs out mid-print and AMS switches tray** → grams before the switch layer to the old spool, after to the new. Test in Task 2.

---

### Task 1: G-code usage parser

**Files:**
- Create: `server/gcodeUsage.js`
- Test: `server/test/gcodeUsage.test.js`

**Interfaces:**
- Produces:
  - `parseGcodeUsage(text: string) -> { layers: Array<{ [filamentIdx: number]: number }>, totals: { [filamentIdx]: number }, layerCount: number }` — `layers[n]` is grams per filament laid during layer n; filament indices are 0-based project filaments.
  - `usageUpTo(table, maxLayer: number) -> { [filamentIdx]: number }` — sums `layers[0..maxLayer]`, clamped to `layerCount - 1`; `maxLayer < 0` → layer 0 only.

- [ ] **Step 1: Write the failing tests**

Build G-code strings in the test. Header lines: `; filament_diameter: 1.75,1.75`, `; filament_density: 1.26,1.24`. Body uses `M83`, `M620 S<n>A` for filament selection, `M73 L<n>` layer markers, `G1 X.. E<mm>` moves, negative E for retractions.

```js
test('sums net extrusion per layer and filament, converting with header density', () => {
  // 1000 mm of 1.75 mm filament at 1.26 g/cm3 = 3.0306 g
  const t = parseGcodeUsage(gc([`M620 S0A`, `G1 X1 E500`, `M73 L1`, `G1 X2 E-2`, `G1 X3 E502`]));
  assert.ok(Math.abs(t.totals[0] - 3.0306) < 0.001);
  assert.equal(t.layerCount, 2);           // layer 0 (before M73 L1) and layer 1
});
test('attributes extrusion to the filament selected by M620 S<n>', ...);   // S1 uses density 1.24
test('extrusion before the first M73 L1 counts as layer 0', ...);
test('ignores E inside comments and on non-move lines', ...);         // "; G1 E100", "M106 S255"
test('usageUpTo clamps to the last layer and treats -1 as layer 0', ...);
```

- [ ] **Step 2: Run** `cd server && node --test test/gcodeUsage.test.js` — Expected: FAIL, module not found.
- [ ] **Step 3: Implement** in `server/gcodeUsage.js`. Line-by-line scan; strip `;` comments before matching `^G[0-3]\b.*\bE(-?[\d.]+)`; grams/mm = `density * π * (d/2)² / 1000`; missing header values default to 1.75 mm / 1.24 g/cm³. `T<n>` lines also select filament `n` when `n < 255`.
- [ ] **Step 4: Run** the test — Expected: PASS.
- [ ] **Step 5: Commit** `feat: parse per-layer filament usage from G-code`

---

### Task 2: Settle usage at end of print

**Files:**
- Create: `server/settleUsage.js`
- Test: `server/test/settleUsage.test.js`

**Interfaces:**
- Consumes: `usageUpTo` (Task 1).
- Produces: `settleUsage({ table, slicerWeights, outcome, maxLayer, progress, slotTrays, takeovers, assignMap }) -> { perSpool: { [spoolId]: grams }, source: 'gcode'|'slicer'|'none', total: number }`
  - `outcome`: `'FINISH' | 'FAILED' | 'CANCELLED'`
  - `table`: Task 1 table or `null`; `slicerWeights`: `number[]` by filament index or `null`
  - `slotTrays`: `{ [filamentIdx]: trayId }`; `assignMap`: `{ [trayId]: spoolId }`
  - `takeovers`: `Array<{ fromTray, toTray, layer }>`

- [ ] **Step 1: Write the failing tests**

```js
test('FINISH with table charges full totals to the mapped spool', () => {
  const r = settleUsage({ table: T, outcome: 'FINISH', maxLayer: 2, slotTrays: { 0: '0-2' }, assignMap: { '0-2': 13 } });
  assert.deepEqual(round(r.perSpool), { 13: 56.74 }); assert.equal(r.source, 'gcode');
});
test('FAILED charges layers 0..maxLayer inclusive', ...);
test('CANCELLED before first layer (maxLayer -1) charges layer 0 only', ...);
test('takeover at layer 5 splits grams: layers 0-4 old spool, 5+ new spool', ...);
test('no table: slicer weights, FAILED scaled by progress/100, source slicer', ...);
test('no table and no slicer weights: empty perSpool, source none', ...);
test('filament with no assigned spool is left out of perSpool but counted in total', ...);
```

- [ ] **Step 2: Run** `node --test test/settleUsage.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** `settleUsage` in `server/settleUsage.js`. With a table, FINISH uses `table.totals`; FAILED/CANCELLED iterate layers `0..max(0,maxLayer)` and, per filament, choose the tray in effect at that layer (latest takeover with `fromTray === slotTray` and `layer <= n` → `toTray`).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat: settle print usage per spool from G-code table`

---

### Task 3: Save the print file and cache its usage

**Files:**
- Create: `server/printFile.js`
- Modify: `server/database.js` (archives migrations next to line 200: the four new columns)
- Modify: `server/ftp.js` (export `findRemotePrintFile` and `extractWeightsFrom3mf`'s plate detection as `detectPlateNumber(gcodeFile, subtaskName) -> number|null`; `extractWeightsFrom3mf` and thumbnail extraction gain a local-file entry point `fromLocal3mf(localPath, plateNumber)`)
- Test: `server/test/printFile.test.js`

**Interfaces:**
- Consumes: `parseGcodeUsage` (Task 1); `connectFtp`, `findRemotePrintFile` (ftp.js).
- Produces:
  - `savePrintFile(printer, { gcodeFile, subtaskName, archiveId }) -> Promise<{ filePath: string|null, table, slicer: { weights, filaments, layerMap, layerCounts }|null, thumbnailBuffer: Buffer|null }>` — one FTP download; writes `prints/<id>.gcode.3mf`, `prints/<id>.usage.json`; sets `archives.print_file_path` to `/prints/<id>.gcode.3mf`.
  - `loadUsage(archiveId) -> table|null` — reads the cached JSON.
  - `printFileAbsPath(relPath) -> string|null` — resolves under the data dir, `null` on traversal.

- [ ] **Step 1: Write the failing tests** (stub `basic-ftp` as in `test/staleLayer.test.js`; build a 3MF with `Metadata/plate_1.gcode` and `Metadata/plate_2.gcode` + `slice_info.config` via adm-zip)

```js
test('saves the file once and caches the usage table', ...);           // download count === 1, files exist
test('uses plate_<n>.gcode for the detected plate', ...);              // gcodeFile '/data/Metadata/plate_2.gcode' → plate 2 totals
test('falls back to the only plate_*.gcode when the plate is unknown', ...);
test('plain .gcode on the printer is saved and parsed', ...);
test('no file on printer → { filePath: null, table: null }', ...);
test('printFileAbsPath rejects ../ paths', ...);
```

- [ ] **Step 2: Run** `node --test test/printFile.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** `server/printFile.js` and the ftp.js exports. Reuse the existing `slice_info.config` parsing for `slicer`.
- [ ] **Step 4: Run** the new test and `npm test` — Expected: all PASS.
- [ ] **Step 5: Commit** `feat: keep each print's sliced file and cache its usage table`

---

### Task 4: Rewire MQTT to settle once

**Files:**
- Modify: `server/mqtt.js` (RUNNING transition ~L800-960, live block ~L785, FINISH/FAILED branch ~L985-1290, takeover push ~L743, `deductFilamentForTray`/`processLayerDeductions` removed)
- Create: `server/test/helpers/printSim.js` (move the harness out of `test/staleLayer.test.js`: `createSim({ file3mf }) -> { printer, send(print, waitMs), spool(id), archives(), archiveSpools(), restart() }`)
- Modify: `server/test/staleLayer.test.js` (use the helper)
- Test: `server/test/settleFlow.test.js`

**Interfaces:**
- Consumes: `savePrintFile`, `loadUsage` (Task 3); `settleUsage` (Task 2); `usageUpTo` (Task 1).
- Produces: state fields `maxLayerReached: number`, `usageTable`, `usageSource`; archive status `'CANCELLED'`; `takeovers[].layer`.

- [ ] **Step 1: Write the failing tests** (175-layer single-filament synthetic file, 56.74 g total, spool on tray `0-2`)

```js
test('FINISH deducts the G-code total once; spool untouched during the print', ...); // mid-print spool used_weight === 0
test('FAILED at layer 44 deducts usageUpTo(table, 44)', ...);
test('cancel (FAILED + print_error 50348044) at layer 10 → status CANCELLED, charged up to layer 10', ...);
test('cancel before any layer → CANCELLED, charged layer 0 only', ...);
test('second FINISH message does not deduct again', ...);
test('IDLE blip at layer 60 then RUNNING → one archive, one deduction', ...);
test('restart at layer 80 (new process via sim.restart) → one deduction of full total', ...);
test('no file on printer → usage_source none, nothing deducted, archive filament_used_g null', ...);
test('live state.totalGramsDeducted equals usageUpTo(table, layer-1) mid-print', ...);
```

- [ ] **Step 2: Run** `node --test test/settleFlow.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement.**
  - RUNNING transition (non-recovery): create archive, `savePrintFile`, set `usageTable` (or slicer fallback), thumbnail from the returned buffer.
  - IDLE handling: an IDLE between RUNNING and FINISH/FAILED keeps the in-progress archive id; a later RUNNING with the same `subtask_name` and an `In Progress` archive resumes it (recovery path) instead of creating a new one.
  - On every message while RUNNING/PAUSE: `maxLayerReached = max(maxLayerReached, layerNum - 1)`; write `archives.max_layer_reached` when it changes by ≥ 5 or on status change; `totalGramsDeducted` = sum of `usageUpTo(table, maxLayerReached)` (display only).
  - Recovery: `loadUsage(archiveId)`, `max_layer_reached` from the row.
  - End: outcome `CANCELLED` if `print_error === 50348044`; skip if `deducted_at` set; `settleUsage`; one `UPDATE spools SET used_weight = MIN(total_weight, used_weight + ?)` per spool; `archive_spools` rows; set `filament_used_g` (null when source `none`), `usage_source`, `deducted_at`, `status`.
  - Takeover push gains `layer: state.layerNum`.
- [ ] **Step 4: Run** `npm test` — Expected: all PASS, including `staleLayer.test.js`.
- [ ] **Step 5: Commit** `feat: deduct filament once per print from the G-code`

---

### Task 5: Download route and cleanup

**Files:**
- Modify: `server/server.js` (`GET /api/archives/:id/file` near L760; archive delete at L572 also removes `print_file_path` and `prints/<id>.usage.json`)
- Modify: `server/printFile.js` (export `downloadName(printName) -> string` — strips characters outside `[A-Za-z0-9 ._-]`, appends `.gcode.3mf`/`.gcode`)
- Test: `server/test/printFile.test.js` (add)

**Interfaces:**
- Consumes: `printFileAbsPath` (Task 3).
- Produces: `GET /api/archives/:id/file` — authenticated (same middleware as `/media`), `res.download(abs, downloadName(print_name))`, 404 when no file.

- [ ] **Step 1: Write failing tests** for `downloadName`: `'Gridfinity 2x2x3 - scan 1128_1'` → `'Gridfinity 2x2x3 - scan 1128_1.gcode.3mf'`; `'a/b:c'` → `'abc.gcode.3mf'`.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** `downloadName`, the route, and delete cleanup.
- [ ] **Step 4: Run** `npm test` — PASS. Manually: start server with `FM_DATA_DIR=$(mktemp -d)`, insert an archive with a file, `curl` the route with a token → file bytes; without token → 401.
- [ ] **Step 5: Commit** `feat: download a print's sliced file`

---

### Task 6: Client — download, Cancelled, usage unknown

**Files:**
- Modify: `client/src/screens/history/status.js` (`CANCELLED` → `{ tone: 'warning', label: 'Cancelled' }`)
- Modify: `client/src/lib/printState.js` (`CANCELLED` entry like `FAILED`, label `'Cancelled'`)
- Modify: `client/src/lib/media.js` (add `printFileUrl(arch, token) -> string|null`: `/api/archives/<id>/file?token=…` when `arch.print_file_path`)
- Modify: `client/src/screens/history/HistoryCard.jsx`, `DetailsPanel.jsx` (Download button, `lucide-react` `Download` icon, in media actions and details actions; "Usage unknown" muted line when `usage_source === 'none'`)
- Modify: `streamdeck-plugin/com.sweeneyuk.filamentmanager.sdPlugin/app.js` (L355 add `CANCELLED: { label: "Cancelled", tone: "danger" }`; L547 treat `CANCELLED` as idle)
- Test: `client/src/screens/history/status.test.js` (create if absent), `client/src/lib/media.test.js`

- [ ] **Step 1: Write failing tests**: `statusPill('CANCELLED')` → `{ tone: 'warning', label: 'Cancelled' }`; `printFileUrl({ id: 7, print_file_path: '/prints/7.gcode.3mf' }, 't')` → `'/api/archives/7/file?token=t'`; `printFileUrl({ id: 7 }, 't')` → `null`.
- [ ] **Step 2: Run** `cd client && npm test` — FAIL.
- [ ] **Step 3: Implement** the changes above.
- [ ] **Step 4: Run** `npm test` and `npm run build` — PASS / build succeeds.
- [ ] **Step 5: Commit** `feat: download sliced file from history; show cancelled prints`

---

### Task 7: AMS cross-check

**Files:**
- Modify: `client/src/lib/ams.js` (`slotView` gains `drift`; add `amsDrift(spool, tray, thresholdPct) -> { appGrams, amsGrams } | null`)
- Modify: `client/src/lib/spools.js` (add `driftThreshold(settings) -> number`, default 10)
- Modify: `client/src/screens/print-status/SlotButton.jsx` (flag `"Check weight"` with class `ps-slot__flag is-drift` and a title showing both figures), `client/src/screens/spools/SpoolCard.jsx` (same flag when the spool is in a slot with drift)
- Modify: `client/src/screens/settings/StockTab.jsx` (number field `ams_drift_threshold_pct`, label "AMS weight check (%)", hint "Warn when the app and the AMS disagree by more than this much of the spool.")
- Test: `client/src/lib/ams.test.js`, `client/src/lib/spools.test.js`

**Interfaces:**
- `amsDrift` returns `null` unless `tray.tag_uid`/`tray_uuid` is a Bambu tag (non-zero), `tray.remain >= 0` and `tray.tray_weight > 0`; `amsGrams = remain/100 * tray_weight`; `appGrams = total_weight - used_weight`; drift when `|appGrams - amsGrams| > thresholdPct/100 * tray_weight`.

- [ ] **Step 1: Write failing tests**: app 500 g vs AMS 40% of 1000 → drift at 10%; app 450 vs 40% → `null`; `remain: -1` → `null`; no tag → `null`; `driftThreshold({})` → 10, `({ ams_drift_threshold_pct: '15' })` → 15.
- [ ] **Step 2: Run** `npm test` — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`, `npm run build` — PASS.
- [ ] **Step 5: Commit** `feat: flag spools where app and AMS weights disagree`

---

### Task 8: End-to-end check and ship

- [ ] **Step 1:** Run `cd server && npm test` and `cd client && npm test && npm run build` — all pass.
- [ ] **Step 2:** Replay the owner's real Gridfinity file (outside the repo) through `createSim`: FINISH → 56.74 g; FAILED at layer 44 → ≈25.2 g; stale layer 659 at start → 56.74 g.
- [ ] **Step 3:** Push `fix/stale-layer-deduction` to `main` (`git -c push.negotiate=true push origin HEAD:main`) and confirm CI/registry build if present.
