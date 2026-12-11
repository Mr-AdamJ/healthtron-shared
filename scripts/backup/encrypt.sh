#!/usr/bin/env bash
# Bundle and encrypt a verified backup — step 3 of .github/workflows/backup.yml.
#
#   env BACKUP_AGE_RECIPIENT  age public key (repo variable, set by setup.sh)
#   env OUT                   directory holding the dumps + manifest.json
#
# Encrypted to a public key whose private half never touches GitHub: it lives
# in the owner's Keychain and password manager (setup.sh). So the stored
# artifact is useless to anyone who can read the repo, and this job can
# create backups it cannot itself read.
set -euo pipefail
: "${BACKUP_AGE_RECIPIENT:?}" "${OUT:?}"

if ! command -v age >/dev/null; then
  sudo apt-get update -qq && sudo apt-get install -y -qq age >/dev/null
fi

name="healthtron-backup-$(date -u +%Y-%m-%dT%H%MZ)"
path="$OUT/$name.tar.age"
tar -C "$OUT" -cf - public.dump manifest.json | age -r "$BACKUP_AGE_RECIPIENT" -o "$path"

bytes=$(stat -c %s "$path")
echo "$name.tar.age: $bytes bytes"
{
  echo "name=$name"
  echo "path=$path"
  echo "bytes=$bytes"
} >> "${GITHUB_OUTPUT:-/dev/null}"
