// Food scanning — server calls. food-lookup finds and remembers products;
// analyze-meal { mode: 'label' } reads a photographed label for a barcode
// neither food database knows.

import { supabase, ensureFreshSession, getUserId } from './supabase'
import { safeGetJSON, safeSetItem } from './storage'
import type { ScannedProduct } from './foodScan'
import type { LabelInput } from '../../supabase/functions/_shared/food.ts'

export type { LabelInput }

export type LookupResult =
  | { found: true; product: ScannedProduct; cached: boolean; stale?: boolean }
  /** checked: the databases searched ('off', plus 'usda' once it has a key). */
  | { found: false; barcode: string; checked?: string[] }

// Last-known recent products on this device: Log meal paints "Recent foods"
// from it, and a repeat scan shows the card at once while food-lookup
// refreshes it (and counts the scan) in the background.
const RECENT_FOODS_KEY = 'healthtron_recent_foods'
const RECENT_LIMIT = 8

export function readRecentFoods(): ScannedProduct[] {
  return safeGetJSON<ScannedProduct[]>(RECENT_FOODS_KEY) ?? []
}

export function writeRecentFoods(list: ScannedProduct[]): void {
  safeSetItem(RECENT_FOODS_KEY, JSON.stringify(list.slice(0, RECENT_LIMIT)))
}

export function rememberFood(p: ScannedProduct): void {
  writeRecentFoods([p, ...readRecentFoods().filter(x => x.barcode !== p.barcode)])
}

export function recentFood(barcode: string): ScannedProduct | null {
  return readRecentFoods().find(p => p.barcode === barcode) ?? null
}

/** A function error's own message (the body's `message`), not supabase-js's
 *  generic "Edge Function returned a non-2xx status code". */
async function fnMessage(fnError: unknown, fallback: string): Promise<string> {
  let msg = (fnError as { message?: string })?.message ?? fallback
  try {
    const ctx = (fnError as { context?: { json?: () => Promise<{ message?: string; error?: string }> } }).context
    if (ctx && typeof ctx.json === 'function') {
      const body = await ctx.json()
      msg = body?.message ?? body?.error ?? msg
    }
  } catch { /* keep the generic message */ }
  return msg
}

async function invoke<T>(fn: string, body: Record<string, unknown>, fallback: string): Promise<T> {
  await ensureFreshSession()
  const { data, error } = await supabase.functions.invoke(fn, { body })
  if (error) throw new Error(await fnMessage(error, fallback))
  if (data?.error) throw new Error(data.message ?? data.error)
  return data as T
}

export function lookupBarcode(barcode: string, format?: string): Promise<LookupResult> {
  return invoke<LookupResult>('food-lookup', { action: 'lookup', barcode, format }, 'Lookup failed')
}

export function saveLabelProduct(barcode: string, label: LabelInput): Promise<LookupResult> {
  return invoke<LookupResult>('food-lookup', { action: 'save_label', barcode, label }, 'Could not save the product')
}

/** What Gemini read off the label: per-serving values as printed. */
export interface LabelReading {
  name: string | null
  brand: string | null
  serving_label: string | null
  serving_g: number | null
  is_beverage: boolean
  kcal: number | null
  protein_g: number | null
  carbs_g: number | null
  sugars_g: number | null
  fat_g: number | null
  sat_fat_g: number | null
  fiber_g: number | null
  sodium_mg: number | null
  ingredients_text: string | null
  confidence: 'high' | 'medium' | 'low'
}

export async function readLabel(images: { base64: string; mimeType: string }[]): Promise<LabelReading> {
  const res = await invoke<{ data: LabelReading }>('analyze-meal', { mode: 'label', images }, 'Could not read the label')
  return res.data
}

const RECENT_COLUMNS = 'barcode, name, brand, serving_label, serving_g, per_100g, ingredients_text, additives, nova_group, nutriscore_grade, allergens, is_beverage, source, source_date, alt_version, last_scanned_at, scan_count'

/** Most recently scanned products, for the Log meal screen's "Recent foods". */
export async function getRecentFoods(limit = RECENT_LIMIT): Promise<ScannedProduct[]> {
  const userId = await getUserId()
  if (!userId) return []
  const { data, error } = await supabase
    .from('food_products')
    .select(RECENT_COLUMNS)
    .eq('user_id', userId)
    .order('last_scanned_at', { ascending: false })
    .limit(limit)
  if (error) throw error
  return (data ?? []) as ScannedProduct[]
}
