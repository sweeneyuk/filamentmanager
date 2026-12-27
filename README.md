# Filament Manager

Filament inventory and print tracking for Bambu Lab printers.

Filament Manager is a self-hosted hub that watches your printers over MQTT, keeps track of how much filament is left on every spool, logs each print with its cost, and keeps the sliced file so you can print it again. It works with printers in **cloud mode**, where Bambu's own tools no longer let LAN apps start prints.

One Node server serves the web app, the API and live printer telemetry, so a single Docker container is all you need.

## Features

### Print status
* Live status for one or more Bambu Lab printers: progress, layer, time left, nozzle, bed and chamber temperatures.
* AMS view with every slot's filament, colour and remaining amount. Tap a slot to change which spool is loaded in it.
* RFID spools are matched to your inventory automatically by their tag, so two identical black rolls are never mixed up.
* **Spool warnings**: soon after a print starts, says if a spool won't last until the end and how much it is short.
* **Alerts** on your phone or computer when a spool will run out or has run out, or a print pauses, fails or finishes, with a camera picture if you like. Turn them on per device in Settings, Alerts (needs https).
* **Live camera**: the camera button opens the printer's picture in a pop-up. The feed only runs while it is open.
* **E1 air purifier** readings when one is connected to the printer: fan mode, air quality (PM), fan speed and filter life left.

### Inventory
* Spools by brand, material, product line, colour and location, in a grid or a table, with low stock flags and bulk actions.
* A **filament catalogue** for the add-spool form, built from a bundled research snapshot (print temperatures, UK prices) and [SpoolmanDB](https://github.com/Donkie/SpoolmanDB). It refreshes itself every 30 days and works offline.
* **Shopping list** of everything running low. Matching spools are added up, so a full spare keeps a filament off it. Mark things as ordered or not to buy again.
* Restock links to the Bambu Lab store with the right variant picked. Gemini can look up the variant ID from a colour name.
* **Search and filters** for spools (material, brand, location) and print history (result, material, date).
* **Weigh**: put a spool on the scale, type the number and the app works out what is left.
* **QR labels** on 6 x 4 sheets, 8, 4 or 2 to a sheet. Scanning one opens that spool.
* CSV import and export.

### Print history and filament use
* Every print is archived with its duration, filament used, filament cost and energy cost.
* Filament is deducted from the **G-code** of the sliced file, layer by layer. A finished print is charged in full; a failed or cancelled print is charged only up to the layer it reached. When no G-code is available the slicer's weights are used instead.
* The sliced `.gcode.3mf` is kept with each print, with a download button, so a reprint is download, open in Bambu Studio or Handy, print.
* Print photos and timelapses, with **AI failure analysis** (Google Gemini) that compares the finished print to the model preview and flags spaghetti, warping, missing parts and so on.

### Planning and costing
* **Calculator**: drop in a `.3mf` to get a quote from filament, energy and labour, then save it.
* **Jobs and quotes**: track saved quotes and customer jobs through their status.
* **Analytics** for the last 30 days, 3 months, 12 months or all time: prints, print time, filament and cost over time, which filaments you use most, how prints end and why they fail, and where the money goes.
* **Scrap saver**: lists near-empty spools and suggests toys and fidgets small enough to use up what is left, with how many copies will fit and links to find the models.
* A built-in assistant (Gemini) that can look up your inventory, AMS, current print and history to answer questions.

### Integrations
* **Home Assistant**: pulls your electricity rate and the printer's energy use for accurate print costs.
* **Stream Deck plugin** (see below).
* **OIDC single sign-on** (for example Authentik), alongside a local admin account.
* **Find timelapses** on the Print history page attaches videos you have moved from the printer's internal storage to its memory card, matching each one to its print by time.
* A daily full copy of everything (records, photos, timelapses, print files) in a second folder, Google Drive or both, with one-button restore, plus quick database backups. See [Backups](docs/backups.md).

### Interface
* The **Orbit** design: dark theme, Figtree font, built to work on desktop and phone.
* Installable as a progressive web app.

## Stream Deck plugin

The plugin in `streamdeck-plugin/` (version 1.3.0.0) shows live printer data on your Stream Deck keys, styled to match the app. Tiles:

* Printer state, print name, layer progress, print ETA
* Active spool colour
* Nozzle, bed and chamber temperature
* Energy and cost
* Air purifier (E1 fan mode, air quality and filter life)
* Progress bar segment: place five side by side for a full-width progress bar

To install, double-click `streamdeck-plugin/com.sweeneyuk.filamentmanager.streamDeckPlugin`. In any tile's settings, enter your server URL and your Filament Manager username and password.

## Getting started (Docker)

The image is published to GitHub Container Registry on every push to `main`.

1. Create a `docker-compose.yml`:
   ```yaml
   services:
     filamentmanager:
       image: ghcr.io/sweeneyuk/filamentmanager:latest
       container_name: filamentmanager
       ports:
         - "3000:3000"
       volumes:
         - ./data:/app/server/data
       environment:
         - NODE_ENV=production
         - DOMAIN=fm.example.com # Optional: limits CORS to this domain
         # - TRUST_PROXY=1 # Optional: see Security below
       restart: unless-stopped
   ```
2. Start it:
   ```bash
   docker compose up -d
   ```
3. Open `http://localhost:3000` (or your reverse proxy domain) and create the local admin account. It asks for a setup code, which is in the server log (`docker logs filamentmanager`).
4. In **Settings**, set up:
   * **Printers**: name, IP address, access code and serial number for each printer.
   * **Stock rules**: low stock threshold, AMS weight check and the Bambu store base URL.
   * **Integrations**: Gemini API key, Home Assistant URL, token and entity IDs, print costing defaults.
   * **Security**: OIDC issuer URL, client ID and secret for single sign-on.
   * **Backups**: home copy and Google Drive, automatic backup interval and how many to keep.

All data (the SQLite database, print photos, timelapses, sliced files and backups) lives in the mounted `/app/server/data` folder. Schema changes are applied in place when the app starts, so updating is just pulling the new image.

The container starts as root only to hand the data folder's files to a normal user, then runs the app as that user: the folder's owner, or 1000 if root owns the folder. If that user cannot write there, the app runs as root and says so in the log.

### Cloud mode

With the printer in cloud mode the app still reads live MQTT telemetry, but it cannot start or send prints and some media downloads are not available. That is why each print's sliced file is kept for reprinting and filament use is worked out from G-code. See `docs/superpowers/specs/2026-12-08-gcode-filament-tracking-design.md` for the details.

## Security

Filament Manager is designed to sit behind a reverse proxy on the internet:
* Every endpoint, including Socket.io telemetry and media, needs a login. Logins run out after 30 days without use, and **Profile > Sign out everywhere** cancels them all.
* Failed logins are rate limited per visitor. The visitor's address comes from your reverse proxy, which is trusted when it is on a private network. Set `TRUST_PROXY` to a number of hops or to the proxy's address if yours is not, or to `false` if you have no proxy.
* A content security policy and other browser security headers are on.
* Single sign-on ties each local account to one identity the first time it is used, by matching usernames. `/?local=true` always offers the local login.
* CORS can be locked to your domain and the Express fingerprint header is off.

## Development

Node 22 works locally (the Docker image uses Node 24). Each package installs on its own; there is no root `package.json`.

```bash
cd server && npm ci && npm test      # server tests
cd client && npm ci && npm test      # client logic tests
cd client && npm run lint            # oxlint
cd client && npm run build           # build to client/dist
```

To work on the UI without a printer, run `npm run mock` (mock API on port 3001) and `npm run dev` (Vite on port 3000) in `client/`. Browser tests use Python Playwright: `cd client && python -m pytest dev/tests`.

To rebuild the Stream Deck plugin after changing it: `cd streamdeck-plugin && python3 build.py`.

## Project structure

* `client/`: React 19 + Vite app. `src/screens/` has one folder per page, `src/ui/` the shared Orbit components, `src/lib/` pure logic with tests.
* `client/dev/`: mock API and browser tests.
* `server/`: Node, Express 5, Socket.io and SQLite. MQTT telemetry, filament deduction, print file archive, AMS sync, Home Assistant, FTP, Gemini and backups.
* `server/data/`: the persistent data folder (override with `FM_DATA_DIR`).
* `streamdeck-plugin/`: the Stream Deck plugin and its packaged build.
* `docs/superpowers/`: design specs and plans.

## Contributing

Issues and pull requests are welcome.
