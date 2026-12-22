# Full copy (safer backups)

- The old backups zipped only the database, beside the app, by copying the live file. They are now SQLite snapshots (`VACUUM INTO`, then `quick_check`).
- `server/secondCopy.js` mirrors `media/` and `prints/` and adds a daily database zip in `/backup`. The image does not create `/backup`, so its existence means the owner mounted it.
- Not zipped: the files are already compressed, can be large, and a plain mirror only sends what changed, at home and online.
- The online copy is TrueNAS Cloud Sync pushing that folder. Doing it in the app would need the owner to register a Google API client and the app to hold his login.
- `copy-info.json` carries the install's id. A folder with another id is never written to automatically, so a rebuilt server can't bury the good copy under an empty one.
- `second_copy_id` and `second_copy_last` are settings that `POST /api/settings` ignores, because the Settings page posts everything back.
