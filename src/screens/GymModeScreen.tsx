import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, Ref } from 'react'
import { useTodayWorkout, type GymWorkout } from '../hooks/useTodayWorkout'
import { usePreviewGymWorkout } from '../hooks/usePreviewGymWorkout'
import { loadExercises, type LibraryExercise } from '../lib/exerciseLibrary'
import { fetchExerciseHistory, summarizeHistory } from '../lib/exerciseStats'
import {
  anyLogged, formatClock, gymProgress, gymRows, gymSummary, isBodyweight, libraryMatch, nextSetType,
  RPE_STEPS, rpeMeaning, SET_TYPE_NAME, tickValues, type GymRow, type GymSummary,
} from '../lib/gymSession'
import { muscleLabel } from '../lib/muscles'
import { getHomeDateStr } from '../lib/dates'
import { asPreviewMode } from '../lib/previewMocks'
import { ExercisePicker } from '../components/workout-planner/ExercisePicker'
import type { SaveState, SetType } from '../store/workoutStore'
import { AMBER, BLUE, CARD_BG, CARD_BORDER, DIM, LABEL, MUTED, RED, TEAL } from '../theme'

// ── Styles ───────────────────────────────────────────────────────────────

const SET_INPUT_BG = 'rgba(255,255,255,0.07)'
const DONE_ROW_BG = 'rgba(93,202,165,0.12)'
const GRID = '34px minmax(0,1fr) 64px 52px 44px 40px'

const rootStyle: CSSProperties = { display: 'flex', flexDirection: 'column', overflow: 'hidden', paddingBottom: 0 }
const headerStyle: CSSProperties = {
  flexShrink: 0, display: 'grid', gridTemplateColumns: '84px 1fr 84px', alignItems: 'center',
  padding: '10px 16px 10px',
}
const closeBtnStyle: CSSProperties = {
  width: 42, height: 42, borderRadius: '50%', border: '1px solid rgba(255,255,255,0.12)',
  background: 'none', color: MUTED, display: 'flex', alignItems: 'center', justifyContent: 'center',
  cursor: 'pointer', padding: 0,
}
const finishBtnStyle: CSSProperties = {
  justifySelf: 'end', padding: '9px 16px', borderRadius: 20, border: 'none', background: TEAL,
  color: '#000', fontSize: 13, fontWeight: 700, fontFamily: 'inherit', cursor: 'pointer',
}
const titleStyle: CSSProperties = { fontSize: 12, color: MUTED, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }
const clockStyle: CSSProperties = { fontSize: 18, fontWeight: 700, fontVariantNumeric: 'tabular-nums', letterSpacing: -0.3 }
const progressRowStyle: CSSProperties = { flexShrink: 0, display: 'flex', gap: 5, padding: '0 16px 12px' }
const bodyStyle: CSSProperties = { flex: 1, overflowY: 'auto', overflowX: 'hidden', padding: '4px 16px 24px' }
const footerStyle: CSSProperties = {
  flexShrink: 0, padding: '10px 16px 28px', borderTop: '0.5px solid rgba(255,255,255,0.08)',
  background: 'rgba(0,0,0,0.6)',
}
const navBtnStyle: CSSProperties = {
  background: 'none', border: 'none', padding: '6px 0', color: '#fff', fontSize: 14, fontWeight: 600,
  fontFamily: 'inherit', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6,
}
const exNameStyle: CSSProperties = { fontSize: 21, fontWeight: 700, letterSpacing: -0.4, lineHeight: 1.2 }
const musclesStyle: CSSProperties = { fontSize: 13, color: TEAL, marginTop: 3 }
const chipRowStyle: CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 6, margin: '10px 0 4px' }
const chipStyle: CSSProperties = {
  fontSize: 12, padding: '5px 9px', borderRadius: 8, background: 'rgba(255,255,255,0.06)',
  color: 'rgba(255,255,255,0.7)',
}
const notesStyle: CSSProperties = { fontSize: 12, color: DIM, fontStyle: 'italic', marginTop: 4 }
const warnStyle: CSSProperties = {
  margin: '10px 0 0', padding: '10px 12px', borderRadius: 10, fontSize: 12, lineHeight: 1.45,
  background: 'rgba(226,75,74,0.08)', border: '0.5px solid rgba(226,75,74,0.3)', color: RED,
}
const tableStyle: CSSProperties = {
  marginTop: 14, background: CARD_BG, border: CARD_BORDER, borderRadius: 16, padding: '10px 12px 12px',
}
const colHeadStyle: CSSProperties = {
  display: 'grid', gridTemplateColumns: GRID, gap: 6, padding: '0 0 6px',
  fontSize: 10, fontWeight: 700, letterSpacing: 0.6, color: 'rgba(255,255,255,0.3)', textTransform: 'uppercase',
}
const rowStyle: CSSProperties = {
  display: 'grid', gridTemplateColumns: GRID, gap: 6, alignItems: 'center',
  padding: '5px 4px', margin: '0 -4px', borderRadius: 10,
}
const cellBtnStyle: CSSProperties = {
  height: 36, borderRadius: 9, border: 'none', background: SET_INPUT_BG, fontFamily: 'inherit',
  fontSize: 14, fontWeight: 700, cursor: 'pointer', padding: 0, width: '100%',
}
const previousStyle: CSSProperties = {
  fontSize: 13, color: 'rgba(255,255,255,0.4)', textAlign: 'center',
  whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', fontVariantNumeric: 'tabular-nums',
}
const numberWrapStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', height: 36, borderRadius: 9, background: SET_INPUT_BG,
  border: '0.5px solid rgba(255,255,255,0.1)', overflow: 'hidden',
}
const numberInputStyle: CSSProperties = {
  background: 'transparent', border: 'none', outline: 'none', color: '#fff', fontSize: 15, fontWeight: 700,
  width: '100%', textAlign: 'center', fontFamily: 'inherit', minWidth: 0, padding: 0,
}
const rpePanelStyle: CSSProperties = { margin: '2px 0 8px', padding: 10, borderRadius: 12, background: 'rgba(255,255,255,0.05)' }
const rpeChipStyle: CSSProperties = {
  minWidth: 40, padding: '7px 8px', borderRadius: 16, border: 'none', background: 'rgba(255,255,255,0.09)',
  color: '#fff', fontSize: 13, fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer',
}
const addRowStyle: CSSProperties = { display: 'flex', justifyContent: 'center', gap: 28, padding: '10px 0 0' }
const textBtnStyle: CSSProperties = {
  background: 'none', border: 'none', padding: 0, fontSize: 13, fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer',
}
const legendStyle: CSSProperties = { fontSize: 11, color: DIM, marginTop: 12, lineHeight: 1.5 }
const addExerciseBtnStyle: CSSProperties = {
  width: '100%', marginTop: 16, padding: 12, borderRadius: 14, border: '1px dashed rgba(255,255,255,0.18)',
  background: 'none', color: TEAL, fontSize: 14, fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer',
}
const pickerPanelStyle: CSSProperties = {
  marginTop: 16, padding: '12px 14px', borderRadius: 14, background: CARD_BG, border: CARD_BORDER,
}
/** A set logged in another app: visible, not tappable. */
const lockedCellStyle: CSSProperties = { cursor: 'default', opacity: 0.6 }

const TYPE_COLOR: Record<SetType, string> = { normal: 'rgba(255,255,255,0.8)', warmup: AMBER, dropset: BLUE, failure: RED }

// ── Pieces ───────────────────────────────────────────────────────────────

function Check({ color, size = 14 }: { color: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden>
      <path d="M2.5 6 L5 8.5 L9.5 3.5" fill="none" stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** Elapsed time since `startedAt`, ticking each second (or frozen). */
function Clock({ startedAt, frozenAt }: { startedAt: string | null; frozenAt: number | null }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (frozenAt != null) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [frozenAt])
  const end = frozenAt ?? now
  const start = startedAt ? Date.parse(startedAt) : end
  return <span style={clockStyle}>{formatClock((end - start) / 1000)}</span>
}

function SaveBadge({ state, logged, onRetry }: { state: SaveState; logged: boolean; onRetry: () => void }) {
  if (state.failed.length > 0) {
    return (
      <button type="button" onClick={onRetry} style={{ ...textBtnStyle, fontSize: 11, color: RED }}>
        Not saved · Retry
      </button>
    )
  }
  if (!state.saving && !logged) return null
  return <span style={{ fontSize: 11, color: DIM }}>{state.saving ? 'Saving…' : 'Saved'}</span>
}

/** Number cell: a local buffer while typing (the store's notify is a
 *  microtask behind), the stored value otherwise; the hint shows greyed
 *  when empty. Same behaviour as On Deck's old cells. */
function NumberCell({ value, hint, integer, label, inputRef, disabled = false, onCommit }: {
  value: number | null
  hint: string
  integer: boolean
  label: string
  inputRef?: Ref<HTMLInputElement>
  /** Read-only (a set logged in another app). */
  disabled?: boolean
  onCommit: (n: number | null) => void
}) {
  const [focused, setFocused] = useState(false)
  const [typed, setTyped] = useState(false)
  const [text, setText] = useState('')
  const display = focused ? (typed ? text : '') : (value != null ? String(value) : '')
  const parse = (raw: string): number | null => {
    if (raw === '') return null
    const n = integer ? parseInt(raw, 10) : Number(raw)
    return Number.isFinite(n) && n >= 0 ? n : null
  }
  return (
    <div style={disabled ? { ...numberWrapStyle, opacity: lockedCellStyle.opacity } : numberWrapStyle}>
      <input
        ref={inputRef}
        className="set-num-input"
        type="number"
        inputMode={integer ? 'numeric' : 'decimal'}
        min="0"
        aria-label={label}
        disabled={disabled}
        placeholder={focused && value != null ? String(value) : hint}
        value={display}
        onFocus={() => { setFocused(true); setTyped(false); setText('') }}
        onBlur={() => {
          setFocused(false)
          if (typed) onCommit(parse(text))
          setTyped(false)
        }}
        onChange={e => {
          setTyped(true)
          setText(e.target.value)
          onCommit(parse(e.target.value))
        }}
        style={numberInputStyle}
      />
    </div>
  )
}

function SetRow({ row, bodyweight, rpeOpen, repsRef, onType, onWeight, onReps, onRpeToggle, onRpe, onTick }: {
  row: GymRow
  bodyweight: boolean
  rpeOpen: boolean
  repsRef: Ref<HTMLInputElement>
  onType: () => void
  onWeight: (n: number | null) => void
  onReps: (n: number | null) => void
  onRpeToggle: () => void
  onRpe: (v: number | null) => void
  onTick: () => void
}) {
  const weightHint = row.hintWeight != null ? (row.hintWeight === 0 ? 'BW' : String(row.hintWeight)) : (bodyweight ? 'BW' : '')
  return (
    <>
      <div style={{ ...rowStyle, background: row.done ? DONE_ROW_BG : 'transparent' }}>
        <button
          type="button"
          onClick={onType}
          disabled={row.locked}
          aria-label={`Set ${row.label}, ${SET_TYPE_NAME[row.type]}. Change type`}
          style={{ ...cellBtnStyle, background: 'rgba(255,255,255,0.04)', color: TYPE_COLOR[row.type], ...(row.locked ? lockedCellStyle : null) }}
        >{row.label}</button>
        <span style={previousStyle}>{row.previous}</span>
        {/* 0 lb on a bodyweight exercise reads as its "BW" hint. */}
        <NumberCell value={bodyweight && row.weight === 0 ? null : row.weight} hint={weightHint} integer={false} label={`Set ${row.label} weight`} disabled={row.locked} onCommit={onWeight} />
        <NumberCell value={row.reps} hint={row.hintReps != null ? String(row.hintReps) : ''} integer label={`Set ${row.label} reps`} inputRef={repsRef} disabled={row.locked} onCommit={onReps} />
        <button
          type="button"
          onClick={onRpeToggle}
          disabled={row.locked}
          aria-label={`Set ${row.label} RPE`}
          aria-expanded={rpeOpen}
          style={{ ...cellBtnStyle, color: row.rpe != null ? '#fff' : 'rgba(255,255,255,0.28)', fontSize: 13, ...(row.locked ? lockedCellStyle : null) }}
        >{row.rpe ?? 'RPE'}</button>
        <button
          type="button"
          onClick={onTick}
          disabled={row.locked}
          aria-label={row.locked ? `Set ${row.label}, logged in Hevy` : row.done ? `Untick set ${row.label}` : `Tick set ${row.label}`}
          aria-pressed={row.done}
          style={{
            ...cellBtnStyle, display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: row.done ? TEAL : 'rgba(255,255,255,0.08)',
            ...(row.locked ? lockedCellStyle : null),
          }}
        ><Check color={row.done ? '#000' : 'rgba(255,255,255,0.45)'} size={16} /></button>
      </div>
      {rpeOpen && !row.locked && (
        <div style={rpePanelStyle}>
          <div style={{ fontSize: 12, color: MUTED, marginBottom: 8 }}>
            How hard was it? {row.rpe != null ? `RPE ${row.rpe}: ${rpeMeaning(row.rpe).toLowerCase()}` : 'RPE 8 means 2 reps left'}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {RPE_STEPS.map(s => (
              <button
                key={s.value}
                type="button"
                onClick={() => onRpe(s.value)}
                aria-label={`RPE ${s.value}, ${s.meaning}`}
                style={{ ...rpeChipStyle, ...(row.rpe === s.value ? { background: TEAL, color: '#000' } : null) }}
              >{s.value}</button>
            ))}
            <button type="button" onClick={() => onRpe(null)} style={{ ...rpeChipStyle, background: 'none', color: MUTED }}>Clear</button>
          </div>
        </div>
      )}
    </>
  )
}

function SummaryView({ summary, saveState, onRetry, onDone }: {
  summary: GymSummary
  saveState: SaveState
  onRetry: () => void
  onDone: () => void
}) {
  const stat = (label: string, value: string) => (
    <div style={{ background: CARD_BG, border: CARD_BORDER, borderRadius: 14, padding: '12px 8px', textAlign: 'center' }}>
      <div style={{ fontSize: 11, color: LABEL }}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 700, marginTop: 3, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
    </div>
  )
  const failed = saveState.failed.length > 0
  return (
    <div style={{ padding: '12px 0' }}>
      <div style={{ textAlign: 'center', padding: '12px 0 20px' }}>
        <div style={{
          width: 52, height: 52, borderRadius: '50%', margin: '0 auto 12px',
          background: failed ? 'rgba(226,75,74,0.15)' : 'rgba(93,202,165,0.18)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>{failed ? <span style={{ color: RED, fontSize: 22, fontWeight: 700 }}>!</span> : <Check color={TEAL} size={24} />}</div>
        <div style={{ fontSize: 20, fontWeight: 700 }}>{failed ? 'Some sets didn’t save' : 'Workout done'}</div>
        <div style={{ fontSize: 13, color: MUTED, marginTop: 4 }}>
          {failed
            ? <>Check your connection, then <button type="button" onClick={onRetry} style={{ ...textBtnStyle, color: TEAL }}>retry</button>.</>
            : saveState.saving ? 'Saving your last sets…' : 'Every set is saved.'}
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 8, marginBottom: 16 }}>
        {stat('Working sets', String(summary.workingSets))}
        {stat('Volume', `${summary.volume.toLocaleString()} lb`)}
      </div>
      {summary.perExercise.map(e => (
        <div key={e.name} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, padding: '9px 0', borderTop: '0.5px solid rgba(255,255,255,0.08)', fontSize: 14 }}>
          <span style={{ color: 'rgba(255,255,255,0.85)' }}>{e.name}</span>
          <span style={{ color: MUTED, whiteSpace: 'nowrap' }}>{e.sets} {e.sets === 1 ? 'set' : 'sets'}</span>
        </div>
      ))}
      {summary.warmups > 0 && (
        <div style={legendStyle}>
          {summary.warmups} warm-up {summary.warmups === 1 ? 'set' : 'sets'} left out of volume, records and muscle counts.
        </div>
      )}
      <button type="button" onClick={onDone} style={{ ...finishBtnStyle, width: '100%', marginTop: 20, padding: 13, fontSize: 14 }}>Done</button>
    </div>
  )
}

// ── Screen ───────────────────────────────────────────────────────────────

interface Props {
  workout: GymWorkout
  initialExercise?: number
  onClose: () => void
}

/** Full-screen set logging for today's lift (opened from On Deck): the
 *  strength day's workout, or a lift alongside a run, ride or rest day.
 *  Every ticked set is saved at once; see workoutStore.editSet. */
export function GymModeScreen({ workout, initialExercise = 0, onClose }: Props) {
  const { exercises, logs, lastSession } = workout
  const [cur, setCur] = useState(initialExercise)
  const [rpeOpen, setRpeOpen] = useState<number | null>(null)
  const [adding, setAdding] = useState(false)
  // An exercise just picked: shown as soon as it's in the list.
  const [focusName, setFocusName] = useState<string | null>(null)
  const [finished, setFinished] = useState<{ at: number; summary: GymSummary } | null>(null)
  const [library, setLibrary] = useState<LibraryExercise[] | null>(null)
  const [best, setBest] = useState<Record<string, string | null>>({})
  const requestedBest = useRef(new Set<string>())
  const repsRefs = useRef<Array<HTMLInputElement | null>>([])
  const bodyRef = useRef<HTMLDivElement>(null)

  // Go to an exercise just added once the list has it (adjusted during
  // render, before anything paints).
  if (focusName !== null) {
    const at = exercises.findIndex(e => e.name === focusName)
    if (at >= 0) {
      setFocusName(null)
      if (at !== cur) setCur(at)
    }
  }

  const idx = Math.max(0, Math.min(cur, exercises.length - 1))
  const ex = exercises[idx] as (typeof exercises)[number] | undefined
  const next = exercises[idx + 1]

  // Opening gym mode starts the workout (the first start time sticks).
  useEffect(() => {
    workout.start()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    let cancelled = false
    loadExercises().then(l => { if (!cancelled) setLibrary(l) }).catch(console.error)
    return () => { cancelled = true }
  }, [])

  const lib = ex && library ? libraryMatch(ex, library) : undefined
  const libId = lib?.id

  // Best set before today, for the exercise on screen.
  useEffect(() => {
    if (!libId || requestedBest.current.has(libId)) return
    requestedBest.current.add(libId)
    const today = getHomeDateStr()
    fetchExerciseHistory(libId)
      .then(sets => {
        const sum = summarizeHistory(sets.filter(s => s.local_date < today))
        const text = sum.best1RM
          ? `${sum.best1RM.set.weight_lbs} × ${sum.best1RM.set.reps} · e1RM ${Math.round(sum.best1RM.value)}`
          : sum.mostReps ? `${sum.mostReps.reps} reps` : null
        setBest(b => ({ ...b, [libId]: text }))
      })
      .catch(err => console.error('best set read failed:', err))
  }, [libId])

  useEffect(() => {
    bodyRef.current?.scrollTo({ top: 0 })
  }, [idx])

  const progress = useMemo(() => gymProgress(exercises, logs, lastSession), [exercises, logs, lastSession])
  const rows = useMemo(() => (ex ? gymRows(ex, logs[ex.name], lastSession?.[ex.name]) : []), [ex, logs, lastSession])
  const numSets = rows.length
  const bodyweight = isBodyweight(lib)
  const unsaveable = !!ex && !ex.exerciseId && !!library && library.length > 0 && !lib

  const go = (i: number) => { setRpeOpen(null); setCur(Math.max(0, Math.min(i, exercises.length - 1))) }

  const finish = () => {
    if (progress.setsDone === 0 && !window.confirm('Finish without ticking any sets?')) return
    setFinished({ at: Date.now(), summary: gymSummary(exercises, logs) })
    workout.markDone()
  }

  const tick = (row: GymRow) => {
    if (!ex || row.locked) return
    if (row.done) { workout.editSet(ex.name, row.idx, { done: false }, numSets); return }
    const { weight, reps } = tickValues(row, bodyweight)
    if (reps == null) { repsRefs.current[row.idx]?.focus(); return }
    workout.editSet(ex.name, row.idx, { weight, reps, type: row.type, done: true }, numSets)
  }

  const removeLast = () => {
    if (!ex || numSets <= 1) return
    const last = rows[numSets - 1]
    if (last.locked) { window.alert(`Set ${last.label} was logged in Hevy. Remove it there.`); return }
    if (last.done && !window.confirm(`Remove set ${last.label}? It’s already saved.`)) return
    workout.removeSet(ex.name, numSets)
  }

  const pickExercise = (sel: { name: string; exerciseId?: string }) => {
    setAdding(false)
    const name = sel.name.trim()
    if (!name) return
    // Already listed (by name or library id): go to it instead.
    const at = exercises.findIndex(e => e.name === name || (!!sel.exerciseId && e.exerciseId === sel.exerciseId))
    if (at >= 0) { go(at); return }
    setRpeOpen(null)
    workout.addExercise({ name, exerciseId: sel.exerciseId })
    setFocusName(name)
  }

  // An added exercise comes back out only while nothing's logged for it.
  const canRemoveExercise = !!ex?.added && rows.every(r => r.weight == null && r.reps == null && !r.done)
  const removeExercise = () => {
    if (!ex || !workout.removeExercise(ex.name)) return
    setRpeOpen(null)
    setCur(Math.max(0, idx - 1))
  }

  // A lift that isn't the day's own workout (started from On Deck on a
  // run, ride or rest day) can be undone while nothing's logged: it was
  // started by mistake. Nothing is lost, so no confirm.
  const cancelLift = workout.cancel && !anyLogged(logs) ? (
    <div style={{ textAlign: 'center', marginTop: 18 }}>
      <button type="button" onClick={() => { if (workout.cancel?.()) onClose() }} style={{ ...textBtnStyle, color: RED }}>Cancel workout</button>
    </div>
  ) : null

  const addExercise = adding ? (
    <div style={pickerPanelStyle}>
      <ExercisePicker onSelect={pickExercise} onCancel={() => setAdding(false)} />
    </div>
  ) : (
    <button type="button" onClick={() => setAdding(true)} style={addExerciseBtnStyle}>+ Add exercise</button>
  )

  const muscles = lib?.primaryMuscle
    ? [muscleLabel(lib.primaryMuscle), lib.secondaryMuscles.map(muscleLabel).join(', ')].filter(Boolean).join(' · ')
    : null
  const plan = ex ? [`${ex.sets} × ${ex.reps}`, ex.rest ? `rest ${ex.rest}` : ''].filter(Boolean).join(' · ') : ''
  const bestText = libId ? best[libId] : null
  const title = workout.workoutDay?.summary && workout.workoutDay.summary.length <= 28
    ? workout.workoutDay.summary
    : 'Strength training'

  return (
    <div className="screen active" id="screen-gym" style={rootStyle}>
      <div style={headerStyle}>
        <button type="button" onClick={onClose} aria-label="Back to Today" style={closeBtnStyle}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
            <path d="M3.5 6 L8 10.5 L12.5 6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
        <div style={{ textAlign: 'center', minWidth: 0 }}>
          <div style={titleStyle}>{title}</div>
          <Clock startedAt={workout.startedAt} frozenAt={finished?.at ?? null} />
          <div style={{ height: 14 }}>
            <SaveBadge state={workout.saveState} logged={progress.setsDone > 0} onRetry={workout.retrySaves} />
          </div>
        </div>
        {!finished && exercises.length > 0
          ? <button type="button" onClick={finish} style={finishBtnStyle}>Finish</button>
          : <span />}
      </div>

      {!finished && exercises.length > 1 && (
        <div style={progressRowStyle}>
          {exercises.map((e, i) => {
            const r = gymRows(e, logs[e.name], lastSession?.[e.name])
            const pct = Math.round(100 * r.filter(x => x.done).length / r.length)
            return (
              <button
                key={`${e.name}-${i}`}
                type="button"
                onClick={() => go(i)}
                aria-label={`${e.name}, ${pct}% done`}
                aria-current={i === idx}
                style={{
                  flex: 1, height: 6, borderRadius: 3, border: 'none', padding: 0, cursor: 'pointer', overflow: 'hidden',
                  background: 'rgba(255,255,255,0.1)',
                  outline: i === idx ? '1px solid rgba(255,255,255,0.55)' : 'none', outlineOffset: 2,
                }}
              ><span style={{ display: 'block', height: '100%', width: `${pct}%`, background: TEAL }} /></button>
            )
          })}
        </div>
      )}

      <div ref={bodyRef} style={bodyStyle}>
        {finished ? (
          <SummaryView summary={finished.summary} saveState={workout.saveState} onRetry={workout.retrySaves} onDone={onClose} />
        ) : !ex ? (
          <>
            <div style={{ padding: '32px 0 4px', textAlign: 'center', color: MUTED, fontSize: 14 }}>
              No exercises yet. Add the first one from your exercise library.
            </div>
            {addExercise}
            {cancelLift}
          </>
        ) : (
          <>
            <div style={exNameStyle}>{ex.name}</div>
            {muscles && <div style={musclesStyle}>{muscles}</div>}
            {(bestText || ex.reps) && (
              <div style={chipRowStyle}>
                {bestText && <span style={chipStyle}>Best {bestText}</span>}
                {/* Added exercises have no plan to show. */}
                {ex.reps && <span style={chipStyle}>{plan}</span>}
              </div>
            )}
            {ex.notes && <div style={notesStyle}>{ex.notes}</div>}
            {unsaveable && (
              <div style={warnStyle}>
                This exercise isn’t in your library, so its sets can’t be saved. Pick it from the library in Workout Planner.
              </div>
            )}

            <div style={tableStyle}>
              <div style={colHeadStyle}>
                <span style={{ textAlign: 'center' }}>Set</span>
                <span style={{ textAlign: 'center' }}>Previous</span>
                <span style={{ textAlign: 'center' }}>lb</span>
                <span style={{ textAlign: 'center' }}>Reps</span>
                <span style={{ textAlign: 'center' }}>RPE</span>
                <span />
              </div>
              {rows.map(row => (
                <SetRow
                  key={row.idx}
                  row={row}
                  bodyweight={bodyweight}
                  rpeOpen={rpeOpen === row.idx}
                  repsRef={el => { repsRefs.current[row.idx] = el }}
                  onType={() => workout.editSet(ex.name, row.idx, { type: nextSetType(row.type) }, numSets)}
                  onWeight={n => workout.editSet(ex.name, row.idx, { weight: n }, numSets)}
                  onReps={n => workout.editSet(ex.name, row.idx, { reps: n }, numSets)}
                  onRpeToggle={() => setRpeOpen(o => (o === row.idx ? null : row.idx))}
                  onRpe={v => { workout.editSet(ex.name, row.idx, { rpe: v }, numSets); setRpeOpen(null) }}
                  onTick={() => tick(row)}
                />
              ))}
              <div style={addRowStyle}>
                <button type="button" onClick={() => workout.addSet(ex.name, numSets)} style={{ ...textBtnStyle, color: TEAL }}>+ Add set</button>
                {numSets > 1 && (
                  <button type="button" onClick={removeLast} style={{ ...textBtnStyle, color: MUTED }}>− Remove set</button>
                )}
              </div>
            </div>
            <div style={legendStyle}>
              Tap a set number to mark it <span style={{ color: AMBER }}>W</span> warm-up, <span style={{ color: BLUE }}>D</span> drop
              set or <span style={{ color: RED }}>F</span> failure. Ticking an empty set logs last time’s numbers.
            </div>
            {rows.some(r => r.locked) && (
              <div style={legendStyle}>Dimmed sets were logged in Hevy. Change them in Hevy.</div>
            )}
            {addExercise}
            {canRemoveExercise && (
              <div style={{ textAlign: 'center', marginTop: 12 }}>
                <button type="button" onClick={removeExercise} style={{ ...textBtnStyle, color: MUTED }}>Remove {ex.name}</button>
              </div>
            )}
            {cancelLift}
          </>
        )}
      </div>

      {!finished && ex && (
        <div style={footerStyle}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <button type="button" onClick={() => go(idx - 1)} disabled={idx === 0} style={{ ...navBtnStyle, opacity: idx === 0 ? 0.25 : 1 }}>
              <span aria-hidden>‹</span> Previous
            </button>
            <span style={{ fontSize: 12, color: MUTED }}>Exercise {idx + 1} of {exercises.length}</span>
            <button type="button" onClick={() => go(idx + 1)} disabled={!next} style={{ ...navBtnStyle, opacity: next ? 1 : 0.25 }}>
              Next <span aria-hidden>›</span>
            </button>
          </div>
          {next && (
            <div style={{ fontSize: 11, color: DIM, textAlign: 'right', marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              Up next: {next.name}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── Route ────────────────────────────────────────────────────────────────

interface RouteProps {
  settingsTick: number
  dateStr: string
  initialExercise: number
  onClose: () => void
}

function LiveGymMode({ settingsTick, dateStr, ...rest }: RouteProps) {
  const today = useTodayWorkout(settingsTick, dateStr)
  // A strength day logs its own workout; any other day, the lift alongside.
  return <GymModeScreen workout={today.extraLift ?? today} {...rest} />
}

function PreviewGymMode({ initialExercise, onClose }: RouteProps) {
  const workout = usePreviewGymWorkout()
  return <GymModeScreen workout={workout} initialExercise={initialExercise} onClose={onClose} />
}

/** App's gym screen: today's real lift, or under any `?preview=…` an
 *  in-memory one that saves nothing (the preview On Deck's buttons never
 *  reach the real workout). */
export function GymModeRoute(props: RouteProps) {
  const [preview] = useState(() =>
    asPreviewMode(new URLSearchParams(window.location.search).get('preview')) != null)
  return preview ? <PreviewGymMode {...props} /> : <LiveGymMode {...props} />
}
