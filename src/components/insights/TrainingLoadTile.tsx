import { useEffect, useState } from 'react'
import { readLast, writeLast } from '../../lib/lastValue'
import { getHomeDateStr } from '../../lib/dates'
import { fetchWeeklyTrainingLoad, type TrainingLoad, type AcwrBand } from '../../lib/insights'
import { AMBER, BLUE, CARD_BG, CARD_BORDER, DIM, GREEN, LABEL, MUTED, TEAL } from '../../theme'

const WEEKS = 12
const BAR_H = 70

function weekLabel(week_start: string, todayWeekStart: string): string {
  if (week_start === todayWeekStart) return 'This wk'
  const d = new Date(week_start + 'T00:00:00Z')
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`
}

function Swatch({ color, label }: { color: string; label: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
      <div style={{ width: 8, height: 8, borderRadius: 2, background: color }} />
      <span style={{ fontSize: 10, color: DIM }}>{label}</span>
    </div>
  )
}

const ACWR_STYLE: Record<AcwrBand, { label: string; color: string; bg: string }> = {
  low:   { label: 'Backing off', color: DIM,   bg: 'rgba(255,255,255,0.06)' },
  sweet: { label: 'Steady',      color: GREEN, bg: 'rgba(46,230,122,0.13)' },
  high:  { label: 'Ramping',     color: AMBER, bg: 'rgba(232,163,60,0.15)' },
}

function AcwrBadge({ acwr, band }: { acwr: number; band: AcwrBand }) {
  const s = ACWR_STYLE[band]
  return (
    <div
      title="Acute:chronic workload ratio (EWMA, 7d ÷ 28d). 0.8–1.3 = steady, >1.3 = ramping, <0.8 = backing off."
      style={{
        fontSize: 10, fontWeight: 600, padding: '2px 8px', borderRadius: 10,
        background: s.bg, color: s.color, whiteSpace: 'nowrap',
      }}
    >
      ACWR {acwr.toFixed(1)} · {s.label}
    </div>
  )
}

export function TrainingLoadTile() {
  // Last stored result for today shows at once; the fetch replaces it.
  const [data, setData] = useState<TrainingLoad | null>(() => readLast<TrainingLoad>('insights_training_load', getHomeDateStr()) ?? null)

  useEffect(() => {
    let cancelled = false
    fetchWeeklyTrainingLoad(WEEKS)
      .then(d => {
        writeLast('insights_training_load', getHomeDateStr(), d)
        if (!cancelled) setData(d)
      })
      .catch(err => { if (!cancelled) { console.error(err); setData(prev => prev ?? { weeks: [], acwr: null, band: null }) } })
    return () => { cancelled = true }
  }, [])

  const weeks = data?.weeks ?? []
  const hasData = weeks.some(d => d.total > 0)
  const maxTotal = Math.max(1, ...weeks.map(d => d.total))

  return (
    <div style={{
      background: CARD_BG, borderRadius: 16, border: CARD_BORDER,
      padding: 16, marginBottom: 12,
    }}>
      <div style={{ marginBottom: 14, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.5, color: LABEL }}>TRAINING LOAD · LAST 12 WEEKS</div>
        {hasData && data?.acwr != null && data.band != null && (
          <AcwrBadge acwr={data.acwr} band={data.band} />
        )}
      </div>

      {data === null && (
        <div style={{ fontSize: 12, color: MUTED, padding: '8px 0' }}>Loading…</div>
      )}

      {data !== null && !hasData && (
        <div style={{ fontSize: 12, color: MUTED, padding: '8px 0' }}>
          Log workouts or record them on your watch to see weekly training load here.
        </div>
      )}

      {data !== null && hasData && (() => {
        const todayWeekStart = weeks[weeks.length - 1].week_start
        const labelEvery = 2
        return (
          <>
            <div style={{ display: 'flex', alignItems: 'flex-end', gap: 4, height: BAR_H }}>
              {weeks.map(w => {
                const cardioH = w.total > 0 ? (w.cardio / maxTotal) * BAR_H : 0
                const strengthH = w.total > 0 ? (w.strength / maxTotal) * BAR_H : 0
                return (
                  <div
                    key={w.week_start}
                    style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-end', height: BAR_H }}
                    title={`${w.week_start}: ${w.total.toLocaleString()} pts (cardio ${w.cardio.toLocaleString()} · strength ${w.strength.toLocaleString()})`}
                  >
                    <div style={{ width: '100%', maxWidth: 14, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
                      {w.strength > 0 && (
                        <div style={{
                          height: Math.max(3, strengthH),
                          background: TEAL,
                          borderTopLeftRadius: 2, borderTopRightRadius: 2,
                          transition: 'height 0.4s ease',
                        }} />
                      )}
                      {w.cardio > 0 && (
                        <div style={{
                          height: Math.max(3, cardioH),
                          background: BLUE,
                          borderTopLeftRadius: w.strength > 0 ? 0 : 2,
                          borderTopRightRadius: w.strength > 0 ? 0 : 2,
                          transition: 'height 0.4s ease',
                        }} />
                      )}
                      {w.total === 0 && (
                        <div style={{ height: 2, background: 'rgba(255,255,255,0.1)', borderRadius: 2 }} />
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
            <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
              {weeks.map((w, i) => (
                <div key={w.week_start} style={{ flex: 1, textAlign: 'center', fontSize: 9, color: DIM }}>
                  {i % labelEvery === 0 || i === weeks.length - 1 ? weekLabel(w.week_start, todayWeekStart) : ''}
                </div>
              ))}
            </div>
            <div style={{ marginTop: 10, display: 'flex', gap: 12 }}>
              <Swatch color={BLUE} label="Cardio" />
              <Swatch color={TEAL} label="Strength" />
            </div>
            <div style={{ marginTop: 8, fontSize: 10, color: DIM }}>
              Cardio = HR-zone load (Edwards). Strength = volume, scaled to match.
            </div>
          </>
        )
      })()}
    </div>
  )
}
