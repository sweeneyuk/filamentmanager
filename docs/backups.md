# Backups

There are three layers. The app makes the first two; TrueNAS makes the third.

| | What is in it | Where |
|---|---|---|
| Quick backups | Records and settings | Beside the app |
| Home copy | Everything: records, settings, photos, timelapses, print files | A folder on another drive |
| Online copy | The home copy | Google Drive or similar |

## 1. Home copy

1. In TrueNAS, make a dataset (folder) on a **different drive (pool)** from the app, for example `filamentmanager-backup`.
2. Add one line under `volumes:` in the app's compose file, using that folder's real path, then redeploy:
   ```yaml
   - /mnt/OTHER-DRIVE/filamentmanager-backup:/backup
   ```
3. In the app, open **Settings, Backups** and press **Copy now**. The label should turn to **Up to date**.

After that it copies once a day by itself and only copies what changed. If it can't copy for two days, it sends an alert to the devices with alerts on.

## 2. Online copy

TrueNAS has this built in, so the app never needs your Google login. Names below are from TrueNAS 25.10 and may differ slightly in other versions.

1. **Credentials, Backup Credentials**, then **Add** beside **Cloud Credentials**. Choose **Google Drive**, click **Log In To Provider**, sign in and allow access. Then **Verify Credentials** and **Save**.
2. **Data Protection, Cloud Sync Tasks**, then **Add**, and pick that credential.
3. Set **Direction** to **PUSH**, choose the home copy's folder, and choose or make a folder in Google Drive.
4. Set **Transfer Mode** to **COPY**. Don't use SYNC or MOVE: SYNC can remove files online when they vanish at home, and MOVE empties the home copy.
5. Set **Schedule** to daily, save, then run it once and check the files appear in Google Drive.

The app can't see whether the online copy worked. TrueNAS shows that beside the task.

The copy includes the app's settings, such as the printer access code, so keep it in a private account and don't share the folder.

## Getting everything back

1. Install the app again with the same `/backup` line. If the home copy is lost too, first download the folder from Google Drive to that place.
2. Create a temporary account when asked.
3. In **Settings, Backups**, press **Restore everything**. The app brings everything back and restarts. Sign in with your old account.

The database it replaces is kept under **Available backups**.

## Good to know

- 30 daily copies of the records are kept, and files deleted in the app stay in the home copy for 30 days.
- Each copy of the records is taken by the database itself and checked before it counts.
- If the folder already holds a copy from another setup, the app waits for you to choose. Pressing **Copy now** moves the old copy into an `earlier-…` folder.
- `FM_BACKUP_DIR` changes the folder inside the container from `/backup`.
