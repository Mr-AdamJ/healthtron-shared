// Exercise Library (Insights → Exercise Library): every exercise — Hevy's
// catalog plus the app's own and your custom ones — searchable and filtered
// by muscle and equipment. Yours (anything you've logged) come first.

import { useMemo, useState, type CSSProperties } from 'react'
import { PageHeader } from '../components/PageHeader'
import { searchExercises, type LibraryExercise } from '../lib/exerciseLibrary'
import { usageByExercise } from '../lib/exerciseStats'
import { EQUIPMENT_LABELS, FILTER_MUSCLES, equipmentLabel, muscleLabel, type MuscleSet } from '../lib/muscles'
import { CARD_BG, CARD_BORDER, DIM, LABEL, MUTED } from '../theme'

interface Props {
  library: LibraryExercise[] | null
  sets: MuscleSet[] | null
  initialMuscle?: string | null
  onBack: () => void
  onExercise: (id: string) => void
}

const ALL_LIMIT = 80

export function ExerciseLibraryScreen({ library, sets, initialMuscle = null, onBack, onExercise }: Props) {
  const [query, setQuery] = useState('')
  const [muscle, setMuscle] = useState<string>(initialMuscle ?? '')
  const [equipment, setEquipment] = useState<string>('')
  const [showAll, setShowAll] = useState(false)

  const usage = useMemo(() => usageByExercise(sets ?? []), [sets])

  const filtered = useMemo(() => {
    const list = searchExercises(query, library ?? [])
    return list.filter(e =>
      (!muscle || e.primaryMuscle === muscle || (muscle !== 'full_body' && e.secondaryMuscles.includes(muscle)))
      && (!equipment || e.equipment === equipment))
  }, [library, query, muscle, equipment])

  const filtering = !!(query.trim() || muscle || equipment)
  const yours = useMemo(() => filtered
    .filter(e => usage.has(e.id))
    .sort((a, b) => (usage.get(b.id)!.last).localeCompare(usage.get(a.id)!.last)), [filtered, usage])
  // With a muscle filter, exercises whose MAIN muscle it is come first.
  const rest = useMemo(() => {
    const others = filtered.filter(e => !usage.has(e.id))
    if (!muscle) return others
    return [...others.filter(e => e.primaryMuscle === muscle), ...others.filter(e => e.primaryMuscle !== muscle)]
  }, [filtered, usage, muscle])
  const restShown = showAll || filtering ? rest : rest.slice(0, ALL_LIMIT)

  return (
    <div className="screen active" id="screen-exercise-library">
      <PageHeader title="Exercise Library" onBack={onBack} />
      <div style={{ padding: '12px 16px 20px' }}>
        <input
          type="search"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Search exercises"
          aria-label="Search exercises"
          style={{
            width: '100%', boxSizing: 'border-box', padding: '10px 12px', borderRadius: 10,
            background: 'rgba(255,255,255,0.08)', border: CARD_BORDER, color: '#fff', font: 'inherit', fontSize: 15, outline: 'none',
          }}
        />
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <select aria-label="Muscle" value={muscle} onChange={e => setMuscle(e.target.value)} style={selectStyle(!!muscle)}>
            <option value="">Any muscle</option>
            {FILTER_MUSCLES.map(m => <option key={m} value={m}>{muscleLabel(m)}</option>)}
          </select>
          <select aria-label="Equipment" value={equipment} onChange={e => setEquipment(e.target.value)} style={selectStyle(!!equipment)}>
            <option value="">Any equipment</option>
            {Object.entries(EQUIPMENT_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </div>

        {!library && <div style={{ fontSize: 13, color: MUTED, padding: '16px 4px' }}>Loading…</div>}

        {library && (
          <>
            <div style={{ fontSize: 11, color: DIM, margin: '12px 4px 0' }}>
              {filtered.length} {filtered.length === 1 ? 'exercise' : 'exercises'}
            </div>
            {yours.length > 0 && (
              <>
                <div style={sectionLabel}>YOURS</div>
                <div style={listCard}>{yours.map((e, i) => <Row key={e.id} e={e} last={i === yours.length - 1} usage={usage} onExercise={onExercise} />)}</div>
              </>
            )}
            {rest.length > 0 && (
              <>
                <div style={sectionLabel}>{yours.length > 0 || filtering ? 'MORE EXERCISES' : 'ALL EXERCISES'}</div>
                <div style={listCard}>{restShown.map((e, i) => <Row key={e.id} e={e} last={i === restShown.length - 1} usage={usage} onExercise={onExercise} />)}</div>
                {restShown.length < rest.length && (
                  <button type="button" onClick={() => setShowAll(true)} style={{
                    display: 'block', width: '100%', marginTop: 10, padding: 10, background: 'none', border: 'none',
                    color: '#85B7EB', font: 'inherit', fontSize: 13, cursor: 'pointer',
                  }}>Show all {rest.length}</button>
                )}
              </>
            )}
            {filtered.length === 0 && <div style={{ fontSize: 13, color: MUTED, padding: '16px 4px' }}>No exercises match.</div>}
          </>
        )}
      </div>
    </div>
  )
}

function Row({ e, last, usage, onExercise }: {
  e: LibraryExercise; last: boolean; usage: ReturnType<typeof usageByExercise>; onExercise: (id: string) => void
}) {
  const u = usage.get(e.id)
  const sub = [muscleLabel(e.primaryMuscle), equipmentLabel(e.equipment)].filter(Boolean).join(' · ')
  return (
    <button type="button" onClick={() => onExercise(e.id)} style={{
      display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left',
      padding: '11px 14px', background: 'none', border: 'none', font: 'inherit', cursor: 'pointer',
      borderBottom: last ? 'none' : '0.5px solid rgba(255,255,255,0.06)',
    }}>
      <span style={{ flex: 1, minWidth: 0 }}>
        <span style={{ display: 'block', fontSize: 14, color: '#fff', fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.name}</span>
        <span style={{ display: 'block', fontSize: 12, color: MUTED, marginTop: 2 }}>
          {sub}{e.isCustom && <span style={{ color: DIM }}> · Custom</span>}
        </span>
      </span>
      {u && <span style={{ fontSize: 12, color: DIM, fontVariantNumeric: 'tabular-nums' }}>{u.sessions}×</span>}
      <span style={{ fontSize: 14, color: 'rgba(255,255,255,0.2)' }}>›</span>
    </button>
  )
}

const sectionLabel: CSSProperties = { fontSize: 11, letterSpacing: 0.5, color: LABEL, margin: '16px 4px 8px' }
const listCard: CSSProperties = { background: CARD_BG, border: CARD_BORDER, borderRadius: 14, overflow: 'hidden' }

function selectStyle(active: boolean): CSSProperties {
  return {
    flex: 1, minWidth: 0, appearance: 'none', WebkitAppearance: 'none', padding: '8px 12px', borderRadius: 18,
    background: active ? 'rgba(93,202,165,0.18)' : 'rgba(255,255,255,0.07)',
    border: active ? '0.5px solid rgba(93,202,165,0.6)' : CARD_BORDER,
    color: active ? '#fff' : 'rgba(255,255,255,0.75)', font: 'inherit', fontSize: 13,
  }
}
