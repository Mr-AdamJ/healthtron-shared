# HealthTRON

A personal health app for the phone: sleep, meals, workouts, recovery. One
person owns this copy: its code, its database and the real health data in it.
Other people have copies of their own. The owner may not be a programmer.

## Working with the owner

- Use plain words. Say what will look or work differently, not which files change.
- Do the technical steps yourself. Ask them only for decisions, and for things
  only they can do (signing in, making an account, entering a password).
- Show a change before publishing it: run the app and let them look.
- Say honestly what you tested and what you didn't.

## Rules that don't bend

1. **Ask before anything goes live.** Publishing the app, deploying server
   functions, changing the database and changing passwords each need a clear yes
   for that step. "Build this" isn't a yes to publish it.
2. **Never work on `main`.** `main` is the live app: a change there publishes
   itself within minutes. Make a branch, and publish through a pull request.
3. **Never lose data.** Don't drop or empty a table or column, and don't clear
   the browser's storage for this app: it can hold entries that haven't uploaded
   yet. If a change replaces something, keep the old data until they agree.
4. **The preview is real.** `npm run dev` uses the live database. Look around in
   it, but don't add, edit or delete entries to test something without asking.
5. **Their data is private.** Don't read journal entries or other health data
   unless they ask you to for the task at hand. Never put any of it, or an email
   address, in code, tests, commit messages or pull requests.
6. **Secrets stay out of the chat and the code.** Never ask for a password or
   secret key, print one, or commit one. They enter it in the dashboard
   themselves. Only the publishable (or `anon`) key is public.
7. **No `Co-Authored-By` lines in commits.** Vercel's free plan then refuses to
   publish, and the app silently stops updating.

`.claude/hooks/guard.mjs` stops the commonest slips and asks the owner at the
important moments. If it refuses something, do what it suggests; don't look for a
way around it.

## Commands

| | |
| --- | --- |
| `npm run dev` | Run the app here, at localhost:5173. Server functions answer only ports 5173 and 5174 |
| `npm run check` | Lint, tests and build. Must pass before publishing |
| `npm run doctor` | Is the live copy healthy? Add `-- --database` to look inside. Changes nothing |
| `npm run updates` | What's new in the shared version? Changes nothing |
| `npm run db:status` | Is the database waiting for a migration? Changes nothing |
| `npm run db:update -- --yes` | Apply waiting migrations to the live database. **Ask first** |
| `bash scripts/deploy-functions.sh` | Put server functions live. **Ask first** |

Skills with the full steps: `/setup-healthtron`, `/get-updates`, `/publish`, `/health-check`.

## Three parts that go live separately

Merging to `main` publishes only the app (Vercel). The database and the server
functions (Supabase) each have their own command above. When a change needs more
than one, go in this order: database, then functions, then app. So each step must
also work with the old version of the next one.

## Where things are

- `src/screens`: one file per screen. `src/components`: shared pieces.
- `src/store`: state kept on the device and synced to the database.
- `src/lib`: everything else. Rules worth testing live here, next to their tests.
- `src/theme.ts`: colors and text styles. Use these, not new ones.
- `supabase/functions`: server code (Deno). `_shared` is used by several, and some
  of it by the app's tests.
- `supabase/migrations`: database changes, oldest first.
- `healthtron.config.json`: this copy's addresses. After editing it, run
  `npm run configure`; never write an address anywhere else.

## Things that go wrong here

- **What day is it?** Use `src/lib/dates.ts`: a day starts at midnight in the
  owner's home time zone (Settings › Personal Information), not the device's.
  `toISOString()` gives tomorrow's date in the evening.
- **Long lists stop at 1,000 rows** without an error. Use `selectAllPages` in
  `src/lib/paging.ts`.
- **Uploads fail** on a phone. Keep the entry on the device until the server has
  it (`src/lib/settingsSync.ts` shows how), and use `safeSetItem` for storage.
- **`deno check`** covers the server functions; `npm run check` doesn't. GitHub
  runs it on every pull request, so wait for that before deploying them.

## Database changes

Read `supabase/migrations/README.md` first. In short: a new file with a 14-digit
timestamp, no `begin`/`commit`, no addresses or personal values, row-level
security on every new table. `npm test` builds a whole database in memory and
checks that one account can't see another's data. Never edit a published
migration or `supabase/install/install.sql`.

## More

`docs/INSTALL.md` (setting up), `docs/BACKUPS.md` (backups and restoring),
`docs/SMOKE_TEST.md` (what to click through after a big change),
`docs/RENAMING_LIBRARY_ENTITIES.md` (renaming exercises).
