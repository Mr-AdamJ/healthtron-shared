// Self-healer for `user_settings.workout_plan` items that were saved before
// the exercise picker existed. Each plan-day exercise carries an optional
// `exerciseId`; items without one rely on name-string matching at every
// downstream join (last-session lookup, write-time resolution), which
// silently breaks the day a library name shifts. This module looks up
// missing ids via the shared name-or-alias RPC on app load and persists the
// result back so the next session needs zero lookups.
//
// **Contract — what this DOES and DOES NOT do:**
//   - DOES: backfill the `exerciseId` field on items that match exactly one
//     library row by name OR alias (case-insensitive via the RPC).
//   - DOES NOT: rewrite the `name` field. A plan item displayed as "Pushups"
//     keeps its display string even after we identify it as the `push-up`
//     library row. Users who renamed entries intentionally don't get
//     overwritten. The Workout Planner's picker is where users normalize
//     display names, not this background heal.
//   - DOES NOT: guess when ambiguous. Multiple matches → warn + skip.
//
// Idempotent: items that already have a good `exerciseId` are skipped
// without a DB round trip.
//
// Persistence: persistUserSettings('workout_plan') (updates that column only)
// so a concurrent change to personal_info/macro_targets/fitness_profile
// can't be clobbered by a stale localStorage value.

import { PLAN_KEY, loadWorkoutPlan, type WorkoutExercise } from './workoutPlan'
import { findExercisesByNamesOrAliases } from './exerciseLookup'
import { persistUserSettings } from '../store/macroStore'

export async function normalizePlanIds(): Promise<void> {
  // Race protection: snapshot the raw plan before the RPC await so a plan
  // save in the Workout Planner during that window isn't clobbered by our
  // writeback of the pre-save copy. Same snapshot-compare shape as
  // settingsStore.sync / syncUserSettings (see writeCache in workoutStore).
  const beforeRaw = localStorage.getItem(PLAN_KEY)

  const plan = loadWorkoutPlan()
  if (!plan) return

  const itemsNeedingId: WorkoutExercise[] = []
  for (const day of plan.days ?? []) {
    for (const ex of day.exercises ?? []) {
      if (!ex.exerciseId && ex.name && ex.name.trim()) {
        itemsNeedingId.push(ex)
      }
    }
  }
  if (itemsNeedingId.length === 0) return

  const targetNames = Array.from(new Set(itemsNeedingId.map(ex => ex.name)))

  // Single RPC call resolves all names against name + aliases case-insensitively.
  // Returns one row per (query → match) pair; multiple rows for the same
  // query_name means the input is ambiguous (e.g., a custom exercise shares
  // a name with a library row).
  const rows = await findExercisesByNamesOrAliases(targetNames)

  const hitsPerQuery = new Map<string, string[]>()
  for (const row of rows) {
    const arr = hitsPerQuery.get(row.query_name) ?? []
    arr.push(row.id)
    hitsPerQuery.set(row.query_name, arr)
  }

  const resolved = new Map<string, string>()
  for (const targetName of targetNames) {
    const hits = hitsPerQuery.get(targetName) ?? []
    if (hits.length === 1) {
      resolved.set(targetName, hits[0])
    } else if (hits.length > 1) {
      console.warn(
        `[lookup-miss/normalize] "${targetName}" matches ${hits.length} exercises — leaving exerciseId unset to avoid a wrong guess:`,
        hits,
      )
    } else {
      console.warn(`[lookup-miss/normalize] "${targetName}" matches no exercises.name or exercises.aliases — leaving exerciseId unset`)
    }
  }

  let changed = false
  for (const ex of itemsNeedingId) {
    const id = resolved.get(ex.name)
    if (id) {
      ex.exerciseId = id
      changed = true
    }
  }
  if (!changed) return

  // Abort if the plan was saved during the RPC await — the user's save is
  // canonical; the next app load re-runs this heal against the fresh plan.
  if (localStorage.getItem(PLAN_KEY) !== beforeRaw) return

  localStorage.setItem(PLAN_KEY, JSON.stringify(plan))
  await persistUserSettings('workout_plan')
  console.info(`[lookup-miss/normalize] backfilled exerciseId for ${resolved.size} of ${targetNames.length} plan item name(s)`)
}
