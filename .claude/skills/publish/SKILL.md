---
description: Put a finished change live - tests, pull request, database, server functions and app, in the right order. Use when the owner says to publish, ship, release, deploy or "make it live". Also covers undoing a published change.
---

# Publish a change

1. **Check it.** You should be on a branch, not `main`. Run `npm run check`, and
   read the whole change once: `git diff origin/main`. Look for secrets, personal
   data, and anything the owner didn't ask for.

2. **Show the owner,** if they haven't seen it: run the app, and say what will be
   different.

3. **Open the pull request.** Commit (no `Co-Authored-By`), `git push -u origin HEAD`,
   then `gh pr create`. Wait for the tests: `gh pr checks --watch`. If they fail,
   fix that first.

4. **See what else it needs:** `git diff --name-only origin/main...HEAD`

   | Changed | Then, in this order |
   | --- | --- |
   | `supabase/migrations/` | `npm run doctor -- --database` should show a good backup less than a day old; if not, tell the owner before going on. Then `npm run db:status`, then `npm run db:update -- --yes` |
   | `supabase/functions/` | `bash scripts/deploy-functions.sh` |
   | Anything else | Nothing extra |

5. **Ask, once, for everything:** "This will update your database and then the app.
   Publish it?" Name only the parts that apply. Go on only after a clear yes. Claude
   Code will also ask them to approve each step.

6. **Go live:** the database, then the functions, then the app:
   `gh pr merge --merge --delete-branch`. If a step fails, stop there, and say what
   is live and what isn't.

7. **Make sure it arrived.** `git switch main && git pull`, wait about three
   minutes, then `npm run doctor`. It should say it's the newest version of main.
   Tell the owner to close and reopen the app on their phone.

# Undo a published change

The app: find the merge with `git log --merges -5 origin/main`, then on a new branch
`git revert -m 1 <that commit>`, and publish that. If the app is broken right now,
the owner can go back faster in Vercel with Instant Rollback (on the free plan, only
to the version just before). After that, new versions don't go live by themselves:
once the fix is merged, they have to promote its deployment in Vercel.

The database isn't undone by either. Write a new migration that puts things back,
and never remove data without asking.
