import { supabase, getUserId } from '../lib/supabase'
import { getHomeTime, getHomeDateStr, toDateStr } from '../lib/dates'
import { applyServer, beforeRead, loadedFlag, markEdited, markSent, oneAtATime } from '../lib/settingsSync'
import { fetchUserSettingsRow, type UserSettingsRead } from './macroStore'

const ITEMS_KEY = 'healthtron_bedtime_items'
const CHECKED_KEY = 'healthtron_bedtime_checked'
export const MAX_BEDTIME_ITEMS = 5

export interface BedtimeItem {
  id: string
  label: string
  enabled: boolean
}

function makeId(): string {
  return `bt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
}

// A starting point for a new account, saved to it on the first open.
const DEFAULT_ITEMS: BedtimeItem[] = [
  { id: 'bt_start_1', label: 'Dim the lights', enabled: true },
  { id: 'bt_start_2', label: 'Put screens away', enabled: true },
  { id: 'bt_start_3', label: 'Read', enabled: true },
]

/** Set once bedtimeStore.sync has read the server's list. */
export const bedtimeLoaded = loadedFlag()
export const loadBedtime = () => bedtimeStore.sync()

const upload = oneAtATime()

export const bedtimeStore = {
  getItems(): BedtimeItem[] {
    try {
      const raw = localStorage.getItem(ITEMS_KEY)
      if (raw) {
        const parsed = JSON.parse(raw)
        // Migrate from old string[] format
        if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === 'string') {
          const migrated = (parsed as string[]).map(label => ({ id: makeId(), label, enabled: true }))
          this.saveItems(migrated)
          return migrated
        }
        // Migrate from {label, enabled} without id
        if (Array.isArray(parsed) && parsed.length > 0 && !parsed[0].id) {
          const migrated = parsed.map((item: { label: string; enabled: boolean }) => ({ ...item, id: makeId() }))
          this.saveItems(migrated)
          return migrated
        }
        return parsed as BedtimeItem[]
      }
    } catch { /* corrupted */ }
    return structuredClone(DEFAULT_ITEMS)
  },

  makeId,

  /** Only enabled items (for the dashboard checklist) */
  getEnabledItems(): string[] {
    return this.getItems().filter(i => i.enabled).map(i => i.label)
  },

  saveItems(items: BedtimeItem[]) {
    localStorage.setItem(ITEMS_KEY, JSON.stringify(items))
    // Before the server's list is read, this one may be the defaults or an
    // old copy: never upload it (see lib/settingsSync).
    if (!bedtimeLoaded.get()) return
    markEdited([ITEMS_KEY])
    this._persist().catch(console.error)
  },

  /** Upload the device's items. */
  _persist(): Promise<void> {
    return upload(async () => {
      const userId = await getUserId()
      if (!userId) return
      const items = this.getItems()
      const { error } = await supabase
        .from('user_settings')
        .update({ bedtime_items: items, updated_at: new Date().toISOString() })
        .eq('user_id', userId)
      if (error) { console.error('bedtime sync error:', error.message); return }
      markSent({ [ITEMS_KEY]: JSON.stringify(items) })
    })
  },

  /** `read`: the app-open read of the user_settings row
   *  (macroStore.fetchUserSettingsRow), started in the same synchronous block
   *  as this call so it is shared rather than repeated. Without it, this
   *  reads the row itself. */
  async sync(read?: Promise<UserSettingsRead>): Promise<void> {
    // Race protection: items saved while the read is out are kept.
    const before = beforeRead(ITEMS_KEY)

    const { data, error } = await (read ?? fetchUserSettingsRow())
    if (error) { console.error('bedtime fetch error:', error.message); return }

    const remote = data?.bedtime_items
    const hasRemote = Array.isArray(remote) && remote.length > 0
    const unsent = hasRemote && applyServer(ITEMS_KEY, before, remote, data?.updated_at)
    bedtimeLoaded.set()
    // An edit that didn't upload, or no remote list yet: send this device's.
    if (unsent || !hasRemote) await this._persist()
  },

  /** Get checked items for tonight's date key (the date flips at 2am) */
  getChecked(): string[] {
    try {
      const raw = localStorage.getItem(CHECKED_KEY)
      if (raw) {
        const data = JSON.parse(raw) as { date: string; items: string[] }
        if (data.date === tonightKey()) return data.items
      }
    } catch { /* corrupted */ }
    return []
  },

  toggleChecked(item: string) {
    const checked = this.getChecked()
    const next = checked.includes(item)
      ? checked.filter(i => i !== item)
      : [...checked, item]
    localStorage.setItem(CHECKED_KEY, JSON.stringify({ date: tonightKey(), items: next }))
    return next
  },
}

/** Which content should the always-visible dashboard widget show? */
export type DashboardWidgetMode = 'bedtime' | 'workout' | 'idle'

export function getDashboardWidgetMode(): DashboardWidgetMode {
  const { hour } = getHomeTime()
  // 8 PM – 2 AM: bedtime
  if (hour >= 20 || hour < 2) return 'bedtime'
  // 8 AM – 8 PM: workout window
  if (hour >= 8) return 'workout'
  // 2 AM – 8 AM: idle
  return 'idle'
}

/** Stable key for "tonight" — doesn't flip until 2am */
function tonightKey(): string {
  const dateStr = getHomeDateStr()
  const { hour } = getHomeTime()
  const date = new Date(`${dateStr}T12:00:00`)
  if (hour < 2) date.setDate(date.getDate() - 1)
  return toDateStr(date)
}
