# Live camera

Michael asked for a camera feed on 2026-12-21, opened from a button and never always on.

## Goal

See the printer from Print status, on any device that can already open the app, through the same reverse proxy.

## How it works

- `server/liveCamera.js` reads the printer's network camera (the one `camera.js` uses for end-of-print photos) with one ffmpeg per printer, and turns it into JPEGs at 4 frames a second, at most 1280 wide.
- The page asks for one frame at a time over the app's signed-in Socket.io connection (`camera_frame` with `{ printer_id, after }`) and gets `{ number, image }` or `{ error }`. There is no new port or public address, and a slow connection gets fewer frames instead of falling behind.
- ffmpeg stops 8 seconds after the last request. Several viewers share one feed.
- The access code stays on the server and is masked in the log.
- A photo due while someone is watching is taken from the live picture, so the printer isn't asked for two streams.

## Screen

- A camera button in the Print status header, or beside each printer when there are several.
- The pop-up shows a connecting message, then the picture. Errors come with "Try again". It asks for nothing once closed or while the page is hidden.

## Not included

No sound, recording or camera controls. It needs the printer to share its camera on the network.
