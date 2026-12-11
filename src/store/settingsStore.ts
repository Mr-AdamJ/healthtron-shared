import type { JournalSettings } from '../types/journalSettings'
import { DEFAULT_JOURNAL_SETTINGS } from '../types/journalSettings'
import { supabase, ensureUser, getUserId } from '../lib/supabase'
import { applyServer, beforeRead, loadedFlag, markEdited, markSent, oneAtATime } from '../lib/settingsSync'

const KEY = 'healthtron_journal_settings'

/** Set once settingsStore.sync has read the server's settings. */
export const journalSettingsLoaded = loadedFlag()
export const loadJournalSettings = () => settingsStore.sync()

const upload = oneAtATime()

export const settingsStore = {
  getSettings(): JournalSettings {
    try {
      const raw = localStorage.getItem(KEY)
      if (raw) return JSON.parse(raw) as JournalSettings
    } catch { /* corrupted localStorage */ }
    return structuredClone(DEFAULT_JOURNAL_SETTINGS)
  },

  saveSettings(settings: JournalSettings): void {
    localStorage.setItem(KEY, JSON.stringify(settings))
    // Before the server's questions are read, these may be the defaults or
    // an old copy: never upload them (see lib/settingsSync).
    if (!journalSettingsLoaded.get()) return
    markEdited([KEY])
    this._persist().catch(console.error)
  },

  /** Upload the device's settings. */
  _persist(): Promise<void> {
    return upload(async () => {
      const userId = await getUserId()
      if (!userId) return
      const settings = this.getSettings()
      const { error } = await supabase
        .from('journal_settings')
        .upsert({ user_id: userId, settings, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
      if (error) { console.error('Settings sync error:', error.message); return }
      markSent({ [KEY]: JSON.stringify(settings) })
    })
  },

  /** Fetch settings from Supabase → update localStorage. Call on login / app start. */
  async sync(): Promise<void> {
    // Race protection: settings saved while the read is out are kept.
    const before = beforeRead(KEY)

    const user = await ensureUser()

    const { data, error } = await supabase
      .from('journal_settings')
      .select('settings, updated_at')
      .eq('user_id', user.id)
      .maybeSingle()

    if (error) { console.error('Settings fetch error:', error.message); return }

    const unsent = !!data?.settings && applyServer(KEY, before, data.settings, data.updated_at)
    journalSettingsLoaded.set()
    // An edit that didn't upload, or no remote settings yet: send this device's.
    if (unsent || !data?.settings) await this._persist()
  },
}
