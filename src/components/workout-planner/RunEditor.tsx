import type { WorkoutDay } from '../../lib/workoutPlan'
import { TagCatalogEditor } from './TagCatalogEditor'

/** Run-day editor: a freeform label for the day (used by CollapsedHint when
 *  the row is collapsed) plus the user's catalog of "Notes" pills (e.g.
 *  "Felt strong", "Hot weather"). Selected pills appear on the OnDeck card
 *  after the run and on the Activity Detail screen. */
export function RunEditor({ planDay, dayName, updateDay }: {
  planDay: WorkoutDay
  dayName: string
  updateDay: (day: string, u: Partial<WorkoutDay>) => void
}) {
  return (
    <div style={{ padding: '8px 0' }}>
      <input
        type="text"
        placeholder="e.g. Easy, Tempo, Long Run…"
        value={planDay.summary ?? ''}
        onChange={e => updateDay(dayName, { summary: e.target.value })}
        style={{
          width: '100%', padding: '6px 0', background: 'transparent', border: 'none',
          outline: 'none', color: '#fff', fontSize: 13, fontFamily: 'inherit',
          marginBottom: 12,
        }}
      />
      <TagCatalogEditor sport="Run" />
    </div>
  )
}
