// Food scanning — what the scan screen shows, worked out from a product row.
// Pure functions (tested in foodScan.test.ts); the screen only lays them out.
//
//   Good and bad points   UK traffic-light levels for sugar, saturated fat
//                         and salt (per 100 g; drinks per 100 ml), Nutri-Score
//                         2023 points for calories, protein and fiber
//   Processing            Open Food Facts' NOVA group (1 = unprocessed …
//                         4 = ultra-processed), when it has one
//   Additives             Open Food Facts' E-codes plus a match of the
//                         ingredient text, each with every source's flags
//                         (foodFlags.ts + EFSA levels in foodAdditives.json)

import additivesJson from './foodAdditives.json'
import { FLAG_SOURCES, FOOD_ALIASES, US_NAMES, listedFlags, type FlagSourceId, type FlagTone } from './foodFlags'
import type { AltVersion, FoodSource, Per100 } from '../../supabase/functions/_shared/food.ts'

export type { AltVersion, FoodSource, Per100 }

/** A food_products row as the app reads it. */
export interface ScannedProduct {
  barcode: string
  name: string
  brand: string | null
  serving_label: string | null
  serving_g: number | null
  per_100g: Per100
  ingredients_text: string | null
  additives: string[]
  nova_group: number | null
  nutriscore_grade: string | null
  allergens: string[]
  is_beverage: boolean
  source: FoodSource
  source_date: string | null
  alt_version: AltVersion | null
  last_scanned_at?: string
  scan_count?: number
}

type AdditiveRef = [name: string, functions: string[], efsaRisk: 'high' | 'moderate' | 'none' | null, efsaUrl: string | null]
const REF = additivesJson as unknown as Record<string, AdditiveRef>

export const SOURCE_NAMES: Record<FoodSource, string> = {
  off: 'Open Food Facts',
  usda: 'USDA',
  label: 'your label photo',
}

// ── Additives ────────────────────────────────────────────────────────────

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const ALIAS_RES: [RegExp, string][] = Object.entries(FOOD_ALIASES)
  .sort(([a], [b]) => b.length - a.length)
  .map(([alias, code]) => [new RegExp(`(^|[^a-z0-9])${escapeRe(alias)}(?=$|[^a-z0-9])`, 'i'), code])

/** E-codes named in an ingredient list: label names ("red 40", "soy
 *  lecithin") and printed numbers ("E955", "INS 330"). */
export function detectAdditives(ingredients: string | null): string[] {
  if (!ingredients) return []
  const text = ingredients.toLowerCase()
  const found = new Set<string>()
  for (const [re, code] of ALIAS_RES) if (re.test(text)) found.add(code)
  for (const m of text.matchAll(/\b(?:e|ins)\s?-?(\d{3,4}[a-z]?)\b/g)) {
    const code = `e${m[1]}`
    if (REF[code]) found.add(code)
  }
  return [...found]
}

/** Tagged ∪ detected codes, with a general code dropped when a specific one
 *  is present (Open Food Facts tags lecithin as both e322 and e322i). */
export function effectiveAdditives(p: Pick<ScannedProduct, 'additives' | 'ingredients_text'>): string[] {
  const all = new Set([...p.additives, ...detectAdditives(p.ingredients_text)])
  // Caramel color: a bare "caramel color" match yields e150a; keep a more
  // specific e150b–d tag instead when Open Food Facts has one.
  if (all.has('e150a') && [...all].some(c => /^e150[bcd]$/.test(c))) all.delete('e150a')
  return [...all].filter(c => ![...all].some(o => o !== c && o.startsWith(c) && /^[a-z]+$/.test(o.slice(c.length))))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
}

const FUNCTION_NAMES: Record<string, string> = {
  colour: 'color', stabiliser: 'stabilizer', 'flavour-enhancer': 'flavor enhancer',
  'acidity-regulator': 'acidity regulator', 'raising-agent': 'leavening agent',
  'anti-caking-agent': 'anti-caking agent', 'firming-agent': 'firming agent',
  'gelling-agent': 'gelling agent', 'glazing-agent': 'glazing agent',
  'flour-treatment-agent': 'flour treatment', 'emulsifying-salts': 'emulsifying salt',
  'thickener': 'thickener', 'humectant': 'keeps it moist',
}

export interface AdditiveFlag {
  source: FlagSourceId
  sourceName: string
  url: string | null
  tone: FlagTone
  label: string
}

export interface AdditiveInfo {
  code: string
  /** "E955" */
  eNumber: string
  name: string
  functions: string[]
  flags: AdditiveFlag[]
  /** Worst tone among the flags; 'none' when no source flags it. */
  tone: 'red' | 'amber' | 'none'
}

export function additiveInfo(code: string): AdditiveInfo {
  const ref = REF[code]
  const flags: AdditiveFlag[] = []
  const efsaRisk = ref?.[2] ?? null
  if (efsaRisk === 'high' || efsaRisk === 'moderate') {
    flags.push({
      source: 'efsa', sourceName: 'EFSA', url: ref?.[3] ?? FLAG_SOURCES.efsa.url,
      tone: efsaRisk === 'high' ? 'red' : 'amber',
      label: `${efsaRisk === 'high' ? 'High' : 'Moderate'} overexposure risk · EFSA`,
    })
  }
  for (const f of listedFlags(code)) {
    flags.push({ source: f.source, sourceName: FLAG_SOURCES[f.source].name, url: FLAG_SOURCES[f.source].url, tone: f.tone, label: f.label })
  }
  // EFSA finding no overexposure risk is worth showing beside another
  // source's flag (who says what), so it's a neutral chip, not a flag.
  if (efsaRisk === 'none') {
    flags.push({ source: 'efsa', sourceName: 'EFSA', url: ref?.[3] ?? FLAG_SOURCES.efsa.url, tone: 'neutral', label: 'EFSA: no overexposure risk' })
  }
  const tone = flags.some(f => f.tone === 'red') ? 'red' : flags.some(f => f.tone === 'amber') ? 'amber' : 'none'
  const fns = (ref?.[1] ?? []).map(f => FUNCTION_NAMES[f] ?? f.replace(/-/g, ' '))
  const refName = ref?.[0]
  const eNumber = `E${code.slice(1)}`
  const name = US_NAMES[code] ?? (refName && !/^e\d/i.test(refName) ? refName : eNumber)
  return { code, eNumber, name, functions: [...new Set(fns)], flags, tone }
}

// ── Good and bad points ──────────────────────────────────────────────────

export type Level = 'low' | 'moderate' | 'high'
export type Nutrient = 'sugars' | 'sat_fat' | 'salt'

/** UK front-of-pack thresholds, [low ≤, high >], per 100 g / 100 ml. */
export const TRAFFIC_LIGHTS: Record<'food' | 'drink', Record<Nutrient, [number, number]>> = {
  food: { sugars: [5, 22.5], sat_fat: [1.5, 5], salt: [0.3, 1.5] },
  drink: { sugars: [2.5, 11.25], sat_fat: [0.75, 2.5], salt: [0.3, 0.75] },
}

export function trafficLevel(n: Nutrient, value: number, beverage: boolean): Level {
  const [low, high] = TRAFFIC_LIGHTS[beverage ? 'drink' : 'food'][n]
  return value <= low ? 'low' : value > high ? 'high' : 'moderate'
}

const DRINK_ENERGY_KJ = [30, 90, 150, 210, 240, 270, 300, 330, 360, 390]
/** Nutri-Score 2023 energy points (0–10): every 335 kJ for foods, a tighter
 *  scale for drinks. 0–1 low, 2–4 moderate, 5+ high. */
export function energyLevel(kcal: number, beverage: boolean): Level {
  const kj = kcal * 4.184
  const points = beverage ? DRINK_ENERGY_KJ.filter(t => kj > t).length : Math.min(10, Math.floor(kj / 335))
  return points <= 1 ? 'low' : points <= 4 ? 'moderate' : 'high'
}

const PROTEIN_G = [2.4, 4.8, 7.2, 9.6, 12, 14, 17]
const FIBER_G = [3.0, 4.1, 5.2, 6.3, 7.4]
/** Nutri-Score 2023 protein/fiber points → 'excellent' / 'good' / null. */
export function goodLevel(kind: 'protein' | 'fiber', value: number): 'excellent' | 'good' | null {
  const steps = kind === 'protein' ? PROTEIN_G : FIBER_G
  const points = steps.filter(t => value > t).length
  const [good, excellent] = kind === 'protein' ? [3, 5] : [2, 4]
  return points >= excellent ? 'excellent' : points >= good ? 'good' : null
}

export type RowTone = 'red' | 'amber' | 'green'
export interface PointRow {
  key: string
  label: string
  detail: string
  value: string | null
  tone: RowTone
  /** Bar under the row: segment edges and where the value sits. */
  scale?: { edges: number[]; value: number; unit: string }
}

const LEVEL_TONE: Record<Level, RowTone> = { low: 'green', moderate: 'amber', high: 'red' }
const LEVEL_WORD: Record<Level, string> = { low: 'Low', moderate: 'Moderate', high: 'High' }
/** Rounded, without trailing zeros: 0.5 → "0.5", 3.333 → "3.3", 20 → "20". */
const fmt = (v: number, dp = 1) => String(Math.round(v * 10 ** dp) / 10 ** dp)

export interface Points { negatives: PointRow[]; positives: PointRow[] }

/** The Yuka-style breakdown, per 100 g (100 ml for drinks). */
export function goodAndBad(p: ScannedProduct, additives: AdditiveInfo[]): Points {
  const neg: PointRow[] = [], pos: PointRow[] = []
  const per = p.per_100g, bev = p.is_beverage
  const push = (r: PointRow) => (r.tone === 'green' ? pos : neg).push(r)

  if (p.nova_group === 4) neg.push({ key: 'nova', label: 'Processing', detail: 'Ultra-processed (NOVA 4)', value: null, tone: 'red' })
  else if (p.nova_group === 3) neg.push({ key: 'nova', label: 'Processing', detail: 'Processed (NOVA 3)', value: null, tone: 'amber' })
  else if (p.nova_group === 1) pos.push({ key: 'nova', label: 'Processing', detail: 'Unprocessed or minimally processed', value: null, tone: 'green' })

  const flagged = additives.filter(a => a.tone !== 'none')
  if (flagged.length) {
    neg.push({
      key: 'additives', label: 'Additives',
      detail: `${flagged.length} of ${additives.length} flagged`,
      value: String(additives.length),
      tone: flagged.some(a => a.tone === 'red') ? 'red' : 'amber',
    })
  } else if (additives.length === 0 && p.ingredients_text) {
    pos.push({ key: 'additives', label: 'Additives', detail: 'None', value: null, tone: 'green' })
  } else if (additives.length) {
    pos.push({ key: 'additives', label: 'Additives', detail: `${additives.length}, none flagged`, value: String(additives.length), tone: 'green' })
  }

  const lights = TRAFFIC_LIGHTS[bev ? 'drink' : 'food']
  const nutrientRow = (key: Nutrient, label: string, v: number | null) => {
    if (v == null) return
    const level = trafficLevel(key, v, bev)
    const [lo, hi] = lights[key]
    push({
      key, label, detail: LEVEL_WORD[level], value: `${fmt(v, key === 'salt' ? 2 : 1)} g`,
      tone: LEVEL_TONE[level], scale: { edges: [0, lo, hi, hi * 2], value: v, unit: 'g' },
    })
  }
  nutrientRow('sat_fat', 'Saturated fat', per.sat_fat_g)
  nutrientRow('sugars', 'Sugar', per.sugars_g)
  nutrientRow('salt', 'Salt', per.salt_g)
  if (per.kcal != null) {
    const level = energyLevel(per.kcal, bev)
    push({ key: 'kcal', label: 'Calories', detail: LEVEL_WORD[level], value: `${Math.round(per.kcal)} kcal`, tone: LEVEL_TONE[level] })
  }
  if (!bev) {
    for (const [key, label, v] of [['protein', 'Protein', per.protein_g], ['fiber', 'Fiber', per.fiber_g]] as const) {
      if (v == null) continue
      const g = goodLevel(key, v)
      if (g) pos.push({ key, label, detail: g === 'excellent' ? 'Excellent amount' : 'Good amount', value: `${fmt(v)} g`, tone: 'green' })
    }
  }
  const order: Record<RowTone, number> = { red: 0, amber: 1, green: 2 }
  neg.sort((a, b) => order[a.tone] - order[b.tone])
  const posOrder = ['protein', 'fiber', 'nova', 'additives', 'sugars', 'sat_fat', 'salt', 'kcal']
  pos.sort((a, b) => posOrder.indexOf(a.key) - posOrder.indexOf(b.key))
  return { negatives: neg, positives: pos }
}

// ── Amounts ──────────────────────────────────────────────────────────────

export interface Amount {
  grams: number
  kcal: number | null
  protein_g: number | null
  carbs_g: number | null
  fat_g: number | null
  fiber_g: number | null
  sugars_g: number | null
}

/** Grams for a number of servings; products with no serving size count a
 *  "serving" as 100 g. */
export function gramsFor(p: Pick<ScannedProduct, 'serving_g'>, servings: number): number {
  return Math.round(servings * (p.serving_g ?? 100) * 10) / 10
}

export function amountFor(per: Per100, grams: number): Amount {
  const s = (v: number | null, dp = 1) => (v == null ? null : Math.round(v * grams / 100 * 10 ** dp) / 10 ** dp)
  return {
    grams,
    kcal: per.kcal == null ? null : Math.round(per.kcal * grams / 100),
    protein_g: s(per.protein_g),
    carbs_g: s(per.carbs_g),
    fat_g: s(per.fat_g),
    fiber_g: s(per.fiber_g),
    sugars_g: s(per.sugars_g),
  }
}

export function servingsLabel(servings: number, p: Pick<ScannedProduct, 'serving_g' | 'is_beverage'>): string {
  if (p.serving_g == null) return `${Math.round(servings * 100)} ${p.is_beverage ? 'ml' : 'g'}`
  const n = fmt(servings, 2)
  return `${n} serving${servings === 1 ? '' : 's'}`
}

export interface Targets { calories: number | null; protein_g: number | null }

/** "14% of your 142 g protein target, 7% of your 2,600 kcal." */
export function fitsYourDay(a: Amount, t: Targets): string | null {
  const parts: string[] = []
  if (a.protein_g != null && t.protein_g) parts.push(`${Math.round(a.protein_g / t.protein_g * 100)}% of your ${Math.round(t.protein_g)} g protein target`)
  if (a.kcal != null && t.calories) parts.push(`${Math.round(a.kcal / t.calories * 100)}% of your ${Math.round(t.calories).toLocaleString('en-US')} kcal`)
  return parts.length ? `${parts.join(', ')}.` : null
}

// ── Two label versions ───────────────────────────────────────────────────

const monthYear = (d: string | null) => {
  if (!d) return null
  const dt = new Date(`${d}T12:00:00`)
  return Number.isNaN(dt.getTime()) ? null : dt.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
}

/** "Two label versions found. Showing Sep 2025 (Open Food Facts). USDA's Dec
 *  2022 label: 200 kcal, 9 g fat, no sucralose." */
export function versionNote(p: ScannedProduct): string | null {
  const alt = p.alt_version
  if (!alt) return null
  const grams = p.serving_g ?? alt.serving_g ?? 100
  const mine = amountFor(p.per_100g, grams), theirs = amountFor(alt.per_100g, grams)
  const bits: string[] = []
  if (theirs.kcal != null && mine.kcal != null && theirs.kcal !== mine.kcal) bits.push(`${theirs.kcal} kcal`)
  if (theirs.protein_g != null && mine.protein_g != null && Math.abs(theirs.protein_g - mine.protein_g) >= 1) bits.push(`${fmt(theirs.protein_g, 0)} g protein`)
  if (theirs.fat_g != null && mine.fat_g != null && Math.abs(theirs.fat_g - mine.fat_g) >= 1) bits.push(`${fmt(theirs.fat_g, 0)} g fat`)
  if (theirs.carbs_g != null && mine.carbs_g != null && Math.abs(theirs.carbs_g - mine.carbs_g) >= 2) bits.push(`${fmt(theirs.carbs_g, 0)} g carbs`)
  const nowCodes = new Set(effectiveAdditives(p))
  const altCodes = new Set(detectAdditives(alt.ingredients_text))
  if (alt.ingredients_text) {
    const missing = [...nowCodes].filter(c => !altCodes.has(c) && additiveInfo(c).tone !== 'none')
    const extra = [...altCodes].filter(c => !nowCodes.has(c) && additiveInfo(c).tone !== 'none')
    for (const c of missing) bits.push(`no ${additiveInfo(c).name.toLowerCase()}`)
    for (const c of extra) bits.push(`has ${additiveInfo(c).name.toLowerCase()}`)
  }
  const shownWhen = monthYear(p.source_date)
  const altWhen = monthYear(alt.source_date)
  const showing = `Showing ${shownWhen ? `${shownWhen} ` : ''}(${SOURCE_NAMES[p.source]}).`
  const altName = alt.source === 'usda' ? 'USDA’s' : alt.source === 'off' ? 'Open Food Facts’' : 'Your'
  const tail = bits.length ? `${altName} ${altWhen ? `${altWhen} ` : ''}label: ${bits.join(', ')}.` : `${altName} ${altWhen ? `${altWhen} ` : ''}label differs slightly.`
  return `Two label versions found. ${showing} ${tail}`
}

// ── Other bits ───────────────────────────────────────────────────────────

const ALLERGEN_NAMES: Record<string, string> = {
  milk: 'Milk', nuts: 'Tree nuts', peanuts: 'Peanuts', soybeans: 'Soy', gluten: 'Gluten',
  eggs: 'Eggs', fish: 'Fish', crustaceans: 'Shellfish', molluscs: 'Molluscs',
  'sesame-seeds': 'Sesame', mustard: 'Mustard', celery: 'Celery', lupin: 'Lupin',
  'sulphur-dioxide-and-sulphites': 'Sulfites',
}
export const allergenNames = (tags: string[]) =>
  [...new Set(tags.map(t => ALLERGEN_NAMES[t] ?? t.replace(/-/g, ' ').replace(/^./, c => c.toUpperCase())))]

/** EWG keeps its Food Scores behind a browser check, so the app can't read
 *  them; this opens a search of EWG's Food Scores for the product in the
 *  user's own browser. */
export function ewgSearchUrl(p: Pick<ScannedProduct, 'name' | 'brand'>): string {
  const q = `site:ewg.org/foodscores ${p.brand ? `${p.brand} ` : ''}${p.name}`
  return `https://www.google.com/search?q=${encodeURIComponent(q)}`
}

/** One product in a logged meal (meals.items). */
export interface MealItem {
  barcode: string
  name: string
  brand: string | null
  servings: number
  grams: number
  kcal: number | null
  protein_g: number | null
  carbs_g: number | null
  fat_g: number | null
  fiber_g: number | null
  nova_group: number | null
  nutriscore_grade: string | null
  flagged_additives: string[]
}

export function mealItem(p: ScannedProduct, servings: number): MealItem {
  const a = amountFor(p.per_100g, gramsFor(p, servings))
  return {
    barcode: p.barcode,
    name: p.name,
    brand: p.brand,
    servings,
    grams: a.grams,
    kcal: a.kcal,
    protein_g: a.protein_g,
    carbs_g: a.carbs_g,
    fat_g: a.fat_g,
    fiber_g: a.fiber_g,
    nova_group: p.nova_group,
    nutriscore_grade: p.nutriscore_grade,
    flagged_additives: effectiveAdditives(p).filter(c => additiveInfo(c).tone !== 'none'),
  }
}

/** A meal row's fields from its scanned items. */
export function mealFromItems(items: MealItem[]) {
  const sum = (k: 'kcal' | 'protein_g' | 'carbs_g' | 'fat_g' | 'fiber_g') =>
    items.every(i => i[k] == null) ? null : Math.round(items.reduce((t, i) => t + (i[k] ?? 0), 0) * 10) / 10
  const name = items.length === 1 ? items[0].name : `${items[0].name} + ${items.length - 1} more`
  const description = items
    .map(i => `${fmt(i.servings, 2)} × ${i.brand ? `${i.brand} ` : ''}${i.name} (${fmt(i.grams, 0)} g)`)
    .join('; ')
  const kcal = sum('kcal')
  return {
    name: name.slice(0, 120),
    description: description.slice(0, 500),
    calories: kcal == null ? null : Math.round(kcal),
    protein_g: sum('protein_g'),
    carbs_g: sum('carbs_g'),
    fat_g: sum('fat_g'),
    fiber_g: sum('fiber_g'),
  }
}
