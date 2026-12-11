# Migration conventions

## Filename prefix

All files: `YYYYMMDDHHMMSS_<slug>.sql` (14-digit timestamp). Same calendar day → bump the HH:MM:SS slot. `supabase_migrations.schema_migrations.version` is the PK and must match the prefix.

## Every copy runs your migration

Each person has their own copy of HealthTRON and adds new migrations with `npm run db:update`. So a new migration must:

- **Name no project.** A scheduled job finds its server and password in the vault, never in the text:
  ```sql
  url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/<function>'
  ```
  `npm run db:secrets` fills in `project_url` and `cron_shared_secret`. Run it before adding a migration that schedules a job.
- **Name no person.** No user ids, emails or other personal values.
- **Leave out `begin` and `commit`.** The update script applies the file and records it as one all-or-nothing step, and either word would split it.
- **Lock what it adds.** A new table needs row-level security and policies. A view needs `security_invoker`, or an explicit `revoke`.

`npm test` checks these on an in-memory database. `supabase/install/install.sql` stands in for every migration up to 20261115020000; don't edit it. Those older migrations are the history of the original database: they aren't in the shared copy, and if your copy has them, don't edit them either.

## If your migration writes a legacy → canonical map, mirror it to the live table

When a migration contains a temp-table or `CASE WHEN` mapping that rewrites legacy values to canonical ones (slug renames, free-text → id, sport-string normalization, etc.), that mapping is **knowledge the runtime needs too**. A one-time port fixes history; the next user-edited row reintroduces the same mismatch.

**Rule**: every legacy→canonical pair you bake into a migration should also exist in the live table — usually as `aliases text[]`, `legacy_keys text[]`, or a JSONB `provider_mappings` column on the canonical row.

### Example

A migration translates free-text exercise names into library ids with a temp table (`'Pushups' → 'push-up'`, `'Cable Flys' → 'cable-fly'`). If that mapping lives only inside the migration, `workoutStore.resolveExerciseId` and `fetchLastSession` can't resolve the same old names in a saved plan. Write the pairs to `exercises.aliases` in the same migration.

### Live-table targets in this repo

| Canonical table              | Column for legacy/free-text variants                                |
| ---------------------------- | ------------------------------------------------------------------- |
| `exercises`                  | `aliases text[]`                                                    |
| `activity_types`             | `provider_mappings jsonb`                                           |
| `activity_tag_definitions`   | `key` is the stable join key; rename `label` freely                 |
| `journal_column_registry`    | `question_id` is the stable join key; `column_name` is auto-derived |

If you add a new canonical lookup table, give it an `aliases text[]` column on day one.

## Idempotency patterns for additive array columns

When a migration appends to a `text[]` column (typically `aliases`), prefer the **`DISTINCT unnest`** form — it dedupes the result whether or not the input array contains duplicates:

```sql
set aliases = (
  select array(
    select distinct unnest(coalesce(aliases, '{}'::text[]) || array['<new value>', '<another>'])
  )
)
```

Avoid the `array_append … NOT (val = ANY(aliases))` form for multi-value updates — it requires repeating the guard per value and silently dedupes only against the existing array, not against duplicates inside the input.
