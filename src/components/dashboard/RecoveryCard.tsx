import type { CSSProperties } from 'react'
import { AMBER, DIM, DOT_GOOD, RED } from '../../theme'
import {
  contributorTier, formatHm, type ContributorTier, type RecoveryNight, type ScoreContributor,
} from '../../lib/recovery'
import { CollapsibleCard } from './CollapsibleCard'
import { IncompleteNote, TileChevron, VitalsCard } from './RecoveryCards'
import { tileLabelStyle, tileNumberStyle, tileStyle, tileTitleStyle, tileValueStyle } from './recoveryTiles'

// The Dashboard's Recovery card, between On Deck and Nutrition, up for the
// rest of the day: overnight vitals, then the sleep report. Each one's › opens
// its detail screen — Vitals the Overnight Vitals screen (Sleep data card with deep, REM
// and the hypnogram, then last night's timeline, stages, disturbances and
// environment), the report the Sleep Report screen. Parsing lives in
// lib/recovery (tested); this is layout only.

const wrapStyle: CSSProperties = { padding: '4px 14px 14px', display: 'flex', flexDirection: 'column', gap: 10 }
const subStyle: CSSProperties = { fontSize: 11, color: DIM, marginTop: 2 }

// ── Sleep report: tap for the Sleep Report screen ────────────────────────
// Built like the Overnight Vitals tile above it (recoveryTiles.ts): SLEEP
// REPORT across the top, then SCORE over the number on the left and its
// three contributors stacked small on the right. Keep it shorter than the
// vitals tile.

// Top-aligned so SCORE sits level with the vitals' labels above it. Roomy
// on both sides of the divider so the left half doesn't crowd.
const reportBodyStyle: CSSProperties = { display: 'flex', alignItems: 'flex-start', gap: 26 }
const summaryStackStyle: CSSProperties = {
  flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4,
  borderLeft: '0.5px solid rgba(255,255,255,0.12)', paddingLeft: 22,
}
const summaryRowStyle: CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }
const summaryLabelStyle: CSSProperties = { fontSize: 12, color: 'rgba(255,255,255,0.6)' }
const summaryValueStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 5, fontSize: 13, fontWeight: 600, color: '#fff', whiteSpace: 'nowrap',
}
const summaryNoteStyle: CSSProperties = { ...subStyle, marginTop: 0, textAlign: 'right' }

/** The value's own color says how the contributor did (tiers in lib/recovery). */
const TIER_COLORS: Record<ContributorTier, string> = { good: DOT_GOOD, fair: AMBER, low: RED }

function SummaryStat({ label, value, part, note }: { label: string; value: string; part: ScoreContributor | null; note?: string }) {
  const color = part ? TIER_COLORS[contributorTier(part)] : '#fff'
  return (
    <div>
      <div style={summaryRowStyle}>
        <span style={summaryLabelStyle}>{label}</span>
        <span style={{ ...summaryValueStyle, color }}>{value}</span>
      </div>
      {note && <div style={summaryNoteStyle}>{note}</div>}
    </div>
  )
}

const pct = (part: ScoreContributor | null) => (part ? `${Math.round(part.score)}%` : '—')

function SleepReport({ night, onOpen }: { night: RecoveryNight; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} style={tileStyle} aria-label="Sleep report, open score details">
      <TileChevron />
      <div style={tileTitleStyle}>SLEEP REPORT</div>
      <div style={reportBodyStyle}>
        <div>
          <div style={tileLabelStyle}>SCORE</div>
          <div style={{ ...tileValueStyle, color: '#fff' }}>
            <span style={tileNumberStyle}>{night.score ?? '—'}</span>
          </div>
        </div>
        <div style={summaryStackStyle}>
          <SummaryStat label="Quality" value={pct(night.quality)} part={night.quality} />
          <SummaryStat label="Consistency" value={pct(night.consistency)} part={night.consistency} />
          <SummaryStat
            label="Time slept"
            value={night.timeSleptS != null ? formatHm(night.timeSleptS) : '—'}
            part={night.timeSlept}
            note={night.napS != null ? `incl. ${formatHm(night.napS)} nap` : undefined}
          />
        </div>
      </div>
    </button>
  )
}

/** Dashboard renders this from 2 AM once last night has arrived,
 *  for the rest of the day, and owns `open` (see DashboardScreen). */
export function RecoveryCard({ night, open, onToggle, onOpenScore, onOpenSleep }: {
  night: RecoveryNight
  open: boolean
  onToggle: () => void
  onOpenScore: (night: RecoveryNight) => void
  onOpenSleep: (night: RecoveryNight) => void
}) {
  return (
    <CollapsibleCard
      label="Recovery"
      summary={night.score != null ? `Sleep score ${night.score}` : undefined}
      open={open}
      onToggle={onToggle}
    >
      <div style={wrapStyle}>
        <IncompleteNote night={night} />

        <VitalsCard night={night} onOpen={() => onOpenSleep(night)} />

        <SleepReport night={night} onOpen={() => onOpenScore(night)} />
      </div>
    </CollapsibleCard>
  )
}
