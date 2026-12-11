import { describe, it, expect } from 'vitest'
import {
  SOURCE_DELETED_KEY,
  deletedAtSource,
  planSourceDelete,
  type DeleteContext,
} from '../../supabase/functions/_shared/sourceDelete.ts'

// A Whoop-only swim: its row carries Whoop's numbers under metadata.whoop,
// and the import made a workout just for it.
const whoopSwim = (over: Partial<DeleteContext> = {}): DeleteContext => ({
  activity: { external_ids: { whoop: 'w1' }, metadata: { whoop: { strain: 8.1 } } },
  activityTags: 0,
  activityNotes: 0,
  workout: {
    source: 'imported', rpe: null, notes: null, metadata: {},
    fitness_plan_id: null, program_id: null, parent_workout_id: null,
  },
  workoutSets: 0,
  workoutTags: 0,
  workoutNotes: 0,
  otherActivities: 0,
  ...over,
})

describe('planSourceDelete for a Whoop delete', () => {
  it("deletes a plain Whoop session and its workout: metadata.whoop is Whoop's own", () => {
    expect(planSourceDelete('whoop', whoopSwim())).toEqual({ action: 'delete', deleteWorkout: true })
  })

  it('keeps a session the user tagged, noted or planned (the Strava rule)', () => {
    expect(planSourceDelete('whoop', whoopSwim({ activityTags: 1 }))).toEqual({ action: 'keep', reasons: ['activity_tags'] })
    expect(planSourceDelete('whoop', whoopSwim({ activityNotes: 1 }))).toEqual({ action: 'keep', reasons: ['activity_notes'] })
    expect(planSourceDelete('whoop', whoopSwim({ workout: { ...whoopSwim().workout!, source: 'planned' } })))
      .toEqual({ action: 'keep', reasons: ['planned_workout'] })
    expect(planSourceDelete('whoop', whoopSwim({ workoutSets: 1 }))).toEqual({ action: 'keep', reasons: ['logged_sets'] })
  })

  it("keeps a row that holds another provider's data", () => {
    expect(planSourceDelete('whoop', whoopSwim({ activity: { external_ids: { whoop: 'w', strava: '1' }, metadata: { whoop: {} } } })))
      .toEqual({ action: 'keep', reasons: ['other_source:strava'] })
    expect(planSourceDelete('whoop', whoopSwim({ activity: { external_ids: { whoop: 'w' }, metadata: { whoop: {}, oura: {} } } })))
      .toEqual({ action: 'keep', reasons: ['activity_metadata'] })
  })

  it('leaves the workout when another live activity backs it', () => {
    expect(planSourceDelete('whoop', whoopSwim({ otherActivities: 1 }))).toEqual({ action: 'delete', deleteWorkout: false })
  })

  it("reads Whoop's metadata as another source's for a Strava delete", () => {
    expect(planSourceDelete('strava', { ...whoopSwim(), activity: { external_ids: { strava: '1' }, metadata: { whoop: {} } } }))
      .toEqual({ action: 'keep', reasons: ['activity_metadata'] })
  })
})

describe('deletedAtSource', () => {
  it('is a row soft-deleted with the source marker', () => {
    expect(deletedAtSource({ deleted_at: '2026-12-03T18:00:00Z', metadata: { [SOURCE_DELETED_KEY]: 'strava' } })).toBe(true)
    expect(deletedAtSource({ deleted_at: '2026-12-03T18:00:00Z', metadata: { whoop: {}, source_deleted: 'whoop' } })).toBe(true)
  })

  it('is not a row the user deleted in HealthTRON, nor a live one', () => {
    expect(deletedAtSource({ deleted_at: '2026-12-03T18:00:00Z', metadata: {} })).toBe(false)
    expect(deletedAtSource({ deleted_at: '2026-12-03T18:00:00Z', metadata: null })).toBe(false)
    expect(deletedAtSource({ deleted_at: '2026-12-03T18:00:00Z' })).toBe(false)
    expect(deletedAtSource({ deleted_at: null, metadata: { source_deleted: 'strava' } })).toBe(false)
  })
})
