import { useEffect, useState } from 'react'
import { getWorkoutSets, formatSet, type WorkoutSets } from '../lib/hevy'
import { CARD_BG, CARD_BORDER, DIM, LABEL, MUTED, AMBER } from '../theme'

// The exercises and sets behind an activity: Hevy imports and sets logged in
// the app alike (both live in workout_sets). Renders nothing when the
// activity's workout has no sets, so cardio activities look as before.

const seen = new Map<string, WorkoutSets>()

const TYPE_TAG: Record<string, { label: string; color: string }> = {
  warmup: { label: 'W', color: AMBER },
  failure: { label: 'F', color: '#E24B4A' },
  dropset: { label: 'D', color: '#85B7EB' },
}

export function ExerciseSetsCard({ workoutId }: { workoutId: string }) {
  const [data, setData] = useState<WorkoutSets | null>(() => seen.get(workoutId) ?? null)

  useEffect(() => {
    let cancelled = false
    getWorkoutSets(workoutId)
      .then(d => {
        seen.set(workoutId, d)
        if (!cancelled) setData(d)
      })
      .catch(err => console.error(err))
    return () => { cancelled = true }
  }, [workoutId])

  if (!data || data.blocks.length === 0) return null

  const workingSets = data.blocks.reduce((n, b) => n + b.sets.filter(s => s.type !== 'warmup').length, 0)

  return (
    <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 16, marginTop: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 12 }}>
        <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.5px', color: LABEL }}>
          EXERCISES{data.hevyTitle != null ? ' · HEVY' : ''}
        </div>
        <div style={{ fontSize: 11, color: DIM }}>
          {data.blocks.length} exercise{data.blocks.length === 1 ? '' : 's'} · {workingSets} working set{workingSets === 1 ? '' : 's'}
        </div>
      </div>
      {data.blocks.map((b, bi) => {
        let working = 0
        return (
          <div key={b.key} style={{ paddingTop: bi === 0 ? 0 : 12, marginTop: bi === 0 ? 0 : 12, borderTop: bi === 0 ? 'none' : '0.5px solid rgba(255,255,255,0.06)' }}>
            <div style={{ fontSize: 14, fontWeight: 600, color: '#fff', marginBottom: b.notes ? 2 : 6 }}>
              {b.name}
              {b.supersetId != null && <span style={{ fontSize: 10, color: DIM, fontWeight: 500, marginLeft: 6 }}>SUPERSET</span>}
            </div>
            {b.notes && <div style={{ fontSize: 12, color: MUTED, marginBottom: 6 }}>{b.notes}</div>}
            {b.sets.map((s, si) => {
              const tag = TYPE_TAG[s.type]
              if (s.type !== 'warmup') working++
              return (
                <div key={si} style={{ display: 'flex', alignItems: 'baseline', gap: 10, padding: '3px 0' }}>
                  <div style={{ width: 18, fontSize: 12, fontWeight: 600, color: tag?.color ?? DIM, textAlign: 'center' }}>
                    {tag?.label ?? working}
                  </div>
                  <div style={{ fontSize: 13, color: s.type === 'warmup' ? MUTED : '#fff', fontVariantNumeric: 'tabular-nums' }}>
                    {formatSet(s)}
                  </div>
                </div>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}
