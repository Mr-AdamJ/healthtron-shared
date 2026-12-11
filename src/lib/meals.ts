import { supabase, ensureUser, getUserId } from './supabase'
import { safeSetItem, safeGetJSON } from './storage'
import { toDateStr } from './dates'

export type MealType = 'breakfast' | 'lunch' | 'dinner' | 'snack'

export const MEAL_TYPES: MealType[] = ['breakfast', 'lunch', 'dinner', 'snack']

export const MEAL_LABELS: Record<MealType, string> = {
  breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snack: 'Snack',
}

export interface MealAnalysis {
  name: string
  description: string
  meal_type_suggestion: 'breakfast' | 'lunch' | 'dinner' | 'snack' | null
  calories: number | null
  protein_g: number | null
  carbs_g: number | null
  fat_g: number | null
  fiber_g: number | null
  confidence: 'high' | 'medium' | 'low'
  notes: string | null
}

export interface Meal {
  id: string
  date: string
  meal_type: 'breakfast' | 'lunch' | 'dinner' | 'snack'
  name: string
  description: string | null
  calories: number | null
  protein_g: number | null
  carbs_g: number | null
  fat_g: number | null
  fiber_g: number | null
  created_at: string
}

export interface NewMeal {
  date: string
  meal_type: 'breakfast' | 'lunch' | 'dinner' | 'snack'
  name: string
  description?: string | null
  calories?: number | null
  protein_g?: number | null
  carbs_g?: number | null
  fat_g?: number | null
  fiber_g?: number | null
  ai_provider?: string | null
  ai_raw?: unknown
  /** Scanned products in the meal (lib/foodScan MealItem); null otherwise. */
  items?: unknown[] | null
}

const MEALS_CACHE_PREFIX = 'healthtron_meals_'
const MEALS_PRUNE_KEY = 'healthtron_meals_pruned'
const MAX_CACHED_DAYS = 14

/** Read cached meals for a date (synchronous, instant). */
export function getCachedMeals(date: string): Meal[] | null {
  return safeGetJSON<Meal[]>(MEALS_CACHE_PREFIX + date)
}

function writeMealsCache(date: string, meals: Meal[]) {
  safeSetItem(MEALS_CACHE_PREFIX + date, JSON.stringify(meals))
  pruneStaleMealCaches(date)
}

/** Invalidate meals cache for a date (call after save/update/delete). */
export function invalidateMealsCache(date: string) {
  localStorage.removeItem(MEALS_CACHE_PREFIX + date)
}

/** Keep only the last MAX_CACHED_DAYS meal caches. Runs at most once per day. */
function pruneStaleMealCaches(today: string) {
  try {
    const lastPrune = localStorage.getItem(MEALS_PRUNE_KEY)
    if (lastPrune === today) return // already pruned today
    localStorage.setItem(MEALS_PRUNE_KEY, today)

    const cutoff = new Date(today + 'T12:00:00')
    cutoff.setDate(cutoff.getDate() - MAX_CACHED_DAYS)
    const cutoffStr = toDateStr(cutoff)

    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i)
      if (!key?.startsWith(MEALS_CACHE_PREFIX)) continue
      const dateStr = key.slice(MEALS_CACHE_PREFIX.length)
      if (dateStr < cutoffStr) localStorage.removeItem(key)
    }
  } catch { /* ignore */ }
}

/** `preread`: the app-open bootstrap's meals for `date` (lib/bootstrap);
 *  when it resolves undefined, this reads them itself. */
export async function getMealsForDate(date: string, preread?: Promise<Meal[] | undefined>): Promise<Meal[]> {
  const pre = await preread
  if (pre) {
    writeMealsCache(date, pre)
    return pre
  }
  const userId = await getUserId()
  if (!userId) return []
  const { data, error } = await supabase
    .from('meals')
    .select('id, date, meal_type, name, description, calories, protein_g, carbs_g, fat_g, fiber_g, created_at')
    .eq('user_id', userId)
    .eq('date', date)
    .order('created_at', { ascending: true })
  if (error) throw error
  const meals = (data ?? []) as Meal[]
  writeMealsCache(date, meals)
  return meals
}

export async function saveMeal(meal: NewMeal): Promise<Meal> {
  const user = await ensureUser()
  const row = { ...meal, user_id: user.id }
  const { data, error } = await supabase
    .from('meals')
    .insert(row)
    .select('id, date, meal_type, name, description, calories, protein_g, carbs_g, fat_g, fiber_g, created_at')
    .single()
  if (error) throw error
  const saved = data as Meal
  // Append to cache so Dashboard can render the new meal instantly without
  // waiting for a full refetch. The background refetch will replace this
  // with canonical server state.
  const existing = getCachedMeals(meal.date) ?? []
  writeMealsCache(meal.date, [...existing, saved])
  return saved
}

export async function updateMeal(id: string, updates: Partial<Omit<NewMeal, 'date' | 'ai_raw' | 'ai_provider'>>): Promise<Meal> {
  const user = await ensureUser()
  const { data, error } = await supabase
    .from('meals')
    .update(updates)
    .eq('id', id)
    .eq('user_id', user.id)
    .select('id, date, meal_type, name, description, calories, protein_g, carbs_g, fat_g, fiber_g, created_at')
    .single()
  if (error) throw error
  invalidateMealsCache((data as Meal).date)
  return data as Meal
}

export async function deleteMeal(id: string, date: string): Promise<void> {
  const user = await ensureUser()
  const { error } = await supabase.from('meals').delete().eq('id', id).eq('user_id', user.id)
  if (error) throw error
  invalidateMealsCache(date)
}
