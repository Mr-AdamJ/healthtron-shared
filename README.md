# HealthTRON

A personal health app for your phone: sleep journal, meals, workouts and
recovery in one place, with optional connections to Strava, Whoop, Hevy and
Eight Sleep. Each person runs their own copy, on their own free accounts.

- **Set up your own copy:** [docs/INSTALL.md](docs/INSTALL.md)
- **Back it up every night:** [docs/BACKUPS.md](docs/BACKUPS.md)
- **Is everything working?** `npm run doctor`

## Working on it

```bash
npm ci
```

```bash
npm run dev
```

Before publishing a change:

```bash
npm run check
```

A change on `main` publishes the app, so work on a branch and open a pull
request. The server functions and the database are separate:
`bash scripts/deploy-functions.sh` and `npm run db:update`.

With Claude Code, open this folder and ask for what you want. `CLAUDE.md` tells it
how this project works; `/publish`, `/get-updates`, `/health-check` and
`/setup-healthtron` do the routine jobs.

Built with React, TypeScript and Vite, on Supabase and Vercel.

## Credits

Food data comes from [Open Food Facts](https://world.openfoodfacts.org) and the
USDA. `src/lib/foodAdditives.json` is made from Open Food Facts' additive list,
which is under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/).
Strava, Whoop, Hevy, Eight Sleep and Oura are their owners' names and marks, shown
only to label your own data. HealthTRON isn't connected with any of them.
