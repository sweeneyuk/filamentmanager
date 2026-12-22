# Filament Manager

Filament inventory and print tracking for Bambu Lab printers. One Node server serves the API, Socket.io telemetry and the built React app. Owner: Michael (`sweeneyuk`). The owner runs it, so changes to `main` reach his live app.

## Layout

- `client/` React 19 + Vite 8 app (JavaScript, no TypeScript). Source in `client/src/`:
  `screens/` one folder per page, `ui/` shared Orbit components, `lib/` pure logic with `*.test.js` beside it, `contexts/`, `hooks/`.
- `client/dev/` mock API (`mock-server.mjs`, `fixtures.mjs`) and Python Playwright browser tests (`dev/tests/`). `DECISIONS.md` and `CHECKLIST.md` record the Orbit build.
- `server/` Node (CommonJS) + Express 5 + Socket.io + SQLite (`sqlite3`). Entry `server.js` (one large file with most routes). Key modules: `mqtt.js` printer telemetry, `settleUsage.js` / `gcodeUsage.js` filament deduction, `printFile.js` sliced-file archive, `amsSync.js`, `spoolCheck.js` / `printAlerts.js` / `push.js` spool warnings and push alerts, `liveCamera.js` live camera frames over Socket.io, `ha.js` Home Assistant, `ftp.js`, `ai.js` Gemini. Tests in `server/test/`.
- `streamdeck-plugin/` Stream Deck plugin. Source in `com.sweeneyuk.filamentmanager.sdPlugin/` (plain HTML/JS, `manifest.json`). `python3 build.py` repackages `com.sweeneyuk.filamentmanager.streamDeckPlugin`; rebuild and commit it after changing the plugin.
- `docs/superpowers/specs/` and `plans/` design specs and plans. Read the matching spec before changing that area.
- Root `filament.db`, `spools.txt`, `scratch_brands.txt`, `get-log.js`, `server/test-call.js` and similar are old scratch files. Ignore them.

## Commands

Node 22 works locally (the Docker image uses Node 24). Install per package; there is no root `package.json`.

```bash
cd server && npm ci && npm test          # node --test test/*.test.js
cd client && npm ci && npm test          # node --test "src/**/*.test.js"
cd client && npm run lint                # oxlint (a few existing warnings; add no new ones)
cd client && npm run build               # vite build to client/dist
```

UI work without a printer: in `client/`, run `npm run mock` (mock API on 3001) and `npm run dev` (Vite on 3000, proxies `/api`, `/media`, `/socket.io` to 3001). The real server listens on a hard-coded port 3000, so it cannot run beside Vite as configured.

Browser tests (start the mock and Vite themselves; need `pytest` and Python `playwright`, not in `package.json`): `cd client && python -m pytest dev/tests`.

Server data dir is `server/data/` (SQLite `inventory.db`, media, sliced files); override with `FM_DATA_DIR`. Server tests use temp dirs.

## Orbit design system

The UI follows the Orbit spec: `docs/superpowers/specs/2026-11-26-orbit-ui-design.md`.

- Dark theme only. Font is Figtree (`@fontsource-variable/figtree`).
- Colours live only in `client/src/ui/tokens.css` as CSS variables. No hex values elsewhere, no inline styles, no Tailwind or component kits.
- Build screens from `client/src/ui/` (Button, Card, Dialog, Field, Menu, SidePanel, StatusPill, Tabs, Toast...). Use `useAlert`/`showConfirm`, never `window.confirm`.
- Every screen must work on desktop and phone (cards under 768 px), with 44 px touch targets and named controls. Black and white filament must stay visible.
- Sentence case for labels and button text.
- Keep non-component exports in their own files so fast-refresh lint stays clean.

## Deployment

- GitHub Actions (`.github/workflows/docker-publish.yml`) builds the Docker image on every push to `main` and publishes `ghcr.io/sweeneyuk/filamentmanager:latest`.
- The owner runs it on TrueNAS through Komodo, which pulls that image. Data is mounted at `/app/server/data`; never change that path. Schema changes go in `database.js` as additive `ALTER TABLE` steps so the live DB upgrades in place.
- `.github/workflows/tests.yml` runs the server, client, lint and browser tests on every PR. They must be green before the owner merges.
- So merging to `main` deploys. **Never push to `main` directly: work on a feature branch and open a PR for the owner to review.**

## Integrations

- **Bambu Lab X2D in cloud mode.** The server talks to it over MQTT (`mqtts://<ip>:8883`, user `bblp`, access code). In cloud mode the app cannot start or send prints and FTPS media downloads are unavailable, so sliced `.gcode.3mf` files are kept for manual reprints and filament is deducted from G-code (see `docs/superpowers/specs/2026-12-08-gcode-filament-tracking-design.md`).
- **Home Assistant** (`server/ha.js`): energy rate and printer energy use, set via `ha_url` / `ha_token` in Settings.
- Google Gemini (print failure analysis, store variant lookup) and OIDC SSO (Authentik) are configured in Settings.
- Never commit secrets, real access codes or the live database.
