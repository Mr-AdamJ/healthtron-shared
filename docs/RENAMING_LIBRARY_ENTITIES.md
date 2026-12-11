# Renaming library entities

This is the runbook for renaming a row in a "library" table that other tables and JSONB blobs reference: `exercises`, `activity_types`, `activity_tag_definitions`, `journal_column_registry`, and so on.

The cardinal rule: **change the display string, never the join key**. Every join (and every reference inside a JSONB plan or settings blob) keys on the slug/id — keep it stable, even if the user-facing name changes radically.

## The 4-step pattern

### 1. Update the `name`

```sql
update public.<library_table>
set name = '<new display name>'
where id = '<stable slug>';
```

Slug stays. Foreign keys, denormalized references in `workout_sets.exercise_id`, `activity_tags.tag_key`, and `journal_column_registry.question_id` are unaffected.

### 2. Preserve the prior name in `aliases`

```sql
update public.<library_table>
set aliases = (
  select array(
    select distinct unnest(coalesce(aliases, '{}'::text[]) || array['<old display name>'])
  )
)
where id = '<stable slug>';
```

The aliases column is the safety net for any stale plan/text the runtime later encounters. Three layers consult it (in increasing aggressiveness):

1. **`workoutStore.resolveExerciseId`** — read-only; resolves on every set flush so the row writes to the right `workout_sets.exercise_id`.
2. **`workoutStore.fetchLastSession`** — read-only; resolves so the "Last" column populates for the right exercise.
3. **`lib/normalizePlan.normalizePlanIds()`** — **writes back**; runs once on app load and persists the resolved exerciseId into `user_settings.workout_plan`, so the next session needs zero alias lookups.

All three use the same RPC `exercises_find_by_names_or_aliases` (case-insensitive on both columns), so a name added to `aliases` is immediately picked up everywhere.

### 3. Sweep JSONB references — but pivot on `id`, not name

User-curated JSONB (`user_settings.workout_plan`, `fitness_plans.targets`, etc.) often stores both `name` and the stable id side by side. Rewrite the name when the id matches:

```sql
update public.user_settings
set workout_plan = jsonb_set(
  workout_plan,
  '{days}',
  (
    select jsonb_agg(
      case when (d ? 'exercises') and jsonb_typeof(d->'exercises') = 'array'
        then jsonb_set(d, '{exercises}', (
          select coalesce(jsonb_agg(
            case
              when ex->>'exerciseId' = '<stable slug>' then jsonb_set(ex, '{name}', to_jsonb('<new name>'::text))
              else ex
            end
          ), '[]'::jsonb)
          from jsonb_array_elements(d->'exercises') as ex
        ))
        else d
      end
      order by ord
    )
    from jsonb_array_elements(workout_plan->'days') with ordinality as t(d, ord)
  ),
  false
),
updated_at = now();
```

Never pivot on the old name string — that's the whole pattern we're escaping. If an item is missing the stable id (legacy free-text), it falls through to `normalizePlanIds` on the next app load.

### 4. Verify nothing else carries the old display name

```sql
-- Adapt these for the table family you just renamed.
-- Note both the legacy and v2 tables exist for tag-related data — check both.
select count(*) from notes                       where body ilike '%<old name>%';
select count(*) from workout_sets                where notes ilike '%<old name>%';
select count(*) from tag_definitions             where label ilike '%<old name>%';        -- v2
select count(*) from activity_tag_definitions    where label ilike '%<old name>%';        -- legacy
select count(*) from tags                        where tag_label ilike '%<old name>%';    -- v2
select count(*) from activity_tags               where tag_label ilike '%<old name>%';    -- legacy
select count(*) from exercise_logs               where exercise_name ilike '%<old name>%';-- legacy
-- Plus any JSONB columns: cast to text and ilike.
select count(*) from user_settings               where workout_plan::text ilike '%<old name>%';
select count(*) from fitness_plans               where targets::text ilike '%<old name>%';
```

All four counts should be 0 (or expected). If a row matches and the column is intentionally denormalized snapshot data (e.g. `activity_tags.tag_label`, deliberately frozen at write time), leave it alone and note that in the migration comment.

## In a migration

Put steps 1 and 2 in one migration (see `supabase/migrations/README.md`). Written as above, it is idempotent: re-running it is a no-op because `aliases` dedupes.

## Things that don't need a rename plan

Some columns intentionally freeze the display string at write time so historical records stay readable even as the library evolves:

- `activity_tags.tag_label` / `activity_tags.tag_category` — snapshot of pill state when the workout was tagged. Renaming the pill in `activity_tag_definitions` does not (and should not) rewrite history.
- `workout_sets.notes` — free-text per-set notes. Not a denormalization of an exercise name.

When in doubt, ask: *does a future analytics query expect this column to reflect the live library, or the value at write time?* If the answer is "live", join through the slug and don't denormalize at all. If it's "at write time", freeze and leave alone.

## Why step 2 matters

A rename that skips the aliases fixes the rows that exist today, but free text typed or stored elsewhere under the old name then resolves nowhere. `supabase/migrations/README.md` has the same rule for any mapping a migration makes.
