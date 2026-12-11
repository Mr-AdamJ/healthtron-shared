#!/usr/bin/env bash
# One-time setup for the nightly database backup (.github/workflows/backup.yml).
# Run it yourself, on your Mac, from the repo root:
#
#     bash scripts/backup/setup.sh
#
# What it does — every secret is created here and never printed:
#   1. Encryption key (age). Reuses the one in your Keychain if present;
#      otherwise creates it, stores the private half in the Keychain
#      (service "healthtron-backup", account "age-identity") and puts it on
#      your clipboard ONCE so you can save it in your password manager. The
#      public half becomes the repo variable BACKUP_AGE_RECIPIENT.
#      !! Without the private key no backup can ever be decrypted. !!
#   2. Database password for the read-only `backup_reader` role. Generated
#      here, sent to Supabase only as a SCRAM-SHA-256 verifier (so the
#      plaintext never reaches the database or pg_stat_statements), and
#      stored as the repo secret BACKUP_DATABASE_URL. Re-running rotates it.
#
# Needs: a Mac, age (brew install age), gh, python3, and to be signed in to
# GitHub and Supabase. Supabase: either the Supabase tool's own sign-in (npx
# supabase@3.6.0 login) or a management token in the Keychain (service
# "supabase-mcp", account "management-token"), which is used first if present.
# GitHub: a git credential for github.com with repo scope, or gh's own sign-in.
set -euo pipefail

CONFIG="$(cd "$(dirname "$0")/../.." && pwd)/healthtron.config.json"
config() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$CONFIG" "$1"; }
REPO="$(config githubRepo)"
REF="$(config supabaseRef)"
KC_SERVICE="healthtron-backup"
KC_ACCOUNT="age-identity"

die() { echo "✗ $*" >&2; exit 1; }
ok() { echo "✓ $*"; }

command -v age >/dev/null && command -v age-keygen >/dev/null || die "age is not installed — run: brew install age"
for t in gh python3 curl security pbcopy; do command -v "$t" >/dev/null || die "$t not found"; done

SUPABASE="npx --yes supabase@3.6.0" # same version as scripts/setup/lib.mjs
SB_TOKEN="$(security find-generic-password -s supabase-mcp -a management-token -w 2>/dev/null || true)"
GH_TOKEN="$(printf 'protocol=https\nhost=github.com\n\n' | GIT_TERMINAL_PROMPT=0 git credential fill 2>/dev/null | sed -n 's/^password=//p' || true)"
[ -n "$GH_TOKEN" ] || GH_TOKEN="$(gh auth token 2>/dev/null || true)"
[ -n "$GH_TOKEN" ] || die "not signed in to GitHub — run: gh auth login"
export GH_TOKEN

# Run SQL through the Supabase Management API. The query travels as JSON built
# by python from the environment, so nothing is interpolated into a shell string.
sb_sql() {
  if [ -z "$SB_TOKEN" ]; then
    local f; f="$(mktemp "${TMPDIR:-/tmp}/healthtron-sql.XXXXXX")"
    printf '%s' "$1" > "$f"
    local status=0
    $SUPABASE db query --remote="$REF" --yes --file "$f" --agent no --output json | tr -d ' \n' || status=$?
    unlink "$f"
    return "$status"
  fi
  SQL="$1" python3 -c 'import json,os,sys; sys.stdout.write(json.dumps({"query": os.environ["SQL"]}))' \
    | curl -sS -f -X POST "https://api.supabase.com/v1/projects/$REF/database/query" \
        -H "Authorization: Bearer $SB_TOKEN" -H "Content-Type: application/json" --data @-
}

# ── 0. The role must exist (created by SQL the owner reviews and runs) ──────
exists="$(sb_sql "select count(*) as n from pg_roles where rolname = 'backup_reader'")"
echo "$exists" | grep -q '"n":1' \
  || die "the backup_reader role does not exist yet — read scripts/backup/create-role.sql, then run it in the Supabase SQL Editor"
ok "backup_reader role exists"

# ── 1. Encryption key ────────────────────────────────────────────────────────
if identity="$(security find-generic-password -s "$KC_SERVICE" -a "$KC_ACCOUNT" -w 2>/dev/null)"; then
  ok "reusing the backup encryption key already in your Keychain"
else
  identity="$(age-keygen 2>/dev/null | grep '^AGE-SECRET-KEY-')"
  [ -n "$identity" ] || die "age-keygen failed"
  security add-generic-password -s "$KC_SERVICE" -a "$KC_ACCOUNT" -l "HealthTRON backup key (age)" -w "$identity"
  ok "created a backup encryption key and stored it in your Keychain"
  printf '%s' "$identity" | pbcopy
  echo
  echo "  The PRIVATE key is now on your clipboard. Save it in your password manager"
  echo "  as \"HealthTRON backup key\". Without it, no backup can ever be decrypted —"
  echo "  and the Keychain alone is not enough if this Mac is lost."
  echo
  read -r -p "  Press Enter once it is saved (the clipboard is cleared next)... " _
  printf '' | pbcopy
  ok "clipboard cleared"
fi
recipient="$(printf '%s\n' "$identity" | age-keygen -y)"
[[ "$recipient" == age1* ]] || die "could not derive the public key"
unset identity

gh variable set BACKUP_AGE_RECIPIENT --repo "$REPO" --body "$recipient" >/dev/null
ok "set repo variable BACKUP_AGE_RECIPIENT (public key: ${recipient:0:12}…)"

# ── 2. Database password ─────────────────────────────────────────────────────
password="$(python3 -c 'import secrets; print(secrets.token_hex(32))')"
verifier="$(PW="$password" python3 - <<'PY'
import base64, hashlib, hmac, os
pw = os.environ["PW"].encode()          # hex: ASCII, so SASLprep is the identity
salt, iterations = os.urandom(16), 4096
salted = hashlib.pbkdf2_hmac("sha256", pw, salt, iterations)
client_key = hmac.new(salted, b"Client Key", "sha256").digest()
stored_key = hashlib.sha256(client_key).digest()
server_key = hmac.new(salted, b"Server Key", "sha256").digest()
b64 = lambda b: base64.b64encode(b).decode()
print(f"SCRAM-SHA-256${iterations}:{b64(salt)}${b64(stored_key)}:{b64(server_key)}")
PY
)"
sb_sql "alter role backup_reader with password '$verifier'" >/dev/null
unset verifier
ok "set the backup_reader password (sent as a SCRAM verifier only)"

if [ -n "$SB_TOKEN" ]; then
  pooler_host="$(curl -sS -f -H "Authorization: Bearer $SB_TOKEN" \
    "https://api.supabase.com/v1/projects/$REF/config/database/pooler" \
    | python3 -c 'import json,sys; d=json.load(sys.stdin); d=d if isinstance(d,list) else [d]; print(d[0]["db_host"])')"
else
  echo
  echo "  In the Supabase dashboard, press Connect and find \"Session pooler\"."
  read -r -p "  Paste its host (it ends in .pooler.supabase.com): " pooler_host
  [[ "$pooler_host" =~ ^[a-z0-9.-]+\.pooler\.supabase\.com$ ]] || die "that isn't a pooler host"
fi
# Session mode (5432), not transaction mode (6543): pg_dump needs a real session.
url="postgresql://backup_reader.$REF:$password@$pooler_host:5432/postgres?sslmode=require"
unset password
printf '%s' "$url" | gh secret set BACKUP_DATABASE_URL --repo "$REPO" >/dev/null
unset url
ok "set repo secret BACKUP_DATABASE_URL (via $pooler_host, session mode)"

echo
echo "Done. Next: run the \"Nightly database backup\" workflow once, then"
echo "bash scripts/backup/drill.sh to prove you can decrypt what it produced."
