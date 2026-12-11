// One exercise (Library → exercise): the muscles it works on the body map,
// your records, est. 1RM (or best reps) per session, and every session.

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { PageHeader } from '../components/PageHeader'
import { BodyMap } from '../components/muscles/BodyMap'
import { PRIMARY_FILL, SECONDARY_FILL } from '../components/muscles/bodyShapes'
import type { LibraryExercise } from '../lib/exerciseLibrary'
import { fetchExerciseHistory, formatSet, summarizeHistory, type HistorySession, type HistorySet } from '../lib/exerciseStats'
import { equipmentLabel, muscleLabel } from '../lib/muscles'
import { BLUE, CARD_BG, CARD_BORDER, DIM, LABEL, MUTED, TEAL } from '../theme'

const TYPE_LABELS: Record<string, string> = {
  weight_reps: 'Weight & reps',
  reps_only: 'Reps',
  bodyweight_reps: 'Bodyweight reps',
  bodyweight_weighted: 'Bodyweight + added weight',
  bodyweight_assisted_reps: 'Assisted bodyweight',
  duration: 'Time',
  weight_duration: 'Weight & time',
  distance_duration: 'Distance & time',
  short_distance_weight: 'Distance & weight',
}

const SESSIONS_SHOWN = 8

interface Props {
  exercise: LibraryExercise | null
  onBack: () => void
}

const card: CSSProperties = { background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 16, marginBottom: 12 }

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={card}>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.5, color: LABEL, marginBottom: 12 }}>{title}</div>
      {children}
    </div>
  )
}

const longDate = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const shortDate = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const lb = (n: number) => `${Math.round(n).toLocaleString()} lb`

export function ExerciseDetailScreen({ exercise, onBack }: Props) {
  const [history, setHistory] = useState<HistorySet[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [allSessions, setAllSessions] = useState(false)
  const id = exercise?.id

  useEffect(() => {
    if (!id) return
    let cancelled = false
    fetchExerciseHistory(id)
      .then(h => { if (!cancelled) setHistory(h) })
      .catch(err => { console.error(err); if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [id])

  const summary = useMemo(() => (history ? summarizeHistory(history) : null), [history])

  if (!exercise) {
    return (
      <div className="screen active">
        <PageHeader title="Exercise" onBack={onBack} />
        <div style={{ padding: 20, fontSize: 13, color: MUTED }}>This exercise isn’t in the library.</div>
      </div>
    )
  }

  const fills: Record<string, string> = {}
  for (const m of exercise.secondaryMuscles) fills[m] = SECONDARY_FILL
  if (exercise.primaryMuscle) fills[exercise.primaryMuscle] = PRIMARY_FILL
  const sub = [equipmentLabel(exercise.equipment), exercise.exerciseType ? TYPE_LABELS[exercise.exerciseType] ?? '' : ''].filter(Boolean).join(' · ')
  const sessions = summary?.sessions ?? []
  const shown = allSessions ? sessions : sessions.slice(0, SESSIONS_SHOWN)

  return (
    <div className="screen active" id="screen-exercise-detail">
      <PageHeader title="Exercise" onBack={onBack} />
      <div style={{ padding: '14px 16px 20px' }}>
        <div style={{ padding: '0 4px 14px' }}>
          <div style={{ fontSize: 22, fontWeight: 600, color: '#fff', lineHeight: 1.25 }}>{exercise.name}</div>
          {sub && <div style={{ fontSize: 13, color: MUTED, marginTop: 4 }}>{sub}{exercise.isCustom ? ' · Custom' : ''}</div>}
        </div>

        <Card title="MUSCLES WORKED">
          {exercise.primaryMuscle ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
              <BodyMap fills={fills} figureWidth={70} labels={false} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: DIM }}>
                  <span style={{ width: 9, height: 9, borderRadius: 2, background: PRIMARY_FILL }} />MAIN
                </div>
                <div style={{ fontSize: 15, color: '#fff', margin: '3px 0 12px' }}>{muscleLabel(exercise.primaryMuscle)}</div>
                {exercise.secondaryMuscles.length > 0 && (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: DIM }}>
                      <span style={{ width: 9, height: 9, borderRadius: 2, background: SECONDARY_FILL }} />SECONDARY
                    </div>
                    <div style={{ fontSize: 14, color: 'rgba(255,255,255,0.8)', marginTop: 3, lineHeight: 1.4 }}>
                      {exercise.secondaryMuscles.map(muscleLabel).join(', ')}
                    </div>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div style={{ fontSize: 13, color: MUTED }}>No muscles tagged for this custom exercise.</div>
          )}
        </Card>

        {failed && <div style={{ ...card, fontSize: 13, color: MUTED }}>Couldn’t load your history.</div>}
        {!failed && !summary && <div style={{ ...card, fontSize: 13, color: MUTED }}>Loading your history…</div>}
        {summary && sessions.length === 0 && (
          <div style={{ ...card, fontSize: 13, color: MUTED }}>You haven’t logged this exercise yet.</div>
        )}

        {summary && sessions.length > 0 && (
          <>
            <Card title="YOUR RECORDS">
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                {summary.weighted ? (
                  <>
                    <Stat label="Heaviest" value={summary.heaviest ? lb(summary.heaviest.weight_lbs!) : '–'} note={summary.heaviest ? `× ${summary.heaviest.reps} · ${shortDate(summary.heaviest.local_date)}` : ''} />
                    <Stat label="Best est. 1RM" value={summary.best1RM ? lb(summary.best1RM.value) : '–'} note={summary.best1RM ? formatSet(summary.best1RM.set) : ''} />
                    <Stat label="Best set volume" value={summary.bestVolumeSet ? lb(summary.bestVolumeSet.weight_lbs! * summary.bestVolumeSet.reps!) : '–'} note={summary.bestVolumeSet ? formatSet(summary.bestVolumeSet) : ''} />
                  </>
                ) : (
                  <Stat label="Most reps" value={summary.mostReps ? String(summary.mostReps.reps) : '–'} note={summary.mostReps ? shortDate(summary.mostReps.local_date) : ''} />
                )}
                <Stat label="Sessions" value={String(sessions.length)} note={`${summary.workingSets} working sets`} />
              </div>
            </Card>

            {sessions.length >= 2 && (
              <Card title={summary.weighted ? 'EST. 1RM PER SESSION' : 'BEST REPS PER SESSION'}>
                <SessionLine sessions={[...sessions].reverse()} weighted={summary.weighted} />
              </Card>
            )}

            <Card title="HISTORY">
              {shown.map((sess, i) => (
                <div key={`${sess.local_date}|${sess.workout_id}`} style={{
                  padding: '10px 0', borderTop: i === 0 ? 'none' : '0.5px solid rgba(255,255,255,0.06)',
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 6 }}>
                    <span style={{ fontSize: 13, color: '#fff', fontWeight: 500 }}>{longDate(sess.local_date)}</span>
                    {sess.best1RM != null && <span style={{ fontSize: 11, color: DIM }}>est. 1RM {lb(sess.best1RM)}</span>}
                  </div>
                  {sess.sets.map((s, j) => (
                    <div key={j} style={{ display: 'flex', gap: 10, fontSize: 13, color: 'rgba(255,255,255,0.8)', padding: '2px 0', fontVariantNumeric: 'tabular-nums' }}>
                      <span style={{ width: 18, color: s.set_type === 'warmup' ? '#EF9F27' : DIM, fontWeight: 600, fontSize: 12 }}>
                        {s.set_type === 'warmup' ? 'W' : s.set_type === 'dropset' ? 'D' : s.set_type === 'failure' ? 'F' : j + 1 - sess.sets.slice(0, j).filter(x => x.set_type === 'warmup').length}
                      </span>
                      <span>{formatSet(s)}</span>
                    </div>
                  ))}
                </div>
              ))}
              {shown.length < sessions.length && (
                <button type="button" onClick={() => setAllSessions(true)} style={{
                  display: 'block', width: '100%', marginTop: 6, padding: 8, background: 'none', border: 'none',
                  color: BLUE, font: 'inherit', fontSize: 13, cursor: 'pointer',
                }}>Show all {sessions.length} sessions</button>
              )}
            </Card>
          </>
        )}
      </div>
    </div>
  )
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div style={{ background: 'rgba(255,255,255,0.04)', borderRadius: 12, padding: '10px 12px' }}>
      <div style={{ fontSize: 11, color: DIM }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 600, color: '#fff', marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      {note && <div style={{ fontSize: 11, color: MUTED, marginTop: 2 }}>{note}</div>}
    </div>
  )
}

/** Est. 1RM (or best reps) per session, oldest → newest. Tap a dot for its
 *  value; the latest and the best are labelled. */
function SessionLine({ sessions, weighted }: { sessions: HistorySession[]; weighted: boolean }) {
  const [picked, setPicked] = useState<number | null>(null)
  const pts = sessions
    .map(s => ({ date: s.local_date, v: weighted ? s.best1RM : s.bestReps }))
    .filter((p): p is { date: string; v: number } => p.v != null)
  if (pts.length < 2) return <div style={{ fontSize: 13, color: MUTED }}>Log it twice to see a trend.</div>

  const W = 320
  const H = 150
  const pad = { l: 8, r: 8, t: 22, b: 20 }
  const vals = pts.map(p => p.v)
  const lo = Math.min(...vals)
  const hi = Math.max(...vals)
  const span = hi - lo || Math.max(1, hi * 0.1)
  const min = lo - span * 0.15
  const max = hi + span * 0.15
  const x = (i: number) => pad.l + (i / (pts.length - 1)) * (W - pad.l - pad.r)
  const y = (v: number) => pad.t + (1 - (v - min) / (max - min)) * (H - pad.t - pad.b)
  const best = vals.indexOf(hi)
  const last = pts.length - 1
  const fmt = (v: number) => (weighted ? lb(v) : `${v} reps`)
  const labelled = new Set([best, last, ...(picked != null ? [picked] : [])])

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block' }} role="img" aria-label={weighted ? 'Estimated one-rep max per session' : 'Best reps per session'}>
      <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} stroke="rgba(255,255,255,0.08)" />
      <polyline points={pts.map((p, i) => `${x(i)},${y(p.v)}`).join(' ')} fill="none" stroke={TEAL} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
      {pts.map((p, i) => (
        <g key={i} onClick={() => setPicked(c => (c === i ? null : i))} style={{ cursor: 'pointer' }}>
          <circle cx={x(i)} cy={y(p.v)} r={14} fill="transparent" />
          <circle cx={x(i)} cy={y(p.v)} r={labelled.has(i) ? 4.5 : 3} fill={TEAL} stroke="#1c1c1c" strokeWidth={2} />
          {labelled.has(i) && (
            <text x={x(i)} y={y(p.v) - 9} fontSize={11} fill="#fff" fontWeight={600}
              textAnchor={i === 0 ? 'start' : i === last ? 'end' : 'middle'}>{fmt(p.v)}</text>
          )}
        </g>
      ))}
      <text x={pad.l} y={H - 5} fontSize={9} fill={DIM}>{shortDate(pts[0].date)}</text>
      <text x={W - pad.r} y={H - 5} fontSize={9} fill={DIM} textAnchor="end">{shortDate(pts[last].date)}</text>
      {picked != null && picked !== 0 && picked !== last && (
        <text x={x(picked)} y={H - 5} fontSize={9} fill={MUTED} textAnchor="middle">{shortDate(pts[picked].date)}</text>
      )}
    </svg>
  )
}
