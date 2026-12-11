// Unified case-insensitive lookup over exercises.name + exercises.aliases.
//
// Three call sites historically did their own per-query work with mismatched
// case policies — `ilike` on name, exact-match on aliases. This wrapper
// delegates to the public.exercises_find_by_names_or_aliases RPC
// (20260518020000_exercises_find_helper.sql) so every call site uses the
// same matching rules.
//
// The RPC returns one row per (input → matching exercise) pair, ordered so
// library rows precede custom rows of the same name. Ambiguous inputs
// surface as multiple rows with the same `query_name` — callers that care
// about uniqueness should detect this.

import { supabase } from './supabase'

export interface ExerciseLookupRow {
  query_name: string
  id: string
  name: string
  aliases: string[] | null
}

/** Throws when the lookup itself fails. For a caller about to save sets: "no
 *  such exercise" and "couldn't ask" must not look the same. */
export async function lookUpExercises(queries: string[]): Promise<ExerciseLookupRow[]> {
  if (queries.length === 0) return []
  const { data, error } = await supabase.rpc('exercises_find_by_names_or_aliases', {
    p_queries: queries,
  })
  if (error) throw new Error(`exercises_find_by_names_or_aliases failed: ${error.message}`)
  return (data ?? []) as ExerciseLookupRow[]
}

/** The same, with a failed lookup as no matches. */
export async function findExercisesByNamesOrAliases(queries: string[]): Promise<ExerciseLookupRow[]> {
  try {
    return await lookUpExercises(queries)
  } catch (err) {
    console.warn('[lookup-miss/rpc]', err)
    return []
  }
}
