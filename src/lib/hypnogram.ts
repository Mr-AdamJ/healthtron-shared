// Layout for the Sleep card's chart (a hypnogram), drawn like Eight Sleep's:
// one row per stage, a block per stretch of that stage, from getting into bed
// to the end of the session's timeline. Positions are fractions 0–1 of the
// chart width, so the component only scales them. Pure, so it's tested.
//
// Matched against Eight Sleep's app: the axis runs from the session start
// (getting into bed) to the end of its stage timeline, is labelled with the
// sleep start and end, marks every other hour (1, 3 and 5 AM on a usual
// night), and the thin lines in the top row are the brief awakenings.

import { homeOffsetMs } from './dates'
import { formatClock, type SleepSession, type SleepStage } from './recovery'

export type ChartStage = Exclude<SleepStage, 'out'>

/** Top to bottom, as Eight Sleep stacks them. */
export const CHART_ROWS: readonly ChartStage[] = ['awake', 'rem', 'light', 'deep']

export interface ChartBlock {
  stage: ChartStage
  from: number
  to: number
  /** Directly follows the previous block (no time out of bed between), so
   *  the line steps from that block's row into this one. */
  joined: boolean
}

export interface ChartLayout {
  blocks: ChartBlock[]
  /** Brief awakenings, drawn as thin lines in the top row. */
  briefAwakenings: number[]
  /** Clock marks between the two ends, e.g. 1:00 AM, 3:00 AM, 5:00 AM. */
  marks: { at: number; label: string }[]
}

const HOUR_MS = 3_600_000

export function chartLayout(session: SleepSession): ChartLayout | null {
  const start = Date.parse(session.start)
  const totalMs = session.stages.reduce((sum, st) => sum + st.s, 0) * 1000
  if (!Number.isFinite(start) || totalMs <= 0) return null
  const end = start + totalMs
  const at = (ms: number) => (ms - start) / totalMs

  const blocks: ChartBlock[] = []
  let t = start
  let afterGap = true
  for (const st of session.stages) {
    const from = t
    t += st.s * 1000
    if (st.stage === 'out') { afterGap = true; continue }
    blocks.push({ stage: st.stage, from: at(from), to: at(t), joined: !afterGap })
    afterGap = false
  }

  const briefAwakenings = session.briefAwakenings
    .map(iso => Date.parse(iso))
    .filter(ms => ms >= start && ms <= end)
    .map(at)

  // Every 2 hours on a night, hourly on a long nap, every half hour on a
  // short one; none closer than half a step to either end, where the end
  // labels sit. Rounded on the home clock, not on UTC: some zones are half an
  // hour off it.
  const span = end - start
  const step = span >= 5 * HOUR_MS ? 2 * HOUR_MS : span >= 2 * HOUR_MS ? HOUR_MS : HOUR_MS / 2
  const unit = Math.min(step, HOUR_MS)
  const offset = homeOffsetMs(start)
  const marks: ChartLayout['marks'] = []
  for (let ms = Math.ceil((start + step / 2 + offset) / unit) * unit - offset; ms <= end - step / 2; ms += step) {
    marks.push({ at: at(ms), label: formatClock(new Date(ms).toISOString()) })
  }

  return { blocks, briefAwakenings, marks }
}

/** "11:24–6:40 AM", as Eight Sleep labels a session. */
export function sessionRange(session: SleepSession): string | null {
  if (!session.sleepStart || !session.sleepEnd) return null
  return `${formatClock(session.sleepStart).replace(/\s?[AP]M$/, '')}–${formatClock(session.sleepEnd)}`
}
