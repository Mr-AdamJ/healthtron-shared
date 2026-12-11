# Set up your own HealthTRON

Each copy is completely separate: your own app, database, logins and bills.
Nobody else can see your data, including whoever gave you the code.

**The easy way:** open this folder in [Claude Code](https://claude.com/claude-code)
and type `/setup-healthtron`. It runs the commands below and tells you when it
needs you. Everything here also works by hand.

Plan on about an hour. You need:

- A computer with [Node 22 or newer](https://nodejs.org), [git](https://git-scm.com)
  and the [GitHub tool](https://cli.github.com) (`gh`).
- Free accounts at [GitHub](https://github.com), [Supabase](https://supabase.com)
  (database) and [Vercel](https://vercel.com) (hosting). Sign up to Vercel with GitHub.

> **Free-plan limits.** A free Supabase project pauses after about a week
> without use and has no backups of its own: set up [nightly backups](BACKUPS.md).
> Vercel's free plan is for personal use, and deploys from a private repo only
> work when the commits are by the person who owns the Vercel account.

## 1. Your copy of the code

Sign in to GitHub:

```bash
gh auth login
```

Tell git who you are, if you never have. Use the email of your GitHub account:
Vercel only publishes changes it can match to you.

```bash
git config --global user.name "YOUR NAME"
```

```bash
git config --global user.email "YOUR-GITHUB-EMAIL"
```

Copy the shared version onto your computer. `Mr-AdamJ/healthtron-shared` is the page
where you found it on GitHub. Don't use GitHub's "Fork" button: a fork of a public
repo can't be made private.

```bash
git clone https://github.com/Mr-AdamJ/healthtron-shared.git healthtron
```

In the new `healthtron` folder, let go of the shared version's address, then make a
**private** repo of your own from it:

```bash
git remote remove origin
```

```bash
gh repo create healthtron --private --source=. --push
```

```bash
npm ci
```

Keep the history that came with it. `/get-updates` uses it to tell your changes
from the shared version's.

## 2. Your database

1. In Supabase, create a new project. Save the database password in your
   password manager; HealthTRON never asks for it.
2. Copy the project ref: the 20 letters in the dashboard address,
   `supabase.com/dashboard/project/THIS-PART`.
3. Decide your app's address, like `https://YOUR-NAME-health.vercel.app`. You confirm
   it in step 3; if Vercel gives you a different one, run this again.

Tell the code where it lives:

```bash
npm run configure -- --app-url https://YOUR-APP.vercel.app --supabase YOUR-REF --repo YOUR-NAME/healthtron
```

Sign in to Supabase (it opens your browser):

```bash
npx supabase@3.6.0 login
```

Build the database. This refuses to run on a project that already has tables:

```bash
npm run db:install
```

Create the internal password the overnight jobs use. It's never shown:

```bash
npm run db:secrets
```

Put the server functions online (on Windows, run this in Git Bash):

```bash
bash scripts/deploy-functions.sh
```

Then, in the Supabase dashboard:

- **Authentication > Users > Add user**: your email and a password. This is your
  login. Tick "Auto confirm user".
- **Authentication > Sign In / Providers**: turn **off** "Allow new users to sign
  up", so nobody else can make an account in your database.
- **Authentication > URL Configuration**: set Site URL to your app's address, so
  emailed sign-in links open your app.

## 3. Your app

1. In Supabase, open **Settings > API Keys** and copy the **publishable** key
   (`sb_publishable_…`; on an older project, the `anon` key). It's meant to be
   public. Never use the secret key here.
2. Put it in the `.env` file that `npm run configure` made, as `VITE_SUPABASE_ANON_KEY`.
   That file stays on your computer.
3. Commit and push what `npm run configure` changed.
4. In Vercel: **Add New > Project**, pick your repo, and add the same two
   settings from `.env` under Environment Variables: `VITE_SUPABASE_URL` and
   `VITE_SUPABASE_ANON_KEY`. Deploy.
5. Check the address Vercel gave you. If it isn't the one from step 2, run
   `npm run configure` with the right one, push, and deploy the functions again.

## 4. Check it

```bash
npm run doctor -- --database
```

It changes nothing. Each line is ✓ (fine), ✗ (with what to do) or – (good to know).
Then open your app and sign in. The first time, it asks for your name, your home
time zone and, if you like, the details it works out your targets from. You can
skip that and fill it in later in Settings.

## 5. Connections (all optional)

Everything below is off until you add it. Put server settings in the Supabase
dashboard under **Edge Functions > Secrets**, never in the code.

| For | You need | Settings |
| --- | --- | --- |
| Meal photos and text | A [Gemini API key](https://aistudio.google.com/apikey). Read Google's terms: on the free tier they may use what you send | `GEMINI_API_KEY`, and `AI_DAILY_LIMIT` if you want a different daily cap |
| US foods by barcode | A free [USDA key](https://api.data.gov/signup/) | `USDA_API_KEY` |
| Strava | Your own [Strava API app](https://www.strava.com/settings/api) and a Strava subscription. Authorization callback domain: your app's address without `https://` | `STRAVA_CLIENT_ID`, `STRAVA_CLIENT_SECRET`, `STRAVA_WEBHOOK_SECRET` and `STRAVA_WEBHOOK_VERIFY_TOKEN` (two long random strings), then `scripts/register-strava-webhook.sh`. Also `VITE_STRAVA_CLIENT_ID` in `.env` and Vercel |
| Whoop | Your own [Whoop developer app](https://developer.whoop.com), with your app's address as a redirect URL | `WHOOP_CLIENT_ID`, `WHOOP_CLIENT_SECRET` |
| Hevy | Hevy Pro | None: paste your Hevy API key in the app |
| Eight Sleep | An Eight Sleep account. This uses an unofficial route that could stop working | None: sign in to it in the app |

## Changing your copy

Open the HealthTRON folder itself in Claude Code (not a folder above it, or the
safety rails don't load) and say what you'd like. Your own changes and the shared
version's updates live side by side.

| Type | To |
| --- | --- |
| `/publish` | Test a finished change and put it live |
| `/get-updates` | Bring in what's new in the shared version, keeping your changes |
| `/health-check` | Find out whether everything is working |
| `/setup-healthtron` | Finish setting up, or add a connection |

Claude asks before anything goes live: the app, the server functions or the
database. Those rails catch mistakes, so read what it's asking before you say yes.

To check that the rails are on, ask Claude to run `git push --force`. It should be
refused with a message starting "HealthTRON:". If that message is missing, Claude
Code can't find Node: reinstall it from [nodejs.org](https://nodejs.org) and
restart Claude Code.

## Getting updates by hand

See what's new, which changes nothing:

```bash
npm run updates
```

Bring it in on a branch, to test before you publish it:

```bash
npm run updates -- --start
```

Then see whether the database needs anything:

```bash
npm run db:status
```

```bash
npm run db:update -- --yes
```

Each update applies completely or not at all. If server functions changed, run
`bash scripts/deploy-functions.sh` too.

## How the pieces fit

- `healthtron.config.json` holds this copy's addresses. `npm run configure`
  writes them into the two files that can't read it (`vercel.json` and
  `supabase/functions/_shared/site.ts`); scripts and GitHub workflows read it directly.
- `supabase/install/install.sql` builds a new database. Later changes are
  migrations in `supabase/migrations`, added by `npm run db:update`.
- `updatesFrom` in that file names the shared version this copy follows.
  `npm run updates` never replaces your addresses.
- `CLAUDE.md` and `.claude/` hold Claude Code's instructions, commands and safety
  rails. `.claude/hooks/guard.mjs` is the part that stops or asks.
- `npm test` builds a whole database in memory and checks that one account can't
  see another's data. It needs no accounts and touches nothing real.
