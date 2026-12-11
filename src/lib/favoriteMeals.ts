import { supabase, ensureUser, getUserId } from './supabase'
import { safeSetItem, safeGetJSON } from './storage'

export interface FavoriteMeal {
  id: string
  name: string
  protein_g: number | null
  carbs_g: number | null
  fat_g: number | null
  fiber_g: number | null
  calories: number | null
  notes: string | null
  created_at: string
}

export interface NewFavoriteMeal {
  name: string
  protein_g?: number | null
  carbs_g?: number | null
  fat_g?: number | null
  fiber_g?: number | null
  calories?: number | null
  notes?: string | null
}

const COLUMNS = 'id, name, protein_g, carbs_g, fat_g, fiber_g, calories, notes, created_at'
const CACHE_KEY = 'healthtron_favorite_meals'

/** Read cached favorites (synchronous, instant). */
export function getCachedFavorites(): FavoriteMeal[] | null {
  return safeGetJSON<FavoriteMeal[]>(CACHE_KEY)
}

function writeFavoritesCache(favs: FavoriteMeal[]) {
  safeSetItem(CACHE_KEY, JSON.stringify(favs))
}

export function invalidateFavoritesCache() {
  localStorage.removeItem(CACHE_KEY)
}

export async function getFavoriteMeals(): Promise<FavoriteMeal[]> {
  const userId = await getUserId()
  if (!userId) return []
  const { data, error } = await supabase
    .from('favorite_meals')
    .select(COLUMNS)
    .eq('user_id', userId)
    .order('created_at', { ascending: true })
  if (error) throw error
  const favs = (data ?? []) as FavoriteMeal[]
  writeFavoritesCache(favs)
  return favs
}

export async function saveFavoriteMeal(fav: NewFavoriteMeal): Promise<FavoriteMeal> {
  const user = await ensureUser()
  const { data, error } = await supabase
    .from('favorite_meals')
    .insert({ ...fav, user_id: user.id })
    .select(COLUMNS)
    .single()
  if (error) throw error
  invalidateFavoritesCache()
  return data as FavoriteMeal
}

export async function updateFavoriteMeal(id: string, updates: Partial<NewFavoriteMeal>): Promise<FavoriteMeal> {
  const user = await ensureUser()
  const { data, error } = await supabase
    .from('favorite_meals')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('user_id', user.id)
    .select(COLUMNS)
    .single()
  if (error) throw error
  invalidateFavoritesCache()
  return data as FavoriteMeal
}

export async function deleteFavoriteMeal(id: string): Promise<void> {
  const user = await ensureUser()
  const { error } = await supabase
    .from('favorite_meals')
    .delete()
    .eq('id', id)
    .eq('user_id', user.id)
  if (error) throw error
  invalidateFavoritesCache()
}
