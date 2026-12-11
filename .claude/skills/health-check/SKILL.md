---
description: Check that this copy of HealthTRON is working - app, sign-in, database, overnight syncs, server functions and backups - and explain anything wrong. Use when something seems broken or out of date, or the owner asks if everything is OK.
---

# Health check

1. Run `git fetch origin main`, then `npm run doctor -- --database`. They change
   nothing live. If the owner isn't signed in to Supabase on this computer, run
   `npm run doctor` alone and say the database wasn't looked at.

2. Explain the result in a few plain sentences: what works, what doesn't, and what
   that means for them. Every ✗ line says what to run.

3. If something is wrong, find the cause before suggesting a fix. Common ones:
   - **The database doesn't answer:** a free project pauses after about a quiet
     week. They wake it in the Supabase dashboard; nothing is lost.
   - **The app isn't the newest version:** look at the last deploy in Vercel, and at
     `gh run list --limit 5`. A `Co-Authored-By` line in a commit stops deploys on
     the free plan.
   - **One connection stopped syncing:** they may need to sign in to it again, in
     the app's settings.
   - **No recent backup:** `gh run list --workflow backup.yml --limit 5`, then
     `docs/BACKUPS.md`.

4. Ask before fixing anything that's live. This check itself only looks.
