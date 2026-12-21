# Spool warnings and alerts

Step 1 of the December 2026 improvements. Michael agreed the outline on 2026-12-21 and asked for alerts through the installed web app rather than Home Assistant.

## Goal

Say early that a spool won't last the print, and tell the owner about it, and about runouts, pauses, failures and finishes, without the app being open.

The app only reads from the printer in cloud mode, so it warns and never pauses a print.

## Spool check

- `server/spoolCheck.js` (pure) compares grams still needed with grams on each spool. Spools are charged when a print ends, so a recorded weight is what the spool held at the start.
- Filaments sharing a spool are added up. After an auto-refill, or a spool swapped by hand, only the remaining layers count.
- If another loaded AMS tray has the same material and colour, enough left on it and doesn't feed the other nozzle, the shortage is shown as information and no alert is sent. The app can't confirm that auto refill is switched on, so the banner says "if auto refill is on".
- Filaments whose tray is only a guess are left out. A print whose file could not be fetched is not checked.
- Results are on `state.spoolWarnings` and shown on Print status.

## Alerts

- `server/printAlerts.js` decides when to alert and words it. `server/push.js` sends through Web Push (`web-push`).
- Shortage: once per spool per print, after it has held for 20 seconds, because slots can be stale for the first few messages. Not repeated after a server restart.
- Runout: when the printer stops for filament, and when the AMS refills from another spool.
- Pause: sent 8 seconds later so the reason is known. Not sent for a runout (it has its own alert) or a pause made by hand.
- Finished and failed: once the print is settled. Cancelled prints are quiet.
- Each type has a setting (`alert_*`), on unless it is `false`.

## Devices

- Each browser subscribes from Settings, Alerts, and is kept in `push_devices`. A device is dropped when its push service says it is gone, and signing out everywhere removes the user's devices.
- The server only posts to the browser makers' push services. Its key pair is made on first use and kept in settings; the private key is masked and can't be set through the API.
- Browsers only allow this over https.
- `client/public/push-sw.js` handles alerts only and caches nothing, so it can't serve a stale app. `main.jsx` still removes any other service worker.
