// Food scanning — pure pieces of the barcode lookup. No I/O and no Deno
// globals, so vitest can import it (src/lib/foodProduct.test.ts).
//
// A scan's barcode is looked up in two free databases at once:
//   Open Food Facts   world.openfoodfacts.org — crowdsourced, no key; brings
//                     ingredients, additive E-codes, NOVA group, Nutri-Score
//   USDA FoodData Central  api.nal.usda.gov — manufacturer-submitted US
//                     labels (Branded Foods, matched on gtinUpc); needs a free
//                     api.data.gov key in the USDA_API_KEY secret
// and the newer label wins (recipes change). The other one is kept as
// alt_version when it disagrees, so the app can say "two label versions".
// When neither has the product, the app photographs the label and fromLabel
// builds the row from what Gemini read.

export const OFF_API = 'https://world.openfoodfacts.org/api/v2/product'
export const USDA_API = 'https://api.nal.usda.gov/fdc/v1/foods/search'
// Open Food Facts asks API clients to identify themselves; no contact details
// are sent (it's a personal app).
export const OFF_USER_AGENT = 'HealthTRON/1.0 (personal app)'
export const OFF_FIELDS = [
  'code', 'product_name', 'product_name_en', 'generic_name', 'brands', 'serving_size',
  'serving_quantity', 'serving_quantity_unit', 'nutriments', 'ingredients_text',
  'ingredients_text_en', 'additives_tags', 'nova_group', 'nutriscore_grade',
  'allergens_tags', 'categories_tags', 'last_modified_t',
].join(',')

/** Cached rows older than this are refreshed from upstream on the next scan. */
export const CACHE_DAYS = 30

export interface Per100 {
  kcal: number | null
  protein_g: number | null
  carbs_g: number | null
  sugars_g: number | null
  fat_g: number | null
  sat_fat_g: number | null
  fiber_g: number | null
  salt_g: number | null
}

export type FoodSource = 'off' | 'usda' | 'label'

export interface AltVersion {
  source: FoodSource
  source_date: string | null
  serving_g: number | null
  per_100g: Per100
  ingredients_text: string | null
}

/** A food_products row as the function writes it (user_id added at upsert). */
export interface FoodProduct {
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
  upstream: Record<string, unknown>
}

const EMPTY_PER100: Per100 = {
  kcal: null, protein_g: null, carbs_g: null, sugars_g: null,
  fat_g: null, sat_fat_g: null, fiber_g: null, salt_g: null,
}

// ── Barcodes ─────────────────────────────────────────────────────────────

/** GS1 mod-10 check: the last digit of any GTIN. */
export function hasValidCheckDigit(digits: string): boolean {
  if (!/^\d{8,14}$/.test(digits)) return false
  const body = digits.slice(0, -1)
  let sum = 0
  for (let i = 0; i < body.length; i++) {
    // Weights alternate 3,1,3,… starting from the digit next to the check digit.
    const d = Number(body[body.length - 1 - i])
    sum += i % 2 === 0 ? d * 3 : d
  }
  return (10 - (sum % 10)) % 10 === Number(digits[digits.length - 1])
}

/** UPC-E (8 digits: number system, 6 data digits, check) → UPC-A (12). */
export function expandUpcE(upce: string): string | null {
  if (!/^[01]\d{7}$/.test(upce)) return null
  const ns = upce[0], d = upce.slice(1, 7), check = upce[7]
  const [d1, d2, d3, d4, d5, d6] = d
  let body: string
  switch (d6) {
    case '0': case '1': case '2': body = `${d1}${d2}${d6}0000${d3}${d4}${d5}`; break
    case '3': body = `${d1}${d2}${d3}00000${d4}${d5}`; break
    case '4': body = `${d1}${d2}${d3}${d4}00000${d5}`; break
    default: body = `${d1}${d2}${d3}${d4}${d5}0000${d6}`
  }
  const upca = `${ns}${body}${check}`
  return hasValidCheckDigit(upca) ? upca : null
}

/** Any scanned or typed barcode → GTIN-13 (the food_products key), or null
 *  when it isn't a valid retail barcode. `format` is the scanner's hint
 *  ('upc_e' / 'ean_8' are both 8 digits). */
export function normalizeBarcode(input: string, format?: string): string | null {
  const digits = (input ?? '').replace(/\D/g, '')
  if (digits.length === 8) {
    if (format === 'upc_e') {
      const upca = expandUpcE(digits)
      return upca ? `0${upca}` : null
    }
    return hasValidCheckDigit(digits) ? digits.padStart(13, '0') : null
  }
  if (digits.length === 12) return hasValidCheckDigit(digits) ? `0${digits}` : null
  if (digits.length === 13) return hasValidCheckDigit(digits) ? digits : null
  if (digits.length === 14 && digits.startsWith('0')) {
    return hasValidCheckDigit(digits) ? digits.slice(1) : null
  }
  return null
}

/** Codes to try upstream, most likely first: Open Food Facts stores US
 *  products as 13 digits but some as 12; USDA's gtinUpc is usually 12. */
export function lookupCodes(gtin13: string): string[] {
  const codes = [gtin13]
  if (gtin13.startsWith('0')) codes.push(gtin13.slice(1))
  if (gtin13.startsWith('00000')) codes.push(gtin13.slice(5)) // EAN-8
  return codes
}

// ── Helpers ──────────────────────────────────────────────────────────────

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}
const round = (v: number | null, dp = 2): number | null =>
  v == null ? null : Math.round(v * 10 ** dp) / 10 ** dp
const str = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() ? v.trim() : null
const stripLang = (tags: unknown): string[] =>
  Array.isArray(tags) ? tags.filter((t): t is string => typeof t === 'string').map(t => t.replace(/^[a-z]{2}:/, '')) : []

/** "CHOCOLATE PEANUT BUTTER PROTEIN BARS" → "Chocolate Peanut Butter Protein
 *  Bars" (USDA sends brand-owner text in capitals). Mixed-case text is kept. */
export function tidyCase(s: string | null): string | null {
  if (!s) return s
  if (s !== s.toUpperCase()) return s
  return s.toLowerCase().replace(/(^|[\s(/&-])([a-z])/g, (_, p, c) => p + c.toUpperCase())
}

/** Ingredient text in capitals → sentence case, for reading. */
function tidyIngredients(s: string | null): string | null {
  if (!s) return s
  if (s !== s.toUpperCase()) return s
  const lower = s.toLowerCase()
  return lower.charAt(0).toUpperCase() + lower.slice(1)
}

function toDate(v: unknown): string | null {
  if (typeof v === 'number' && v > 0) return new Date(v * 1000).toISOString().slice(0, 10)
  if (typeof v !== 'string') return null
  const iso = v.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`
  const us = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/)
  if (us) return `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`
  return null
}

const hasNutrition = (p: Per100) =>
  p.kcal != null || p.protein_g != null || p.carbs_g != null || p.fat_g != null

// ── Open Food Facts ──────────────────────────────────────────────────────

/** An Open Food Facts v2 product → our row, or null when it has neither a
 *  name nor nutrition (a barcode someone registered and never filled in). */
export function fromOff(p: Record<string, unknown> | null | undefined, barcode: string): FoodProduct | null {
  if (!p || typeof p !== 'object') return null
  const n = (p.nutriments ?? {}) as Record<string, unknown>
  const kj = num(n['energy-kj_100g']) ?? num(n['energy_100g'])
  const sodium = num(n['sodium_100g'])
  const per: Per100 = {
    kcal: round(num(n['energy-kcal_100g']) ?? (kj != null ? kj / 4.184 : null), 1),
    protein_g: round(num(n['proteins_100g'])),
    carbs_g: round(num(n['carbohydrates_100g'])),
    sugars_g: round(num(n['sugars_100g'])),
    fat_g: round(num(n['fat_100g'])),
    sat_fat_g: round(num(n['saturated-fat_100g'])),
    fiber_g: round(num(n['fiber_100g'])),
    salt_g: round(num(n['salt_100g']) ?? (sodium != null ? sodium * 2.5 : null), 3),
  }
  const name = str(p.product_name_en) ?? str(p.product_name) ?? str(p.generic_name)
  if (!name && !hasNutrition(per)) return null

  const unit = str(p.serving_quantity_unit)?.toLowerCase() ?? 'g'
  const servingQty = num(p.serving_quantity)
  const categories = stripLang(p.categories_tags)
  const grade = str(p.nutriscore_grade)?.toLowerCase() ?? null
  const nova = num(p.nova_group)
  return {
    barcode,
    name: name ?? 'Unnamed product',
    brand: str(p.brands)?.split(',')[0].trim() ?? null,
    serving_label: str(p.serving_size),
    serving_g: servingQty && servingQty > 0 && (unit === 'g' || unit === 'ml') ? servingQty : null,
    per_100g: per,
    ingredients_text: str(p.ingredients_text_en) ?? str(p.ingredients_text),
    additives: stripLang(p.additives_tags).filter(t => /^e\d/.test(t)),
    nova_group: nova != null && nova >= 1 && nova <= 4 ? Math.round(nova) : null,
    nutriscore_grade: grade && /^[a-e]$/.test(grade) ? grade : null,
    allergens: stripLang(p.allergens_tags),
    is_beverage: categories.includes('beverages') || unit === 'ml',
    source: 'off',
    source_date: toDate(num(p.last_modified_t)),
    alt_version: null,
    upstream: { off: p },
  }
}

// ── USDA FoodData Central ────────────────────────────────────────────────

interface UsdaNutrient { nutrientName?: string; unitName?: string; value?: number }

/** Pick the search hit whose gtinUpc is this barcode (the search is full
 *  text, so other products can come back too). */
export function pickUsdaFood(foods: unknown, gtin13: string): Record<string, unknown> | null {
  if (!Array.isArray(foods)) return null
  for (const f of foods) {
    const upc = typeof f?.gtinUpc === 'string' ? f.gtinUpc.replace(/\D/g, '') : ''
    if (upc && normalizeBarcode(upc) === gtin13) return f as Record<string, unknown>
  }
  return null
}

/** A USDA Branded Foods search hit → our row. Search hits report nutrients
 *  per 100 g (or 100 ml). */
export function fromUsda(f: Record<string, unknown> | null | undefined, barcode: string): FoodProduct | null {
  if (!f || typeof f !== 'object') return null
  const nutrients = (Array.isArray(f.foodNutrients) ? f.foodNutrients : []) as UsdaNutrient[]
  const get = (name: string, unit?: string): number | null => {
    const hit = nutrients.find(x => x.nutrientName === name && (!unit || x.unitName?.toUpperCase() === unit))
    return hit ? num(hit.value) : null
  }
  const kcal = get('Energy', 'KCAL') ?? (() => { const kj = get('Energy', 'KJ'); return kj != null ? kj / 4.184 : null })()
  const sodiumMg = get('Sodium, Na')
  const per: Per100 = {
    kcal: round(kcal, 1),
    protein_g: round(get('Protein')),
    carbs_g: round(get('Carbohydrate, by difference')),
    sugars_g: round(get('Total Sugars') ?? get('Sugars, total including NLEA')),
    fat_g: round(get('Total lipid (fat)')),
    sat_fat_g: round(get('Fatty acids, total saturated')),
    fiber_g: round(get('Fiber, total dietary')),
    salt_g: round(sodiumMg != null ? (sodiumMg / 1000) * 2.5 : null, 3),
  }
  const name = tidyCase(str(f.description))
  if (!name && !hasNutrition(per)) return null

  const unit = (str(f.servingSizeUnit) ?? '').toLowerCase()
  const isMl = unit === 'ml' || unit === 'mlt'
  const servingSize = num(f.servingSize)
  const household = str(f.householdServingFullText)
  const servingG = servingSize && servingSize > 0 && (isMl || unit === 'g' || unit === 'grm') ? servingSize : null
  const category = (str(f.foodCategory) ?? '').toLowerCase()
  return {
    barcode,
    name: name ?? 'Unnamed product',
    brand: tidyCase(str(f.brandName) ?? str(f.brandOwner)),
    serving_label: household && servingG ? `${household} (${servingG} ${isMl ? 'ml' : 'g'})` : household ?? (servingG ? `${servingG} ${isMl ? 'ml' : 'g'}` : null),
    serving_g: servingG,
    per_100g: per,
    ingredients_text: tidyIngredients(str(f.ingredients)),
    additives: [],
    nova_group: null,
    nutriscore_grade: null,
    allergens: [],
    is_beverage: isMl || /beverage|drink|soda|juice|water/.test(category),
    source: 'usda',
    source_date: toDate(f.publishedDate) ?? toDate(f.modifiedDate),
    alt_version: null,
    upstream: { usda: f },
  }
}

// ── Picking a version ────────────────────────────────────────────────────

const words = (s: string | null) =>
  new Set((s ?? '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(w => w.length > 3))

/** True when two label versions differ enough to mention: calories ±5%,
 *  protein/carbs/fat ±1.5 g per 100 g, or ingredient words added/removed. */
export function versionsDiffer(a: FoodProduct, b: FoodProduct): boolean {
  const pa = a.per_100g, pb = b.per_100g
  const pct = (x: number | null, y: number | null) =>
    x != null && y != null && Math.max(x, y) > 0 && Math.abs(x - y) / Math.max(x, y) >= 0.05
  const abs = (x: number | null, y: number | null) => x != null && y != null && Math.abs(x - y) >= 1.5
  if (pct(pa.kcal, pb.kcal) || abs(pa.protein_g, pb.protein_g) || abs(pa.carbs_g, pb.carbs_g) || abs(pa.fat_g, pb.fat_g)) return true
  if (a.ingredients_text && b.ingredients_text) {
    const wa = words(a.ingredients_text), wb = words(b.ingredients_text)
    let diff = 0
    for (const w of wa) if (!wb.has(w)) diff++
    for (const w of wb) if (!wa.has(w)) diff++
    if (diff >= 2) return true
  }
  return false
}

const altOf = (p: FoodProduct): AltVersion => ({
  source: p.source,
  source_date: p.source_date,
  serving_g: p.serving_g,
  per_100g: p.per_100g,
  ingredients_text: p.ingredients_text,
})

/** Both databases' versions → the row to keep. The newer label wins; on a
 *  tie (or missing dates) Open Food Facts wins, since it also brings
 *  additives, NOVA and Nutri-Score. Identity fields the winner lacks are
 *  filled from the other; nutrition never is (that would mix two recipes). */
export function chooseVersion(off: FoodProduct | null, usda: FoodProduct | null): FoodProduct | null {
  if (!off || !usda) return off ?? usda
  const offWins = !usda.source_date || (off.source_date ?? '') >= usda.source_date
  const [main, other] = offWins ? [off, usda] : [usda, off]
  return {
    ...main,
    brand: main.brand ?? other.brand,
    serving_label: main.serving_label ?? other.serving_label,
    serving_g: main.serving_g ?? other.serving_g,
    // Allergens and NOVA describe the product family, not one label's numbers.
    allergens: main.allergens.length ? main.allergens : other.allergens,
    nova_group: main.nova_group ?? other.nova_group,
    alt_version: versionsDiffer(main, other) ? altOf(other) : null,
    upstream: { ...other.upstream, ...main.upstream },
  }
}

// ── A photographed label ─────────────────────────────────────────────────

/** What the app sends after Gemini reads a label and the user checks it:
 *  per-serving values as printed. */
export interface LabelInput {
  name: string
  brand?: string | null
  serving_label?: string | null
  serving_g: number
  is_beverage?: boolean
  kcal: number | null
  protein_g: number | null
  carbs_g: number | null
  sugars_g: number | null
  fat_g: number | null
  sat_fat_g: number | null
  fiber_g: number | null
  sodium_mg: number | null
  ingredients_text?: string | null
}

export function validLabel(v: unknown): v is LabelInput {
  if (!v || typeof v !== 'object') return false
  const l = v as Record<string, unknown>
  const okNum = (x: unknown) => x == null || (typeof x === 'number' && Number.isFinite(x) && x >= 0 && x < 100000)
  return typeof l.name === 'string' && l.name.trim().length > 0 && l.name.length <= 120
    && typeof l.serving_g === 'number' && l.serving_g > 0 && l.serving_g < 5000
    && ['kcal', 'protein_g', 'carbs_g', 'sugars_g', 'fat_g', 'sat_fat_g', 'fiber_g', 'sodium_mg'].every(k => okNum(l[k]))
    && (l.ingredients_text == null || (typeof l.ingredients_text === 'string' && l.ingredients_text.length <= 4000))
}

/** A checked label → our row (per serving → per 100 g). */
export function fromLabel(l: LabelInput, barcode: string, today: string): FoodProduct {
  const k = 100 / l.serving_g
  const scale = (v: number | null, dp = 2) => (v == null ? null : round(v * k, dp))
  return {
    barcode,
    name: l.name.trim(),
    brand: str(l.brand),
    serving_label: str(l.serving_label) ?? `${l.serving_g} ${l.is_beverage ? 'ml' : 'g'}`,
    serving_g: l.serving_g,
    per_100g: {
      kcal: scale(l.kcal, 1),
      protein_g: scale(l.protein_g),
      carbs_g: scale(l.carbs_g),
      sugars_g: scale(l.sugars_g),
      fat_g: scale(l.fat_g),
      sat_fat_g: scale(l.sat_fat_g),
      fiber_g: scale(l.fiber_g),
      salt_g: l.sodium_mg == null ? null : round(((l.sodium_mg / 1000) * 2.5) * k, 3),
    },
    ingredients_text: str(l.ingredients_text),
    additives: [],
    nova_group: null,
    nutriscore_grade: null,
    allergens: [],
    is_beverage: !!l.is_beverage,
    source: 'label',
    source_date: today,
    alt_version: null,
    upstream: { label: l },
  }
}

export { EMPTY_PER100 }
