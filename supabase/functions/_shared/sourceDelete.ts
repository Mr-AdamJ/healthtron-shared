// What a delete in a source app (Strava, Whoop) may remove from HealthTRON.
// Deno-free on purpose (no Deno.env, no fetch) so Vitest runs it directly —
// the same split as strava.ts / stravaIngest.ts. stravaIngest.ts reads the
// context and writes the deletes; this file only decides.

/** Everything that can hang off a stored activity, read when its source app
 *  says it was deleted. Counts only need to tell zero from not. */
export interface DeleteContext {
  activity: {
    external_ids: Record<string, unknown> | null
    metadata: Record<string, unknown> | null
  }
  activityTags: number
  activityNotes: number
  /** The live workout the activity is linked to; null when it has none. */
  workout: {
    source: string | null
    rpe: number | null
    notes: string | null
    metadata: Record<string, unknown> | null
    fitness_plan_id: string | null
    program_id: string | null
    parent_workout_id: string | null
  } | null
  workoutSets: number
  workoutTags: number
  workoutNotes: number
  /** Other live activities linked to the same workout. */
  otherActivities: number
}

export type DeletePlan =
  | { action: 'delete'; deleteWorkout: boolean }
  | { action: 'keep'; reasons: string[] }

/** The apps whose deletes HealthTRON follows. Each is also the activity's
 *  external_ids key and, for Whoop, its metadata key. */
export type DeleteSource = 'strava' | 'whoop'

/**
 * activities.metadata key on a row soft-deleted because its source app
 * deleted it (value: the source). A row the user deleted in HealthTRON never
 * carries it. See deletedAtSource.
 */
export const SOURCE_DELETED_KEY = 'source_deleted'

/**
 * Deleted in the app that recorded it, not by the user in HealthTRON.
 *
 * The two mean different things when another device recorded the same
 * session. A delete in HealthTRON is about the session: a later recording
 * joins the deleted row and stays hidden. A delete in Strava or Whoop is
 * about that app's recording only — the Hevy rule (strava.ts
 * pickAdoptCandidate) — so the other device's copy neither joins the row nor
 * is hidden by it. That makes the outcome the same whichever copy arrived
 * first: when Whoop's arrived first, Strava adopted its row and a Strava-side
 * delete keeps the row (other_source:whoop); when Strava's arrived first and
 * was deleted, Whoop's now gets its own row instead of joining the deleted one.
 */
export function deletedAtSource(row: { deleted_at?: string | null; metadata?: Record<string, unknown> | null }): boolean {
  return !!row.deleted_at && typeof row.metadata?.[SOURCE_DELETED_KEY] === 'string'
}

const hasKeys = (o: Record<string, unknown> | null | undefined, except: string) =>
  !!o && Object.keys(o).some(k => k !== except && k !== SOURCE_DELETED_KEY)

/**
 * What a delete in `source` may remove. Ignoring deletes would leave an
 * accidental recording in the app as a completed workout; following them
 * unchecked could take the user's own notes and sets with it.
 *
 * A delete in the source app says "this recording wasn't real" — but only
 * about what that app gave us. So it is followed only when nothing else
 * hangs off the activity: no other provider's data on the row (an adopted
 * Hevy, Whoop, Strava or Apple Health session), nothing the user added
 * (tags, notes, RPE, logged sets) and no tie to the user's plan (a planned
 * workout the activity completed). Anything like that keeps BOTH rows and
 * reports why.
 *
 * When it is followed, the activity is soft-deleted (marked — see
 * deletedAtSource), and so is its workout when that workout is `imported` —
 * created only for this activity — and no other live activity is linked to
 * it. Soft deletes, so either is recoverable.
 */
export function planSourceDelete(source: DeleteSource, c: DeleteContext): DeletePlan {
  const reasons: string[] = []
  const otherSources = Object.keys(c.activity.external_ids ?? {}).filter(k => k !== source).sort()
  if (otherSources.length) reasons.push(`other_source:${otherSources.join('+')}`)
  // The source's own numbers live under its key (metadata.whoop; Strava
  // writes none). Anything else there came from elsewhere.
  if (hasKeys(c.activity.metadata, source)) reasons.push('activity_metadata')
  if (c.activityTags > 0) reasons.push('activity_tags')
  if (c.activityNotes > 0) reasons.push('activity_notes')
  const w = c.workout
  if (w) {
    if (w.source !== 'imported') reasons.push('planned_workout')
    if (c.workoutSets > 0) reasons.push('logged_sets')
    if (w.rpe != null) reasons.push('workout_rpe')
    if ((w.notes ?? '').trim() || c.workoutNotes > 0) reasons.push('workout_notes')
    if (c.workoutTags > 0) reasons.push('workout_tags')
    if (hasKeys(w.metadata, '')) reasons.push('workout_metadata')
    if (w.fitness_plan_id || w.program_id || w.parent_workout_id) reasons.push('plan_link')
  }
  if (reasons.length) return { action: 'keep', reasons }
  return { action: 'delete', deleteWorkout: !!w && c.otherActivities === 0 }
}
