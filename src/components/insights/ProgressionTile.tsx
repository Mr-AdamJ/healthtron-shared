import { useEffect, useState } from 'react'
import { readLast, writeLast } from '../../lib/lastValue'
import { getHomeDateStr } from '../../lib/dates'
import { fetchProgression, type ExerciseProgression } from '../../lib/insights'
import { BLUE, CARD_BG, CARD_BORDER, DIM, LABEL, MUTED, TEAL } from '../../theme'

const MAX_VISIBLE = 5

function Sparkline({ points }: { points: { load: number }[] }) {
  if (points.length < 2) {
    // Single point — render a dot, not a line
    return (
      <svg width={80} height={24} style={{ display: 'block' }}>
        <circle cx={40} cy={12} r={2.5} fill={BLUE} />
      </svg>
    )
  }
  const loads = points.map(p => p.load)
  const min = Math.min(...loads)
  const max = Math.max(...loads)
  const range = max - min || 1
  const W = 80
  const H = 24
  const stepX = W / (points.length - 1)
  const coords = points.map((p, i) => {
    const x = i * stepX
    const y = H - ((p.load - min) / range) * H
    return `${x.toFixed(1)},${y.toFixed(1)}`
  }).join(' ')
  const last = points[points.length - 1]
  const lastX = (points.length - 1) * stepX
  const lastY = H - ((last.load - min) / range) * H
  const trendUp = points[points.length - 1].load >= points[0].load
  return (
    <svg width={W} height={H} style={{ display: 'block' }}>
      <polyline
        points={coords}
        fill="none"
        stroke={trendUp ? TEAL : BLUE}
        strokeWidth={1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <circle cx={lastX} cy={lastY} r={2} fill={trendUp ? TEAL : BLUE} />
    </svg>
  )
}

function formatLatest(p: { weight_lbs: number; reps: number; is_bodyweight: boolean }): string {
  if (p.is_bodyweight) return `${p.reps} reps`
  return `${p.weight_lbs} lb × ${p.reps}`
}

function formatBest(p: { weight_lbs: number; reps: number; is_bodyweight: boolean; load: number }): string {
  if (p.is_bodyweight) return `Best ${p.reps}`
  return `Best ${p.weight_lbs} × ${p.reps} · ~${Math.round(p.load)} lb`
}

function formatPR(p: { is_bodyweight: boolean; load: number }): string {
  if (p.is_bodyweight) return 'PR'
  return `PR · ~${Math.round(p.load)} lb`
}

export function ProgressionTile({ onExercise }: { onExercise?: (exerciseId: string) => void } = {}) {
  // Last stored result for today shows at once; the fetch replaces it.
  const [data, setData] = useState<ExerciseProgression[] | null>(() => readLast<ExerciseProgression[]>('insights_progression', getHomeDateStr()) ?? null)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    let cancelled = false
    fetchProgression()
      .then(d => {
        writeLast('insights_progression', getHomeDateStr(), d)
        if (!cancelled) setData(d)
      })
      .catch(err => { if (!cancelled) { console.error(err); setData(prev => prev ?? []) } })
    return () => { cancelled = true }
  }, [])

  return (
    <div style={{
      background: CARD_BG, borderRadius: 16, border: CARD_BORDER,
      padding: 16, marginBottom: 12,
    }}>
      <div style={{ marginBottom: 14 }}>
        <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.5, color: LABEL }}>STRENGTH PROGRESSION · LAST 90 DAYS</div>
      </div>

      {data === null && (
        <div style={{ fontSize: 12, color: MUTED, padding: '8px 0' }}>Loading…</div>
      )}

      {data !== null && data.length === 0 && (
        <div style={{ fontSize: 12, color: MUTED, padding: '8px 0' }}>
          No strength sets logged yet. Mark a workout done in the planner to start tracking.
        </div>
      )}

      {data !== null && data.length > 0 && (() => {
        const visible = expanded ? data : data.slice(0, MAX_VISIBLE)
        return (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {visible.map(ex => {
                const latest = ex.points[ex.points.length - 1]
                const best = ex.points.reduce((b, p) => p.load > b.load ? p : b, ex.points[0])
                const isPR = latest.load >= best.load
                return (
                  <div key={ex.exercise_id} onClick={onExercise ? () => onExercise(ex.exercise_id) : undefined} style={{
                    display: 'flex', alignItems: 'center', gap: 12, cursor: onExercise ? 'pointer' : undefined,
                  }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{
                        fontSize: 13, fontWeight: 500, color: '#fff',
                        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                      }}>
                        {ex.exercise_name}
                      </div>
                      <div style={{ fontSize: 11, color: DIM, marginTop: 2 }}>
                        {formatLatest(latest)} · {isPR ? <span style={{ color: TEAL }}>{formatPR(latest)}</span> : formatBest(best)}
                      </div>
                    </div>
                    <Sparkline points={ex.points} />
                  </div>
                )
              })}
            </div>
            {data.length > MAX_VISIBLE && (
              <div
                onClick={() => setExpanded(e => !e)}
                style={{
                  marginTop: 14, textAlign: 'center', cursor: 'pointer',
                  fontSize: 12, color: BLUE, fontWeight: 500,
                }}
              >
                {expanded ? 'Show fewer' : `Show all ${data.length}`}
              </div>
            )}
            <div style={{ marginTop: 14, paddingTop: 10, borderTop: '0.5px solid rgba(255,255,255,0.06)' }}>
              <div style={{ fontSize: 10, color: DIM }}>
                Est. 1RM = weight × (1 + reps / 30); bodyweight scored by reps.
              </div>
            </div>
          </>
        )
      })()}
    </div>
  )
}
