import type { WorkoutDay } from '../../lib/workoutPlan'
import { TagCatalogEditor } from './TagCatalogEditor'

export function FreeTextEditor({ planDay, dayName, activity, updateDay }: {
  planDay: WorkoutDay
  dayName: string
  activity: string
  updateDay: (day: string, u: Partial<WorkoutDay>) => void
}) {
  return (
    <>
      <textarea
        placeholder="Describe your workout..."
        value={planDay.summary}
        onChange={e => updateDay(dayName, { summary: e.target.value })}
        rows={3}
        style={{
          width: '100%', padding: '8px 0', background: 'transparent', border: 'none',
          outline: 'none', color: '#fff', fontSize: 13, fontFamily: 'inherit',
          resize: 'vertical', lineHeight: 1.5,
        }}
      />
      <TagCatalogEditor sport={activity} />
    </>
  )
}
