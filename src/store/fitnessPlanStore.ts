import { supabase, getUserId } from '../lib/supabase'
import { toDateStr, homeToday } from '../lib/dates'
import { getStravaStrengthDays, getStravaHRZoneMinutes } from '../lib/strava'
import { getEightSleepScores } from '../lib/eightSleep'
import type {
  PlanSelections, PlanGoal, WeekSnapshot, FitnessPlanRow,
  DailyMetricDay, HabitDay, ActivityDaysDay,
} from '../types/fitnessPlan'

// ── Local cache ────────────────────────────────────────────────────────────
const CACHE_KEY = 'healthtron_fitness_plan'

interface CachedPlan {
  selections: PlanSelections
  targets: Record<string, number>
  weekStart: string
  weekEnd: string
  weekNumber: number
  status: 'active' | 'completed'
  history: WeekSnapshot[]
}

// Module-level memo: getPlan() is called inside DashboardScreen's render
// body, so re-parsing localStorage on every render was wasted work. All
// mutations go through writeCache/clearCache, which keep _cache in sync.
// `_loaded` distinguishes "never read" from "read and found null".
let _cache: CachedPlan | null = null
let _loaded = false

function loadCache(): CachedPlan | null {
  if (_loaded) return _cache
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    _cache = raw ? JSON.parse(raw) : null
  } catch {
    _cache = null
  }
  _loaded = true
  return _cache
}

function writeCache(plan: CachedPlan) {
  _cache = plan
  _loaded = true
  localStorage.setItem(CACHE_KEY, JSON.stringify(plan))
}

function clearCache() {
  _cache = null
  _loaded = true
  localStorage.removeItem(CACHE_KEY)
}

/** A completed fitness_plans row as a history entry. */
function rowToSnapshot(r: FitnessPlanRow): WeekSnapshot {
  return {
    weekNumber: r.week_number,
    label: formatWeekLabel(
      new Date(r.week_start + 'T12:00:00'),
      new Date(r.week_end + 'T12:00:00'),
    ),
    goals: r.goals_snapshot ?? [],
    progress: r.goals_snapshot ? calcProgress(r.goals_snapshot) : 0,
    selected: {
      metrics: r.selected_metrics,
      behaviors: r.selected_behaviors,
      activities: r.selected_activities,
    },
  }
}

// ── Week helpers ───────────────────────────────────────────────────────────

const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

export function getWeekBounds(date: Date): { start: Date; end: Date } {
  const d = new Date(date)
  const dow = d.getDay() // 0=Sun
  const diffToMon = dow === 0 ? -6 : 1 - dow
  const mon = new Date(d)
  mon.setDate(d.getDate() + diffToMon)
  mon.setHours(0, 0, 0, 0)
  const sun = new Date(mon)
  sun.setDate(mon.getDate() + 6)
  sun.setHours(23, 59, 59, 999)
  return { start: mon, end: sun }
}

export function formatWeekLabel(start: Date, end: Date): string {
  const fmt = (d: Date) =>
    d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }).toUpperCase()
  const yr = end.getFullYear()
  return `${fmt(start)} - ${fmt(end)}, ${yr}`
}

export function getDaysLeft(end: Date): number {
  const now = homeToday()
  now.setHours(0, 0, 0, 0)
  const e = new Date(end)
  e.setHours(0, 0, 0, 0)
  return Math.min(7, Math.max(0, Math.ceil((e.getTime() - now.getTime()) / 86400000) + 1))
}

// ── Real data shape ────────────────────────────────────────────────────────

export interface WeekRealData {
  /** Eight Sleep sleep scores keyed by YYYY-MM-DD (the date the night ends) */
  sleepScores: Record<string, number>
  /** Set of YYYY-MM-DD dates with strength training */
  strengthDays: Set<string>
  /** Aggregated HR zone minutes from Strava for the week */
  hrZoneMinutes?: { highZoneMinutes: number; lowZoneMinutes: number }
}

// ── Goal generation ────────────────────────────────────────────────────────

/**
 * Build week dates array from a weekStart string.
 * Returns ['2026-03-23', '2026-03-24', …, '2026-03-29'] (Mon–Sun).
 */
export function weekDates(weekStart: string): string[] {
  const dates: string[] = []
  const d = new Date(weekStart + 'T12:00:00')
  for (let i = 0; i < 7; i++) {
    dates.push(toDateStr(d))
    d.setDate(d.getDate() + 1)
  }
  return dates
}

export function generateGoals(
  selected: PlanSelections,
  daysElapsed: number,
  seed = 42,
  targets: Record<string, number> = {},
  realData?: WeekRealData,
  weekStart?: string,
): PlanGoal[] {
  // `seed` is retained in the signature for call-site stability; the seeded
  // randomness it fed was removed when fabricated goal data was dropped (all
  // goals now derive from real Eight Sleep/Strava data or render as untracked).
  void seed
  const goals: PlanGoal[] = []
  const dates = weekStart ? weekDates(weekStart) : []

  selected.metrics.forEach(m => {
    // HR zone metrics → cumulative goals
    if (m.id === 'm4' || m.id === 'm5') {
      const targetMinutes = targets[m.id] || (m.id === 'm4' ? 30 : 120)
      const currentMinutes = realData?.hrZoneMinutes
        ? (m.id === 'm4' ? realData.hrZoneMinutes.highZoneMinutes : realData.hrZoneMinutes.lowZoneMinutes)
        : 0
      const fmtTime = (mins: number) => {
        const h = Math.floor(mins / 60)
        const mm = mins % 60
        return `${h}:${String(mm).padStart(2, '0')}:00`
      }
      goals.push({
        id: m.id, type: 'cumulative', title: m.name,
        targetValue: fmtTime(targetMinutes),
        targetMinutes,
        currentValue: fmtTime(currentMinutes),
        currentMinutes,
        activities: [],
        description: `Accumulate ${Math.floor(targetMinutes / 60)}h ${targetMinutes % 60}m in ${m.name.toLowerCase()} this week.`,
      })
      return
    }

    const metricTarget = m.hasTarget ? (targets[m.id] || 80) : 80

    const daily: DailyMetricDay[] = DAY_NAMES.map((day, i) => {
      if (i >= daysElapsed) return { day, value: null, met: null }

      // Use the real Eight Sleep score if this metric has a target
      if (m.hasTarget && dates[i]) {
        const score = realData?.sleepScores[dates[i]]
        if (score != null) {
          return { day, value: score, met: score >= metricTarget }
        }
      }
      // No real data source for this metric/day — show empty, never
      // simulated. (Non-hasTarget metrics have no wiring to real data here;
      // fabricating values would bake fictional numbers into backfilled
      // week snapshots, which are permanent.)
      return { day, value: null, met: null }
    })

    goals.push({
      id: m.id, type: 'daily_metric', title: m.name,
      target: metricTarget, daysTarget: 7,
      daysMet: daily.filter(d => d.met === true).length,
      daily,
      description: m.hasTarget
        ? `Track your ${m.name.toLowerCase()} daily to hit your target of ${metricTarget}.`
        : `Track your ${m.name.toLowerCase()} daily to hit your weekly goal.`,
    })
  })

  selected.activities.forEach(a => {
    if (a.trackDays) {
      const dayTarget = targets[a.id] || 3
      const daily: ActivityDaysDay[] = DAY_NAMES.map((day, i) => {
        if (i >= daysElapsed) {
          return { day, status: 'future' as const }
        }

        // Use real Strava strength data if available
        if (realData && dates[i]) {
          const done = realData.strengthDays.has(dates[i])
          return { day, status: done ? 'done' as const : 'rest' as const }
        }

        // Fallback: no data yet
        return { day, status: 'rest' as const }
      })
      goals.push({
        id: a.id, type: 'activity_days', title: a.name === 'Any Strength Training' ? 'Strength Training' : a.name,
        daysTarget: dayTarget,
        daysMet: daily.filter(d => d.status === 'done').length,
        daily,
        description: `Log ${dayTarget} ${a.name.toLowerCase()} workout${dayTarget !== 1 ? 's' : ''} this week.`,
      })
    } else {
      // Non-trackDays activities have no data source yet, so report 0 progress
      // rather than fabricating minutes. Backfilled snapshots are permanent —
      // simulated values would become fictional history. Matches the
      // "never simulated" convention used for sleep metrics above.
      const targetMin = targets[a.id] || 13
      goals.push({
        id: a.id, type: 'cumulative', title: a.name,
        targetValue: `0:${String(targetMin).padStart(2, '0')}:00`, targetMinutes: targetMin,
        currentValue: '0:00:00',
        currentMinutes: 0,
        activities: [],
        description: `Get more ${a.name.toLowerCase()} time this week.`,
      })
    }
  })

  selected.behaviors.forEach(b => {
    // Habits have no automated data source and no manual logging UI, so we
    // can't know which days were completed. Report every day as untracked
    // (future/upcoming) with daysMet=0 instead of inventing done/missed — a
    // backfilled snapshot would otherwise bake random history in permanently.
    const daily: HabitDay[] = DAY_NAMES.map((day, i) => ({
      day,
      status: i === daysElapsed ? 'upcoming' as const : 'future' as const,
    }))
    goals.push({
      id: b.id, type: 'habit', title: b.name,
      daysTarget: 5,
      daysMet: 0,
      daily,
    })
  })

  return goals
}

/** How far one goal is toward its target, 0–1. Overachieving caps at 1. Null
 *  for a goal with no target, which then doesn't count toward the week. */
function goalFraction(g: PlanGoal): number | null {
  const [met, target] = g.type === 'cumulative'
    ? [g.currentMinutes, g.targetMinutes]
    : [g.daysMet, g.daysTarget]
  if (!(target > 0)) return null
  return Math.min(1, Math.max(0, met / target))
}

/** Goals to save as an ended week's snapshot on a manual Roll / Adjust, from
 *  `data`: a complete read of THAT week (weekStart … weekStart + 6). Pass null
 *  when there isn't one (not loaded yet, or a source failed to read) and this
 *  returns [] — _completeWeek then leaves goals_snapshot null for
 *  backfillHistoricalGoals to rebuild from the stored data. A snapshot is
 *  permanent once written, so a partial or wrong-week one must never be. */
export function weekSnapshotGoals(
  selections: PlanSelections,
  targets: Record<string, number>,
  weekNumber: number,
  weekStart: string | undefined,
  data: WeekRealData | null,
): PlanGoal[] {
  if (!data || !weekStart) return []
  return generateGoals(selections, 7, weekNumber * 100, targets, data, weekStart)
}

/**
 * The week's "goals accomplished" percentage: the average of each goal's own
 * completion, every goal weighted equally.
 *
 * Don't pool raw units across goals (nights + minutes + sessions over their
 * targets summed the same way): a minutes goal outweighs the day-count goals
 * and its surplus pays for them, so sleep 6/7 + HR zones 24/10 min + strength
 * 1/3 would read (6+24+1)/(7+10+3) → 100%. Each goal caps at its own 100%, so
 * that week is (6/7 + 1 + 1/3) / 3 = 73%.
 *
 * 100% means every goal was met: rounding never lifts an unfinished week to it.
 */
export function calcProgress(goals: PlanGoal[]): number {
  const fractions = goals.map(goalFraction).filter((f): f is number => f !== null)
  if (!fractions.length) return 0
  const pct = Math.round((fractions.reduce((s, f) => s + f, 0) / fractions.length) * 100)
  return pct === 100 && fractions.some(f => f < 1) ? 99 : pct
}

// ── Store ──────────────────────────────────────────────────────────────────

export const fitnessPlanStore = {
  getPlan(): CachedPlan | null {
    return loadCache()
  },

  hasActivePlan(): boolean {
    const plan = loadCache()
    return !!plan && plan.status === 'active'
  },

  /** Returns the correct week date range for data queries, using current week if plan is stale. */
  getQueryDates(): { weekStart: string; weekEnd: string } | null {
    const plan = loadCache()
    if (!plan) return null
    const now = homeToday()
    const planStart = new Date(plan.weekStart + 'T00:00:00')
    const planEnd = new Date(plan.weekEnd + 'T23:59:59')
    if (now >= planStart && now <= planEnd) {
      return { weekStart: plan.weekStart, weekEnd: plan.weekEnd }
    }
    const { start, end } = getWeekBounds(now)
    return { weekStart: toDateStr(start), weekEnd: toDateStr(end) }
  },

  /**
   * Auto-roll the plan to the current week if it's more than 1 day past its weekEnd.
   * Snapshots the old week + any bridged intermediate weeks (carrying forward
   * the user's prior selections + targets) so PlanOverview's back button shows
   * a continuous history with no gaps. Goals snapshots are left null and
   * filled later by backfillHistoricalGoals from real Strava/Eight Sleep data.
   * Returns true if it rolled.
   */
  autoRollIfStale(): boolean {
    const plan = loadCache()
    if (!plan || plan.status !== 'active') return false

    const planEnd = new Date(plan.weekEnd + 'T23:59:59')
    const now = homeToday()
    // Grace period: don't auto-roll until >24h past weekEnd
    if (now.getTime() <= planEnd.getTime() + 24 * 60 * 60 * 1000) return false

    const { start: curStart, end: curEnd } = getWeekBounds(now)
    const curStartStr = toDateStr(curStart)
    // Safety: if the local plan already covers the current week (shouldn't
    // happen given the guard above), bail.
    if (plan.weekStart === curStartStr) return false

    // 1. Mark the rolled-from week completed. Its row already exists in
    // fitness_plans from _persistToSupabase. Passing [] keeps goals_snapshot
    // null so backfillHistoricalGoals can populate it from real data.
    plan.history.push({
      weekNumber: plan.weekNumber,
      label: formatWeekLabel(
        new Date(plan.weekStart + 'T12:00:00'),
        new Date(plan.weekEnd + 'T12:00:00'),
      ),
      goals: [],
      progress: 0,
      selected: { ...plan.selections },
    })
    this._completeWeek(plan.weekStart, [])

    // 2. Bridge any whole weeks between the rolled-from week and the current
    // week (e.g. user didn't open the app for 2+ weeks). Each intermediate
    // week gets a `completed` row carrying forward selections + targets.
    const bridge = new Date(plan.weekStart + 'T00:00:00')
    bridge.setDate(bridge.getDate() + 7)
    let weekNum = plan.weekNumber + 1
    while (toDateStr(bridge) < curStartStr) {
      const { start: bs, end: be } = getWeekBounds(bridge)
      const bsStr = toDateStr(bs)
      const beStr = toDateStr(be)
      this._insertCompletedWeek(bsStr, beStr, weekNum, plan.selections, plan.targets)
      plan.history.push({
        weekNumber: weekNum,
        label: formatWeekLabel(bs, be),
        goals: [],
        progress: 0,
        selected: { ...plan.selections },
      })
      bridge.setDate(bridge.getDate() + 7)
      weekNum += 1
    }

    // 3. Advance the active plan to the current week
    plan.weekStart = curStartStr
    plan.weekEnd = toDateStr(curEnd)
    plan.weekNumber = weekNum
    plan.status = 'active'

    writeCache(plan)
    this._persistToSupabase(plan)
    return true
  },

  /** Idempotent insert for bridged intermediate weeks. Never overwrites an
   *  existing row — if the user already has data for that week (e.g. a real
   *  goals_snapshot from a manual roll), it's left alone. */
  async _insertCompletedWeek(
    weekStart: string,
    weekEnd: string,
    weekNumber: number,
    selections: PlanSelections,
    targets: Record<string, number>,
  ): Promise<void> {
    const userId = await getUserId()
    if (!userId) return

    const { error } = await supabase
      .from('fitness_plans')
      .upsert({
        user_id: userId,
        week_start: weekStart,
        week_end: weekEnd,
        week_number: weekNumber,
        selected_metrics: selections.metrics,
        selected_behaviors: selections.behaviors,
        selected_activities: selections.activities,
        targets,
        status: 'completed',
      }, { onConflict: 'user_id,week_start', ignoreDuplicates: true })

    if (error) console.error('Bridge week insert error:', error.message)
  },

  getSelections(): PlanSelections {
    const plan = loadCache()
    return plan?.selections ?? { metrics: [], behaviors: [], activities: [] }
  },

  getTargets(): Record<string, number> {
    const plan = loadCache()
    return plan?.targets ?? {}
  },

  getHistory(): WeekSnapshot[] {
    const plan = loadCache()
    return plan?.history ?? []
  },

  startPlan(selections: PlanSelections, targets: Record<string, number> = {}): void {
    const { start, end } = getWeekBounds(homeToday())
    const plan: CachedPlan = {
      selections,
      targets,
      weekStart: toDateStr(start),
      weekEnd: toDateStr(end),
      weekNumber: 1,
      status: 'active',
      history: [],
    }
    writeCache(plan)
    this._persistToSupabase(plan)
  },

  rollToNextWeek(goalsSnapshot: PlanGoal[], progress: number): void {
    const plan = loadCache()
    if (!plan) return

    const weekLabel = formatWeekLabel(
      new Date(plan.weekStart + 'T12:00:00'),
      new Date(plan.weekEnd + 'T12:00:00'),
    )

    // Snapshot current week
    plan.history.push({
      weekNumber: plan.weekNumber,
      label: weekLabel,
      goals: goalsSnapshot,
      progress,
      selected: { ...plan.selections },
    })

    // Mark current as completed in Supabase
    this._completeWeek(plan.weekStart, goalsSnapshot)

    // Advance to the current week (handles stale plans that are weeks behind)
    const { start, end } = getWeekBounds(homeToday())
    plan.weekStart = toDateStr(start)
    plan.weekEnd = toDateStr(end)
    plan.weekNumber += 1
    plan.status = 'active'

    writeCache(plan)
    this._persistToSupabase(plan)
  },

  adjustPlan(goalsSnapshot: PlanGoal[], progress: number): void {
    const plan = loadCache()
    if (!plan) return

    const weekLabel = formatWeekLabel(
      new Date(plan.weekStart + 'T12:00:00'),
      new Date(plan.weekEnd + 'T12:00:00'),
    )

    plan.history.push({
      weekNumber: plan.weekNumber,
      label: weekLabel,
      goals: goalsSnapshot,
      progress,
      selected: { ...plan.selections },
    })

    this._completeWeek(plan.weekStart, goalsSnapshot)
    writeCache(plan)
  },

  startNewWeekAfterAdjust(selections: PlanSelections): void {
    const plan = loadCache()
    if (!plan) return

    const nextMon = new Date(plan.weekEnd + 'T12:00:00')
    nextMon.setDate(nextMon.getDate() + 1)
    const { start, end } = getWeekBounds(nextMon)

    plan.selections = selections
    plan.weekStart = toDateStr(start)
    plan.weekEnd = toDateStr(end)
    plan.weekNumber += 1
    plan.status = 'active'

    writeCache(plan)
    this._persistToSupabase(plan)
  },

  updateSelections(selections: PlanSelections): void {
    const plan = loadCache()
    if (!plan) return
    plan.selections = selections
    writeCache(plan)
    this._persistToSupabase(plan)
  },

  updateTargets(targets: Record<string, number>): void {
    const plan = loadCache()
    if (!plan) return
    plan.targets = targets
    writeCache(plan)
    this._persistToSupabase(plan)
  },

  isWeekExpired(): boolean {
    const plan = loadCache()
    if (!plan) return false
    const start = new Date(plan.weekStart + 'T00:00:00')
    const end = new Date(plan.weekEnd + 'T23:59:59')
    const now = homeToday()
    // Expired if past the week end, OR if current date is before the week start (stale/future plan)
    return now > end || now < start
  },

  /**
   * Rehydrate the history view:
   *   1. Fills in missing-week rows in gaps between the earliest completed
   *      week and today (handles the pre-fix case where autoRollIfStale
   *      jumped past intermediate weeks without recording them).
   *   2. Regenerates goals_snapshot for completed weeks where the snapshot
   *      is null or empty, using historical real data from Supabase.
   *   3. Writes the full history (every completed week) to the local cache.
   *
   * No edge-function sync triggers — historical days' data is already cached
   * in eight_sleep_nights + activities. Safe to call repeatedly; idempotent.
   * One read of the user's weeks serves all three steps; the table is read
   * again only after a gap week was inserted. (It used to be read three
   * times in a row, on every app open.)
   */
  async backfillHistoricalGoals(): Promise<void> {
    // Race protection for step 3 — see loadFullHistory.
    const beforeRaw = localStorage.getItem(CACHE_KEY)

    const userId = await getUserId()
    if (!userId) return

    const readWeeks = () => supabase
      .from('fitness_plans')
      .select('*')
      .eq('user_id', userId)
      .order('week_start', { ascending: true })

    let { data: allRows, error } = await readWeeks()
    if (error || !allRows) return

    // ── 1. Fill gaps between completed weeks ──────────────────────────────
    let bridged = false
    if (allRows.length > 0) {
      // Map every Monday already covered → row
      const coveredMondays = new Set(allRows.map(r => r.week_start as string))
      const earliest = new Date(allRows[0].week_start + 'T00:00:00')
      const today = homeToday()
      // Walk Monday-by-Monday from the earliest week up to (not including)
      // the current week. Any Monday with no row is a gap we fill, carrying
      // forward the most recent prior row's selections + targets.
      const cursor = new Date(earliest)
      const curMon = getWeekBounds(today).start
      while (cursor < curMon) {
        const mondayStr = toDateStr(cursor)
        if (!coveredMondays.has(mondayStr)) {
          // Find the most recent prior row (week_start < this Monday)
          // — walks backwards in the sorted list.
          let prior: typeof allRows[number] | null = null
          for (const r of allRows) {
            if ((r.week_start as string) < mondayStr) prior = r
            else break
          }
          if (prior) {
            const { start: bs, end: be } = getWeekBounds(cursor)
            await this._insertCompletedWeek(
              toDateStr(bs), toDateStr(be), (prior.week_number as number) + 1,
              {
                metrics: prior.selected_metrics,
                behaviors: prior.selected_behaviors,
                activities: prior.selected_activities,
              },
              (prior.targets ?? {}) as Record<string, number>,
            )
            bridged = true
          }
        }
        cursor.setDate(cursor.getDate() + 7)
      }
    }
    if (bridged) {
      ({ data: allRows, error } = await readWeeks())
      if (error || !allRows) return
    }

    // ── 2. Backfill goals_snapshot on completed rows that have none ───────
    const rows = (allRows as FitnessPlanRow[]).filter(r => r.status === 'completed')
    const needs = rows.filter(r =>
      !r.goals_snapshot || (Array.isArray(r.goals_snapshot) && r.goals_snapshot.length === 0)
    )

    for (const row of needs) {
      const selections: PlanSelections = {
        metrics: row.selected_metrics,
        behaviors: row.selected_behaviors,
        activities: row.selected_activities,
      }
      const total = selections.metrics.length + selections.behaviors.length + selections.activities.length
      if (total === 0) continue

      // Direct DB reads — no sync triggers for historical days. Any failed
      // read skips the week (snapshot stays null, retried next time) rather
      // than saving a permanent snapshot with that goal blank or zero.
      let realReads: [Record<string, number>, Set<string>, { highZoneMinutes: number; lowZoneMinutes: number }]
      try {
        realReads = await Promise.all([
          getEightSleepScores(row.week_start, row.week_end),
          getStravaStrengthDays(row.week_start, row.week_end),
          getStravaHRZoneMinutes(row.week_start, row.week_end),
        ])
      } catch {
        continue
      }
      const [sleepScores, strengthDays, hrZoneMinutes] = realReads

      const realData: WeekRealData = { sleepScores, strengthDays, hrZoneMinutes }
      // daysElapsed=7 → render every day of the week (it's fully past)
      const goals = generateGoals(
        selections, 7, row.week_number * 100, row.targets ?? {},
        realData, row.week_start,
      )
      if (goals.length === 0) continue

      const { error: updErr } = await supabase
        .from('fitness_plans')
        .update({ goals_snapshot: goals })
        .eq('user_id', userId)
        .eq('week_start', row.week_start)

      if (updErr) console.error('Backfill snapshot error:', updErr.message)
      else row.goals_snapshot = goals
    }

    // ── 3. Refresh the local cache so the screen sees every week ─────────
    this._writeHistory(rows, beforeRaw)
  },

  /** Load ALL completed weeks from Supabase (for history view beyond the 12-week sync window). */
  async loadFullHistory(): Promise<void> {
    // Race protection: snapshot localStorage before the async reads so a
    // concurrent mutation (sync() replacing the cache object, startPlan,
    // rollToNextWeek's in-place history push) isn't clobbered by our
    // writeback of a stale `plan` reference. Same pattern as sync() below —
    // see workoutStore.writeCache for the bug class this guards against.
    const beforeRaw = localStorage.getItem(CACHE_KEY)
    if (!loadCache()) return

    const userId = await getUserId()
    if (!userId) return

    const { data, error } = await supabase
      .from('fitness_plans')
      .select('*')
      .eq('user_id', userId)
      .eq('status', 'completed')
      .order('week_start', { ascending: true })

    if (error || !data) return
    this._writeHistory(data as FitnessPlanRow[], beforeRaw)
  },

  /** Replace the cached history with `rows` (completed weeks, oldest first),
   *  unless the plan changed since `beforeRaw` was read — the newer local
   *  state is canonical, and history refreshes on the next hydrate. */
  _writeHistory(rows: FitnessPlanRow[], beforeRaw: string | null): void {
    if (localStorage.getItem(CACHE_KEY) !== beforeRaw) return
    const plan = loadCache()
    if (!plan) return
    writeCache({ ...plan, history: rows.map(rowToSnapshot) })
  },

  // ── Supabase sync ───────────────────────────────────────────────────────

  async _persistToSupabase(plan: CachedPlan): Promise<void> {
    const userId = await getUserId()
    if (!userId) return

    // Never touch created_at (DB default handles inserts) and never touch
    // goals_snapshot here — _completeWeek owns that column. Clobbering it on
    // later updates like updateSelections / updateTargets would erase the
    // snapshot of a completed week.
    const row = {
      user_id: userId,
      week_start: plan.weekStart,
      week_end: plan.weekEnd,
      week_number: plan.weekNumber,
      selected_metrics: plan.selections.metrics,
      selected_behaviors: plan.selections.behaviors,
      selected_activities: plan.selections.activities,
      targets: plan.targets,
      status: plan.status,
    }

    const { error } = await supabase
      .from('fitness_plans')
      .upsert(row, { onConflict: 'user_id,week_start' })

    if (error) console.error('Fitness plan sync error:', error.message)
  },

  async _completeWeek(weekStart: string, goals: PlanGoal[]): Promise<void> {
    const userId = await getUserId()
    if (!userId) return

    // Empty array means "no goals captured at completion time" (the
    // autoRollIfStale path — user wasn't around to run generateGoals against
    // live real-data). Leave goals_snapshot null so backfillHistoricalGoals
    // can hydrate it from Strava/Eight Sleep later. Clobbering with [] makes the
    // week display permanently blank in PlanOverview's back-button view.
    const patch: { status: 'completed'; goals_snapshot?: PlanGoal[] } =
      goals.length > 0
        ? { status: 'completed', goals_snapshot: goals }
        : { status: 'completed' }

    const { error } = await supabase
      .from('fitness_plans')
      .update(patch)
      .eq('user_id', userId)
      .eq('week_start', weekStart)

    if (error) console.error('Complete week error:', error.message)
  },

  /** `read`: App's app-open bootstrap of the same two reads (lib/bootstrap),
   *  started in the same synchronous block as this call; when it resolves
   *  undefined, this reads them itself. */
  async sync(read?: Promise<{ active: unknown[]; completed: unknown[] } | undefined>): Promise<void> {
    // Race protection: snapshot localStorage so a concurrent startPlan /
    // rollToNextWeek / adjustPlan doesn't get clobbered by our writeback.
    // fitnessPlanStore mutators write a fresh CachedPlan to both _cache and
    // localStorage synchronously; comparing the localStorage string is
    // simpler and more reliable than comparing _cache references (which the
    // in-place plan.history.push mutations in rollToNextWeek don't change).
    // Same pattern as workoutStore.syncFromSupabase.
    const beforeRaw = localStorage.getItem(CACHE_KEY)

    const userId = await getUserId()
    if (!userId) return

    // Fetch active plan and recent completed weeks in parallel.
    // Only load the last 12 completed weeks to keep the query fast.
    const pre = await read
    const [activeResult, completedResult] = pre
      ? [{ data: pre.active, error: null }, { data: pre.completed, error: null }]
      : await Promise.all([
        supabase
          .from('fitness_plans')
          .select('*')
          .eq('user_id', userId)
          .eq('status', 'active')
          .limit(1),
        supabase
          .from('fitness_plans')
          .select('*')
          .eq('user_id', userId)
          .eq('status', 'completed')
          .order('week_start', { ascending: false })
          .limit(12),
      ])

    if (activeResult.error) { console.error('Fitness plan fetch error:', activeResult.error.message); return }
    if (completedResult.error) { console.error('Fitness plan history fetch error:', completedResult.error.message); return }

    // Abort if the user mutated the plan during our async reads — their
    // change is canonical and will resurface via _persistToSupabase on the
    // next sync. Done before any cache mutation (clearCache below also
    // counts).
    if (localStorage.getItem(CACHE_KEY) !== beforeRaw) return

    const activeData = activeResult.data ?? []
    const completedData = completedResult.data ?? []
    if (activeData.length === 0 && completedData.length === 0) { clearCache(); return }

    const activeRow = (activeData as FitnessPlanRow[])[0] ?? null
    // Reverse so oldest is first (we fetched DESC for the limit)
    const completedRows = (completedData as FitnessPlanRow[]).reverse()

    // Build history from completed rows
    const history: WeekSnapshot[] = completedRows.map(rowToSnapshot)

    if (activeRow) {
      const plan: CachedPlan = {
        selections: {
          metrics: activeRow.selected_metrics,
          behaviors: activeRow.selected_behaviors,
          activities: activeRow.selected_activities,
        },
        targets: activeRow.targets ?? {},
        weekStart: activeRow.week_start,
        weekEnd: activeRow.week_end,
        weekNumber: activeRow.week_number,
        status: 'active',
        history,
      }
      writeCache(plan)
    } else if (completedRows.length > 0) {
      // No active plan, but we have history — keep the last completed plan context
      const last = completedRows[completedRows.length - 1]
      const plan: CachedPlan = {
        selections: {
          metrics: last.selected_metrics,
          behaviors: last.selected_behaviors,
          activities: last.selected_activities,
        },
        targets: last.targets ?? {},
        weekStart: last.week_start,
        weekEnd: last.week_end,
        weekNumber: last.week_number,
        status: 'completed',
        history,
      }
      writeCache(plan)
    }
  },
}
