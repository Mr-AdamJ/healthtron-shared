import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { CARD_BG, CARD_BORDER, DIM, DOT_GOOD, DOT_LOW, LABEL, SLEEP_STAGE_COLORS } from '../../theme'
import {
  DEEP_TARGET_PCT, REM_TARGET_PCT, TIME_SLEPT_RANGE_H,
  formatClock, formatHm, stagePct, timeSleptRange, type RecoveryNight,
} from '../../lib/recovery'
import { CHART_ROWS, chartLayout, sessionRange, type ChartLayout } from '../../lib/hypnogram'

// The Sleep data card, laid out like Eight Sleep's: deep sleep and REM for
// the day against their targets, a chart of one Pod session at a time (‹ ›
// pages to a nap), and time slept. It sits under the vitals on the
// Overnight Vitals screen, which the Dashboard's vitals tile opens. Layout
// math lives in lib/hypnogram (tested).

const cardStyle: CSSProperties = { background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 16 }
const titleStyle: CSSProperties = { fontSize: 11, fontWeight: 600, letterSpacing: '0.5px', color: LABEL, marginBottom: 12 }
const statsStyle: CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: 12 }
const statLabelStyle: CSSProperties = { fontSize: 15, fontWeight: 500, color: '#fff', marginBottom: 4 }
const statRowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }
const statValueStyle: CSSProperties = { fontSize: 20, fontWeight: 600, color: '#fff' }
const statDividerStyle: CSSProperties = { width: 1, height: 18, background: 'rgba(255,255,255,0.18)' }
const statPctStyle: CSSProperties = { fontSize: 14, fontWeight: 500, color: 'rgba(255,255,255,0.55)' }
const statSubStyle: CSSProperties = { fontSize: 12, color: DIM, marginTop: 3 }
const axisStyle: CSSProperties = { position: 'relative', height: 15, marginTop: 6, fontSize: 11 }
const pagerStyle: CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 14 }
const pagerBtnStyle: CSSProperties = {
  background: 'none', border: 'none', padding: '4px 10px', fontSize: 20, lineHeight: 1,
  color: 'rgba(255,255,255,0.6)', cursor: 'pointer', fontFamily: 'inherit',
}
const pagerLabelStyle: CSSProperties = { fontSize: 15, fontWeight: 500, color: '#fff' }
const pillStyle: CSSProperties = {
  fontSize: 13, color: 'rgba(255,255,255,0.8)', background: 'rgba(255,255,255,0.07)', borderRadius: 14, padding: '4px 10px',
}
const legendStyle: CSSProperties = {
  display: 'flex', flexWrap: 'wrap', justifyContent: 'center', columnGap: 10, rowGap: 6, marginTop: 14,
  fontSize: 11, color: 'rgba(255,255,255,0.7)', whiteSpace: 'nowrap',
}
const footerStyle: CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 18 }

const LEGEND = [
  { stage: 'awake', label: 'Sleep interruptions' },
  { stage: 'rem', label: 'REM' },
  { stage: 'light', label: 'Light' },
  { stage: 'deep', label: 'Deep' },
] as const

// Chart geometry in viewBox units: four rows, top to bottom as CHART_ROWS.
const W = 300
const ROW_H = 20
const ROW_GAP = 8
const H = CHART_ROWS.length * (ROW_H + ROW_GAP)
const rowTop = (i: number) => i * (ROW_H + ROW_GAP)
const rowMid = (i: number) => rowTop(i) + ROW_H / 2

function Dot({ good }: { good: boolean }) {
  return (
    <span
      role="img"
      aria-label={good ? 'on target' : 'off target'}
      style={{ width: 7, height: 7, borderRadius: '50%', flexShrink: 0, background: good ? DOT_GOOD : DOT_LOW }}
    />
  )
}

function StageStat({ label, s, timeSleptS, target }: { label: string; s: number | null; timeSleptS: number | null; target: number }) {
  const pct = stagePct(s, timeSleptS)
  return (
    <div>
      <div style={statLabelStyle}>{label}</div>
      <div style={statRowStyle}>
        <span style={statValueStyle}>{s != null ? formatHm(s) : '—'}</span>
        {pct != null && (
          <>
            <span style={statDividerStyle} />
            <span style={statPctStyle}>{pct}%</span>
            <Dot good={pct >= target} />
          </>
        )}
      </div>
      <div style={statSubStyle}>Over {target}%</div>
    </div>
  )
}

function Chart({ layout }: { layout: ChartLayout }) {
  const row = (stage: string) => CHART_ROWS.indexOf(stage as (typeof CHART_ROWS)[number])
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block' }} role="img" aria-label="Sleep stages through the session">
      {CHART_ROWS.map((_, i) => (
        <line key={i} x1={0} x2={W} y1={rowTop(i) + ROW_H + ROW_GAP / 2} y2={rowTop(i) + ROW_H + ROW_GAP / 2}
          stroke="rgba(255,255,255,0.08)" strokeWidth={0.6} />
      ))}
      {layout.marks.map(m => (
        <line key={m.label} x1={m.at * W} x2={m.at * W} y1={0} y2={H}
          stroke="rgba(255,255,255,0.2)" strokeWidth={0.7} strokeDasharray="2 3" />
      ))}
      {layout.blocks.map((b, i) => b.joined && (
        <line key={`j${i}`} x1={b.from * W} x2={b.from * W}
          y1={rowMid(row(layout.blocks[i - 1].stage))} y2={rowMid(row(b.stage))}
          stroke="rgba(255,255,255,0.3)" strokeWidth={0.7} />
      ))}
      {layout.blocks.map((b, i) => {
        const w = Math.max((b.to - b.from) * W, 1.2)
        return (
          <rect key={i} x={b.from * W} y={rowTop(row(b.stage))} width={w} height={ROW_H}
            rx={Math.min(3, w / 2)} fill={SLEEP_STAGE_COLORS[b.stage]} />
        )
      })}
      {layout.briefAwakenings.map((at, i) => (
        <rect key={`a${i}`} x={at * W - 0.6} y={rowTop(0)} width={1.2} height={ROW_H} fill={SLEEP_STAGE_COLORS.awake} />
      ))}
    </svg>
  )
}

/** Clock labels under the chart: the sleep start and end at the two edges,
 *  the marks between. A mark that would run into another label is hidden;
 *  that depends on the card's width, so it's measured. */
function Axis({ start, end, marks }: { start: string | null; end: string | null; marks: ChartLayout['marks'] }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const fit = () => {
      const kept: DOMRect[] = []
      // The two end labels come first in the DOM, so they always stay.
      for (const child of Array.from(el.children) as HTMLElement[]) {
        child.style.visibility = 'visible'
        const r = child.getBoundingClientRect()
        if (kept.some(k => r.left < k.right + 6 && r.right > k.left - 6)) child.style.visibility = 'hidden'
        else kept.push(r)
      }
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [start, end, marks])
  return (
    <div ref={ref} style={axisStyle}>
      {start && <span style={{ position: 'absolute', left: 0, color: '#fff' }}>{start}</span>}
      {end && <span style={{ position: 'absolute', right: 0, color: '#fff', fontWeight: 600 }}>{end}</span>}
      {marks.map(m => (
        <span key={m.label} style={{ position: 'absolute', left: `${m.at * 100}%`, transform: 'translateX(-50%)', color: DIM, whiteSpace: 'nowrap' }}>
          {m.label}
        </span>
      ))}
    </div>
  )
}

export function SleepCard({ night }: { night: RecoveryNight }) {
  const sessions = night.sessions
  const [picked, setPicked] = useState(() => Math.max(0, sessions.findIndex(s => s.main)))
  const index = Math.min(picked, sessions.length - 1)
  const session = index >= 0 ? sessions[index] : null
  const layout = useMemo(() => (session ? chartLayout(session) : null), [session])
  const range = session ? sessionRange(session) : null
  const page = (by: number) => setPicked(Math.min(Math.max(index + by, 0), sessions.length - 1))
  const slept = night.timeSleptS != null ? timeSleptRange(night.timeSleptS) : null
  const [lo, hi] = TIME_SLEPT_RANGE_H

  return (
    <div style={cardStyle}>
      <div style={titleStyle}>SLEEP DATA</div>

      <div style={statsStyle}>
        <StageStat label="Deep sleep" s={night.dayDeepS} timeSleptS={night.timeSleptS} target={DEEP_TARGET_PCT} />
        <StageStat label="REM" s={night.dayRemS} timeSleptS={night.timeSleptS} target={REM_TARGET_PCT} />
      </div>

      {session && layout && (
        <>
          <div style={{ marginTop: 18 }}>
            <Chart layout={layout} />
            <Axis
              start={session.sleepStart ? formatClock(session.sleepStart) : null}
              end={session.sleepEnd ? formatClock(session.sleepEnd) : null}
              marks={layout.marks}
            />
          </div>

          <div style={pagerStyle}>
            <button type="button" aria-label="Previous session" onClick={() => page(-1)}
              style={{ ...pagerBtnStyle, visibility: index > 0 ? 'visible' : 'hidden' }}>‹</button>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={pagerLabelStyle}>{session.main || sessions.length === 1 ? 'Sleep session' : 'Nap'}</span>
              {range && <span style={pillStyle}>{range}</span>}
            </div>
            <button type="button" aria-label="Next session" onClick={() => page(1)}
              style={{ ...pagerBtnStyle, visibility: index < sessions.length - 1 ? 'visible' : 'hidden' }}>›</button>
          </div>

          <div style={legendStyle}>
            {LEGEND.map(l => (
              <span key={l.stage} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                <span style={{ width: 9, height: 9, borderRadius: 2, background: SLEEP_STAGE_COLORS[l.stage] }} />
                {l.label}
              </span>
            ))}
          </div>
        </>
      )}

      <div style={footerStyle}>
        <span style={{ fontSize: 16, fontWeight: 500, color: '#fff' }}>Time slept</span>
        <div style={{ textAlign: 'right' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontSize: 20, fontWeight: 600, color: '#fff' }}>
            {night.timeSleptS != null ? formatHm(night.timeSleptS) : '—'}
            {slept && <Dot good={slept === 'in'} />}
          </div>
          {slept && (
            <div style={{ fontSize: 12, color: DIM, marginTop: 2 }}>
              {slept === 'in' ? 'In range' : slept === 'below' ? 'Below range' : 'Above range'} ({lo}–{hi})
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
