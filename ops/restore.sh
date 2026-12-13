#!/usr/bin/env bash
# Restores a dump made by ops/backup.sh into an EMPTY database, then verifies the migration ledger.
#   DATABASE_URL=postgres://.../foundry_restore ops/restore.sh backups/foundry-<stamp>.dump
# Never point this at the live database: restore into a new one, check it, then switch DATABASE_URL.
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL (the empty target database) is required}"
DUMP="${1:?usage: ops/restore.sh <dump>}"
if [ -f "$DUMP.sha256" ]; then ( cd "$(dirname "$DUMP")" && shasum -a 256 -c "$(basename "$DUMP").sha256" ); fi
TABLES="$(psql "$DATABASE_URL" -Atc "select count(*) from information_schema.tables where table_schema in ('public','drizzle')")"
if [ "$TABLES" != "0" ]; then echo "refusing: target database is not empty ($TABLES tables)" >&2; exit 1; fi
pg_restore --no-owner --no-privileges --exit-on-error --dbname="$DATABASE_URL" "$DUMP"
psql "$DATABASE_URL" -Atc "select 'migrations applied: ' || count(*) from drizzle.__drizzle_migrations"
psql "$DATABASE_URL" -Atc "select 'creators: ' || count(*) from creators"
