// Splits and laps for the Activity Detail screen, from the Strava detail
// blobs kept in activities.summary (splits_metric = one entry per km; laps =
// device or manual laps). Every stored run and ride has splits_metric; per-mile
// splits_standard can be missing on rows stored by an older version.

/** One entry of Strava's splits_metric. */
export interface StravaSplit {
  distance?: number | null
  moving_time?: number | null
  average_speed?: number | null
  average_heartrate?: number | null
  elevation_difference?: number | null
}

/** One entry of Strava's laps. */
export interface StravaLap {
  distance?: number | null
  moving_time?: number | null
  average_speed?: number | null
  average_heartrate?: number | null
  max_heartrate?: number | null
}

export interface SplitRow {
  /** Cumulative distance at the end of this row, in km. */
  endKm: number
  distance_m: number
  moving_s: number
  speed_ms: number
  hr: number | null
  elevation_m: number | null
}

export interface LapRow {
  lap: number
  distance_m: number
  moving_s: number
  speed_ms: number
  hr: number | null
  max_hr: number | null
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/**
 * Rows for the splits card, or null when there's nothing worth showing (no
 * splits, or a single one — that's just the whole activity). Long activities
 * are grouped so the card stays at most `maxRows` long: a 32 km ride becomes
 * 2 km rows. Speed and heart rate are time-weighted across a group.
 */
export function splitRows(splits: unknown, maxRows = 20): SplitRow[] | null {
  if (!Array.isArray(splits)) return null
  const valid = (splits as StravaSplit[]).filter(s => (num(s.distance) ?? 0) > 0 && (num(s.moving_time) ?? 0) > 0)
  if (valid.length < 2) return null

  const per = Math.ceil(valid.length / maxRows)
  const rows: SplitRow[] = []
  for (let i = 0; i < valid.length; i += per) {
    const group = valid.slice(i, i + per)
    const distance = group.reduce((s, x) => s + num(x.distance)!, 0)
    const moving = group.reduce((s, x) => s + num(x.moving_time)!, 0)
    const withHr = group.filter(x => num(x.average_heartrate) != null)
    const hrTime = withHr.reduce((s, x) => s + num(x.moving_time)!, 0)
    const withElev = group.filter(x => num(x.elevation_difference) != null)
    // Full rows end at their nominal km (Strava's km splits each run a few
    // metres long, so a running sum drifts to "6.01"); only a short final
    // row ends at its measured distance.
    const startKm = i
    const partial = distance < per * 1000 - 50
    rows.push({
      endKm: partial ? startKm + distance / 1000 : startKm + per,
      distance_m: distance,
      moving_s: moving,
      speed_ms: distance / moving,
      hr: hrTime > 0 ? withHr.reduce((s, x) => s + num(x.average_heartrate)! * num(x.moving_time)!, 0) / hrTime : null,
      elevation_m: withElev.length ? withElev.reduce((s, x) => s + num(x.elevation_difference)!, 0) : null,
    })
  }
  return rows
}

/** Rows for the laps card, or null for fewer than two laps (one lap is the
 *  whole activity, already on the stats card). */
export function lapRows(laps: unknown): LapRow[] | null {
  if (!Array.isArray(laps)) return null
  const valid = (laps as StravaLap[]).filter(l => (num(l.moving_time) ?? 0) > 0)
  if (valid.length < 2) return null
  return valid.map((l, i) => {
    const distance = num(l.distance) ?? 0
    const moving = num(l.moving_time)!
    return {
      lap: i + 1,
      distance_m: distance,
      moving_s: moving,
      speed_ms: num(l.average_speed) ?? (distance > 0 ? distance / moving : 0),
      hr: num(l.average_heartrate),
      max_hr: num(l.max_heartrate),
    }
  })
}

/** "1", "2", … for whole km; "3.04" for a partial final split. Within 20 m
 *  of a whole km counts as whole (Strava's km splits run a few metres long). */
export function kmLabel(km: number): string {
  return Math.abs(km - Math.round(km)) < 0.02 ? String(Math.round(km)) : km.toFixed(2)
}

/** "6:14" or "1:02:10". */
export function clock(seconds: number): string {
  const s = Math.round(seconds)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}
