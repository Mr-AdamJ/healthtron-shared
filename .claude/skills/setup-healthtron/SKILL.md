---
description: Set up a person's own copy of HealthTRON for the first time, or finish a setup that was left halfway. Use when someone wants to install HealthTRON, connect their own Supabase, Vercel or GitHub account, or add a connection such as Strava or meal photos.
---

# Set up this copy

`docs/INSTALL.md` is the full guide. You run the commands; the owner makes the
accounts, signs in and types passwords. Take one step at a time and wait for them.

## First, find out where they are

Run `npm run doctor`, and read `healthtron.config.json`.

- **Everything passes:** it's already set up. Say so, and offer the optional
  connections (section 5 of the guide).
- **It says this copy isn't set up yet, or the addresses aren't theirs** (ask: "Is
  this your app's address?"): it's a fresh copy. Start at section 1. Change nothing online until section 2 has
  pointed this copy at their own accounts.
- **Anything else:** continue from the first ✗.

## Then follow the guide, with these additions

- **Signing in.** `gh auth login` and `npx supabase@3.6.0 login` need a keyboard,
  so the owner runs them in a terminal. Check with `gh auth status`.
- **Their repo must be private, and theirs.** If `git remote get-url origin` is
  still the shared version, follow section 1 from `git remote remove origin`.
  Check: `gh repo view --json nameWithOwner,visibility`.
- **Who they are to git.** `git config user.email` must be an email on their
  GitHub account, or Vercel refuses to publish. Set it for them if it's empty.
- **The right project.** Before `npm run db:install`, read the project ref back
  to them and have them compare it with their Supabase dashboard. It refuses a
  project that already has tables. If that happens, stop and find out what's in
  there; never empty it.
- **The public key** goes in `.env`. They can paste it in chat: it's meant to be
  public (`sb_publishable_…`, or an older `anon` key). If they paste anything
  starting with `sb_secret_`, or a key labelled `service_role`, don't use it. Tell
  them to replace that key in the dashboard, because it has now been shared.
- **Every other key** they enter themselves in the Supabase dashboard, under Edge
  Functions > Secrets. Give them the exact name to type.
- **Saving the addresses.** Commit what `npm run configure` changed on a branch
  and publish it with the publish skill. In a brand-new repo with nothing online
  yet, the first push goes straight to `main`.

## Done means

1. `npm run doctor -- --database` ends in "Healthy."
2. They've signed in on their phone, and added the app to the home screen.
3. They know about backups. A free database has none: offer `docs/BACKUPS.md` now
   (it needs a Mac), and don't let them think they're covered if they skip it.
