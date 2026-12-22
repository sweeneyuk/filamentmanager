#!/bin/sh
# Runs the app as a normal user instead of root.
#
# Older versions ran as root, so files in the data folder may belong to root. They are handed
# to the user that owns the data folder, or to "node" (1000) when root owns that too.
set -e
DATA=/app/server/data
COPY=${FM_BACKUP_DIR:-/backup}

if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA"
  uid=$(stat -c %u "$DATA")
  gid=$(stat -c %g "$DATA")
  if [ "$uid" = "0" ]; then uid=1000; gid=1000; fi

  find "$DATA" ! -user "$uid" -exec chown -h "$uid:$gid" {} + 2>/dev/null || true

  # The optional second-copy folder: only the folder itself, and only if that user can't write there.
  if [ -d "$COPY" ] && ! su-exec "$uid:$gid" sh -c 't="$1/.write-test"; touch "$t" && rm "$t"' sh "$COPY" 2>/dev/null; then
    chown "$uid:$gid" "$COPY" 2>/dev/null || true
  fi

  export HOME=/tmp
  if su-exec "$uid:$gid" sh -c '
      t="$1/.write-test"; touch "$t" && rm "$t" || exit 1
      [ ! -e "$1/filamentmanager.db" ] || [ -w "$1/filamentmanager.db" ]' sh "$DATA" 2>/dev/null; then
    exec su-exec "$uid:$gid" "$@"
  fi
  echo "[STARTUP] User $uid cannot write to $DATA, so the app is running as root. Fix the folder's permissions to stop this." >&2
fi

exec "$@"
