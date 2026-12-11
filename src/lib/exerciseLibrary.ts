import { supabase, ensureUser } from './supabase'

export interface LibraryExercise {
  id: string
  name: string
  description: string
  muscleGroup: string
  isCustom: boolean
  /** Hevy's muscle vocabulary (lib/muscles). Null only for a custom exercise
   *  typed into the planner, which has no muscles yet. */
  primaryMuscle: string | null
  secondaryMuscles: string[]
  /** Hevy's equipment category (lib/muscles EQUIPMENT_LABELS). */
  equipment: string | null
  /** weight_reps, bodyweight_reps, duration, … (Hevy's exercise types). */
  exerciseType: string | null
  modality: string
  aliases: string[]
}

const COLUMNS = 'id, name, description, muscle_group, is_custom, primary_muscle, secondary_muscles, equipment, exercise_type, modality, aliases'

let _cache: LibraryExercise[] | null = null
let _loadPromise: Promise<LibraryExercise[]> | null = null

function rowToLib(row: {
  id: string
  name: string
  description: string
  muscle_group: string
  is_custom: boolean
  primary_muscle?: string | null
  secondary_muscles?: string[] | null
  equipment?: string | null
  exercise_type?: string | null
  modality?: string | null
  aliases?: string[] | null
}): LibraryExercise {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    muscleGroup: row.muscle_group,
    isCustom: row.is_custom,
    primaryMuscle: row.primary_muscle ?? null,
    secondaryMuscles: row.secondary_muscles ?? [],
    equipment: row.equipment ?? null,
    exerciseType: row.exercise_type ?? null,
    modality: row.modality ?? 'strength',
    aliases: row.aliases ?? [],
  }
}

/**
 * Load the exercises library (seeded library + this user's custom rows).
 * Cached in memory after first successful load. Returns [] on failure so
 * the picker can still accept free-text input.
 */
export async function loadExercises(): Promise<LibraryExercise[]> {
  if (_cache) return _cache
  if (_loadPromise) return _loadPromise

  _loadPromise = (async () => {
    const { data, error } = await supabase
      .from('exercises')
      .select(COLUMNS)
      .is('deleted_at', null)
      .order('name', { ascending: true })

    if (error) {
      console.error('exercises load error:', error.message)
      _loadPromise = null
      return []
    }

    _cache = (data ?? []).map(rowToLib)
    return _cache
  })()

  return _loadPromise
}

const fold = (s: string) => s.toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

/** Every word of the query appears in the name or an alias, in any order
 *  ("press dumbbell" finds "Bench Press (Dumbbell)"). Names that start with
 *  the query come first. Empty query returns the full list. */
export function searchExercises(query: string, library: LibraryExercise[]): LibraryExercise[] {
  const q = fold(query)
  if (!q) return library
  const words = q.split(' ')
  const hits: Array<{ ex: LibraryExercise; rank: number }> = []
  for (const ex of library) {
    const names = [ex.name, ...ex.aliases].map(fold)
    if (!names.some(n => words.every(w => n.includes(w)))) continue
    hits.push({ ex, rank: names.some(n => n.startsWith(q)) ? 0 : 1 })
  }
  return hits.sort((a, b) => a.rank - b.rank).map(h => h.ex)
}

export function findExerciseById(id: string, library: LibraryExercise[]): LibraryExercise | undefined {
  return library.find(ex => ex.id === id)
}

/**
 * Get-or-create a custom exercise row for the current user.
 * Idempotent on (user, case-insensitive name) so typing "Pec Deck" on Mon
 * and again on Fri reuses the same canonical id for analytics.
 */
export async function createCustomExercise(name: string): Promise<LibraryExercise> {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('Custom exercise name required')
  const user = await ensureUser()

  // Reuse existing custom row if the user already saved this name
  const { data: existing, error: lookupError } = await supabase
    .from('exercises')
    .select(COLUMNS)
    .eq('created_by', user.id)
    .eq('is_custom', true)
    .ilike('name', trimmed)
    .limit(1)

  if (lookupError) {
    console.error('exercises lookup error:', lookupError.message)
  }

  if (existing && existing.length > 0) {
    const lib = rowToLib(existing[0])
    if (_cache && !_cache.some(e => e.id === lib.id)) _cache.push(lib)
    return lib
  }

  const slug = trimmed.toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
  const suffix = Math.random().toString(36).slice(2, 8)
  const id = `custom-${slug || 'exercise'}-${suffix}`

  const { data, error } = await supabase
    .from('exercises')
    .insert({
      id,
      name: trimmed,
      description: '',
      muscle_group: 'custom',
      is_custom: true,
      created_by: user.id,
    })
    .select(COLUMNS)
    .single()

  if (error || !data) {
    throw new Error(error?.message ?? 'Failed to create custom exercise')
  }

  const lib = rowToLib(data)
  if (_cache) _cache.push(lib)
  return lib
}
