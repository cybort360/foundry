#!/usr/bin/env bash
# Logical backup of the FOUNDRY database: pg_dump custom format, checksummed, with retention.
#   DATABASE_URL=postgres://... ops/backup.sh [backup-dir]
# Keeps the newest $KEEP (default 14) dumps. Run daily from a scheduler that is NOT the app machine
# (a CI schedule or an operator host), and copy the directory to separate storage.
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"
DIR="${1:-./backups}"; KEEP="${KEEP:-14}"
mkdir -p "$DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$DIR/foundry-$STAMP.dump"
pg_dump --format=custom --no-owner --no-privileges --file="$OUT.partial" "$DATABASE_URL"
mv "$OUT.partial" "$OUT"
# A dump that pg_restore cannot list is not a backup.
pg_restore --list "$OUT" > /dev/null
( cd "$DIR" && shasum -a 256 "$(basename "$OUT")" > "$(basename "$OUT").sha256" )
ls -1t "$DIR"/foundry-*.dump | tail -n +"$((KEEP + 1))" | while read -r old; do
  mkdir -p "$DIR/expired" && mv "$old" "$old.sha256" "$DIR/expired/" 2>/dev/null || true
done
echo "backup written: $OUT ($(wc -c < "$OUT") bytes)"
