#!/usr/bin/env bash
# Dump the HealthTRON database — step 1 of .github/workflows/backup.yml.
#
#   env BACKUP_DATABASE_URL  postgresql://backup_reader.<ref>:<pw>@<pooler>:5432/postgres?sslmode=require
#                            (scripts/backup/setup.sh builds it; session-mode pooler port,
#                            since pg_dump needs a real session)
#   env OUT                  output directory
#
# Writes to $OUT:
#   public.dump        everything the app owns: schema, data, RLS policies,
#                      grants, functions (pg_dump custom format)
#   (not auth.*)       Supabase owns the auth schema and does not let the
#                      project's postgres role grant access to it, so the login
#                      itself is not backed up. A restore recreates it with the
#                      same id (manifest.json records the ids the data uses).
#   live-counts.tsv    row count per public table at dump time
#
# pg_dump runs from the postgres:17 image because the client must be at least
# the server's major version (Supabase runs 17) and the runner's apt client
# is older. Credentials go in through the environment, never argv.
set -euo pipefail
: "${BACKUP_DATABASE_URL:?}" "${OUT:?}"
PG_IMAGE="${PG_IMAGE:-postgres:17}"
HERE="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$OUT"

pg() {
  docker run --rm --network host \
    -e DATABASE_URL="$BACKUP_DATABASE_URL" -e PGCONNECT_TIMEOUT=30 \
    -v "$OUT:/out" -v "$HERE:/scripts:ro" \
    "$PG_IMAGE" "$@"
}

echo "pg_dump: $(pg pg_dump --version)"

pg sh -c 'pg_dump --dbname="$DATABASE_URL" --format=custom --compress=9 --schema=public --file=/out/public.dump'
pg sh -c 'psql "$DATABASE_URL" -X -q -A -t -F "	" -v ON_ERROR_STOP=1 -f /scripts/count-rows.sql' > "$OUT/live-counts.tsv"
pg sh -c 'psql "$DATABASE_URL" -X -q -A -t -c "show server_version"' > "$OUT/server-version.txt"

ls -l "$OUT"
