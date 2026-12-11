import { useState, type CSSProperties } from 'react'
import { PageHeader } from '../components/PageHeader'
import { Chevron } from '../components/dashboard/CollapsibleCard'
import { CARD_BG, CARD_BORDER, LABEL, MUTED } from '../theme'
import { TIME_SLEPT_RANGE_H, type RecoveryNight, type ScoreContributor } from '../lib/recovery'

// The Sleep Report screen ('sleep-score' in App's routing), one level below
// the Recovery section's Sleep report tile: Eight Sleep's sleep score as a
// gauge plus its three contributors, laid out like Eight Sleep's own "Sleep
// Fitness Score" screen, and an About drawer (closed each visit) explaining
// the score, like the one at the bottom of theirs. Parsing lives in
// lib/recovery (tested).

interface Props {
  night: RecoveryNight
  onBack: () => void
}

const contentStyle: CSSProperties = { padding: '16px 16px 24px', color: '#fff' }
const cardStyle: CSSProperties = { background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 16 }
const gaugeWrapStyle: CSSProperties = { position: 'relative', maxWidth: 260, margin: '0 auto' }
const gaugeCenterStyle: CSSProperties = { position: 'absolute', left: 0, right: 0, bottom: 2, textAlign: 'center' }
const gaugeLabelStyle: CSSProperties = { fontSize: 11, fontWeight: 600, letterSpacing: '1.5px', color: LABEL }
const gaugeScoreStyle: CSSProperties = { fontSize: 52, fontWeight: 700, color: '#fff', lineHeight: 1.05 }
const contributorsTitleStyle: CSSProperties = {
  fontSize: 11, fontWeight: 600, letterSpacing: '0.5px', color: LABEL, marginTop: 18, marginBottom: 8,
}
const contributorStyle: CSSProperties = { background: 'rgba(255,255,255,0.04)', borderRadius: 12, padding: '12px 14px' }
const contributorTopStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8 }
const contributorNameStyle: CSSProperties = { fontSize: 15, fontWeight: 600, color: '#fff' }
const contributorPillStyle: CSSProperties = {
  fontSize: 11, color: MUTED, background: 'rgba(255,255,255,0.07)', borderRadius: 10, padding: '2px 8px',
}
const contributorPctStyle: CSSProperties = { marginLeft: 'auto', fontSize: 15, fontWeight: 600, color: '#fff' }
const contributorDescStyle: CSSProperties = { fontSize: 12, color: MUTED, marginTop: 4, lineHeight: 1.35 }
const barTrackStyle: CSSProperties = { marginTop: 10, height: 6, borderRadius: 3, background: 'rgba(255,255,255,0.08)', overflow: 'hidden' }
const GAUGE_TRACK = 'rgba(255,255,255,0.08)'
const aboutHeaderStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, width: '100%', padding: 0,
  background: 'none', border: 'none', appearance: 'none', color: '#fff', font: 'inherit', textAlign: 'left', cursor: 'pointer',
}
const aboutTitleStyle: CSSProperties = { fontSize: 16, fontWeight: 600 }
const aboutHeadingStyle: CSSProperties = { fontSize: 15, fontWeight: 600, color: '#fff', marginTop: 16, marginBottom: 4 }
const aboutTextStyle: CSSProperties = { fontSize: 14, lineHeight: 1.45, color: 'rgba(255,255,255,0.6)', margin: 0 }

const CONTRIBUTORS = [
  { key: 'timeSlept', label: 'Time slept', description: 'Total time spent asleep', color: '#C9DAFF' },
  { key: 'quality', label: 'Quality', description: 'REM sleep, deep sleep, wake episodes, and heart rate trends', color: '#6E9BFF' },
  { key: 'consistency', label: 'Consistency', description: 'Regular bedtime and wake-up schedule', color: '#2F5FBF' },
] as const

// A half circle drawn with pathLength 100, so dash lengths are score points.
const ARC = 'M 20 120 A 100 100 0 0 1 220 120'

type Part = (typeof CONTRIBUTORS)[number] & { part: ScoreContributor }

/** Each contributor fills its earned points of the arc, end to end: Eight
 *  Sleep's per-part points add up to the score. */
function arcSegments(parts: Part[]) {
  const segments: { key: string; color: string; start: number; length: number }[] = []
  let start = 0
  for (const p of parts) {
    const length = Math.min(p.part.points, 100 - start)
    segments.push({ key: p.key, color: p.color, start, length })
    start += length
  }
  return segments
}

const weightPct = (part: ScoreContributor | null, fallback: number) => Math.round((part?.weight ?? fallback) * 100)

/** What the score means and how it's built, in our words (the facts follow
 *  Eight Sleep's own explainer). Closed until tapped. */
function AboutDrawer({ night }: { night: RecoveryNight }) {
  const [open, setOpen] = useState(false)
  const [lo, hi] = TIME_SLEPT_RANGE_H
  return (
    <div style={{ ...cardStyle, marginTop: 10 }}>
      <button type="button" style={aboutHeaderStyle} aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <span style={aboutTitleStyle}>About Sleep Score</span>
        <Chevron open={open} />
      </button>
      {open && (
        <div style={{ marginTop: 12 }}>
          <p style={aboutTextStyle}>
            Eight Sleep's measure of how well you slept last night, judged against what healthy sleep looks
            like. It won't always match how rested you feel when you wake up.
          </p>
          <div style={aboutHeadingStyle}>How it's calculated</div>
          <p style={aboutTextStyle}>
            A weighted mix of three parts: Time slept ({weightPct(night.timeSlept, 0.4)}%), Quality
            ({weightPct(night.quality, 0.5)}%), and Consistency ({weightPct(night.consistency, 0.1)}%).
          </p>
          <div style={aboutHeadingStyle}>Time slept</div>
          <p style={aboutTextStyle}>
            How long you were actually asleep. {lo}–{hi} hours is the healthy range.
          </p>
          <div style={aboutHeadingStyle}>Quality</div>
          <p style={aboutTextStyle}>
            How your deep sleep, REM, and any time awake after you first fell asleep compare with healthy
            ranges for adults in general. It also checks your resting heart rate against your own 30-day
            average, as a read on how well your body recovered overnight.
          </p>
          <div style={aboutHeadingStyle}>Consistency</div>
          <p style={aboutTextStyle}>
            How far the times you fell asleep and woke up drift from your 30-day averages. Your body runs
            best on a steady schedule, which keeps its 24-hour (circadian) rhythm on track.
          </p>
        </div>
      )}
    </div>
  )
}

export function SleepScoreScreen({ night, onBack }: Props) {
  const parts: Part[] = CONTRIBUTORS.flatMap(c => {
    const part = night[c.key]
    return part ? [{ ...c, part }] : []
  })
  const segments = arcSegments(parts)
  return (
    <div className="screen active" id="screen-sleep-score">
      <PageHeader title="Sleep Report" onBack={onBack} />

      <div style={contentStyle}>
        <div style={cardStyle}>
          <div style={gaugeWrapStyle}>
            <svg viewBox="0 0 240 132" width="100%" style={{ display: 'block' }} aria-hidden="true">
              <path d={ARC} pathLength={100} fill="none" stroke={GAUGE_TRACK} strokeWidth={16} />
              {segments.map(s => s.length > 0 && (
                <path key={s.key} d={ARC} pathLength={100} fill="none" stroke={s.color} strokeWidth={16}
                  strokeDasharray={`${s.length} 100`} strokeDashoffset={-s.start} />
              ))}
            </svg>
            <div style={gaugeCenterStyle}>
              <div style={gaugeLabelStyle}>TODAY</div>
              <div style={gaugeScoreStyle}>{night.score ?? '—'}</div>
            </div>
          </div>

          {parts.length > 0 && (
            <>
              <div style={contributorsTitleStyle}>SCORE CONTRIBUTORS</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {parts.map(p => (
                  <div key={p.key} style={contributorStyle}>
                    <div style={contributorTopStyle}>
                      <span style={contributorNameStyle}>{p.label}</span>
                      <span style={contributorPillStyle}>{Math.round(p.part.weight * 100)}% of score</span>
                      <span style={contributorPctStyle}>{Math.round(p.part.score)}%</span>
                    </div>
                    <div style={contributorDescStyle}>{p.description}</div>
                    <div style={barTrackStyle}>
                      <div style={{ width: `${p.part.score}%`, height: '100%', borderRadius: 3, background: p.color }} />
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        <AboutDrawer night={night} />
      </div>
    </div>
  )
}
