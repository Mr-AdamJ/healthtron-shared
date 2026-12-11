import { useEffect, useRef, useState } from 'react'
import { TEAL, MUTED, DIM, CARD_BORDER } from '../../theme'
import {
  loadExercises,
  searchExercises,
  createCustomExercise,
  type LibraryExercise,
} from '../../lib/exerciseLibrary'
import { equipmentLabel, muscleLabel } from '../../lib/muscles'

interface Props {
  onSelect: (selection: { name: string; exerciseId?: string }) => void
  onCancel?: () => void
}

export function ExercisePicker({ onSelect, onCancel }: Props) {
  const [query, setQuery] = useState('')
  const [library, setLibrary] = useState<LibraryExercise[]>([])
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let cancelled = false
    loadExercises()
      .then(list => { if (!cancelled) { setLibrary(list); setLoading(false) } })
      .catch(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [])

  useEffect(() => { inputRef.current?.focus() }, [])

  useEffect(() => {
    function onMouseDown(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        onCancel?.()
      }
    }
    document.addEventListener('mousedown', onMouseDown)
    return () => document.removeEventListener('mousedown', onMouseDown)
  }, [onCancel])

  const trimmed = query.trim()
  const matches = searchExercises(query, library)
  const exactMatch = library.find(ex => ex.name.toLowerCase() === trimmed.toLowerCase())
  const showCustomFooter = trimmed.length > 0 && !exactMatch

  function pickLibrary(ex: LibraryExercise) {
    onSelect({ name: ex.name, exerciseId: ex.id })
  }

  async function pickCustom() {
    const name = trimmed
    if (!name || creating) return
    setCreating(true)
    try {
      const ex = await createCustomExercise(name)
      onSelect({ name: ex.name, exerciseId: ex.id })
    } catch (err) {
      console.error('createCustomExercise failed:', err)
      onSelect({ name })
    } finally {
      setCreating(false)
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') {
      onCancel?.()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (matches.length > 0) {
        pickLibrary(matches[0])
      } else if (showCustomFooter) {
        void pickCustom()
      }
    }
  }

  // Inline (block-flow) dropdown — the parent card has height:auto, so it
  // grows to fit. No portal / fixed-positioning gymnastics needed.
  return (
    <div ref={wrapperRef} style={{ flex: 1 }}>
      <input
        ref={inputRef}
        type="text"
        placeholder="Type to search exercises…"
        value={query}
        onChange={e => setQuery(e.target.value)}
        onKeyDown={onKeyDown}
        style={{
          background: 'transparent',
          border: 'none',
          outline: 'none',
          color: '#fff',
          fontSize: 14,
          fontWeight: 500,
          fontFamily: 'inherit',
          width: '100%',
        }}
      />
      <div
        style={{
          marginTop: 8,
          background: '#1a1a1a',
          border: CARD_BORDER,
          borderRadius: 6,
          maxHeight: 320,
          overflowY: 'auto',
          boxShadow: '0 4px 12px rgba(0,0,0,0.4)',
        }}
      >
        {loading && (
          <div style={{ padding: '10px 12px', fontSize: 12, color: DIM }}>Loading…</div>
        )}
        {!loading && matches.length === 0 && !showCustomFooter && (
          <div style={{ padding: '10px 12px', fontSize: 12, color: DIM }}>
            {trimmed === '' ? 'Start typing to search…' : 'No matches'}
          </div>
        )}
        {!loading && matches.map((ex, i) => (
          <div
            key={ex.id}
            onClick={() => pickLibrary(ex)}
            style={{
              padding: '8px 12px',
              cursor: 'pointer',
              borderBottom: (i < matches.length - 1 || showCustomFooter)
                ? '0.5px solid rgba(255,255,255,0.06)'
                : 'none',
            }}
          >
            <div style={{ fontSize: 14, color: '#fff', fontWeight: 500 }}>{ex.name}</div>
            {ex.primaryMuscle ? (
              <div style={{ fontSize: 12, color: MUTED, marginTop: 2 }}>
                {[muscleLabel(ex.primaryMuscle), equipmentLabel(ex.equipment)].filter(Boolean).join(' · ')}
              </div>
            ) : ex.description && (
              <div style={{ fontSize: 12, color: MUTED, marginTop: 2, lineHeight: 1.4 }}>
                {ex.description}
              </div>
            )}
          </div>
        ))}
        {!loading && showCustomFooter && (
          <div
            onClick={() => void pickCustom()}
            style={{
              padding: '10px 12px',
              cursor: creating ? 'wait' : 'pointer',
              fontSize: 13,
              color: TEAL,
              fontWeight: 500,
            }}
          >
            {creating ? 'Adding…' : `+ Use "${trimmed}" as custom exercise`}
          </div>
        )}
      </div>
    </div>
  )
}
