import { useEffect, useMemo, useState } from 'react'
import { workFromActivities, type ActivityForMuscles } from '../lib/activityMuscles'
import { loadExercises, type LibraryExercise } from '../lib/exerciseLibrary'
import { fetchActivityLog, fetchSetLog } from '../lib/exerciseStats'
import { workFromSets, type ExerciseMuscles, type MuscleSet, type MuscleWork } from '../lib/muscles'

/** Every logged set, recent activities and the exercise library — for the
 *  muscle charts and the library screens. `work` (lifting sets + activities
 *  as muscle work) is null while loading. An activity read failure only
 *  drops the activities; the lifting charts still show. */
export function useTrainingData() {
  const [data, setData] = useState<{ sets: MuscleSet[]; library: LibraryExercise[]; activities: ActivityForMuscles[] | null } | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    Promise.all([
      fetchSetLog(),
      loadExercises(),
      fetchActivityLog().catch(err => { console.error(err); return null }),
    ])
      .then(([sets, library, activities]) => { if (!cancelled) setData({ sets, library, activities }) })
      .catch(err => {
        console.error(err)
        if (!cancelled) setError(err instanceof Error ? err.message : String(err))
      })
    return () => { cancelled = true }
  }, [])

  const muscles = useMemo(
    () => new Map<string, ExerciseMuscles>((data?.library ?? []).map(e => [e.id, { primary: e.primaryMuscle, secondary: e.secondaryMuscles }])),
    [data],
  )
  const work = useMemo<MuscleWork[] | null>(
    () => (data ? [...workFromSets(data.sets, muscles), ...workFromActivities(data.activities ?? [])] : null),
    [data, muscles],
  )
  return {
    sets: data?.sets ?? null,
    library: data?.library ?? null,
    activities: data?.activities ?? null,
    activitiesFailed: !!data && data.activities === null,
    work,
    error,
  }
}
