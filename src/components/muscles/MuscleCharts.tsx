// Charts on the Muscles screen: weekly sets for one muscle (bars) and the
// six-area balance (radar, this period vs the one before). Hand-rolled SVG
// like the rest of Insights; tap a mark for its value.

import { useState } from 'react'
import { formatSets } from '../../lib/muscles'
import { BLUE, DIM, MUTED, TEAL } from '../../theme'

const GRID = 'rgba(255,255,255,0.08)'
const PREV = 'rgba(255,255,255,0.45)'

const shortDate = (iso: string) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })

/** Weekly sets for one muscle, lifting (teal) under activities (blue) when
 *  there are any. Labels: the latest week and the tapped one. */
export function WeeklyBars({ weeks, lift, activity }: { weeks: string[]; lift: number[]; activity: number[] }) {
  const [picked, setPicked] = useState<number | null>(null)
  const W = 320
  const H = 150
  const top = 18
  const bottom = 22
  const left = 4
  const plotH = H - top - bottom
  const totals = lift.map((v, i) => v + (activity[i] ?? 0))
  const max = Math.max(10, ...totals)
  const step = (W - left * 2) / weeks.length
  const barW = Math.max(6, Math.min(18, step - 6))
  const y = (v: number) => top + plotH - (v / max) * plotH
  const show = picked ?? totals.length - 1
  // Guide at 10 sets/week (the body map's top shade).
  const guide = y(10)
  const base = top + plotH

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block', touchAction: 'manipulation' }}
      role="img" aria-label="Sets per week">
      <line x1={left} x2={W - left} y1={base} y2={base} stroke={GRID} />
      <line x1={left} x2={W - left} y1={guide} y2={guide} stroke={GRID} strokeDasharray="3 3" />
      <text x={W - left} y={guide - 4} textAnchor="end" fontSize={9} fill={DIM}>10 / week</text>
      {totals.map((v, i) => {
        const cx = left + step * i + step / 2
        const hLift = Math.max(0, base - y(lift[i]))
        const hAct = Math.max(0, base - y(activity[i] ?? 0))
        const gap = hLift > 0 && hAct > 0 ? 2 : 0
        const isShown = i === show
        const dim = picked != null && !isShown ? 0.45 : 1
        return (
          <g key={weeks[i]} onClick={() => setPicked(p => (p === i ? null : i))} style={{ cursor: 'pointer' }}>
            {/* Hit target: the full column. */}
            <rect x={cx - step / 2} y={top} width={step} height={plotH + bottom} fill="transparent" />
            {hLift > 0 && (
              <path d={hAct > 0 ? `M${cx - barW / 2} ${base} V${base - hLift} H${cx + barW / 2} V${base} Z` : roundedTop(cx - barW / 2, base - hLift, barW, hLift, Math.min(4, hLift))}
                fill={TEAL} opacity={dim} />
            )}
            {hAct > 0 && (
              <path d={roundedTop(cx - barW / 2, base - hLift - gap - hAct, barW, hAct, Math.min(4, hAct))} fill={BLUE} opacity={dim} />
            )}
            {isShown && (
              <text x={cx} y={base - hLift - gap - hAct - 5} textAnchor="middle" fontSize={11} fill="#fff" fontWeight={600}>
                {formatSets(v)}
              </text>
            )}
            {(i === 0 || i === totals.length - 1 || isShown) && (
              <text x={cx} y={H - 6} textAnchor={i === 0 ? 'start' : i === totals.length - 1 ? 'end' : 'middle'}
                dx={i === 0 ? -step / 2 + 2 : i === totals.length - 1 ? step / 2 - 2 : 0}
                fontSize={9} fill={isShown ? MUTED : DIM}>
                {shortDate(weeks[i])}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}

function roundedTop(x: number, y: number, w: number, h: number, r: number): string {
  if (h <= 0) return ''
  const rr = Math.min(r, w / 2, h)
  return `M${x} ${y + h} V${y + rr} Q${x} ${y} ${x + rr} ${y} H${x + w - rr} Q${x + w} ${y} ${x + w} ${y + rr} V${y + h} Z`
}

export interface RadarAxis { id: string; label: string; value: number; prev: number }

/** Balance across the six areas: this period (teal, filled) over the one
 *  before (dashed outline). Each axis is scaled to the larger of the two
 *  periods' biggest area, so the shapes compare honestly. */
export function BalanceRadar({ axes }: { axes: RadarAxis[] }) {
  const [picked, setPicked] = useState<string | null>(null)
  const W = 320
  const H = 236
  const cx = W / 2
  const cy = H / 2 + 2
  const R = 78
  const max = Math.max(1, ...axes.map(a => Math.max(a.value, a.prev)))
  const angle = (i: number) => -Math.PI / 2 + (i * 2 * Math.PI) / axes.length
  const pt = (i: number, v: number) => {
    const r = (v / max) * R
    return [cx + r * Math.cos(angle(i)), cy + r * Math.sin(angle(i))] as const
  }
  const poly = (key: 'value' | 'prev') => axes.map((a, i) => pt(i, a[key]).join(',')).join(' ')
  const hasPrev = axes.some(a => a.prev > 0)

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ display: 'block' }} role="img" aria-label="Sets by body area">
      {[0.25, 0.5, 0.75, 1].map(f => (
        <polygon key={f} points={axes.map((_, i) => pt(i, max * f).join(',')).join(' ')} fill="none" stroke={GRID} />
      ))}
      {axes.map((_, i) => {
        const [x, y] = pt(i, max)
        return <line key={i} x1={cx} y1={cy} x2={x} y2={y} stroke={GRID} />
      })}
      {hasPrev && <polygon points={poly('prev')} fill="none" stroke={PREV} strokeWidth={1.5} strokeDasharray="4 3" strokeLinejoin="round" />}
      <polygon points={poly('value')} fill="rgba(93,202,165,0.22)" stroke={TEAL} strokeWidth={2} strokeLinejoin="round" />
      {axes.map((a, i) => {
        const [x, y] = pt(i, a.value)
        const [lx, ly] = pt(i, max * 1.24)
        const anchor = Math.abs(lx - cx) < 4 ? 'middle' : lx > cx ? 'start' : 'end'
        const isPicked = picked === a.id
        return (
          <g key={a.id} onClick={() => setPicked(p => (p === a.id ? null : a.id))} style={{ cursor: 'pointer' }}>
            <circle cx={lx} cy={ly} r={22} fill="transparent" />
            <circle cx={x} cy={y} r={a.value > 0 ? 3.5 : 0} fill={TEAL} stroke="#1a1a1a" strokeWidth={1.5} />
            <text x={lx} y={ly - 2} textAnchor={anchor} fontSize={11} fill={isPicked ? '#fff' : MUTED}>{a.label}</text>
            <text x={lx} y={ly + 11} textAnchor={anchor} fontSize={11} fill="#fff" fontWeight={600}>
              {formatSets(a.value)}
              {isPicked && hasPrev && <tspan fill={DIM} fontWeight={400}>{` · was ${formatSets(a.prev)}`}</tspan>}
            </text>
          </g>
        )
      })}
    </svg>
  )
}
