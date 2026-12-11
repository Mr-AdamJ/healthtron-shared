# Database backups

Supabase's free tier keeps **no backups**. Everything HealthTRON stores — journal, workouts,
logged sets, meals, activities — would otherwise exist in exactly one place.

## How it works

`.github/workflows/backup.yml` runs nightly at 11:30 UTC (04:30 PT):

1. **Dump** — `pg_dump` as the read-only `backup_reader` role: the whole
   `public` schema — tables, data, RLS policies, grants, functions.
   The login itself (`auth.users`) is **not** in the backup: Supabase owns the
   `auth` schema and the project's `postgres` role cannot grant access to it.
   `manifest.json` records the user id(s) the data belongs to, and a restore
   recreates the login with that id (see below).
2. **Restore test** — restores `public.dump` into a scratch Postgres 17 and
   fails the run on any restore error, on any table whose row count differs
   from the dump's, or on an empty core table. The evidence goes into
   `manifest.json` inside the backup.
3. **Encrypt** with [age](https://age-encryption.org) to a public key. The
   private key is never on GitHub — only in your Keychain and password manager.
4. **Store** — 30 days of nightlies as workflow artifacts, plus one copy per
   month kept indefinitely as a release asset (`backup-YYYY-MM`).
5. **Report** to `report-deploy` → `integration_events`. The Dashboard shows a
   red banner if a run failed **or if no backup has succeeded in 48 hours**
   (a workflow that silently stops running produces no failure).

## One-time setup

These steps need a Mac (the key lives in its Keychain).

1. Read `scripts/backup/create-role.sql` and run it in the Supabase SQL Editor.
   It creates `backup_reader`: a login that can read every table in `public`,
   change nothing, and see nothing in `auth`. It has no password yet.
2. `brew install age`
3. From the repo root, signed in to GitHub (`gh auth login`) and Supabase
   (`npx supabase@3.6.0 login`): `bash scripts/backup/setup.sh`
   - creates the encryption key, stores it in your Keychain, and puts the
     private key on your clipboard once — **save it in your password
     manager as "HealthTRON backup key"**;
   - sets the role's password (sent to Supabase only as a SCRAM hash) and the
     GitHub secret `BACKUP_DATABASE_URL` / variable `BACKUP_AGE_RECIPIENT`.
4. Run the workflow once (Actions → Nightly database backup → Run workflow).
5. `bash scripts/backup/drill.sh` — downloads the newest backup, decrypts it
   with your key, and checks it against its manifest.
6. Once you've used the app for a while, add the tables you rely on (such as
   `journal_entries`) to `backupMustContain` in `healthtron.config.json`. A
   backup where one of them is empty is then reported as broken.

Re-running `setup.sh` rotates the database password and keeps the same key.

## If the key is lost

Backups made with a key you no longer have **cannot be decrypted by anyone**.
If the Keychain copy is gone, restore it from the password manager:

```bash
security add-generic-password -s healthtron-backup -a age-identity -l "HealthTRON backup key (age)" -w 'AGE-SECRET-KEY-1…'
```

If both copies are gone, run `setup.sh` after deleting the Keychain item: a new
key is created and future backups use it; older ones stay unreadable.

## Restoring

### Get the files

```bash
bash scripts/backup/drill.sh --keep      # newest nightly, decrypted into a private temp dir
```

For an older one: download it from the workflow run's artifacts or from the
`backup-YYYY-MM` release, then:

```bash
age -d -i <(security find-generic-password -s healthtron-backup -a age-identity -w) healthtron-backup-….tar.age | tar -x
```

You get `public.dump` and `manifest.json`.

### Into a new Supabase project (the project is gone)

You need `pg_restore` 17+ (`brew install postgresql@17`) and the new project's
**session-mode** connection string (Dashboard → Connect → Session pooler),
`postgres` user.

```bash
NEW='postgresql://postgres.<new-ref>:<password>@<pooler-host>:5432/postgres'
SECRET_KEY='sb_secret_…' # the new project's secret key: Settings > API Keys

# 1. The login first — every user_id in public references it. Recreate it with
#    the SAME id (manifest.json → "user_ids") via the Admin API. Pick a new
#    password. Repeat for each id listed.
curl -X POST "https://<new-ref>.supabase.co/auth/v1/admin/users" \
  -H "apikey: $SECRET_KEY" -H "Authorization: Bearer $SECRET_KEY" \
  -H "Content-Type: application/json" \
  -d '{"id":"<user id>","email":"<your email>","password":"<new password>","email_confirm":true}'

# 2. Everything else. "already exists" errors for schema public are expected.
pg_restore --dbname="$NEW" --no-owner public.dump
```

Then reconnect the rest of the stack to the new project:

- `npm run configure -- --supabase <new-ref>` points the app, scripts and
  workflows at the new project. Put the new project's publishable key
  (`sb_publishable_…`) in `.env`.
- The scheduled jobs live outside `public`, so the backup doesn't hold them. In
  the new project's SQL Editor, run these parts of `supabase/install/install.sql`,
  and nothing else from it: the four `create extension` lines, "Scheduled jobs"
  and "Migration history". If your copy has migrations newer than that file covers,
  their tables came with the backup: add them to the history without running
  them, and re-create any job they schedule.
- `npm run db:secrets` gives the jobs their address and password.
- Enter the other server settings again (Strava, Gemini, …) under Edge Functions >
  Secrets, then run `scripts/deploy-functions.sh`.
- Vercel: the new `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`, then publish
  what `npm run configure` changed.
- `scripts/register-strava-webhook.sh`: the callback URL changed.
- Re-run `scripts/backup/setup.sh`.

### A few rows, into the live project (something was deleted)

Restore into a scratch database and copy back only what you need. Never
`pg_restore` a full dump over the live project. For example, with a local
Postgres 17 — the stubs stand in for the Supabase pieces the schema refers to
(`auth.uid()`, the `authenticated` role, …):

```bash
createdb scratch
psql scratch -f scripts/backup/restore-stubs.sql
pg_restore --dbname=scratch --no-owner --no-acl public.dump   # FK errors to auth.users are expected here
```
