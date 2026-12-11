import { supabase, ensureUser } from '../lib/supabase'
import { PLAN_KEY, withoutObsoleteProfileKeys } from '../lib/workoutPlan'
import { TZ_KEY } from '../lib/dates'
import { applyServer, beforeRead, loadedFlag, markEdited, markSent, oneAtATime, unsentOf } from '../lib/settingsSync'

const MT_KEY = 'healthtron_macro_targets'
const PI_KEY = 'healthtron_personal_info'
const FP_KEY = 'healthtron_fitness_profile'

// Per-field user overrides — empty string means "use formula value"
export interface MacroTargets {
  calories: string  // kcal override
  protein: string   // g override
  carbs: string     // g override
  fat: string       // g override
  fiber: string     // g manual only (no formula)
}

export const MACRO_DEFAULTS: MacroTargets = {
  calories: '',
  protein: '',
  carbs: '',
  fat: '',
  fiber: '',
}

export type Goal = 'fat_loss' | 'recomp' | 'maintenance' | 'muscle_gain' | 'performance'

export const GOAL_LABELS: Record<Goal, string> = {
  fat_loss: 'Fat loss',
  recomp: 'Body recomposition',
  maintenance: 'Maintenance',
  muscle_gain: 'General muscle gain',
  performance: 'Athletic performance',
}

export interface FormulaMacros {
  bmr: number
  tdee: number
  calories: number
  protein_g: number
  fat_g: number
  carbs_g: number
  formulaName: string
  adjustmentLabel: string
  goalLabel: string
  insightText: string
  proteinPerLb: string
}

export function loadMacroTargets(): MacroTargets {
  try {
    const raw = localStorage.getItem(MT_KEY)
    if (raw) {
      const stored = JSON.parse(raw)
      // Migrate from old format (calMode/kcalManual) if needed
      const result: MacroTargets = { ...MACRO_DEFAULTS }
      if (stored.calories !== undefined) result.calories = stored.calories
      else if (stored.kcalManual) result.calories = stored.kcalManual
      if (stored.protein !== undefined) result.protein = stored.protein
      if (stored.carbs !== undefined) result.carbs = stored.carbs
      if (stored.fat !== undefined) result.fat = stored.fat
      if (stored.fiber !== undefined) result.fiber = stored.fiber
      return result
    }
  } catch { /* corrupted localStorage */ }
  return { ...MACRO_DEFAULTS }
}

export function saveMacroTargets(t: MacroTargets): void {
  localStorage.setItem(MT_KEY, JSON.stringify(t))
}

/** Clear all macro overrides so the formula recalculates from scratch */
export function clearMacroOverrides(): void {
  saveMacroTargets({ calories: '', protein: '', fat: '', carbs: '', fiber: '' })
}

function calcAge(dob: string): number {
  const birth = new Date(dob)
  const now = new Date()
  let age = now.getFullYear() - birth.getFullYear()
  const m = now.getMonth() - birth.getMonth()
  if (m < 0 || (m === 0 && now.getDate() < birth.getDate())) age--
  return age
}

export type FormulaResult =
  | (FormulaMacros & { ok: true })
  | { ok: false; reason: string }

export function calculateFormulaMacros(): FormulaResult {
  try {
    const raw = localStorage.getItem(PI_KEY)
    if (!raw) return { ok: false, reason: 'Add your personal info in Settings to calculate targets.' }
    const info = JSON.parse(raw)

    const ft = parseFloat(info.heightFt)
    const ins = parseFloat(info.heightIn)
    const lbs = parseFloat(info.weightLbs)
    if (!info.dateOfBirth) return { ok: false, reason: 'Date of birth is required to estimate metabolic rate.' }
    if (isNaN(lbs)) return { ok: false, reason: 'Weight is required to calculate macro targets.' }
    if (isNaN(ft)) return { ok: false, reason: 'Height is required to calculate macro targets.' }

    const heightCm = (ft * 12 + (isNaN(ins) ? 0 : ins)) * 2.54
    if (heightCm <= 0) return { ok: false, reason: 'Height must be greater than zero.' }
    const wt = lbs * 0.453592

    const age = calcAge(info.dateOfBirth)
    if (age < 15 || age > 90) return { ok: false, reason: 'Age must be between 15 and 90 for accurate calculations.' }

    const isMale = info.biologicalSex !== 'Female'
    const bf = parseFloat(info.bodyFatPct)
    const hasBF = !isNaN(bf) && bf > 3 && bf < 65
    const lbm = hasBF ? wt * (1 - bf / 100) : null
    const hasResistance = info.hasResistance !== 'no'
    const isEndurance = info.isEndurance === 'yes'
    const goal: Goal = info.goal ?? 'maintenance'

    // ── BMR (tiered by available data and age) ────────────────
    let bmr: number
    let formulaName: string

    if (hasBF && hasResistance) {
      bmr = 500 + (22 * lbm!)
      formulaName = 'Cunningham 1980'
    } else if (hasBF) {
      bmr = 370 + (21.6 * lbm!)
      formulaName = 'Katch–McArdle'
    } else if (age < 30 || age >= 60) {
      if (isMale) {
        if (age < 30) bmr = (14.4 * wt) + (3.13 * heightCm) + 113
        else if (age < 60) bmr = (11.4 * wt) + (5.41 * heightCm) - 137
        else bmr = (11.4 * wt) + (5.41 * heightCm) - 256
      } else {
        if (age < 30) bmr = (10.4 * wt) + (6.15 * heightCm) - 282
        else if (age < 60) bmr = (8.18 * wt) + (5.02 * heightCm) - 11.6
        else bmr = (8.52 * wt) + (4.21 * heightCm) + 10.7
      }
      formulaName = 'Oxford/Henry'
    } else {
      bmr = isMale
        ? (10 * wt) + (6.25 * heightCm) - (5 * age) + 5
        : (10 * wt) + (6.25 * heightCm) - (5 * age) - 161
      formulaName = 'Mifflin–St Jeor'
    }

    // ── TDEE: BMR × activity level ───────────────────────────
    // An estimate: no connected source measures daily burn.
    const multipliers: Record<string, number> = {
      'Sedentary': 1.2, 'Lightly active': 1.375, 'Moderately active': 1.55,
      'Very active': 1.725, 'Extremely active': 1.9,
    }
    const tdee = bmr * (multipliers[info.activityLevel] ?? 1.55)

    // ── Goal-based calorie target ─────────────────────────────
    const calMultipliers: Record<Goal, number> = {
      fat_loss: 0.80, recomp: 0.95, maintenance: 1.0,
      muscle_gain: 1.12, performance: 1.05,
    }
    const targetCals = tdee * (calMultipliers[goal] ?? 1.0)

    let adjustmentLabel: string
    if (goal === 'maintenance') adjustmentLabel = '0 kcal'
    else if (goal === 'fat_loss') adjustmentLabel = `−${Math.round(tdee * 0.20).toLocaleString()} kcal`
    else if (goal === 'recomp') adjustmentLabel = `−${Math.round(tdee * 0.05).toLocaleString()} kcal`
    else if (goal === 'muscle_gain') adjustmentLabel = `+${Math.round(tdee * 0.12).toLocaleString()} kcal`
    else adjustmentLabel = `+${Math.round(tdee * 0.05).toLocaleString()} kcal`

    // ── Protein ───────────────────────────────────────────────
    const protRef = hasBF ? lbm! : wt
    let protMin: number, protMax: number
    if (goal === 'fat_loss') {
      protMin = hasBF && bf < 15 ? 2.3 : 1.8
      protMax = hasBF && bf < 15 ? 3.1 : 2.4
    } else if (goal === 'recomp') {
      protMin = 1.8; protMax = 2.4
    } else if (goal === 'maintenance') {
      protMin = 1.2; protMax = 1.6
    } else if (goal === 'muscle_gain') {
      protMin = 1.6; protMax = 2.2
    } else {
      protMin = isEndurance ? 1.2 : 1.6
      protMax = isEndurance ? 1.6 : 2.0
    }
    const protein_g = Math.round(protRef * ((protMin + protMax) / 2))

    // ── Fat & Carbs ───────────────────────────────────────────
    const fat_g = Math.max(Math.round((targetCals * 0.25) / 9), 40)
    const carbs_g = Math.max(Math.round((targetCals - protein_g * 4 - fat_g * 9) / 4), 0)

    // ── Goal-specific insight ─────────────────────────────────
    const proteinPerLb = (protein_g / lbs).toFixed(2)
    let insightText: string
    if (goal === 'fat_loss') {
      const wkLoss = ((tdee - targetCals) * 7 / 7700 * 2.205).toFixed(1)
      insightText = `Expected rate: ~${wkLoss} lbs/week at this deficit. Protein at ${proteinPerLb} g/lb to preserve lean mass. If losing more than 1% of bodyweight per week, add ~200 kcal from carbs.`
    } else if (goal === 'recomp') {
      insightText = `Recomposition works best for beginners, those returning from a break, or higher body fat individuals. High protein (${proteinPerLb} g/lb) drives muscle synthesis while the small deficit handles fat loss. Judge progress by how clothes fit — not scale weight alone.`
    } else if (goal === 'maintenance') {
      insightText = `Protein at ${proteinPerLb} g/lb supports muscle retention. If weight trends consistently up or down over 2–3 weeks, adjust by ±150 kcal via carbs.`
    } else if (goal === 'muscle_gain') {
      const wkGain = ((targetCals - tdee) * 7 / 7700 * 2.205).toFixed(1)
      insightText = `Expected rate: ~${wkGain} lbs/week at this surplus. Protein at ${proteinPerLb} g/lb covers the ISSN upper confidence interval. If gaining more than 0.5% of bodyweight per week, trim ~200 kcal from carbs to limit excess fat gain.`
    } else {
      insightText = isEndurance
        ? `Carbohydrates are the primary fuel for endurance work — scale carbs up by 0.25–0.5 g/lb if training volume increases. Protein at ${proteinPerLb} g/lb for recovery.`
        : `Protein at ${proteinPerLb} g/lb supports muscle repair and power output. Scale carbs up on high-volume training days. Adjust total calories to maintain stable bodyweight unless a deliberate surplus or deficit is intended.`
    }

    return {
      ok: true as const,
      bmr: Math.round(bmr),
      tdee: Math.round(tdee),
      calories: Math.round(targetCals),
      protein_g,
      fat_g,
      carbs_g,
      formulaName,
      adjustmentLabel,
      goalLabel: GOAL_LABELS[goal],
      insightText,
      proteinPerLb,
    }
  } catch { return { ok: false, reason: 'Could not calculate macro targets. Check your personal info.' } }
}

// Effective targets: user override if set, otherwise formula value
export interface EffectiveTargets {
  calories: number | null
  protein_g: number | null
  carbs_g: number | null
  fat_g: number | null
  fiber_g: number | null
}

export function getEffectiveTargets(): EffectiveTargets {
  const overrides = loadMacroTargets()
  const result = calculateFormulaMacros()
  const formula = result.ok ? result : null

  function resolve(override: string, formulaVal: number | null): number | null {
    const n = parseFloat(override)
    if (!isNaN(n) && n > 0) return n
    return formulaVal
  }

  // Default fiber target: 25g (women) / 38g (men) per USDA guidelines
  let fiberDefault: number | null = null
  try {
    const pi = localStorage.getItem(PI_KEY)
    if (pi) {
      const info = JSON.parse(pi)
      fiberDefault = info.biologicalSex === 'Female' ? 25 : 38
    }
  } catch { /* ignore */ }

  return {
    calories: resolve(overrides.calories, formula?.calories ?? null),
    protein_g: resolve(overrides.protein, formula?.protein_g ?? null),
    carbs_g: resolve(overrides.carbs, formula?.carbs_g ?? null),
    fat_g: resolve(overrides.fat, formula?.fat_g ?? null),
    fiber_g: resolve(overrides.fiber, fiberDefault),
  }
}

export function macroSettingsSub(): string {
  try {
    const eff = getEffectiveTargets()
    const parts: string[] = []
    if (eff.protein_g) parts.push(`PRO ${Math.round(eff.protein_g)}g`)
    if (eff.carbs_g) parts.push(`CARB ${Math.round(eff.carbs_g)}g`)
    if (eff.calories) parts.push(`${Math.round(eff.calories).toLocaleString()} kcal`)
    return parts.length > 0 ? parts.join(' · ') : 'Protein, carbs, fat & calories'
  } catch { return 'Protein, carbs, fat & calories' }
}

// ── Supabase sync ──────────────────────────────────────────────────────────

export interface UserSettingsRead {
  data: {
    personal_info: Record<string, unknown> | null
    macro_targets: Record<string, unknown> | null
    fitness_profile: unknown
    workout_plan: unknown
    bedtime_items: unknown
    tz?: string | null
    updated_at?: string | null
  } | null
  error: { message: string } | null
}

/**
 * Read the user's user_settings row: every column a store syncs from, so the
 * app open reads the row once (App.syncAll hands the same read to
 * syncUserSettings and bedtimeStore.sync). A first login has no row yet;
 * create it here, before any caller's column-level .update() — which would
 * otherwise silently no-op.
 */
export async function fetchUserSettingsRow(): Promise<UserSettingsRead> {
  const user = await ensureUser()
  const { data, error } = await supabase
    .from('user_settings')
    .select('personal_info, macro_targets, fitness_profile, workout_plan, bedtime_items, tz, updated_at')
    .eq('user_id', user.id)
    .maybeSingle()
  if (!error && !data) {
    // Also how a read that wasn't really signed in shows itself: it finds no
    // row and gets no error, but it can't create one either.
    const created = await supabase
      .from('user_settings')
      .upsert({ user_id: user.id }, { onConflict: 'user_id', ignoreDuplicates: true })
    return { data, error: created.error }
  }
  return { data, error }
}

const COLUMN_KEYS = {
  personal_info: PI_KEY,
  macro_targets: MT_KEY,
  fitness_profile: FP_KEY,
  workout_plan: PLAN_KEY,
  /** The home time zone (lib/dates). */
  tz: TZ_KEY,
} as const

export type SettingsColumn = keyof typeof COLUMN_KEYS
const COLUMNS = Object.keys(COLUMN_KEYS) as SettingsColumn[]

/** Set once syncUserSettings has read the row (see lib/settingsSync). */
export const userSettingsLoaded = loadedFlag()

const upload = oneAtATime()

/** Save these user_settings columns from the device's copy. Name only what
 *  the user just changed: the device's copy of the others may be older than
 *  the server's. Earlier edits that didn't upload go along. A column the
 *  device has no copy of is never sent. */
export async function persistUserSettings(...columns: SettingsColumn[]): Promise<void> {
  if (!userSettingsLoaded.get()) {
    console.error('user_settings not saved: the server copy has not been read yet')
    return
  }
  markEdited(columns.map(c => COLUMN_KEYS[c]))
  return upload(() => sendSettings(columns))
}

async function sendSettings(columns: SettingsColumn[]): Promise<void> {
  const user = await ensureUser()

  // Read after the await: the latest values, in step with updated_at.
  const patch: Record<string, unknown> = {}
  const sent: Record<string, string> = {}
  for (const column of COLUMNS) {
    const key = COLUMN_KEYS[column]
    if (!columns.includes(column) && unsentOf([key]).length === 0) continue
    const raw = localStorage.getItem(key)
    if (!raw) continue
    const value = JSON.parse(raw)
    patch[column] = column === 'fitness_profile' ? withoutObsoleteProfileKeys(value) : value
    sent[key] = raw
  }
  if (Object.keys(patch).length === 0) return

  const { error } = await supabase
    .from('user_settings')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('user_id', user.id)

  if (error) { console.error('user_settings sync error:', error.message); return }
  markSent(sent)
}

/** Fetch personal info + macro targets from Supabase → localStorage. Call on login.
 *  `read` is a fetchUserSettingsRow() started in the same synchronous block
 *  as this call (so no save can land between the read and the snapshot
 *  below); without it, this reads the row itself. */
export async function syncUserSettings(read?: Promise<UserSettingsRead>): Promise<void> {
  // Race protection: a key saved while the read is out (or whose upload was
  // still going when it started) keeps the user's copy. See applyServer.
  const before = COLUMNS.map(c => beforeRead(COLUMN_KEYS[c]))

  const { data, error } = await (read ?? fetchUserSettingsRow())

  if (error) { console.error('user_settings fetch error:', error.message); return }

  const unsent = data
    ? COLUMNS.filter((c, i) => applyServer(COLUMN_KEYS[c], before[i], data[c], data.updated_at))
    : unsentOf(COLUMNS.map(c => COLUMN_KEYS[c]))
  userSettingsLoaded.set()
  if (unsent.length > 0) upload(() => sendSettings([])).catch(console.error)
}
