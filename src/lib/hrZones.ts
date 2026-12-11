const PI_KEY = 'healthtron_personal_info'

// HR zone boundaries: Z1 50-60%, Z2 60-70%, Z3 70-80%, Z4 80-90%, Z5 90%+ of maxHR
// HUNT formula: Male 213-0.65*age, Female 210-0.62*age
// These must stay in sync with supabase/functions/_shared/hrZones.ts.

export const DEFAULT_MAX_HR = 190

export interface HRZone {
  zone: number   // 1-5
  min: number
  max: number    // -1 = no upper bound
  seconds: number
}

/** Sex-specific HUNT formula (Nes et al. 2013) */
export function estimateMaxHR(age: number, sex?: string): number {
  if (sex === 'Female') return Math.round(210 - 0.62 * age)
  return Math.round(213 - 0.65 * age)
}

/**
 * Get the user's max HR from personal info.
 * Falls back to sex-specific HUNT formula if DOB is set, or 190 as a last resort.
 */
export function getMaxHR(): number {
  try {
    const raw = localStorage.getItem(PI_KEY)
    if (raw) {
      const info = JSON.parse(raw)
      const explicit = parseInt(info.maxHR, 10)
      if (explicit > 0) return explicit
      if (info.dateOfBirth) {
        const age = Math.floor((Date.now() - new Date(info.dateOfBirth).getTime()) / 31557600000)
        return estimateMaxHR(age, info.biologicalSex)
      }
    }
  } catch { /* ignore */ }
  return DEFAULT_MAX_HR
}

export interface ZoneBoundary { zone: number; min: number; max: number }

/** Default zone percentages of max HR */
export function getDefaultZoneBoundaries(maxHR: number): ZoneBoundary[] {
  return [
    { zone: 1, min: Math.round(maxHR * 0.50), max: Math.round(maxHR * 0.60) - 1 },
    { zone: 2, min: Math.round(maxHR * 0.60), max: Math.round(maxHR * 0.70) - 1 },
    { zone: 3, min: Math.round(maxHR * 0.70), max: Math.round(maxHR * 0.80) - 1 },
    { zone: 4, min: Math.round(maxHR * 0.80), max: Math.round(maxHR * 0.90) - 1 },
    { zone: 5, min: Math.round(maxHR * 0.90), max: -1 },
  ]
}

/**
 * Get zone boundaries, using custom overrides from personal info if present,
 * otherwise falling back to default percentage-based zones.
 */
export function getZoneBoundaries(maxHR: number): ZoneBoundary[] {
  try {
    const raw = localStorage.getItem(PI_KEY)
    if (raw) {
      const info = JSON.parse(raw)
      if (Array.isArray(info.hrZoneOverrides) && info.hrZoneOverrides.length === 5) {
        return info.hrZoneOverrides.map((z: { zone: number; min: number; max: number }) => ({
          zone: z.zone, min: z.min, max: z.max,
        }))
      }
    }
  } catch { /* ignore */ }
  return getDefaultZoneBoundaries(maxHR)
}

/**
 * Compute time spent in each HR zone from time-series data.
 * `time` and `heartrate` arrays must be the same length.
 * `time` values are in seconds from activity start.
 */
export function computeZoneDurations(
  time: number[],
  heartrate: number[],
  maxHR: number,
): HRZone[] {
  const boundaries = getZoneBoundaries(maxHR)
  const zones: HRZone[] = boundaries.map(b => ({ ...b, seconds: 0 }))

  for (let i = 0; i < heartrate.length; i++) {
    const hr = heartrate[i]
    // Duration of this sample = time to next sample (or 1s for last)
    const dt = i < time.length - 1 ? time[i + 1] - time[i] : 1

    if (hr < zones[0].min) {
      // Below zone 1 — don't count
      continue
    }
    // Find which zone this HR falls into
    let assigned = false
    for (let z = 0; z < zones.length - 1; z++) {
      if (hr >= zones[z].min && hr <= zones[z].max) {
        zones[z].seconds += dt
        assigned = true
        break
      }
    }
    if (!assigned) {
      // Must be zone 5 (above zone 4 max)
      zones[4].seconds += dt
    }
  }

  return zones
}

/** Format seconds as "Xm" or "Xh Ym" */
export function formatZoneTime(seconds: number): string {
  if (seconds < 60) return seconds > 0 ? '<1m' : '0m'
  const h = Math.floor(seconds / 3600)
  const m = Math.round((seconds % 3600) / 60)
  if (h > 0) return `${h}h ${m}m`
  return `${m}m`
}
