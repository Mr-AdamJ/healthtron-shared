#!/usr/bin/env bash
# Restore the dump into a scratch Postgres and prove every row came back —
# step 2 of .github/workflows/backup.yml. A backup that has never been
# restored is a hope, not a backup.
#
#   env RESTORE_URL  the scratch database (the workflow's postgres:17 service)
#   env OUT          directory holding dump.sh's output
#
# Strict by design: fails on ANY pg_restore error (see restore-stubs.sql for
# the Supabase pieces it provides), on any table whose restored row count
# differs from the dump's, and on an empty core table. Writes the evidence to
# $OUT/manifest.json, which ships inside the encrypted backup.
set -euo pipefail
: "${RESTORE_URL:?}" "${OUT:?}"
PG_IMAGE="${PG_IMAGE:-postgres:17}"
HERE="$(cd "$(dirname "$0")" && pwd)"

pg() {
  docker run --rm -i --network host -e RESTORE_URL="$RESTORE_URL" \
    -v "$OUT:/out" -v "$HERE:/scripts:ro" "$PG_IMAGE" "$@"
}
restore_section() {  # section → pg_restore it, keeping stderr for the verdict
  pg pg_restore --dbname="$RESTORE_URL" --no-owner --no-acl --section="$1" /out/public.dump \
    2> "$OUT/restore-$1.err" || true
  cat "$OUT/restore-$1.err" >&2
}

# Row counts as recorded IN the dumps (exact, unlike the live counts).
pg pg_restore --data-only -f - /out/public.dump | python3 "$HERE/verify.py" dump-counts > "$OUT/dump-counts.tsv"

pg psql "$RESTORE_URL" -X -q -v ON_ERROR_STOP=1 -f /scripts/restore-stubs.sql

restore_section pre-data
restore_section data
# Fill the auth.users stub with every id the restored rows reference, so the
# foreign keys in post-data are created and validated against real data.
pg pg_restore --section=post-data -f - /out/public.dump | python3 "$HERE/verify.py" stub-users \
  | pg psql "$RESTORE_URL" -X -q -v ON_ERROR_STOP=1
restore_section post-data

pg psql "$RESTORE_URL" -X -q -A -t -F "	" -v ON_ERROR_STOP=1 -f /scripts/count-rows.sql > "$OUT/restored-counts.tsv"
# The user ids the data belongs to — what a restore must recreate the login with.
pg psql "$RESTORE_URL" -X -q -A -t -v ON_ERROR_STOP=1 -c "select id from auth.users order by 1" > "$OUT/user-ids.txt"

python3 "$HERE/verify.py" manifest "$OUT" "$OUT"/restore-*.err
