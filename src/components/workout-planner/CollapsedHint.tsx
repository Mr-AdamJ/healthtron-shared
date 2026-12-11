import type { WorkoutDay } from '../../lib/workoutPlan'

export function CollapsedHint({ activity, planDay, isOpen }: { activity: string; planDay?: WorkoutDay; isOpen: boolean }) {
  if (isOpen) return null

  if (activity === 'Rest') return <>Rest day</>

  if (activity === 'Strength Training') {
    if (planDay && planDay.exercises.length > 0) {
      return <>{planDay.exercises.length} exercise{planDay.exercises.length !== 1 ? 's' : ''}{planDay.summary ? ` \u2014 ${planDay.summary}` : ''}</>
    }
    return <span style={{ fontStyle: 'italic' }}>Tap to add exercises</span>
  }

  if (activity === 'Run') {
    if (planDay?.summary) return <>{planDay.summary}</>
    return <span style={{ fontStyle: 'italic' }}>Tap to set tempo</span>
  }

  if (activity === 'Swimming') {
    if (planDay && planDay.exercises.length > 0) {
      return <>{planDay.exercises.length} set{planDay.exercises.length !== 1 ? 's' : ''}{planDay.summary ? ` \u2014 ${planDay.summary}` : ''}</>
    }
    return <span style={{ fontStyle: 'italic' }}>Tap to add swim sets</span>
  }

  // Free text types
  if (planDay?.summary) return <>{planDay.summary}</>
  return <span style={{ fontStyle: 'italic' }}>Tap to add details</span>
}
