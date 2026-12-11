#!/usr/bin/env bash
# Backup drill: download the newest nightly backup, decrypt it with YOUR key,
# and check it against its own manifest. The nightly job already proves the
# dump restores; this proves the other half — that the person who needs the
# backup can actually open it. Run it after setup, and now and then after.
#
#     bash scripts/backup/drill.sh            # verify, then delete the plaintext
#     bash scripts/backup/drill.sh --keep     # leave the decrypted files for a restore
#
# The decrypted files are the full database — health data. Without --keep they
# are deleted on exit; with it they are left in a private (0700) directory.
set -euo pipefail

CONFIG="$(cd "$(dirname "$0")/../.." && pwd)/healthtron.config.json"
config() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$CONFIG" "$1"; }
REPO="$(config githubRepo)"
KC_SERVICE="healthtron-backup"
KC_ACCOUNT="age-identity"
KEEP=0; [ "${1:-}" = "--keep" ] && KEEP=1

die() { echo "✗ $*" >&2; exit 1; }
command -v age >/dev/null || die "age is not installed — run: brew install age"

GH_TOKEN="$(printf 'protocol=https\nhost=github.com\n\n' | GIT_TERMINAL_PROMPT=0 git credential fill 2>/dev/null | sed -n 's/^password=//p' || true)"
[ -n "$GH_TOKEN" ] || GH_TOKEN="$(gh auth token 2>/dev/null || true)"
[ -n "$GH_TOKEN" ] || die "not signed in to GitHub — run: gh auth login"

work="$(mktemp -d "${TMPDIR:-/tmp}/healthtron-drill.XXXXXX")"
chmod 700 "$work"
[ "$KEEP" = 1 ] || trap 'rm -rf "$work"' EXIT

artifact="$(curl -sS -f -H "Authorization: Bearer $GH_TOKEN" \
  "https://api.github.com/repos/$REPO/actions/artifacts?per_page=100" | python3 -c '
import json, sys
arts = [a for a in json.load(sys.stdin)["artifacts"]
        if a["name"].startswith("healthtron-backup-") and not a["expired"]]
arts.sort(key=lambda a: a["created_at"], reverse=True)
print(arts[0]["id"], arts[0]["name"]) if arts else print("")')"
[ -n "$artifact" ] || die "no unexpired backup artifact found — has the workflow run?"
id="${artifact%% *}"; name="${artifact#* }"
echo "Newest backup: $name"

curl -sS -f -L -H "Authorization: Bearer $GH_TOKEN" -o "$work/artifact.zip" \
  "https://api.github.com/repos/$REPO/actions/artifacts/$id/zip"
unzip -q "$work/artifact.zip" -d "$work"

identity="$(security find-generic-password -s "$KC_SERVICE" -a "$KC_ACCOUNT" -w 2>/dev/null)" \
  || die "backup key not in the Keychain — restore it from your password manager (docs/BACKUPS.md)"
age -d -i <(printf '%s\n' "$identity") "$work/$name.tar.age" | tar -x -C "$work"
unset identity
echo "✓ decrypted with your key"

python3 - "$work" <<'PY'
import hashlib, json, os, sys
work = sys.argv[1]
m = json.load(open(os.path.join(work, "manifest.json")))
for name, meta in m["files"].items():
    h = hashlib.sha256(open(os.path.join(work, name), "rb").read()).hexdigest()
    if h != meta["sha256"]:
        sys.exit(f"✗ {name}: checksum mismatch — the backup is corrupt")
rows = sum(t["dumped"] or 0 for t in m["tables"].values())
print(f"✓ checksums match the manifest")
print(f"  taken {m['created_at']} from Postgres {m['server_version']}")
print(f"  {len(m['tables'])} tables, {rows} rows; user ids: {', '.join(m['user_ids'])}")
print(f"  restore verified by the nightly job: {'yes' if m['restore_verified'] else 'NO'}")
PY

if [ "$KEEP" = 1 ]; then
  echo "Decrypted files kept in $work (private). Restore steps: docs/BACKUPS.md. Delete when done."
fi
