import { supabase, ensureUser, getUserId } from './supabase'
import { STRAVA_MAP } from './strava'
import { getHomeDateStr } from './dates'
import { ensureTodayWorkout, activityTypeToTypeId } from '../store/workoutStore'

/** A pill the user can toggle on a workout. `applies_to` scopes which
 *  scheduled-activity types the pill is offered for; '*' means any sport. */
export interface AvailableTag {
  key: string
  label: string
  category: string
  applies_to?: string[]
}

/** Default seeds inserted into `tag_definitions` the first time a user opens
 *  the catalog. Each placeholder lives in a distinct category so the analysis
 *  layer has at least one row per rollup type out of the box. Defaults apply
 *  to every sport ('*') since they're sport-agnostic. */
export const DEFAULT_ACTIVITY_TAG_DEFS: AvailableTag[] = [
  { key: 'felt_strong', label: 'Felt strong', category: 'feel',      applies_to: ['*'] },
  { key: 'fasted',      label: 'Fasted',      category: 'nutrition', applies_to: ['*'] },
  { key: 'hot_weather', label: 'Hot weather', category: 'weather',   applies_to: ['*'] },
]

// ── Catalog (tag_definitions) ───────────────────────────────────────────

function slugify(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40) || 'tag'
}

/** Translate a Strava `sport_type` ("Run", "Ride", "VirtualRide", …) into
 *  the scheduled-activity vocabulary used by `applies_to`. Unmapped sports
 *  fall through to their own name. */
export function appliesToSportFromStrava(stravaSportType: string): string {
  return STRAVA_MAP[stravaSportType] ?? stravaSportType
}

/** Canonical `activity_type_id` → the scheduled-activity vocabulary used by
 *  `applies_to`. Prefer this over appliesToSportFromStrava: keying on the raw
 *  sport string routes an untyped workout (Google's generic 'Workout') through
 *  STRAVA_MAP['Workout'] = 'Strength Training', which would offer the
 *  strength-training tag catalog for a session that isn't strength. An 'other'
 *  (or unknown) type maps to 'Other', which matches only the '*' tags. */
const TYPE_ID_TO_SCHEDULED: Record<string, string> = {
  strength_training: 'Strength Training',
  run: 'Run',
  cycling: 'Cycling',
  swimming: 'Swimming',
  yoga_mobility: 'Yoga / Mobility',
  cardio: 'Cardio',
  sport: 'Sport',
}
export function appliesToSportFromTypeId(activityTypeId: string | null | undefined): string {
  return TYPE_ID_TO_SCHEDULED[activityTypeId ?? ''] ?? 'Other'
}

// Module-scoped catalog cache. The catalog rarely changes within a session
// and is read by both the OnDeck/Activity Detail cards and the Run editor,
// so a single in-flight promise per session avoids redundant Supabase reads
// every time the OnDeck row is collapsed and re-expanded.
let _catalogPromise: Promise<AvailableTag[]> | null = null

/** Drop the cached catalog. Called after every write so the next read sees
 *  fresh state. */
export function invalidateTagCatalog(): void {
  _catalogPromise = null
}

async function _fetchCatalog(): Promise<AvailableTag[]> {
  const userId = await getUserId()
  if (!userId) return []

  const { data, error } = await supabase
    .from('tag_definitions')
    .select('key, label, category, applies_to, sort_order, created_at')
    .eq('user_id', userId)
    .is('deleted_at', null)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true })

  if (error) {
    console.error('tag_definitions load error:', error.message)
    return []
  }

  if ((data ?? []).length === 0) {
    await seedDefaultTagDefinitions()
    return DEFAULT_ACTIVITY_TAG_DEFS.map(t => ({ ...t }))
  }

  return (data ?? []).map(r => ({
    key: r.key as string,
    label: r.label as string,
    category: r.category as string,
    applies_to: (r.applies_to as string[] | null) ?? ['*'],
  }))
}

/** Fetch the user's pill catalog, optionally filtered to a scheduled-activity
 *  sport (e.g. 'Run'). Tags with `applies_to` containing '*' or the requested
 *  sport pass the filter. Result is cached module-scoped; call
 *  `invalidateTagCatalog()` after writes. */
export async function getTagDefinitions(sport?: string): Promise<AvailableTag[]> {
  if (!_catalogPromise) {
    _catalogPromise = _fetchCatalog().catch(err => {
      _catalogPromise = null
      throw err
    })
  }
  const all = await _catalogPromise
  if (!sport) return all
  return all.filter(t => {
    const scope = t.applies_to ?? ['*']
    return scope.includes('*') || scope.includes(sport)
  })
}

async function seedDefaultTagDefinitions(): Promise<void> {
  const user = await ensureUser()
  const rows = DEFAULT_ACTIVITY_TAG_DEFS.map((t, i) => ({
    user_id: user.id,
    key: t.key,
    label: t.label,
    category: t.category,
    applies_to: t.applies_to ?? ['*'],
    sort_order: i,
  }))
  const { error } = await supabase
    .from('tag_definitions')
    .upsert(rows, { onConflict: 'user_id,key', ignoreDuplicates: true })
  if (error) console.error('default tag_definitions seed failed:', error.message)
}

/** Add a new pill to the user's catalog. The key is derived from the label
 *  with a numeric suffix on conflict so every pill has a stable identity for
 *  later analysis even if labels are reused. */
export async function createTagDefinition(
  label: string,
  category: string = 'general',
  appliesTo: string[] = ['*'],
): Promise<AvailableTag> {
  const trimmed = label.trim()
  if (!trimmed) throw new Error('Label cannot be empty')
  const user = await ensureUser()

  const baseKey = slugify(trimmed)
  const { data: existing } = await supabase
    .from('tag_definitions')
    .select('key')
    .eq('user_id', user.id)
    .is('deleted_at', null)
  const existingKeys = new Set((existing ?? []).map(r => r.key as string))
  let key = baseKey
  let n = 2
  while (existingKeys.has(key)) {
    key = `${baseKey}_${n}`
    n++
  }

  const sortOrder = (existing?.length ?? 0) + 1

  const { data, error } = await supabase
    .from('tag_definitions')
    .insert({
      user_id: user.id,
      key,
      label: trimmed,
      category,
      applies_to: appliesTo,
      sort_order: sortOrder,
    })
    .select('key, label, category, applies_to')
    .single()
  if (error) throw error
  invalidateTagCatalog()
  return {
    key: data!.key as string,
    label: data!.label as string,
    category: data!.category as string,
    applies_to: (data!.applies_to as string[] | null) ?? appliesTo,
  }
}

export async function deleteTagDefinition(key: string): Promise<void> {
  const user = await ensureUser()
  // Soft delete to keep history rows in `tags` referencing this key
  // interpretable; the partial unique index excludes soft-deleted rows
  // so re-creating with the same key still works.
  const { error } = await supabase
    .from('tag_definitions')
    .update({ deleted_at: new Date().toISOString() })
    .eq('user_id', user.id)
    .eq('key', key)
  if (error) throw error
  invalidateTagCatalog()
}

// ── Per-entity tag selections (tags, polymorphic) ───────────────────────

/** Fetch the set of tag keys currently set on an activity, keyed by the
 *  canonical activities.id (uuid). Provider-agnostic — works for Strava,
 *  Apple Health, and any future source. */
export async function getActivityTagKeys(activityUuid: string): Promise<Set<string>> {
  const userId = await getUserId()
  if (!userId) return new Set()
  const { data, error } = await supabase
    .from('tags')
    .select('tag_key')
    .eq('user_id', userId)
    .eq('entity_type', 'activity')
    .eq('entity_id', activityUuid)
  if (error) {
    console.error('tags fetch (activity) error:', error.message)
    return new Set()
  }
  return new Set((data ?? []).map(r => r.tag_key as string))
}

/** Toggle a single tag for an activity (by activities.id uuid). `enabled=true`
 *  inserts (idempotent on the unique index); `enabled=false` deletes the row. */
export async function setActivityTag(
  activityUuid: string,
  tag: AvailableTag,
  enabled: boolean,
): Promise<void> {
  const user = await ensureUser()
  if (enabled) {
    // The (user_id, entity_type, entity_id, tag_key) unique index makes a
    // duplicate raise 23505 — treat it as a no-op since the row is already
    // in the desired state.
    const { error } = await supabase
      .from('tags')
      .insert({
        user_id: user.id,
        entity_type: 'activity',
        entity_id: activityUuid,
        tag_key: tag.key,
        tag_label: tag.label,
        tag_category: tag.category,
        source: 'user',
      })
    if (error && error.code !== '23505') throw error
  } else {
    const { error } = await supabase
      .from('tags')
      .delete()
      .eq('user_id', user.id)
      .eq('entity_type', 'activity')
      .eq('entity_id', activityUuid)
      .eq('tag_key', tag.key)
    if (error) throw error
  }
}

// ── Per-workout tag selections (manual / strength workouts) ─────────────

/** Look up today's PLANNED workouts row id for the given activity type.
 *  Returns null if no row exists yet — i.e., the user hasn't tagged,
 *  completed, skipped, or had a Strava match link a workout for today.
 *  Filtered by planned_type so a day holding rows for two activity types
 *  (skip A then do B) reads tags from the same row the toggle writes to. */
async function getTodayWorkoutId(activityType: string): Promise<string | null> {
  const userId = await getUserId()
  if (!userId) return null
  const day = getHomeDateStr()
  const { data, error } = await supabase
    .from('workouts')
    .select('id')
    .eq('user_id', userId)
    .eq('local_date', day)
    .eq('planned_type', activityTypeToTypeId(activityType))
    .eq('source', 'planned')
    .is('deleted_at', null)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()
  if (error) {
    console.error('workouts lookup error:', error.message)
    return null
  }
  return (data?.id as string | undefined) ?? null
}

/** Tags currently attached to today's PLANNED workouts row for this activity
 *  type. Empty when no row exists yet. */
export async function getWorkoutLogTagKeys(activityType: string): Promise<Set<string>> {
  const userId = await getUserId()
  if (!userId) return new Set()
  const workoutId = await getTodayWorkoutId(activityType)
  if (!workoutId) return new Set()
  const { data, error } = await supabase
    .from('tags')
    .select('tag_key')
    .eq('user_id', userId)
    .eq('entity_type', 'workout')
    .eq('entity_id', workoutId)
  if (error) {
    console.error('tags fetch (workout) error:', error.message)
    return new Set()
  }
  return new Set((data ?? []).map(r => r.tag_key as string))
}

/** Toggle a tag on today's PLANNED workouts row, lazily creating the row if
 *  it doesn't exist yet. `enabled=true` inserts; `enabled=false` deletes.
 *  Row creation delegates to workoutStore.ensureTodayWorkout — single-flight
 *  with 23505 handling — so a tag toggle racing complete()/flush can't create
 *  a duplicate row or throw on the unique index. */
export async function setWorkoutLogTag(
  activityType: string,
  tag: AvailableTag,
  enabled: boolean,
): Promise<void> {
  const user = await ensureUser()
  const workoutId = await ensureTodayWorkout(getHomeDateStr(), activityType)
  if (!workoutId) throw new Error('Could not create today\'s workout row for tagging')

  if (enabled) {
    const { error } = await supabase
      .from('tags')
      .insert({
        user_id: user.id,
        entity_type: 'workout',
        entity_id: workoutId,
        tag_key: tag.key,
        tag_label: tag.label,
        tag_category: tag.category,
        source: 'user',
      })
    if (error && error.code !== '23505') throw error
  } else {
    const { error } = await supabase
      .from('tags')
      .delete()
      .eq('user_id', user.id)
      .eq('entity_type', 'workout')
      .eq('entity_id', workoutId)
      .eq('tag_key', tag.key)
    if (error) throw error
  }
}
