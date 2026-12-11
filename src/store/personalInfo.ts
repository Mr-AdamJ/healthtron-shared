// Personal details (user_settings.personal_info) and the home time zone
// (user_settings.tz): what Settings › Personal Information edits and the
// first-time setup fills in. store/macroStore uploads them and reads them back.

import { TZ_KEY } from '../lib/dates'
import type { ZoneBoundary } from '../lib/hrZones'
import { safeSetItem } from '../lib/storage'
import { persistUserSettings } from './macroStore'

export const PI_KEY = 'healthtron_personal_info'

export interface PersonalInfo {
  firstName: string
  dateOfBirth: string       // YYYY-MM-DD
  biologicalSex: string
  heightFt: string
  heightIn: string
  weightLbs: string
  bodyFatPct: string
  activityLevel: string
  goal: string
  hasResistance: string     // 'yes' | 'no'
  isEndurance: string       // 'yes' | 'no'
  maxHR: string             // beats per minute
  hrZoneOverrides: ZoneBoundary[] | null  // null = use defaults
  /** The first-time setup was finished or skipped. Accounts from before it
   *  don't have this; their details say they're set up. */
  setupDone?: boolean
  /** False keeps the Morning Journal card off Today. Absent means on, as it
   *  was before this choice existed. */
  morningJournal?: boolean
}

export const PERSONAL_DEFAULTS: PersonalInfo = {
  firstName: '',
  dateOfBirth: '',
  biologicalSex: '',
  heightFt: '',
  heightIn: '',
  weightLbs: '',
  bodyFatPct: '',
  activityLevel: 'Moderately active',
  goal: 'maintenance',
  hasResistance: '',
  isEndurance: 'no',
  maxHR: '',
  hrZoneOverrides: null,
}

export const ACTIVITY_LEVELS = ['Sedentary', 'Lightly active', 'Moderately active', 'Very active', 'Extremely active']
export const SEXES = ['Male', 'Female', 'Prefer not to say']

export function loadPersonalInfo(): PersonalInfo {
  try {
    const raw = localStorage.getItem(PI_KEY)
    if (raw) return { ...PERSONAL_DEFAULTS, ...JSON.parse(raw) }
  } catch { /* corrupted localStorage */ }
  return { ...PERSONAL_DEFAULTS }
}

export function savePersonalInfo(info: PersonalInfo): void {
  safeSetItem(PI_KEY, JSON.stringify(info))
  persistUserSettings('personal_info').catch(console.error)
}

export function saveHomeZone(zone: string): void {
  safeSetItem(TZ_KEY, JSON.stringify(zone))
  persistUserSettings('tz').catch(console.error)
}

/** Nobody has told this account anything about themselves yet. Only means
 *  something once the server's copy has been read (userSettingsLoaded): a
 *  new phone holds nothing either. */
export function isNewPerson(): boolean {
  try {
    const raw = localStorage.getItem(PI_KEY)
    return raw === null || Object.keys(JSON.parse(raw) ?? {}).length === 0
  } catch {
    return false
  }
}

/** End the first-time setup: everything in one upload. `info` is null when
 *  it was skipped. The zone is saved either way, so the days are right. */
export function finishSetup(zone: string, info: PersonalInfo | null): void {
  safeSetItem(TZ_KEY, JSON.stringify(zone))
  safeSetItem(PI_KEY, JSON.stringify({ ...(info ?? { ...PERSONAL_DEFAULTS, morningJournal: false }), setupDone: true }))
  persistUserSettings('personal_info', 'tz').catch(console.error)
}

export function showsMorningJournal(): boolean {
  return loadPersonalInfo().morningJournal !== false
}
