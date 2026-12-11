import type { CSSProperties, ReactNode } from 'react'
import { AMBER, CARD_BG, CARD_BORDER, DIM, LABEL, TEAL } from '../../theme'
import {
  cToF, formatClock, formatHm, formatLocalTime, incompleteNote,
  type RecoveryNight, type VsUsual,
} from '../../lib/recovery'
import {
  tileChevronStyle, tileLabelStyle, tileNumberStyle, tileStyle, tileTitleStyle, tileValueStyle,
} from './recoveryTiles'

// The plain stat cards of last night's recovery: Vitals on the Dashboard's
// Recovery section (tap for the Overnight Vitals screen), the rest on that screen.
// Parsing lives in lib/recovery (tested); this is layout only.

const cardStyle: CSSProperties = { background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 16 }
const cardTitleStyle: CSSProperties = { fontSize: 11, fontWeight: 600, letterSpacing: '0.5px', color: LABEL, marginBottom: 12 }
const gridStyle: CSSProperties = { display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: 12, rowGap: 14 }
const labelStyle: CSSProperties = { fontSize: 10, fontWeight: 600, letterSpacing: '0.5px', color: LABEL, marginBottom: 4 }
const valueStyle: CSSProperties = { fontSize: 16, fontWeight: 600, color: '#fff' }
const subStyle: CSSProperties = { fontSize: 11, color: DIM, marginTop: 2 }
const noteStyle: CSSProperties = {
  fontSize: 12, color: AMBER, background: 'rgba(239,159,39,0.08)',
  border: '0.5px solid rgba(239,159,39,0.3)', borderRadius: 10, padding: '8px 12px',
}

export function Stat({ label, value, sub, color }: { label: string; value: ReactNode; sub?: ReactNode; color?: string }) {
  return (
    <div>
      <div style={labelStyle}>{label}</div>
      <div style={{ ...valueStyle, color: color ?? valueStyle.color }}>{value}</div>
      {sub && <div style={subStyle}>{sub}</div>}
    </div>
  )
}

export function RecoveryCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div style={cardStyle}>
      <div style={cardTitleStyle}>{title}</div>
      {children}
    </div>
  )
}

/** Teal when the night moved the good way vs. usual, amber the other way. */
function trendColor(m: VsUsual, higherIsBetter: boolean): string | undefined {
  if (m.usual == null || m.value === m.usual) return undefined
  return (m.value > m.usual) === higherIsBetter ? TEAL : AMBER
}

const usual = (text: string | null | undefined) => (text ? `usual ${text}` : undefined)
const round1 = (n: number) => (Math.round(n * 10) / 10).toString()
const fmtF = (c: number | null) => (c == null ? '—' : `${Math.round(cToF(c))}°F`)

export function IncompleteNote({ night }: { night: RecoveryNight }) {
  const text = incompleteNote(night)
  return text ? <div style={noteStyle}>{text}</div> : null
}

// Overnight vitals lead the Recovery card, so their numbers are the biggest
// on it; the unit is set small beside the number. The Sleep report tile below
// is built from the same pieces (recoveryTiles.ts). Edge-aligned: resting HR
// lines up with the title, breathing is flush right (against the › gutter),
// and the space between the three is equal (flex space-between). That puts HRV
// a little left of center, since breathing is the widest; `1fr auto 1fr`
// would center HRV exactly but leave a wider gap on its left than its right.

/** The › of a Recovery tile; the tile is position: relative with TILE_GUTTER right padding. */
export function TileChevron() {
  return <span style={tileChevronStyle} aria-hidden="true">›</span>
}
const plainTileStyle: CSSProperties = { ...tileStyle, padding: '13px 16px 12px', cursor: 'default' }
const vitalsRowStyle: CSSProperties = { display: 'flex', justifyContent: 'space-between', gap: 8 }
const vitalUnitStyle: CSSProperties = { fontSize: 13, fontWeight: 500, marginLeft: 3 }
const vitalSubStyle: CSSProperties = { ...subStyle, fontSize: 12, whiteSpace: 'nowrap' }

function VitalStat({ label, value, unit, usualText, color, align }: {
  label: string
  value: string | null
  unit: string
  usualText: string | null
  color?: string
  align: 'left' | 'center' | 'right'
}) {
  return (
    <div style={{ textAlign: align }}>
      <div style={tileLabelStyle}>{label}</div>
      <div style={{ ...tileValueStyle, color: color ?? '#fff' }}>
        <span style={tileNumberStyle}>{value ?? '—'}</span>
        {value != null && <span style={vitalUnitStyle}>{unit}</span>}
      </div>
      {usualText && <div style={vitalSubStyle}>usual {usualText}</div>}
    </div>
  )
}

/** On the Dashboard (with `onOpen`) it's a button: tapping it opens the
 *  Overnight Vitals screen, one level deeper. That screen leads with it too,
 *  as a plain tile with no › (nothing deeper to open). */
export function VitalsCard({ night, onOpen }: { night: RecoveryNight; onOpen?: () => void }) {
  const { restingHr, hrv, breathing } = night
  const body = (
    <>
      <div style={tileTitleStyle}>OVERNIGHT VITALS</div>
      <div style={vitalsRowStyle}>
        <VitalStat label="RESTING HR" unit="bpm" align="left"
          value={restingHr ? `${Math.round(restingHr.value)}` : null}
          color={restingHr ? trendColor(restingHr, false) : undefined}
          usualText={restingHr?.usual != null ? `${Math.round(restingHr.usual)}` : null} />
        <VitalStat label="HRV" unit="ms" align="center"
          value={hrv ? `${Math.round(hrv.value)}` : null}
          color={hrv ? trendColor(hrv, true) : undefined}
          usualText={hrv?.usual != null ? `${Math.round(hrv.usual)}` : null} />
        <VitalStat label="BREATHING" unit="/min" align="right"
          value={breathing ? round1(breathing.value) : null}
          usualText={breathing?.usual != null ? round1(breathing.usual) : null} />
      </div>
    </>
  )
  if (!onOpen) return <div style={plainTileStyle}>{body}</div>
  return (
    <button type="button" onClick={onOpen} style={tileStyle} aria-label="Overnight vitals, open the overnight vitals screen">
      <TileChevron />
      {body}
    </button>
  )
}

export function LastNightCard({ night }: { night: RecoveryNight }) {
  return (
    <RecoveryCard title="LAST NIGHT">
      <div style={gridStyle}>
        <Stat label="IN BED" value={night.inBedAt ? formatClock(night.inBedAt) : '—'}
          sub={usual(night.usualBedtime && formatLocalTime(night.usualBedtime))} />
        <Stat label="FELL ASLEEP" value={night.asleepAt ? formatClock(night.asleepAt) : '—'}
          sub={night.fellAsleepS != null ? `after ${formatHm(night.fellAsleepS)}` : undefined} />
        <Stat label="WOKE UP" value={night.wokeAt ? formatClock(night.wokeAt) : '—'}
          sub={usual(night.usualWake && formatLocalTime(night.usualWake))} />
        <Stat label="OUT OF BED" value={night.outOfBedAt ? formatClock(night.outOfBedAt) : '—'}
          sub={night.gotUpS != null ? `after ${formatHm(night.gotUpS)}` : undefined} />
        <Stat label="TIME ASLEEP" value={night.asleep ? formatHm(night.asleep.value) : '—'}
          color={night.asleep ? trendColor(night.asleep, true) : undefined}
          sub={usual(night.asleep?.usual != null ? formatHm(night.asleep.usual) : null)} />
        <Stat label="TIME IN BED" value={night.inBedS != null ? formatHm(night.inBedS) : '—'} />
      </div>
    </RecoveryCard>
  )
}

export function DisturbancesCard({ night }: { night: RecoveryNight }) {
  return (
    <RecoveryCard title="DISTURBANCES">
      <div style={gridStyle}>
        <Stat label="TOSS & TURNS" value={night.tossAndTurns ?? '—'} />
        <Stat label="BRIEF AWAKENINGS" value={night.briefAwakenings ?? '—'} />
        <Stat label="SNORING" value={night.snoringS != null ? formatHm(night.snoringS) : '—'} />
        <Stat label="HEAVY SNORING" value={night.heavySnoringS != null ? formatHm(night.heavySnoringS) : '—'} />
      </div>
    </RecoveryCard>
  )
}

export function EnvironmentCard({ night }: { night: RecoveryNight }) {
  return (
    <RecoveryCard title="ENVIRONMENT">
      <div style={gridStyle}>
        <Stat label="BED TEMP" value={fmtF(night.bedTempC)} sub="average in bed" />
        <Stat label="ROOM TEMP" value={fmtF(night.roomTempC)} sub="average in bed" />
      </div>
    </RecoveryCard>
  )
}
