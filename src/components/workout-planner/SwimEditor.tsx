import { useState } from 'react'
import type { WorkoutDay, WorkoutExercise } from '../../lib/workoutPlan'
import { TEAL, RED, DIM, LABEL } from '../../theme'
import { SmallInput } from './SmallInput'
import { MoveButtons } from './MoveButtons'
import { TagCatalogEditor } from './TagCatalogEditor'

export function SwimEditor({ planDay, dayName, updateDay, addSet, updateSet, removeSet, onReorder }: {
  planDay: WorkoutDay
  dayName: string
  updateDay: (day: string, u: Partial<WorkoutDay>) => void
  addSet: () => void
  updateSet: (i: number, u: Partial<WorkoutExercise>) => void
  removeSet: (i: number) => void
  onReorder: (from: number, to: number) => void
}) {
  const [reordering, setReordering] = useState(false)

  return (
    <>
      <input
        placeholder="Summary (e.g. Endurance swim)"
        value={planDay.summary}
        onChange={e => updateDay(dayName, { summary: e.target.value })}
        style={{
          width: '100%', padding: '8px 0', background: 'transparent', border: 'none',
          borderBottom: '0.5px solid rgba(255,255,255,0.06)', outline: 'none',
          color: '#fff', fontSize: 13, fontFamily: 'inherit',
        }}
      />
      {planDay.exercises.map((set, i) => (
        <div key={i} style={{ padding: '10px 0', borderBottom: '0.5px solid rgba(255,255,255,0.06)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, marginBottom: 6 }}>
            {reordering && (
              <MoveButtons index={i} count={planDay.exercises.length} onMove={onReorder} />
            )}
            <div style={{ flex: 1 }} />
            <span
              onClick={() => removeSet(i)}
              style={{ fontSize: 18, color: RED, cursor: 'pointer', padding: '0 4px', lineHeight: 1 }}
            >&#215;</span>
          </div>
          {!reordering && (
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <span style={{ fontSize: 10, color: LABEL, textTransform: 'uppercase' }}>Reps</span>
                <SmallInput value={set.sets} width={32} onChange={e => updateSet(i, { sets: parseInt(e.target.value) || 1 })} />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <span style={{ fontSize: 10, color: LABEL, textTransform: 'uppercase' }}>Distance</span>
                <SmallInput value={set.reps} width={50} onChange={e => updateSet(i, { reps: e.target.value })} />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <span style={{ fontSize: 10, color: LABEL, textTransform: 'uppercase' }}>Stroke</span>
                <SmallInput value={set.name} width={56} onChange={e => updateSet(i, { name: e.target.value })} />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <span style={{ fontSize: 10, color: LABEL, textTransform: 'uppercase' }}>Interval</span>
                <SmallInput value={set.rest} width={44} onChange={e => updateSet(i, { rest: e.target.value })} />
              </div>
            </div>
          )}
        </div>
      ))}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 16, padding: '10px 0' }}>
        <span onClick={addSet} style={{ fontSize: 13, color: TEAL, cursor: 'pointer', fontWeight: 500 }}>
          + Add Swim Set
        </span>
        {planDay.exercises.length >= 2 && (
          <span
            onClick={() => setReordering(r => !r)}
            style={{ cursor: 'pointer', color: reordering ? TEAL : DIM, fontSize: 12, fontWeight: 600 }}
          >
            {reordering ? 'Done' : 'Reorder'}
          </span>
        )}
      </div>

      <TagCatalogEditor sport="Swimming" />
    </>
  )
}
