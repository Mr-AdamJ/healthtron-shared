// Provider-neutral HR-zone math for Edge Functions.
//
// The zone model is the user's, not a provider's — it must outlive whichever
// service happens to deliver the samples. _shared/strava.ts converts its
// streams into samples and calls in here, so every row the app zones itself is
// zoned by this one function.
//
// Boundaries: Z1 50–60%, Z2 60–70%, Z3 70–80%, Z4 80–90%, Z5 90%+ of maxHR.
// HUNT formula: Male 213−0.65·age, Female 210−0.62·age.
// These must stay in sync with src/lib/hrZones.ts.
//
// Input is timestamped `[{ t: ISO timestamp, v: bpm }]` samples; sample
// duration comes from consecutive timestamp deltas. Strava's parallel
// `time[]` / `heartrate[]` stream arrays are converted to this shape by
// _shared/strava.ts (streamsToHRSamples).

export const DEFAULT_MAX_HR = 190

export interface ZoneBoundary {
  zone: number
  min: number
  /** -1 = no upper bound (zone 5) */
  max: number
}

export interface HRZone extends ZoneBoundary {
  seconds: number
}

export interface HRSample {
  /** ISO 8601 timestamp */
  t: string
  /** beats per minute */
  v: number
}

export function getDefaultZoneBoundaries(maxHR: number): ZoneBoundary[] {
  return [
    { zone: 1, min: Math.round(maxHR * 0.50), max: Math.round(maxHR * 0.60) - 1 },
    { zone: 2, min: Math.round(maxHR * 0.60), max: Math.round(maxHR * 0.70) - 1 },
    { zone: 3, min: Math.round(maxHR * 0.70), max: Math.round(maxHR * 0.80) - 1 },
    { zone: 4, min: Math.round(maxHR * 0.80), max: Math.round(maxHR * 0.90) - 1 },
    { zone: 5, min: Math.round(maxHR * 0.90), max: -1 },
  ]
}

// A single sample can only ever account for this much elapsed time. Samples
// can arrive at irregular intervals, and a paused or auto-paused workout
// leaves a long gap between two consecutive readings — uncapped, one sample
// either side of a 12-minute pause would credit 12 minutes to whatever zone
// the athlete happened to be in. Capping bounds that error to the sampling
// period. Strava's 1 Hz streams are unaffected except across such pauses.
const MAX_SAMPLE_SECONDS = 120

/**
 * Time spent in each HR zone, from timestamped samples.
 * Returns null when there aren't enough samples to say anything.
 */
export function computeZonesFromSamples(
  samples: HRSample[] | null | undefined,
  maxHR: number,
  zoneOverrides?: ZoneBoundary[] | null,
): HRZone[] | null {
  if (!samples || samples.length < 2) return null

  // Defensive sort — order is not guaranteed by the exporter. Drop unparseable
  // timestamps and non-positive BPM rather than letting them poison the deltas.
  const clean = samples
    .map(s => ({ ms: new Date(s.t).getTime(), v: Number(s.v) }))
    .filter(s => Number.isFinite(s.ms) && Number.isFinite(s.v) && s.v > 0)
    .sort((a, b) => a.ms - b.ms)

  if (clean.length < 2) return null

  const boundaries = zoneOverrides ?? getDefaultZoneBoundaries(maxHR)
  const zones: HRZone[] = boundaries.map(b => ({ ...b, seconds: 0 }))

  for (let i = 0; i < clean.length; i++) {
    const hr = clean[i].v
    const rawDt = i < clean.length - 1
      ? (clean[i + 1].ms - clean[i].ms) / 1000
      : 1
    const dt = Math.min(Math.max(rawDt, 0), MAX_SAMPLE_SECONDS)

    // Below zone 1 is not training time — matches the Strava-era behaviour and
    // src/lib/hrZones.ts, so historical and new rows stay comparable.
    if (hr < zones[0].min) continue

    let assigned = false
    for (let z = 0; z < zones.length - 1; z++) {
      if (hr >= zones[z].min && hr <= zones[z].max) {
        zones[z].seconds += dt
        assigned = true
        break
      }
    }
    if (!assigned) zones[4].seconds += dt
  }

  // Whole seconds — the column has always held integers, and the UI formats
  // from them.
  for (const z of zones) z.seconds = Math.round(z.seconds)

  // All-zero means every sample sat below zone 1 (e.g. a stretching session).
  // That's a real answer, not missing data, so it is returned as-is.
  return zones
}

/**
 * The user's max HR and any custom zone overrides, read straight from
 * user_settings.personal_info over PostgREST.
 *
 * Takes a `rest` caller rather than a Supabase client so it works in functions
 * that talk to PostgREST directly (the Strava ingest) without pulling in the
 * supabase-js dependency.
 */
export async function getUserMaxHR(
  rest: (path: string, method: string, body?: unknown) => Promise<{ status: number; data: unknown }>,
  userId: string,
): Promise<{ maxHR: number; zoneOverrides: ZoneBoundary[] | null }> {
  let pi: Record<string, unknown> | null = null
  try {
    const res = await rest(
      `user_settings?select=personal_info&user_id=eq.${userId}&limit=1`,
      'GET',
      undefined,
    )
    const rows = Array.isArray(res.data)
      ? res.data as Array<{ personal_info: Record<string, unknown> | null }>
      : []
    pi = rows[0]?.personal_info ?? null
  } catch {
    // Fall through to the default — a settings read failure must never stop
    // a workout from being ingested.
  }

  let maxHR = Number(pi?.maxHR) || 0
  const dob = pi?.dateOfBirth as string | undefined
  if (!maxHR && dob) {
    const age = Math.floor((Date.now() - new Date(dob).getTime()) / 31557600000)
    maxHR = pi?.biologicalSex === 'Female'
      ? Math.round(210 - 0.62 * age)   // HUNT female
      : Math.round(213 - 0.65 * age)   // HUNT male
  }
  if (!maxHR) maxHR = DEFAULT_MAX_HR

  const overrides = pi?.hrZoneOverrides
  const zoneOverrides = Array.isArray(overrides) && overrides.length === 5
    ? overrides as ZoneBoundary[]
    : null

  return { maxHR, zoneOverrides }
}
