import { useMemo } from 'react'
import { BodyMap } from '../muscles/BodyMap'
import { SHADE_FILLS } from '../muscles/bodyShapes'
import { getHomeDateStr } from '../../lib/dates'
import { BODY_MUSCLES, formatSets, muscleLabel, periodRange, shadeFor, sumWork, type MuscleWork } from '../../lib/muscles'
import { BLUE, CARD_BG, CARD_BORDER, DIM, LABEL, MUTED, TEAL } from '../../theme'

const DAYS = 7
const TOP = 6

interface Props {
  work: MuscleWork[] | null
  error?: string | null
  onOpen: () => void
}

/** Insights' muscle heat map for the last 7 days (lifting + activities);
 *  opens the Muscles screen. */
export function MuscleTile({ work, error, onOpen }: Props) {
  const sums = useMemo(() => {
    if (!work) return null
    const { from, to } = periodRange(getHomeDateStr(), DAYS)
    return sumWork(work, from, to)
  }, [work])

  const fills = useMemo(() => {
    const f: Record<string, string> = {}
    for (const [m, t] of sums ?? []) f[m] = SHADE_FILLS[shadeFor(t.total, DAYS)]
    return f
  }, [sums])

  const top = useMemo(() => [...(sums ?? [])]
    .filter(([m, t]) => t.total > 0 && (BODY_MUSCLES as readonly string[]).includes(m))
    .sort((a, b) => b[1].total - a[1].total)
    .slice(0, TOP), [sums])
  const hasActivity = top.some(([, t]) => t.activity > 0)

  return (
    <button type="button" onClick={onOpen} style={{
      display: 'block', width: '100%', textAlign: 'left', font: 'inherit', color: 'inherit', cursor: 'pointer',
      background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 16, marginBottom: 12,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.5, color: LABEL }}>MUSCLES · LAST 7 DAYS</div>
        <span style={{ fontSize: 16, color: 'rgba(255,255,255,0.25)' }}>›</span>
      </div>
      {error && !work && <div style={{ fontSize: 12, color: MUTED }}>Couldn’t load your training.</div>}
      {!error && !work && <div style={{ fontSize: 12, color: MUTED, padding: '8px 0' }}>Loading…</div>}
      {work && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <BodyMap fills={fills} figureWidth={74} labels={false} />
          <div style={{ flex: 1, minWidth: 0 }}>
            {top.length === 0 && (
              <div style={{ fontSize: 12, color: MUTED, lineHeight: 1.45 }}>Nothing trained in the last 7 days.</div>
            )}
            {top.map(([m, t]) => (
              <div key={m} style={{ padding: '3px 0' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                  <span style={{ fontSize: 13, color: 'rgba(255,255,255,0.8)' }}>{muscleLabel(m)}</span>
                  <span style={{ fontSize: 13, color: '#fff', fontVariantNumeric: 'tabular-nums' }}>{formatSets(t.total)}</span>
                </div>
                {hasActivity && (
                  <div style={{ display: 'flex', height: 3, gap: 1, marginTop: 3, borderRadius: 2, overflow: 'hidden' }}>
                    <span style={{ flex: t.lift, background: TEAL }} />
                    <span style={{ flex: t.activity, background: BLUE }} />
                  </div>
                )}
              </div>
            ))}
            {top.length > 0 && (
              <div style={{ fontSize: 10, color: DIM, marginTop: 6 }}>
                {hasActivity ? <>sets · <span style={{ color: TEAL }}>lifting</span> + <span style={{ color: BLUE }}>activities</span></> : 'sets'}
              </div>
            )}
          </div>
        </div>
      )}
    </button>
  )
}
