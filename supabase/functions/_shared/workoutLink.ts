// Linking an incoming activity to the `workouts` table.
//
// Shared by every ingest. It encodes a rule that MUST behave identically no
// matter which door an activity arrives through — webhook, reconciler or
// backfill:
//
//   an activity either completes an existing planned workout for that day and
//   type, or creates its own completed `source='imported'` workout.
//
// Two copies of that rule is how you end up with a workout satisfied by one
// provider and duplicated by another.
//
// Takes the caller's `rest` function rather than building its own client, the
// same convention _shared/hrZones.getUserMaxHR uses.

export type RestFn = (
  path: string,
  method: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
) => Promise<{ status: number; data: unknown }>

/**
 * Find an unlinked planned workout for this date + type and mark it completed,
 * or create a new completed `imported` workout.
 *
 * Returns the workout id to link the activity to, or null if creation failed
 * (in which case the activity is still stored — it just isn't linked).
 */
export async function findOrCreateWorkout(
  rest: RestFn,
  userId: string,
  localDate: string,
  activityTypeId: string,
  startedAt: string,
  endedAt: string,
): Promise<string | null> {
  // 1. Candidate workouts for the same day + type. `created_at.asc` is only the
  //    tiebreaker — see the sort below.
  const candidates = await rest(
    `workouts?select=id,status,source,created_at,workout_sets(count)&user_id=eq.${userId}` +
    `&local_date=eq.${localDate}&planned_type=eq.${encodeURIComponent(activityTypeId)}` +
    `&deleted_at=is.null&order=created_at.asc`,
    'GET',
  )

  if (Array.isArray(candidates.data)) {
    type Cand = {
      id: string
      status: string
      source: string | null
      created_at: string
      workout_sets?: Array<{ count: number }>
    }
    const rows = candidates.data as Cand[]
    const setCount = (c: Cand) => c.workout_sets?.[0]?.count ?? 0

    // Preference order, NOT created_at. Linking an activity to the wrong same-day
    // workout orphans the other one — and if the orphaned one holds logged sets,
    // those sets silently stop showing against any activity. That can happen on a
    // re-import, when an empty auto-imported duplicate sorts ahead of the planned
    // workout that holds the user's sets. So: a workout with sets wins over one without,
    // a `planned` workout wins over an auto-created `imported`/`strava_only`
    // duplicate, and created_at is only the final tiebreaker.
    const ranked = [...rows].sort((a, b) => {
      const aHasSets = setCount(a) > 0 ? 1 : 0
      const bHasSets = setCount(b) > 0 ? 1 : 0
      if (aHasSets !== bHasSets) return bHasSets - aHasSets
      const aPlanned = a.source === 'planned' ? 1 : 0
      const bPlanned = b.source === 'planned' ? 1 : 0
      if (aPlanned !== bPlanned) return bPlanned - aPlanned
      return a.created_at.localeCompare(b.created_at)
    })

    for (const cand of ranked) {
      // Skip any workout that already has an activity attached — two workouts
      // on the same day of the same type are legitimate (e.g. a double run day)
      // and the second activity must claim the second workout, not overwrite
      // the first.
      const linked = await rest(
        `activities?select=id&workout_id=eq.${cand.id}&deleted_at=is.null&limit=1`,
        'GET',
      )
      const isLinked = Array.isArray(linked.data) && (linked.data as unknown[]).length > 0
      if (!isLinked) {
        await rest(
          `workouts?id=eq.${cand.id}`,
          'PATCH',
          {
            status: 'completed',
            started_at: startedAt,
            ended_at: endedAt,
            updated_at: new Date().toISOString(),
          },
          { Prefer: 'return=minimal' },
        )
        return cand.id
      }
    }
  }

  // 2. Nothing planned matched — record it as its own imported workout.
  //    NOTE `source` is 'imported', not the provider name: the workouts.source
  //    CHECK does not allow provider values.
  const created = await rest(
    'workouts',
    'POST',
    {
      user_id: userId,
      local_date: localDate,
      started_at: startedAt,
      ended_at: endedAt,
      planned_type: activityTypeId,
      status: 'completed',
      source: 'imported',
    },
    { Prefer: 'return=representation' },
  )

  if (created.status >= 200 && created.status < 300 && Array.isArray(created.data)) {
    const row = (created.data as Array<{ id: string }>)[0]
    return row?.id ?? null
  }
  return null
}
