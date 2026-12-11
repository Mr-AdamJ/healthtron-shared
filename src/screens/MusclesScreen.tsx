// Muscles (Insights → Muscles): which muscles your training worked — lifting
// sets plus activities (swims, rides, runs…) counted as set-equivalents.
// Body heat map + sets per muscle for a period, each muscle's weekly sets,
// and the balance across six areas vs the period before. Counting:
// lib/muscles (lifting) and lib/activityMuscles (activities).

import { useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { PageHeader } from '../components/PageHeader'
import { BodyMap } from '../components/muscles/BodyMap'
import { SHADE_FILLS } from '../components/muscles/bodyShapes'
import { BalanceRadar, WeeklyBars } from '../components/muscles/MuscleCharts'
import { getHomeDateStr } from '../lib/dates'
import {
  BODY_MUSCLES, MUSCLE_AREAS, PERIODS, SHADE_STEPS, formatSets, muscleLabel, periodRange,
  setsPerArea, shadeFor, sumWork, totalsOf, weekStarts, weeklyWork,
  type MuscleTotal, type MuscleWork, type Period,
} from '../lib/muscles'
import { BLUE, CARD_BG, CARD_BORDER, DIM, LABEL, MUTED, TEAL } from '../theme'

const WEEKS = 12

interface Props {
  work: MuscleWork[] | null
  error?: string | null
  /** The activity read failed — the charts show lifting only. */
  activitiesFailed?: boolean
  onBack: () => void
  /** Open the library filtered to a muscle. */
  onBrowse: (muscle: string) => void
}

const card: CSSProperties = { background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 16, marginBottom: 12 }
const ZERO: MuscleTotal = { lift: 0, activity: 0, total: 0 }

function Card({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  return (
    <div style={card}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 12, gap: 8 }}>
        <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.5, color: LABEL }}>{title}</div>
        {right}
      </div>
      {children}
    </div>
  )
}

function Segmented<T extends string>({ options, value, onChange }: { options: Array<{ id: T; label: string }>; value: T; onChange: (v: T) => void }) {
  return (
    <div role="tablist" style={{ display: 'flex', background: 'rgba(255,255,255,0.06)', borderRadius: 10, padding: 3 }}>
      {options.map(o => (
        <button key={o.id} role="tab" aria-selected={o.id === value} type="button" onClick={() => onChange(o.id)} style={{
          flex: 1, border: 'none', borderRadius: 8, padding: '7px 0', font: 'inherit', fontSize: 13, cursor: 'pointer',
          background: o.id === value ? 'rgba(255,255,255,0.14)' : 'transparent',
          color: o.id === value ? '#fff' : MUTED, fontWeight: o.id === value ? 600 : 400,
        }}>{o.label}</button>
      ))}
    </div>
  )
}

const Swatch = ({ color, label }: { color: string; label: string }) => (
  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
    <span style={{ width: 8, height: 8, borderRadius: 2, background: color, display: 'inline-block' }} />{label}
  </span>
)

export function MusclesScreen({ work, error, activitiesFailed, onBack, onBrowse }: Props) {
  const [period, setPeriod] = useState<Period>(PERIODS[1])
  const [include, setInclude] = useState<'all' | 'lift'>('all')
  const [selected, setSelected] = useState<string | null>(null)
  const today = getHomeDateStr()

  const items = useMemo(() => (work ?? []).filter(w => include === 'all' || w.source === 'lift'), [work, include])
  const hasActivityWork = (work ?? []).some(w => w.source === 'activity')

  const { per, prev } = useMemo(() => {
    const r = periodRange(today, period.days)
    return { per: sumWork(items, r.from, r.to), prev: sumWork(items, r.prevFrom, r.prevTo) }
  }, [items, period, today])

  const ranked = useMemo(() => (BODY_MUSCLES as readonly string[])
    .map(m => ({ m, t: per.get(m) ?? ZERO, was: prev.get(m)?.total ?? 0 }))
    .filter(r => r.t.total > 0 || r.was > 0)
    .sort((a, b) => b.t.total - a.t.total || b.was - a.was), [per, prev])
  const max = Math.max(1, ...ranked.map(r => r.t.total))
  const showSplit = include === 'all' && ranked.some(r => r.t.activity > 0)

  const fills = useMemo(() => {
    const f: Record<string, string> = {}
    for (const [m, t] of per) f[m] = SHADE_FILLS[shadeFor(t.total, period.days)]
    return f
  }, [per, period])

  const weeks = useMemo(() => weekStarts(today, WEEKS), [today])
  const weekly = useMemo(() => weeklyWork(items, weeks), [items, weeks])
  // Muscles trained in the 12 weeks, most sets first (so the chart's muscle
  // is the first chip).
  const weeklyMuscles = (BODY_MUSCLES as readonly string[])
    .map(m => {
      const row = weekly.get(m)
      return { m, n: row ? row.lift.reduce((s, v, i) => s + v + row.activity[i], 0) : 0 }
    })
    .filter(r => r.n > 0)
    .sort((a, b) => b.n - a.n)
    .map(r => r.m)
  const chartMuscle = selected && weeklyMuscles.includes(selected) ? selected : weeklyMuscles[0] ?? null
  const chartRow = chartMuscle ? weekly.get(chartMuscle) : undefined
  const chartHasActivity = !!chartRow && chartRow.activity.some(v => v > 0)

  const areas = useMemo(() => {
    const now = setsPerArea(totalsOf(per))
    const before = setsPerArea(totalsOf(prev))
    return MUSCLE_AREAS.map(a => ({ id: a.id, label: a.label, value: now.get(a.id) ?? 0, prev: before.get(a.id) ?? 0 }))
  }, [per, prev])

  const pick = (m: string) => setSelected(s => (s === m ? null : m))
  const sel = selected ? per.get(selected) ?? ZERO : null

  return (
    <div className="screen active" id="screen-muscles">
      <PageHeader title="Muscles" onBack={onBack} />
      <div style={{ padding: '12px 16px 20px' }}>
        <div style={{ marginBottom: 8 }}>
          <Segmented options={PERIODS.map(p => ({ id: p.id, label: p.label }))} value={period.id} onChange={id => setPeriod(PERIODS.find(p => p.id === id)!)} />
        </div>
        {hasActivityWork && (
          <div style={{ marginBottom: 12 }}>
            <Segmented options={[{ id: 'all', label: 'Lifting + activities' }, { id: 'lift', label: 'Lifting only' }]} value={include} onChange={setInclude} />
          </div>
        )}

        {error && !work && <div style={{ ...card, fontSize: 13, color: MUTED }}>Couldn’t load your training. Try again later.</div>}
        {!error && !work && <div style={{ ...card, fontSize: 13, color: MUTED }}>Loading…</div>}

        {work && (
          <>
            <Card title={`SETS PER WEEK · LAST ${period.label.toUpperCase()}`}>
              <BodyMap fills={fills} figureWidth={128} onMuscle={pick} selected={selected} />
              <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 10, marginTop: 14, flexWrap: 'wrap' }}>
                {SHADE_STEPS.map((s, i) => (
                  <span key={s.label} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11, color: MUTED }}>
                    <span style={{ width: 10, height: 10, borderRadius: 3, background: SHADE_FILLS[i + 1] }} />{s.label}
                  </span>
                ))}
                <span style={{ fontSize: 11, color: DIM }}>sets / week</span>
              </div>
              {selected && sel && (
                <div style={{ marginTop: 12, textAlign: 'center', fontSize: 13, color: '#fff' }}>
                  {muscleLabel(selected)} · {formatSets(sel.total)} sets
                  {sel.activity > 0 && include === 'all' && (
                    <span style={{ color: DIM }}> ({formatSets(sel.lift)} lifting · {formatSets(sel.activity)} activities)</span>
                  )}
                  <button type="button" onClick={() => onBrowse(selected)} style={linkBtn}>Exercises ›</button>
                </div>
              )}
            </Card>

            <Card title="SETS PER MUSCLE" right={<span style={{ fontSize: 11, color: DIM }}>vs previous {period.label}</span>}>
              {showSplit && (
                <div style={{ display: 'flex', gap: 12, fontSize: 11, color: MUTED, marginTop: -4, marginBottom: 8 }}>
                  <Swatch color={TEAL} label="Lifting" /><Swatch color={BLUE} label="Activities" />
                </div>
              )}
              {ranked.length === 0 && <div style={{ fontSize: 13, color: MUTED }}>Nothing trained in this period.</div>}
              {ranked.map(r => {
                const diff = r.t.total - r.was
                return (
                  <button key={r.m} type="button" onClick={() => pick(r.m)} style={{
                    display: 'grid', gridTemplateColumns: '84px 1fr 34px 40px', alignItems: 'center', gap: 8,
                    width: '100%', padding: '6px 0', background: 'none', border: 'none', font: 'inherit', cursor: 'pointer', textAlign: 'left',
                  }}>
                    <span style={{ fontSize: 13, color: r.m === selected ? '#fff' : 'rgba(255,255,255,0.8)', fontWeight: r.m === selected ? 600 : 400 }}>{muscleLabel(r.m)}</span>
                    <span style={{ height: 8, borderRadius: 4, background: 'rgba(255,255,255,0.06)', overflow: 'hidden', display: 'flex', gap: r.t.lift > 0 && r.t.activity > 0 ? 2 : 0 }}>
                      <span style={{ display: 'block', height: '100%', width: `${(r.t.lift / max) * 100}%`, background: TEAL }} />
                      <span style={{ display: 'block', height: '100%', width: `${(r.t.activity / max) * 100}%`, background: BLUE }} />
                    </span>
                    <span style={{ fontSize: 13, color: '#fff', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{formatSets(r.t.total)}</span>
                    <span style={{ fontSize: 11, color: DIM, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                      {Math.abs(diff) < 0.25 ? '–' : `${diff > 0 ? '+' : '−'}${formatSets(Math.abs(diff))}`}
                    </span>
                  </button>
                )
              })}
              <div style={{ fontSize: 10, color: DIM, marginTop: 10, lineHeight: 1.5 }}>
                A lifting set counts 1 for the exercise’s main muscle and ½ for each secondary muscle; warm-ups don’t count.
                {include === 'all' && ' Activities count about 1 set per 10 minutes for the muscles the sport works (more in hard heart-rate zones, at most 6 per muscle). Tag strokes on a swim to refine it.'}
                {activitiesFailed && ' Activities couldn’t load, so this is lifting only.'}
              </div>
            </Card>

            <Card title={`WEEKLY SETS${chartMuscle ? ` · ${muscleLabel(chartMuscle).toUpperCase()}` : ''}`} right={
              chartHasActivity && include === 'all'
                ? <span style={{ display: 'inline-flex', gap: 10, fontSize: 11, color: MUTED }}><Swatch color={TEAL} label="Lifting" /><Swatch color={BLUE} label="Activities" /></span>
                : <span style={{ fontSize: 11, color: DIM }}>12 weeks</span>
            }>
              {weeklyMuscles.length === 0 && <div style={{ fontSize: 13, color: MUTED }}>Nothing trained in the last 12 weeks.</div>}
              {chartMuscle && chartRow && (
                <>
                  <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 10, marginBottom: 4, scrollbarWidth: 'none' }}>
                    {weeklyMuscles.map(m => (
                      <button key={m} type="button" onClick={() => setSelected(m)} style={{
                        flex: '0 0 auto', border: 'none', borderRadius: 14, padding: '5px 11px', font: 'inherit', fontSize: 12, cursor: 'pointer',
                        background: m === chartMuscle ? TEAL : 'rgba(255,255,255,0.07)',
                        color: m === chartMuscle ? '#0d0d0d' : 'rgba(255,255,255,0.75)', fontWeight: m === chartMuscle ? 600 : 400,
                      }}>{muscleLabel(m)}</button>
                    ))}
                  </div>
                  <WeeklyBars key={`${chartMuscle}|${include}`} weeks={weeks} lift={chartRow.lift} activity={chartRow.activity} />
                </>
              )}
            </Card>

            <Card title="BALANCE" right={
              <span style={{ display: 'inline-flex', gap: 10, fontSize: 11, color: MUTED }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ width: 12, height: 2, background: TEAL, display: 'inline-block' }} />This {period.label}
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                  <span style={{ width: 12, borderTop: '2px dashed rgba(255,255,255,0.45)', display: 'inline-block' }} />Before
                </span>
              </span>
            }>
              <BalanceRadar axes={areas} />
            </Card>
          </>
        )}
      </div>
    </div>
  )
}

const linkBtn: CSSProperties = {
  marginLeft: 10, background: 'none', border: 'none', color: BLUE, font: 'inherit', fontSize: 13, cursor: 'pointer', padding: 0,
}
