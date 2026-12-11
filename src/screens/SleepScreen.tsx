import type { CSSProperties } from 'react'
import { PageHeader } from '../components/PageHeader'
import { SleepCard } from '../components/dashboard/SleepCard'
import {
  DisturbancesCard, EnvironmentCard, IncompleteNote, LastNightCard, RecoveryCard, Stat, VitalsCard,
} from '../components/dashboard/RecoveryCards'
import { DIM, SLEEP_STAGE_COLORS } from '../theme'
import { formatHm, type RecoveryNight } from '../lib/recovery'

// The Overnight Vitals screen ('sleep' in App's routing), one level below the
// Dashboard's Overnight Vitals tile: that tile again (resting HR, HRV,
// breathing), the Sleep data card (deep, REM, the hypnogram, time slept), then
// last night in detail — its timeline, stages against usual, disturbances, and
// the bed and room. The detail cards are the overnight session only; Sleep
// data's deep and REM count a nap too, as Eight Sleep's do, so the stages card
// says so.

interface Props {
  night: RecoveryNight
  onBack: () => void
}

const contentStyle: CSSProperties = { padding: '16px 16px 24px', color: '#fff', display: 'flex', flexDirection: 'column', gap: 10 }
const noteStyle: CSSProperties = { fontSize: 12, color: DIM, marginTop: -6, marginBottom: 14 }
const gridStyle: CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: 12, rowGap: 14 }

function StagesCard({ night }: { night: RecoveryNight }) {
  const parts = [
    { key: 'deep', label: 'Deep', s: night.deep?.value ?? 0, usualS: night.deep?.usual ?? null },
    { key: 'rem', label: 'REM', s: night.rem?.value ?? 0, usualS: night.rem?.usual ?? null },
    { key: 'light', label: 'Light', s: night.lightS ?? 0, usualS: null },
    { key: 'awake', label: 'Awake', s: night.awakeS ?? 0, usualS: null },
  ] as const
  const total = parts.reduce((s, p) => s + p.s, 0)
  return (
    <RecoveryCard title="SLEEP STAGES">
      <div style={noteStyle}>
        Last night{night.napS != null ? `, not counting the ${formatHm(night.napS)} nap` : ''}
      </div>
      {total <= 0 ? <div style={{ fontSize: 11, color: DIM }}>No stage data.</div> : (
        <>
          {/* Percentages are of the whole time in bed, so the four add up to 100. */}
          <div style={{ display: 'flex', height: 10, borderRadius: 5, overflow: 'hidden', marginBottom: 14 }}>
            {parts.map(p => p.s > 0 && (
              <div key={p.key} style={{ width: `${(p.s / total) * 100}%`, background: SLEEP_STAGE_COLORS[p.key] }} />
            ))}
          </div>
          <div style={gridStyle}>
            {parts.map(p => (
              <Stat
                key={p.key}
                label={p.label.toUpperCase()}
                value={
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ width: 8, height: 8, borderRadius: 2, background: SLEEP_STAGE_COLORS[p.key] }} />
                    {formatHm(p.s)}
                  </span>
                }
                sub={`${Math.round((p.s / total) * 100)}%${p.usualS != null ? ` · usual ${formatHm(p.usualS)}` : ''}`}
              />
            ))}
          </div>
        </>
      )}
    </RecoveryCard>
  )
}

export function SleepScreen({ night, onBack }: Props) {
  return (
    <div className="screen active" id="screen-sleep">
      <PageHeader title="Overnight Vitals" onBack={onBack} />

      <div style={contentStyle}>
        <IncompleteNote night={night} />
        <VitalsCard night={night} />
        <SleepCard night={night} />
        <LastNightCard night={night} />
        <StagesCard night={night} />
        <DisturbancesCard night={night} />
        <EnvironmentCard night={night} />
      </div>
    </div>
  )
}
