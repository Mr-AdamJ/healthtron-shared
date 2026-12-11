import { supabase, getUserId } from './supabase'
import { getHomeDateStr, homeDaysAgo } from './dates'
import { selectAllPages } from './paging'

const LBS_PER_KG = 2.20462

// ── Types ────────────────────────────────────────────────────────────────

export interface ProgressionPoint {
  local_date: string   // YYYY-MM-DD
  load: number         // est. 1RM in lbs (Epley) for the day's top set; bodyweight: just reps
  weight_lbs: number   // 0 for bodyweight exercises
  reps: number
  is_bodyweight: boolean
}

export interface ExerciseProgression {
  exercise_id: string
  exercise_name: string
  points: ProgressionPoint[]    // chronological, oldest first
}

export interface WeeklyVolume {
  week_start: string   // YYYY-MM-DD (Monday)
  volume: number       // sum(weight_lbs × reps) for non-bodyweight; sum(reps) for bodyweight
  sets: number
  workouts: number
}

export interface ZoneTotal {
  zone: number
  seconds: number
}

export interface WeeklyTrainingLoad {
  week_start: string   // YYYY-MM-DD (Monday)
  cardio: number       // Edwards HR-zone load from non-strength activities
  strength: number     // workout_sets volume, scaled onto the cardio session scale
  total: number        // cardio + strength
}

export type AcwrBand = 'low' | 'sweet' | 'high'

export interface TrainingLoad {
  weeks: WeeklyTrainingLoad[]
  acwr: number | null    // EWMA acute:chronic ratio; null when baseline too thin
  band: AcwrBand | null
}

// ── Helpers ──────────────────────────────────────────────────────────────

function isoWeekStart(dateStr: string): string {
  // ISO week (Monday start). Treat the date as UTC midnight to avoid TZ drift
  // — local_date is already a calendar date, not a moment in time.
  const d = new Date(dateStr + 'T00:00:00Z')
  const day = d.getUTCDay() || 7  // Sun → 7
  if (day !== 1) d.setUTCDate(d.getUTCDate() - (day - 1))
  return d.toISOString().slice(0, 10)
}

// Embedded join may return the parent row as an object OR a single-element array
// depending on PostgREST's inference of the FK relationship — handle both.
type EmbedDate = { local_date: string } | { local_date: string }[] | null
function readLocalDate(e: EmbedDate): string {
  if (!e) return ''
  if (Array.isArray(e)) return e[0]?.local_date ?? ''
  return e.local_date ?? ''
}

/** Inclusive lower bound for a fetch covering the last `weeks` ISO weeks,
 *  aligned to the current week so no row buckets into an off-chart
 *  prior week (which would silently drop data). */
function weekWindowStart(weeks: number): string {
  const todayWeek = isoWeekStart(getHomeDateStr())
  const earliest = new Date(todayWeek + 'T00:00:00Z')
  earliest.setUTCDate(earliest.getUTCDate() - (weeks - 1) * 7)
  return earliest.toISOString().slice(0, 10)
}

interface WeekBucket {
  week_start: string   // YYYY-MM-DD (Monday)
  total: number        // sum of the contributing rows' values
  days: number         // distinct calendar dates that contributed
  rows: number         // number of contributing rows
}

/** Bucket dated values into the last `weeks` ISO weeks (Monday start), aligned
 *  to the current week. Caller pre-computes each row's numeric `value`.
 *
 *  Missing-day policy: a day with no row simply doesn't contribute, and weeks
 *  with no rows come back with total=0 so the chart renders a gap rather than
 *  skipping the week. NOTE this zero-fill is only correct for SUMMED metrics —
 *  averaging across these buckets would count empty weeks as real zeros and
 *  deflate the mean. Don't reuse this for an average without changing that. */
function bucketByIsoWeek(rows: { date: string; value: number }[], weeks: number): WeekBucket[] {
  type Acc = { total: number; days: Set<string>; rows: number }
  const byWeek = new Map<string, Acc>()
  for (const r of rows) {
    if (!r.date) continue
    const ws = isoWeekStart(r.date)
    const a = byWeek.get(ws) ?? { total: 0, days: new Set<string>(), rows: 0 }
    a.total += r.value
    a.days.add(r.date)
    a.rows += 1
    byWeek.set(ws, a)
  }

  const todayWeek = isoWeekStart(getHomeDateStr())
  const out: WeekBucket[] = []
  for (let i = weeks - 1; i >= 0; i--) {
    const cursor = new Date(todayWeek + 'T00:00:00Z')
    cursor.setUTCDate(cursor.getUTCDate() - i * 7)
    const ws = cursor.toISOString().slice(0, 10)
    const a = byWeek.get(ws)
    out.push({ week_start: ws, total: a?.total ?? 0, days: a?.days.size ?? 0, rows: a?.rows ?? 0 })
  }
  return out
}

// ── Fetchers ─────────────────────────────────────────────────────────────

/** Per-exercise top set per workout, last 90 days.
 *  Score = Epley est. 1RM (`weight × (1 + reps/30)`) for weighted sets,
 *  raw reps for bodyweight (weight_kg=0). Epley keeps the line honest when
 *  the user adds weight at fewer reps — raw volume (weight × reps) ties or
 *  inverts in that case. Rows with weight_kg=NULL are excluded so partial
 *  entries don't silently aggregate as bodyweight reps. */
export async function fetchProgression(): Promise<ExerciseProgression[]> {
  const userId = await getUserId()
  if (!userId) return []

  const windowStart = homeDaysAgo(90)

  // Exercise names ride along as an embed (workout_sets.exercise_id →
  // exercises.id), saving a second round trip after this one. Paged: 90 days
  // of steady lifting passes PostgREST's 1000-row cap.
  const { data, error } = await selectAllPages((from, to) => supabase
    .from('workout_sets')
    .select('exercise_id, weight_kg, reps, set_type:metadata->>set_type, workouts!inner(local_date, user_id, deleted_at), exercises(name)')
    .eq('workouts.user_id', userId)
    .is('workouts.deleted_at', null)
    .gte('workouts.local_date', windowStart)
    .not('reps', 'is', null)
    .not('weight_kg', 'is', null)
    .order('id')
    .range(from, to))

  // Throw rather than return []: the tile keeps its stored copy on a failed
  // read, and must never store the failure as "no sets logged".
  if (error) throw new Error(`Progression read failed: ${error.message}`)

  type Row = {
    exercise_id: string
    weight_kg: number | null
    reps: number | null
    set_type: string | null
    workouts: EmbedDate
    exercises: { name: string } | { name: string }[] | null
  }
  // Warm-ups never count toward progression, volume or load.
  const rows = ((data ?? []) as unknown as Row[]).filter(r => r.set_type !== 'warmup')
  const idToName = new Map<string, string>()
  for (const r of rows) {
    const ex = Array.isArray(r.exercises) ? r.exercises[0] : r.exercises
    if (ex?.name) idToName.set(r.exercise_id, ex.name)
  }

  // Per (exercise_id, date), keep the highest weight × reps.
  const best = new Map<string, ProgressionPoint>()
  for (const r of rows) {
    const date = readLocalDate(r.workouts)
    if (!date) continue
    const w_kg = r.weight_kg ?? 0   // null already filtered; coalesce is for type-narrowing only
    const reps = r.reps ?? 0
    if (reps <= 0) continue
    // is_bodyweight is decided on the RAW kg value so 0.05 kg (typo, rounds
    // to 0 lbs) still counts as a weighted set, not bodyweight.
    const is_bodyweight = w_kg <= 0
    const weight_lbs = is_bodyweight ? 0 : Math.round(w_kg * LBS_PER_KG * 10) / 10
    const load = is_bodyweight ? reps : weight_lbs * (1 + reps / 30)
    const key = `${r.exercise_id}|${date}`
    const cur = best.get(key)
    if (!cur || load > cur.load) {
      best.set(key, { local_date: date, load, weight_lbs, reps, is_bodyweight })
    }
  }

  const byEx = new Map<string, ProgressionPoint[]>()
  for (const [key, point] of best) {
    const ex_id = key.split('|')[0]
    const list = byEx.get(ex_id) ?? []
    list.push(point)
    byEx.set(ex_id, list)
  }

  const result: ExerciseProgression[] = []
  for (const [ex_id, points] of byEx) {
    points.sort((a, b) => a.local_date.localeCompare(b.local_date))
    result.push({
      exercise_id: ex_id,
      exercise_name: idToName.get(ex_id) ?? ex_id,
      points,
    })
  }
  // Surface most-tracked exercises first so the user sees their staples
  result.sort((a, b) => b.points.length - a.points.length)
  return result
}

/** Sum of weight × reps grouped by ISO week, last N weeks (default 12).
 *  Bodyweight reps contribute as reps-only (a 20-rep set adds 20 to volume).
 *  Rows with weight_kg=NULL are excluded so partial entries don't count.
 *
 *  CAVEAT: bodyweight reps and weighted lb·reps are summed onto one scale, so a
 *  20-rep bodyweight set (+20) and a 100 lb × 10 set (+1000) live in the same
 *  number. Validate against real data before reading too much into the absolute
 *  value. Currently unused by the UI — kept as the source for a future tile.
 *  Reads workout_sets directly (not daily_summaries) to stay current-day fresh. */
export async function fetchWeeklyVolume(weeks = 12): Promise<WeeklyVolume[]> {
  const userId = await getUserId()
  if (!userId) return []

  const windowStart = weekWindowStart(weeks)
  const { data, error } = await selectAllPages((from, to) => supabase
    .from('workout_sets')
    .select('weight_kg, reps, set_type:metadata->>set_type, workouts!inner(local_date, user_id, deleted_at)')
    .eq('workouts.user_id', userId)
    .is('workouts.deleted_at', null)
    .gte('workouts.local_date', windowStart)
    .not('reps', 'is', null)
    .not('weight_kg', 'is', null)
    .order('id')
    .range(from, to))

  if (error || !data) return []

  type Row = {
    weight_kg: number | null
    reps: number | null
    set_type: string | null
    workouts: EmbedDate
  }
  const rows: { date: string; value: number }[] = []
  for (const r of data as unknown as Row[]) {
    if (r.set_type === 'warmup') continue
    const date = readLocalDate(r.workouts)
    const w_kg = r.weight_kg ?? 0
    const reps = r.reps ?? 0
    if (!date || reps <= 0) continue
    // is_bodyweight pivots on RAW kg so a 0.05 kg typo doesn't get rounded
    // into a bodyweight contribution.
    const is_bodyweight = w_kg <= 0
    const weight_lbs = is_bodyweight ? 0 : Math.round(w_kg * LBS_PER_KG * 10) / 10
    rows.push({ date, value: is_bodyweight ? reps : weight_lbs * reps })
  }

  return bucketByIsoWeek(rows, weeks).map(b => ({
    week_start: b.week_start,
    volume: Math.round(b.total),
    sets: b.rows,        // one row per logged set
    workouts: b.days,    // distinct calendar days with sets (not session count)
  }))
}

// Activities whose load comes from workout_sets (strength volume), not HR zones.
// Excluded from the cardio component so a lift isn't counted twice.
//
// Keyed on the canonical activity_type_id, NOT a provider's raw sport vocabulary.
// Strava's spelling ('WeightTraining', 'Workout') matches only Strava's rows;
// another provider's lift ("Traditional Strength Training") would then be
// counted twice (once as Edwards HR load here, once as set volume below).
// activity_type_id is assigned at ingest for every provider.
const STRENGTH_TYPE_ID = 'strength_training'

// Tilt the strength↔cardio balance. 1 = a median lift session ≈ a median cardio
// session in points (balanced). Raise above 1 to let strength dominate.
const STRENGTH_BIAS = 1

function median(xs: number[]): number {
  if (xs.length === 0) return 0
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** Edwards' summated-HR-zone load: Σ (zone# × minutes_in_zone), zones 1–5.
 *  Built from the same `hr_zones` array the HR Zone tile renders. */
function edwardsLoad(zones: Array<{ zone: number; seconds: number }> | null): number {
  if (!Array.isArray(zones)) return 0
  let load = 0
  for (const z of zones) {
    if (!z || z.zone < 1 || z.zone > 5) continue
    load += z.zone * ((z.seconds ?? 0) / 60)
  }
  return load
}

/** Composite weekly training load, last N weeks: a cardio component (Edwards
 *  HR-zone load from non-strength activities) plus a strength component
 *  (workout_sets volume). Both come from Apple-Watch-sourced data with full
 *  coverage, so unlike Oura MET this counts lifting and is immune to ring-wear.
 *
 *  The two live on very different raw scales (HR-load ~hundreds/wk vs volume
 *  ~tens-of-thousands), so strength volume is scaled by the ratio of the median
 *  cardio session to the median strength session — i.e. a typical lift ≈ a
 *  typical cardio session in points (see STRENGTH_BIAS). The scale is derived
 *  from the rendered window so all bars in one chart are mutually consistent. */
export async function fetchWeeklyTrainingLoad(weeks = 12): Promise<TrainingLoad> {
  const EMPTY: TrainingLoad = { weeks: [], acwr: null, band: null }
  const userId = await getUserId()
  if (!userId) return EMPTY
  const windowStart = weekWindowStart(weeks)

  // Both reads at once; neither depends on the other. Throw on a failed
  // read (see fetchProgression). No provider filter, like fetchHRZoneTime:
  // every provider's hr_zones use the same _shared/hrZones boundaries, and
  // the Strava backfill adopts another provider's copy of the same workout
  // instead of storing a second row, so nothing is counted twice. (A
  // strava-only filter would drop workouts only another provider recorded.)
  const [
    { data: actData, error: actErr },
    { data: setData, error: setErr },
  ] = await Promise.all([
    supabase
      .from('activities')
      .select('local_date, activity_type_id, hr_zones')
      .eq('user_id', userId)
      .is('deleted_at', null)
      .gte('local_date', windowStart),
    // Paged (see fetchProgression); activities stay far below the cap.
    selectAllPages((from, to) => supabase
      .from('workout_sets')
      .select('weight_kg, reps, set_type:metadata->>set_type, workouts!inner(id, local_date, user_id, deleted_at)')
      .eq('workouts.user_id', userId)
      .is('workouts.deleted_at', null)
      .gte('workouts.local_date', windowStart)
      .not('reps', 'is', null)
      .not('weight_kg', 'is', null)
      .order('id')
      .range(from, to)),
  ])
  if (actErr) throw new Error(`Training load read failed: ${actErr.message}`)
  if (setErr) throw new Error(`Training load read failed: ${setErr.message}`)

  // ── Cardio: Edwards HR-zone load from non-strength activities ──

  type Act = {
    local_date: string
    activity_type_id: string | null
    hr_zones: Array<{ zone: number; seconds: number }> | null
  }
  const cardioRows: { date: string; value: number }[] = []
  const cardioSessions: number[] = []
  for (const a of (actData ?? []) as Act[]) {
    if (!a.local_date || a.activity_type_id === STRENGTH_TYPE_ID) continue
    const load = edwardsLoad(a.hr_zones)
    if (load <= 0) continue
    cardioRows.push({ date: a.local_date, value: load })
    cardioSessions.push(load)
  }

  // ── Strength: volume (weight_lbs × reps; bodyweight as reps) from sets ──

  type Embed = { id: string; local_date: string }
  type SetRow = { weight_kg: number | null; reps: number | null; set_type: string | null; workouts: Embed | Embed[] | null }
  const strengthRows: { date: string; value: number }[] = []
  const perWorkout = new Map<string, number>()  // workout_id → volume, for session medians
  for (const r of (setData ?? []) as unknown as SetRow[]) {
    if (r.set_type === 'warmup') continue
    const w = Array.isArray(r.workouts) ? r.workouts[0] : r.workouts
    const date = w?.local_date ?? ''
    const reps = r.reps ?? 0
    const w_kg = r.weight_kg ?? 0
    if (!date || reps <= 0) continue
    const is_bodyweight = w_kg <= 0
    const weight_lbs = is_bodyweight ? 0 : Math.round(w_kg * LBS_PER_KG * 10) / 10
    const value = is_bodyweight ? reps : weight_lbs * reps
    strengthRows.push({ date, value })
    if (w?.id) perWorkout.set(w.id, (perWorkout.get(w.id) ?? 0) + value)
  }

  // ── Calibrate strength onto the cardio scale ──
  const cTyp = median(cardioSessions)
  const sTyp = median([...perWorkout.values()])
  const k = (cTyp > 0 && sTyp > 0)
    ? (cTyp / sTyp) * STRENGTH_BIAS         // balanced: median lift ≈ median cardio
    : (sTyp > 0 ? (100 / sTyp) * STRENGTH_BIAS : 1)  // no cardio to anchor to → ~100/session

  // ── Bucket each component into the same weeks, then combine ──
  const cardioWk = bucketByIsoWeek(cardioRows, weeks)
  const strengthWk = bucketByIsoWeek(strengthRows, weeks)
  const weeklyOut: WeeklyTrainingLoad[] = cardioWk.map((c, i) => {
    const cardio = Math.round(c.total)
    const strength = Math.round((strengthWk[i]?.total ?? 0) * k)
    return { week_start: c.week_start, cardio, strength, total: cardio + strength }
  })

  // ── ACWR via EWMA on a DAILY composite series ──
  // Daily load (rest days = 0) is required so the exponential averages decay
  // correctly. λ = 2/(N+1): acute N=7, chronic N=28. Over ~12 weeks the chronic
  // EWMA is ~3 time-constants deep, so the zero seed has washed out (<1%).
  const dailyLoad = new Map<string, number>()
  for (const r of cardioRows) dailyLoad.set(r.date, (dailyLoad.get(r.date) ?? 0) + r.value)
  for (const r of strengthRows) dailyLoad.set(r.date, (dailyLoad.get(r.date) ?? 0) + r.value * k)

  const LAMBDA_ACUTE = 2 / (7 + 1)
  const LAMBDA_CHRONIC = 2 / (28 + 1)
  // Below this chronic (points/day) the baseline is too thin for the ratio to
  // mean anything — a single session would swing it wildly, so we show nothing.
  const MIN_CHRONIC = 3

  let acute = 0
  let chronic = 0
  const cursor = new Date(windowStart + 'T00:00:00Z')
  const end = new Date(getHomeDateStr() + 'T00:00:00Z')
  while (cursor <= end) {
    const load = dailyLoad.get(cursor.toISOString().slice(0, 10)) ?? 0
    acute = load * LAMBDA_ACUTE + acute * (1 - LAMBDA_ACUTE)
    chronic = load * LAMBDA_CHRONIC + chronic * (1 - LAMBDA_CHRONIC)
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }

  let acwr: number | null = null
  let band: AcwrBand | null = null
  if (chronic >= MIN_CHRONIC) {
    acwr = Math.round((acute / chronic) * 100) / 100
    band = acwr < 0.8 ? 'low' : acwr <= 1.3 ? 'sweet' : 'high'
  }

  return { weeks: weeklyOut, acwr, band }
}

/** HR zone seconds summed across all activities in the last `days`.
 *
 *  No provider filter: every provider whose heart-rate samples the app gets is
 *  zoned at ingest with the SAME `_shared/hrZones` boundaries this tile
 *  renders, so the rows are directly comparable, and a filter would only hide
 *  a workout. Each row also stores its own hr_zones_max_hr_snapshot if a
 *  future provider ever needs normalizing. */
export async function fetchHRZoneTime(days = 7): Promise<ZoneTotal[]> {
  const userId = await getUserId()
  if (!userId) return []
  const since = homeDaysAgo(days - 1)  // inclusive of `days` calendar days

  const { data, error } = await supabase
    .from('activities')
    .select('hr_zones, local_date')
    .eq('user_id', userId)
    .is('deleted_at', null)
    .gte('local_date', since)

  if (error) throw new Error(`HR zone read failed: ${error.message}`)

  const totals = new Map<number, number>()
  for (let z = 1; z <= 5; z++) totals.set(z, 0)
  for (const row of (data ?? []) as { hr_zones: Array<{ zone: number; seconds: number }> | null }[]) {
    if (!Array.isArray(row.hr_zones)) continue
    for (const z of row.hr_zones) {
      totals.set(z.zone, (totals.get(z.zone) ?? 0) + (z.seconds ?? 0))
    }
  }
  return Array.from(totals.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([zone, seconds]) => ({ zone, seconds }))
}
