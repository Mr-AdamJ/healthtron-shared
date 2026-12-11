import { emptyEntry } from '../types/journal'
import type { JournalEntry } from '../types/journal'
import type { JournalSettings } from '../types/journalSettings'
import { supabase, ensureUser, getUserId } from '../lib/supabase'
import { toDateStr, homeDaysAgo } from '../lib/dates'

// ── Local cache (keeps UI snappy + works offline) ──────────────────────────
const CACHE_KEY = 'healthtron_journal'
const DATES_KEY = 'healthtron_journal_dates'

// Module-level memo so readers (hasEntry, streak, completion, etc.) don't
// re-parse localStorage on every render. All writes funnel through
// writeCache() / cacheEntry(), which keep _cache and disk in sync.
let _cache: Record<string, JournalEntry> | null = null
let _datesIndex: string[] | null = null

function loadCache(): Record<string, JournalEntry> {
  if (_cache !== null) return _cache
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    _cache = raw ? JSON.parse(raw) : {}
  } catch {
    _cache = {}
  }
  for (const { entry } of Object.values(readUnsent())) _cache![entry.date] = entry
  return _cache!
}

const MAX_CACHE_ENTRIES = 200

function writeCache(entries: Record<string, JournalEntry>) {
  const keys = Object.keys(entries)
  let final: Record<string, JournalEntry>
  if (keys.length > MAX_CACHE_ENTRIES) {
    // Keep the most recent entries by date, and any not uploaded yet
    const unsent = readUnsent()
    const sorted = keys.sort().reverse().filter((k, i) => i < MAX_CACHE_ENTRIES || k in unsent)
    final = {}
    for (const k of sorted) final[k] = entries[k]
  } else {
    final = entries
  }
  _cache = final
  localStorage.setItem(CACHE_KEY, JSON.stringify(final))
}

function cacheEntry(entry: JournalEntry) {
  const all = loadCache()
  all[entry.date] = entry
  writeCache(all)
}

// ── Entries not uploaded yet ───────────────────────────────────────────────
// Every save waits here, by date, until its upload lands. A sync keeps these
// entries whatever the server says and sends them again: an entry whose
// upload failed used to look like one deleted on the server, and the next
// sync removed the only copy.
const UNSENT_KEY = 'healthtron_journal_unsent'

type Presented = Record<string, { type: string; options: string[] }>

interface UnsentEntry {
  entry: JournalEntry
  /** The questions shown when it was saved. */
  presented: Presented
}

// Entries the disk had no room for; they last as long as the page.
const _unsentInMemory: Record<string, UnsentEntry> = {}

function readUnsent(): Record<string, UnsentEntry> {
  try {
    return { ...JSON.parse(localStorage.getItem(UNSENT_KEY) ?? '{}'), ..._unsentInMemory }
  } catch { return { ..._unsentInMemory } }
}

/** False when the disk had no room. */
function keepUnsent(item: UnsentEntry): boolean {
  const { date } = item.entry
  delete _unsentInMemory[date]
  try {
    localStorage.setItem(UNSENT_KEY, JSON.stringify({ ...readUnsent(), [date]: item }))
    return true
  } catch {
    _unsentInMemory[date] = item
    return false
  }
}

/** Drop the copy of `sent`, unless the entry was saved again since. */
function dropUnsent(sent: JournalEntry) {
  const { [sent.date]: current, ...rest } = readUnsent()
  if (current?.entry.savedAt !== sent.savedAt) return
  delete _unsentInMemory[sent.date]
  try {
    if (Object.keys(rest).length === 0) localStorage.removeItem(UNSENT_KEY)
    else localStorage.setItem(UNSENT_KEY, JSON.stringify(rest))
  } catch { /* stays, and the next resend finds it on the server */ }
}

// Lightweight index of ALL dates that have saved entries (survives 90-day sync window)
function loadDatesIndex(): string[] {
  if (_datesIndex !== null) return _datesIndex
  try {
    const raw = localStorage.getItem(DATES_KEY)
    _datesIndex = raw ? JSON.parse(raw) : []
  } catch { _datesIndex = [] }
  return _datesIndex!
}

function writeDatesIndex(dates: string[]) {
  _datesIndex = dates
  localStorage.setItem(DATES_KEY, JSON.stringify(dates))
}

// ── Column registry: maps questionId → dedicated Supabase column name ──────
// Populated on sync. Promoted questions write directly to their column
// instead of custom_fields, so data lands in the right place immediately.
let columnRegistry: Record<string, string> = {}
let _registryLoaded = false

async function loadRegistry(): Promise<void> {
  const { data, error } = await supabase
    .from('journal_column_registry')
    .select('question_id, column_name')
  if (error) return // leave _registryLoaded false so the next save retries
  columnRegistry = Object.fromEntries(
    (data ?? []).map((r: { question_id: string; column_name: string }) => [r.question_id, r.column_name])
  )
  _registryLoaded = true
}

/** Ensure the registry has been fetched at least once before a write. Without
 *  this, a save that happens before any sync (or after a failed registry
 *  fetch — e.g. spotty connectivity) routes promoted questions into
 *  custom_fields instead of their dedicated column, stranding the answer
 *  there. The DB re-sweep in promote_custom_journal_columns() repairs strands
 *  after the fact; this prevents them. Cheap after the first success. */
async function ensureRegistryLoaded(): Promise<void> {
  if (_registryLoaded) return
  await loadRegistry()
}

// ── Row shape in Supabase (snake_case) ─────────────────────────────────────
interface DbRow {
  user_id: string
  date: string
  sleep_rating: string | null
  sleep_location: string | null
  sleep_ease: string | null
  physical_symptoms: string[]
  sleep_notes: string
  bed_activities: string[]
  digestion: string | null
  alcohol: string | null
  recharge: string | null
  supplements: string[]
  custom_fields: Record<string, string | string[]> | null
  questions_presented: Record<string, { type: string; options: string[] }> | null
  saved_at: string
}

// ── 'none' convention ─────────────────────────────────────────────────────
// Distinguishes "user saw the question but didn't answer" from
// "question wasn't available" (NULL). See questions_presented for full context.
const NONE = 'none'
const NONE_ARR = [NONE]
const isNoneArr = (a: string[] | null | undefined) =>
  a !== null && a !== undefined && a.length === 1 && a[0] === NONE

// Built-in question ID → Supabase column + value type
const BUILTIN: Record<string, { col: string; kind: 'single' | 'multi' | 'text' }> = {
  sleepRating:      { col: 'sleep_rating',      kind: 'single' },
  sleepLocation:    { col: 'sleep_location',     kind: 'single' },
  sleepEase:        { col: 'sleep_ease',         kind: 'single' },
  physicalSymptoms: { col: 'physical_symptoms',  kind: 'multi'  },
  sleepNotes:       { col: 'sleep_notes',        kind: 'text'   },
  bedActivities:    { col: 'bed_activities',     kind: 'multi'  },
  digestion:        { col: 'digestion',          kind: 'single' },
  alcohol:          { col: 'alcohol',            kind: 'single' },
  recharge:         { col: 'recharge',           kind: 'single' },
  supplements:      { col: 'supplements',        kind: 'multi'  },
}

// Build the questions_presented snapshot from current settings
function buildPresented(settings: JournalSettings): Presented {
  const out: Presented = {}
  for (const section of settings.sections) {
    if (!section.enabled) continue
    for (const q of section.questions) {
      if (!q.enabled) continue
      out[q.id] = {
        type: q.type,
        options: (q.options ?? []).filter(o => !q.disabledOptions?.includes(o)),
      }
    }
  }
  return out
}

// Apply the 'none' convention: presented + empty → explicit 'none'
function applyNone(raw: unknown, kind: 'single' | 'multi' | 'text'): unknown {
  if (kind === 'single') return raw ?? NONE
  if (kind === 'multi') {
    const arr = raw as string[] | null | undefined
    return (arr && arr.length > 0) ? arr : NONE_ARR
  }
  return (raw as string) || NONE
}

function toRow(e: JournalEntry, userId: string, presented: Presented): Record<string, unknown> {
  const savedAt = e.savedAt || new Date().toISOString()

  const row: Record<string, unknown> = {
    user_id: userId,
    date: e.date,
    questions_presented: presented,
    saved_at: savedAt,
  }

  // Built-in fields: apply 'none' if presented, null if retired
  for (const [qId, { col, kind }] of Object.entries(BUILTIN)) {
    const raw = (e as unknown as Record<string, unknown>)[qId]
    row[col] = presented[qId] ? applyNone(raw, kind) : null
  }

  // Custom fields: route promoted → dedicated column, rest → custom_fields
  const unpromoted: Record<string, string | string[]> = {}
  for (const [qId, pq] of Object.entries(presented)) {
    if (BUILTIN[qId]) continue // already handled
    const raw = (e.extras ?? {})[qId]
    const kind = pq.type === 'multi-select' ? 'multi' : pq.type === 'text' ? 'text' : 'single'
    const val = applyNone(raw, kind) as string | string[]
    const colName = columnRegistry[qId]
    if (colName) {
      row[colName] = val
    } else {
      unpromoted[qId] = val
    }
  }
  row.custom_fields = Object.keys(unpromoted).length > 0 ? unpromoted : null

  return row
}

function fromRow(r: DbRow): JournalEntry {
  const extras: Record<string, string | string[]> = {}

  // Read unpromoted custom fields from JSONB, stripping 'none' sentinel
  if (r.custom_fields) {
    for (const [k, v] of Object.entries(r.custom_fields)) {
      if (v === NONE) continue
      if (Array.isArray(v) && isNoneArr(v)) continue
      extras[k] = v
    }
  }

  // Read promoted questions from their dedicated columns
  for (const [qId, colName] of Object.entries(columnRegistry)) {
    const val = (r as unknown as Record<string, unknown>)[colName]
    if (val === null || val === undefined || val === NONE) continue
    if (Array.isArray(val) && isNoneArr(val as string[])) continue
    extras[qId] = val as string | string[]
  }

  return {
    date: r.date,
    sleepRating: r.sleep_rating === NONE ? undefined : (r.sleep_rating as JournalEntry['sleepRating']) ?? undefined,
    sleepLocation: r.sleep_location === NONE ? undefined : (r.sleep_location as JournalEntry['sleepLocation']) ?? undefined,
    sleepEase: r.sleep_ease === NONE ? undefined : (r.sleep_ease as JournalEntry['sleepEase']) ?? undefined,
    physicalSymptoms: isNoneArr(r.physical_symptoms) ? [] : (r.physical_symptoms ?? []) as JournalEntry['physicalSymptoms'],
    sleepNotes: r.sleep_notes === NONE ? '' : r.sleep_notes ?? '',
    bedActivities: isNoneArr(r.bed_activities) ? [] : (r.bed_activities ?? []) as JournalEntry['bedActivities'],
    digestion: r.digestion === NONE ? undefined : (r.digestion as JournalEntry['digestion']) ?? undefined,
    alcohol: r.alcohol === NONE ? undefined : (r.alcohol as JournalEntry['alcohol']) ?? undefined,
    recharge: r.recharge === NONE ? undefined : (r.recharge as JournalEntry['recharge']) ?? undefined,
    supplements: isNoneArr(r.supplements) ? [] : (r.supplements ?? []) as JournalEntry['supplements'],
    extras,
    savedAt: r.saved_at,
  }
}

// ── Uploading ──────────────────────────────────────────────────────────────
// One upload at a time per date, each sending the latest save, so an older
// one can't land last.
const _uploads = new Map<string, Promise<void>>()

/** Upload the unsent entry for `date`, if there is one; throws if that
 *  fails. `resend`: not a save the user just made, so a newer copy on the
 *  server (saved on another device) wins. */
function uploadUnsent(date: string, resend = false): Promise<void> {
  const asked = readUnsent()[date]?.entry.savedAt
  const run = (_uploads.get(date) ?? Promise.resolve()).catch(() => {}).then(async () => {
    // Registry must be loaded before toRow() so promoted questions write to
    // their dedicated column, not custom_fields. Parallel with ensureUser —
    // both were independent awaits before the write anyway.
    const [user] = await Promise.all([ensureUser(), ensureRegistryLoaded()])
    const item = readUnsent()[date]
    if (!item) return

    if (resend) {
      // Saved again meanwhile: that save has its own upload.
      if (item.entry.savedAt !== asked) return
      const { data, error } = await supabase
        .from('journal_entries')
        .select('saved_at')
        .eq('user_id', user.id)
        .eq('date', date)
        .maybeSingle()
      if (error) throw new Error(error.message)
      const savedAt = (data as { saved_at: string } | null)?.saved_at
      if (savedAt && Date.parse(savedAt) >= Date.parse(item.entry.savedAt)) { dropUnsent(item.entry); return }
    }

    const { error } = await supabase
      .from('journal_entries')
      .upsert(toRow(item.entry, user.id, item.presented), { onConflict: 'user_id,date' })
    if (error) throw new Error(error.message)
    dropUnsent(item.entry)
  })
  _uploads.set(date, run)
  return run
}

async function resendUnsent(): Promise<void> {
  await Promise.all(Object.keys(readUnsent()).map(date =>
    uploadUnsent(date, true).catch(err => console.error(`journal ${date} not uploaded yet:`, err))))
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => { resendUnsent().catch(console.error) })
}

// ── Store ──────────────────────────────────────────────────────────────────
export const journalStore = {
  get(date: string): JournalEntry | null {
    return loadCache()[date] ?? null
  },

  getOrEmpty(date: string): JournalEntry {
    return loadCache()[date] ?? emptyEntry(date)
  },

  hasEntry(date: string): boolean {
    if (loadCache()[date]?.savedAt) return true
    // Check dates index for entries beyond the 90-day sync window
    return loadDatesIndex().includes(date)
  },

  allDates(): string[] {
    // Dates index covers all entries (including those older than 90-day sync window)
    const index = loadDatesIndex()
    if (index.length > 0) return index
    // Fallback to cache keys before first sync completes
    return Object.keys(loadCache()).sort().reverse()
  },

  streak(today: string): number {
    const all = loadCache()
    let count = 0
    const d = new Date(today + 'T12:00:00')
    while (true) {
      const k = toDateStr(d)
      if (!all[k]?.savedAt) break
      count++
      d.setDate(d.getDate() - 1)
    }
    return count
  },

  completion(today: string, days = 30): number {
    const all = loadCache()
    let done = 0
    const d = new Date(today + 'T12:00:00')
    for (let i = 0; i < days; i++) {
      const k = toDateStr(d)
      if (all[k]?.savedAt) done++
      d.setDate(d.getDate() - 1)
    }
    return Math.round((done / days) * 100)
  },

  async save(entry: JournalEntry, settings: JournalSettings): Promise<void> {
    const stamped = { ...entry, savedAt: new Date().toISOString() }
    const kept = keepUnsent({ entry: stamped, presented: buildPresented(settings) })
    // A full disk mustn't stop the upload.
    try { cacheEntry(stamped) } catch (err) { console.error('journal cache write failed:', err) }

    try {
      await uploadUnsent(stamped.date)
    } catch (err) {
      console.error('journal upload failed:', err)
      throw new Error(kept
        ? 'Saved on this device but not uploaded yet. The app will keep trying.'
        : 'Not saved: no connection, and this device’s storage is full. Keep the app open and try again.', { cause: err })
    }
  },

  /** Fetch a single entry on demand (for dates outside the 90-day sync window). */
  async fetchEntry(date: string): Promise<JournalEntry | null> {
    const cached = loadCache()[date]
    if (cached?.savedAt) return cached

    await loadRegistry()
    const userId = await getUserId()
    if (!userId) return null

    const { data } = await supabase
      .from('journal_entries')
      .select('*')
      .eq('user_id', userId)
      .eq('date', date)
      .maybeSingle()

    if (!data) return null
    const entry = fromRow(data as DbRow)
    cacheEntry(entry)
    return entry
  },

  async sync(): Promise<void> {
    // Race protection: timestamp the start of sync so the merge loop below
    // can tell "this local entry was saved before sync started" from "the
    // user saved during sync's async window."
    const syncStartedAt = new Date().toISOString()

    // Fetch registry and userId in parallel to avoid waterfall
    const [, userId] = await Promise.all([
      loadRegistry(),
      getUserId(),
    ])
    if (!userId) return

    // First, so the read below includes what lands. What doesn't is kept.
    await resendUnsent()
    const unsentBefore = Object.keys(readUnsent())

    // Only sync the last 90 days — keeps the query fast as data grows.
    // Older entries remain in the localStorage cache from prior syncs.
    const cutoffStr = homeDaysAgo(90)

    // Fetch full recent entries + lightweight dates index in parallel
    const [entriesResult, datesResult] = await Promise.all([
      supabase
        .from('journal_entries')
        .select('*')
        .eq('user_id', userId)
        .gte('date', cutoffStr)
        .order('date', { ascending: false }),
      supabase
        .from('journal_entries')
        .select('date')
        .eq('user_id', userId)
        .order('date', { ascending: false })
        .limit(2000),
    ])

    if (entriesResult.error) { console.error('Supabase sync error:', entriesResult.error.message); return }

    // Merge with existing cache so older entries aren't lost; reconcile
    // deletes within the sync window (server is authoritative there).
    // Race protection: per-entry savedAt comparison. journalStore.save sets
    // savedAt = new Date().toISOString() synchronously before upserting; if
    // the local copy is newer than what we just read from Supabase, the user
    // saved during our async window and their save is canonical — preserve
    // it (and mark the date as "present" so the delete loop doesn't drop it).
    // Same family as workoutStore.syncFromSupabase; see the May 18 fix.
    // An entry not uploaded yet (or whose upload landed during the read) is
    // the user's latest: it's kept as if the server had it.
    const all = loadCache()
    const keep = new Set([...unsentBefore, ...Object.keys(readUnsent())])
    const serverDates = new Set<string>()
    for (const row of (entriesResult.data ?? []) as DbRow[]) {
      const remote = fromRow(row)
      const local = all[row.date]
      serverDates.add(row.date)
      if (keep.has(row.date)) continue
      // ISO 8601 timestamps compare lexically. Falsy savedAt on either side
      // (legacy entries, or local typed-but-never-saved) falls through to
      // server-wins, which is the correct default.
      if (local?.savedAt && remote.savedAt && local.savedAt > remote.savedAt) continue
      all[row.date] = remote
    }
    for (const date of keep) serverDates.add(date)
    for (const date of Object.keys(all)) {
      if (date >= cutoffStr && !serverDates.has(date)) {
        // Don't drop entries the user just saved during our sync window —
        // their upsert may not have landed before our entriesResult read.
        // A local savedAt later than syncStartedAt means concurrent save.
        if (all[date]?.savedAt && all[date].savedAt > syncStartedAt) continue
        delete all[date]
      }
    }
    writeCache(all)

    // Update dates index (covers all entries, not just last 90 days)
    if (datesResult.data) {
      const dates = datesResult.data.map((r: { date: string }) => r.date)
      writeDatesIndex([...new Set([...dates, ...keep])].sort().reverse())
    }
  },
}
