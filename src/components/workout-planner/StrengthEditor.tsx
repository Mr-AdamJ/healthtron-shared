import { useEffect, useState } from 'react'
import type { WorkoutDay, WorkoutExercise } from '../../lib/workoutPlan'
import { TEAL, RED, DIM, MUTED } from '../../theme'
import { MoveButtons } from './MoveButtons'
import { ExercisePicker } from './ExercisePicker'
import { TagCatalogEditor } from './TagCatalogEditor'
import { loadExercises, type LibraryExercise } from '../../lib/exerciseLibrary'

export function StrengthEditor({ planDay, dayName, updateDay, addExercise, updateExercise, removeExercise, onReorder }: {
  planDay: WorkoutDay
  dayName: string
  updateDay: (day: string, u: Partial<WorkoutDay>) => void
  addExercise: () => void
  updateExercise: (i: number, u: Partial<WorkoutExercise>) => void
  removeExercise: (i: number) => void
  onReorder: (from: number, to: number) => void
}) {
  const [reordering, setReordering] = useState(false)
  const [pickerForIndex, setPickerForIndex] = useState<number | null>(null)
  const [library, setLibrary] = useState<LibraryExercise[]>([])

  useEffect(() => {
    loadExercises().then(setLibrary).catch(() => { /* picker degrades gracefully */ })
  }, [])

  function toggleReordering() {
    setReordering(r => {
      // Row layout changes during reorder; the picker can't share that space.
      if (!r) setPickerForIndex(null)
      return !r
    })
  }

  function handleAddExercise() {
    if (reordering) return
    const newIndex = planDay.exercises.length
    addExercise()
    setPickerForIndex(newIndex)
  }

  function handlePickerSelect(idx: number, sel: { name: string; exerciseId?: string }) {
    updateExercise(idx, { name: sel.name, exerciseId: sel.exerciseId })
    setPickerForIndex(null)
  }

  function handlePickerCancel(idx: number) {
    // Empty row left behind by an aborted pick — clean it up.
    if (!planDay.exercises[idx]?.name) {
      removeExercise(idx)
    }
    setPickerForIndex(null)
  }

  function descriptionFor(id?: string): string {
    if (!id) return ''
    return library.find(e => e.id === id)?.description ?? ''
  }

  return (
    <>
      <input
        placeholder="Summary (e.g. Upper body push)"
        value={planDay.summary}
        onChange={e => updateDay(dayName, { summary: e.target.value })}
        style={{
          width: '100%', padding: '8px 0', background: 'transparent', border: 'none',
          borderBottom: '0.5px solid rgba(255,255,255,0.06)', outline: 'none',
          color: '#fff', fontSize: 13, fontFamily: 'inherit',
        }}
      />
      {planDay.exercises.map((ex, i) => {
        const inPicker = pickerForIndex === i && !reordering
        const description = descriptionFor(ex.exerciseId)
        return (
          <div
            key={i}
            style={{
              paddingTop: 12,
              paddingBottom: 12,
              borderBottom: i < planDay.exercises.length - 1 ? "0.5px solid rgba(255,255,255,0.06)" : "none"
            }}
          >
            {/* Exercise name + delete */}
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
              {reordering && (
                <MoveButtons index={i} count={planDay.exercises.length} onMove={onReorder} />
              )}
              {inPicker ? (
                <ExercisePicker
                  onSelect={sel => handlePickerSelect(i, sel)}
                  onCancel={() => handlePickerCancel(i)}
                />
              ) : (
                <input
                  type="text"
                  value={ex.name}
                  placeholder="Exercise name"
                  onChange={e => updateExercise(i, { name: e.target.value })}
                  style={{
                    background: "transparent",
                    border: "none",
                    outline: "none",
                    color: "#fff",
                    fontSize: 14,
                    fontWeight: 500,
                    fontFamily: "inherit",
                    flex: 1
                  }}
                />
              )}
              {!inPicker && (
                <span
                  onClick={() => removeExercise(i)}
                  style={{
                    fontSize: 14,
                    color: RED,
                    cursor: "pointer",
                    padding: "0 4px",
                    flexShrink: 0
                  }}
                >
                  &#215;
                </span>
              )}
            </div>

            {/* Description (read-only reference) shown when the row is linked to a library exercise */}
            {!reordering && !inPicker && description && (
              <div style={{
                fontSize: 12,
                color: MUTED,
                lineHeight: 1.4,
                marginTop: 2,
                marginBottom: 6,
              }}>
                {description}
              </div>
            )}

            {/* Notes (sets/reps/rest are now logged per-session on the On Deck card) */}
            {!reordering && !inPicker && (
              <input
                type="text"
                value={ex.notes}
                placeholder="Notes (optional)"
                onChange={e => updateExercise(i, { notes: e.target.value })}
                style={{
                  background: "transparent",
                  border: "none",
                  outline: "none",
                  color: MUTED,
                  fontSize: 12,
                  fontFamily: "inherit",
                  width: "100%"
                }}
              />
            )}
          </div>
        )
      })}

      {/* Add exercise + reorder */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 16, paddingTop: 12 }}>
        <span
          onClick={handleAddExercise}
          style={{ fontSize: 13, color: TEAL, cursor: "pointer", fontWeight: 500 }}
        >
          + Add exercise
        </span>
        {planDay.exercises.length >= 2 && (
          <span
            onClick={toggleReordering}
            style={{ cursor: 'pointer', color: reordering ? TEAL : DIM, fontSize: 12, fontWeight: 600 }}
          >
            {reordering ? 'Done' : 'Reorder'}
          </span>
        )}
      </div>

      <TagCatalogEditor sport="Strength Training" />
    </>
  )
}
