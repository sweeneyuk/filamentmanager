# Full copy (safer backups)

- The old backups zipped only the database, beside the app, by copying the live file. They are now SQLite snapshots (`VACUUM INTO`, then `quick_check`).
- `server/secondCopy.js` mirrors `media/` and `prints/` and adds a daily database zip in `/backup`. The image does not create `/backup`, so its existence means the owner mounted it.
- Not zipped: the files are already compressed, can be large, and a plain mirror only sends what changed, at home and online.
- The online copy was first left to TrueNAS Cloud Sync. The owner then asked for it in the app, see below.
- `copy-info.json` carries the install's id. A folder with another id is never written to automatically, so a rebuilt server can't bury the good copy under an empty one.
- `second_copy_id` and `second_copy_last` are settings that `POST /api/settings` ignores, because the Settings page posts everything back.

## Google Drive (added the same day)

- One engine (`secondCopy.js`) with two stores: `copyFolder.js` and `googleDrive.js`. Each has its own status, schedule and alert.
- The owner registers his own client, using Google's Personal mode (no verification, no 7-day expiry, only his account). Personal mode's docs don't mention scope limits, so the guide also gives the External route.
- Only the `drive.file` permission, so the app sees nothing else in the Drive. A rebuilt server therefore needs the same client ID to find the old copy.
- Sign-in uses state and PKCE. The pending sign-in is held on the server as well as in a cookie, because the callback can't carry a login: with a cookie alone, a stranger could connect their own Google account and receive the backups.
- The backup folder is found by a hidden mark (`appProperties.fmBackup`), not its name. Nested paths keep their slashes in the file name.
- Uploads are resumable sessions sent in one request, retried when Google is busy. An interrupted copy continues at the next file.
- `FM_GOOGLE_TEST_URL` points the server at a stand-in Google in tests.
