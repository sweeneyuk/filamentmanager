# Backups

There are three layers. The app makes all of them itself.

| | What is in it | Where |
|---|---|---|
| Quick backups | Records and settings | Beside the app |
| Home copy | Everything: records, settings, photos, timelapses, print files | A folder on another drive |
| Google Drive | The same as the home copy | Your Google Drive |

The home copy and Google Drive don't depend on each other. Set up either one, or both. Each copies once a day and only sends what changed. If one can't copy for two days, devices with alerts on are told.

## Home copy

1. In TrueNAS, make a dataset (folder) on a **different drive (pool)** from the app, for example `filamentmanager-backup`.
2. Add one line under `volumes:` in the app's compose file, using that folder's real path, then redeploy:
   ```yaml
   - /mnt/OTHER-DRIVE/filamentmanager-backup:/backup
   ```
3. In the app, open **Settings, Backups** and press **Copy now** under **Home copy**. The label should turn to **Up to date**.

## Google Drive

Google only lets an app sign in if it is registered, so you register your own copy of the app once. It is free, and only your own Google account can use it.

Open the app at its **https** address first. Google doesn't accept plain `http://` or number addresses such as `192.168.1.5`.

1. In the app, open **Settings, Backups** and press **Connect Google Drive**. Keep that window open.
2. Open [Google's app page](https://console.cloud.google.com/auth/overview/personal) and sign in with the account whose Drive you want to use. If it offers a project to use, let it create a new one.
3. Choose **Web application**. Add the address shown in the app as an **authorized redirect URI**. It must match exactly.
4. Tick the terms and press **Continue**. Google shows a **Client ID** and a **Client secret**. Paste both into the app. Google shows the secret only once.
5. [Turn on the Google Drive API](https://console.cloud.google.com/apis/enableflow;apiid=drive.googleapis.com), with the same project selected at the top.
6. Back in the app, press **Sign in with Google** and allow access. The first copy starts straight away. It can take hours if you have many timelapses, and carries on where it left off after a restart.

The files go in a folder called **Filament Manager backup**. You can rename or move it.

If Google says **redirect_uri_mismatch**, the address in step 3 is different or was only just added. Google can take from five minutes to a few hours to notice a change.

The app can only see the files it put in your Drive. The copy includes the app's settings, such as the printer access code, so don't share the folder.

### If the personal page isn't available

Google also has the older route: **Google Auth Platform**, audience **External**, then a **Web application** client with the same address. There you must press **Publish app** on the **Audience** page. If it stays on **Testing**, Google signs the app out every seven days.

## Getting everything back

1. Install the app again and create a temporary account when asked.
2. Connect it to a copy, as above:
   * **Home copy:** the same `/backup` line.
   * **Google Drive:** connect with the **same registration** as before, because only that one can see the files. Use the same client ID. If you didn't keep the secret, open the client in Google's console and choose **Add Secret** to get another.
3. In **Settings, Backups**, press **Restore everything** beside that copy. The app brings everything back and restarts. Sign in with your old account.

The database it replaces is kept under **Available backups**.

## Good to know

- 30 daily copies of the records are kept, and files deleted in the app stay in the copies for 30 days.
- Each copy of the records is taken by the database itself and checked before it counts.
- If a place already holds a copy from another setup, the app waits for you to choose. Pressing **Copy now** sets the old copy aside in its own folder and starts a new one.
- `FM_BACKUP_DIR` changes the home copy's folder inside the container from `/backup`.
