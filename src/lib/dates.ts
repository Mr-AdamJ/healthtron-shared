import { DEFAULT_ZONE, validZone } from '../../supabase/functions/_shared/homeZone.ts'

export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December']

/** Returns YYYY-MM-DD for a Date object using local timezone */
export function toDateStr(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

// ── The home time zone ────────────────────────────────────────────────────
// Every "today" in the app is the calendar day in the person's home zone, not
// the device's: a trip would otherwise split one evening's meal and workout
// across two days. The zone is a setting (user_settings.tz, kept on the device
// under TZ_KEY by store/macroStore). Set at first-time setup, changed in
// Settings › Personal Information.

export const TZ_KEY = 'healthtron_time_zone'

/** The zone this device is set to. */
export function deviceZone(): string {
  return validZone(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? DEFAULT_ZONE
}

let _zone: { raw: string; zone: string } | null = null

/** The account's home zone. Before this device has read it: the default if
 *  the app has been used here (an install from before the setting ran on it),
 *  else the device's own (a new person, or a new phone for its first second). */
export function homeZone(): string {
  try {
    const raw = localStorage.getItem(TZ_KEY)
    if (raw === null) return localStorage.getItem('healthtron_personal_info') === null ? deviceZone() : DEFAULT_ZONE
    if (_zone?.raw !== raw) _zone = { raw, zone: validZone(JSON.parse(raw)) ?? DEFAULT_ZONE }
    return _zone.zone
  } catch {
    return DEFAULT_ZONE
  }
}

/** Current hour + minute at home (Intl-based, no fragile Date parse) */
export function getHomeTime(): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: homeZone(),
    hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  }).formatToParts(new Date())
  return {
    hour: Number(parts.find(p => p.type === 'hour')!.value),
    minute: Number(parts.find(p => p.type === 'minute')!.value),
  }
}

/** Today's day name at home */
export function getHomeDayName(): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: homeZone(),
    weekday: 'long',
  }).format(new Date())
}

/** Date string (YYYY-MM-DD) at home for any Date (defaults to now) */
export function getHomeDateStr(date?: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: homeZone(),
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date ?? new Date())
  const y = parts.find(p => p.type === 'year')!.value
  const m = parts.find(p => p.type === 'month')!.value
  const d = parts.find(p => p.type === 'day')!.value
  return `${y}-${m}-${d}`
}

/** Today's calendar day at home, as a Date anchored to the device's noon.
 *  `toDateStr(homeToday())` === `getHomeDateStr()`. Use this anywhere the app
 *  needs "today" or "this week" so every date falls on the same day as the
 *  workouts do. Noon keeps it clear of daylight-saving edges. */
export function homeToday(): Date {
  const [y, m, d] = getHomeDateStr().split('-').map(Number)
  return new Date(y, m - 1, d, 12, 0, 0, 0)
}

/** N calendar days before today at home, returned as YYYY-MM-DD.
 *  Pivots on the home date FIRST to avoid an off-by-one for a device set to
 *  another zone — `new Date(); setDate(-N)` works in the device's, so a UTC
 *  browser on a Pacific evening subtracts from tomorrow's UTC day.
 *  Calendar-arithmetic (not 86400 * N seconds) keeps DST-safe semantics. */
export function homeDaysAgo(days: number): string {
  const today = getHomeDateStr()
  const d = new Date(today + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() - days)
  return d.toISOString().slice(0, 10)
}

/** An instant as a clock time at home: "9:20 PM". */
export function homeClock(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-US', {
    hour: 'numeric', minute: '2-digit', timeZone: homeZone(),
  })
}

/** Home clock time minus UTC at an instant, in ms. */
export function homeOffsetMs(at: number): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: homeZone(), hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(new Date(at)).map(x => [x.type, Number(x.value)]))
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(at / 60_000) * 60_000
}

/** Every zone this device knows, for the pickers. */
export function allZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone')
  } catch {
    return []
  }
}

/** "America/New_York" → "New York". */
export function zoneCity(zone: string): string {
  return (zone.split('/').pop() ?? zone).replace(/_/g, ' ')
}
