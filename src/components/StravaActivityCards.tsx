import { Fragment, useEffect, useMemo, useState } from 'react'
import { activityCalories, formatDuration, formatDistance, formatPace, getSportStyle, hasStravaId, isPreviewActivity, sportLabel, STRAVA_MAP, type StravaActivityDetail } from '../lib/strava'
import { splitRows, lapRows, kmLabel, clock, type SplitRow, type LapRow } from '../lib/splits'
import { getMaxHR, getZoneBoundaries, computeZoneDurations, formatZoneTime, type HRZone } from '../lib/hrZones'
import { BLUE, TEAL, GREEN, AMBER, RED, CARD_BG, CARD_BORDER, DIM, LABEL } from '../theme'
import {
  getTagDefinitions,
  getActivityTagKeys,
  setActivityTag,
  appliesToSportFromStrava,
  appliesToSportFromTypeId,
  type AvailableTag,
} from '../lib/activityTags'
import { WorkoutLogTagsCard } from './dashboard/WorkoutLogTagsCard'
import { formatStrain, zonesAreWhoops } from '../lib/whoop'

const ZONE_COLORS = [BLUE, TEAL, GREEN, AMBER, RED]

function StatBox({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ flex: 1, minWidth: 0 }}>
      <div style={{ fontSize: 10, fontWeight: 600, letterSpacing: '0.5px', color: LABEL, marginBottom: 4 }}>{label}</div>
      <div style={{ fontSize: 16, fontWeight: 600, color: '#fff' }}>{value || '—'}</div>
    </div>
  )
}

function ActivityStatsCard({ activity }: { activity: StravaActivityDetail }) {
  // Distance / pace row only appears when at least one of the values is
  // meaningful — strength workouts (Strava sport_type=WeightTraining) report
  // 0 distance and null speed, and rendering "— / —" there is just visual
  // noise.
  const showDistanceRow = activity.distance_m > 0 || activity.average_speed_ms != null
  const showHrRow = activity.average_heartrate != null || activity.max_heartrate != null
  // Half-width cells that share the last row: climb, and Whoop's strain when
  // the band recorded this session (alone, or alongside the watch).
  const extras: Array<{ label: string; value: string }> = []
  if (activity.total_elevation_gain_m > 0) extras.push({ label: 'ELEVATION', value: `${Math.round(activity.total_elevation_gain_m)} m` })
  const strain = formatStrain(activity.whoop?.strain)
  if (strain) extras.push({ label: 'WHOOP STRAIN', value: strain })
  return (
    <div style={{
      background: CARD_BG,
      borderRadius: 16,
      border: CARD_BORDER,
      padding: 16,
    }}>
      <div style={{ display: 'flex', gap: 12, marginBottom: showDistanceRow || showHrRow ? 14 : 0 }}>
        <StatBox label="DURATION" value={formatDuration(activity.moving_time_s)} />
        <StatBox label="CALORIES" value={`${activityCalories(activity) ?? '—'}`} />
      </div>
      {showDistanceRow && (
        <div style={{ display: 'flex', gap: 12, marginBottom: showHrRow ? 14 : 0 }}>
          <StatBox label="DISTANCE" value={formatDistance(activity.distance_m, activity.sport_type)} />
          <StatBox label="AVG PACE" value={activity.average_speed_ms ? formatPace(activity.average_speed_ms, activity.sport_type) : '—'} />
        </div>
      )}
      {showHrRow && (
        <div style={{ display: 'flex', gap: 12 }}>
          <StatBox label="AVG HEART RATE" value={activity.average_heartrate ? `${Math.round(activity.average_heartrate)} bpm` : '—'} />
          <StatBox label="MAX HEART RATE" value={activity.max_heartrate ? `${Math.round(activity.max_heartrate)} bpm` : '—'} />
        </div>
      )}
      {extras.length > 0 && (
        <div style={{ display: 'flex', gap: 12, marginTop: 14 }}>
          {extras.map(e => <StatBox key={e.label} label={e.label} value={e.value} />)}
          {/* spacer keeps a lone cell at half-width to match the rows above */}
          {extras.length === 1 && <div style={{ flex: 1, minWidth: 0 }} />}
        </div>
      )}
    </div>
  )
}

const cardStyle = { background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 16, marginTop: 12 } as const
const cardTitleStyle = { fontSize: 11, fontWeight: 600, letterSpacing: '0.5px', color: LABEL, marginBottom: 12 } as const
const headCellStyle = { fontSize: 10, fontWeight: 600, letterSpacing: '0.5px', color: LABEL } as const
const cellStyle = { fontSize: 13, fontWeight: 500, color: '#fff', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } as const

/** Per-km splits: pace (or speed for rides) with a bar scaled to the fastest
 *  row, heart rate, and elevation change. */
function SplitsCard({ rows, sport }: { rows: SplitRow[]; sport: string }) {
  const fastest = Math.max(...rows.map(r => r.speed_ms))
  const barColor = getSportStyle(sport).color
  const showHr = rows.some(r => r.hr != null)
  const showElev = rows.some(r => r.elevation_m != null)
  const grouped = rows.length > 1 && rows[0].endKm > 1.5
  const cols = `40px 1fr ${showHr ? '36px ' : ''}${showElev ? '56px' : ''}`
  return (
    <div style={cardStyle}>
      <div style={cardTitleStyle}>SPLITS{grouped ? ` · PER ${Math.round(rows[0].endKm)} KM` : ''}</div>
      <div style={{ display: 'grid', gridTemplateColumns: cols, columnGap: 10, rowGap: 9, alignItems: 'center' }}>
        <div style={headCellStyle}>KM</div>
        <div style={headCellStyle}>{/ride|bike|cycling/i.test(sport) ? 'SPEED' : 'PACE'}</div>
        {showHr && <div style={{ ...headCellStyle, textAlign: 'right' }}>HR</div>}
        {showElev && <div style={{ ...headCellStyle, textAlign: 'right' }}>ELEV</div>}
        {rows.map(r => (
          <Fragment key={r.endKm}>
            <div style={{ ...cellStyle, color: DIM }}>{kmLabel(r.endKm)}</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
              <div style={{ flex: 1, height: 8, borderRadius: 3, background: 'rgba(255,255,255,0.06)', overflow: 'hidden' }}>
                <div style={{ width: `${Math.max(4, (r.speed_ms / fastest) * 100)}%`, height: '100%', borderRadius: 3, background: barColor }} />
              </div>
              <span style={{ ...cellStyle, minWidth: 70, textAlign: 'right' }}>{formatPace(r.speed_ms, sport)}</span>
            </div>
            {showHr && <div style={{ ...cellStyle, textAlign: 'right' }}>{r.hr != null ? Math.round(r.hr) : '—'}</div>}
            {showElev && (
              <div style={{ ...cellStyle, textAlign: 'right', color: DIM }}>
                {r.elevation_m == null ? '—' : `${r.elevation_m > 0 ? '+' : r.elevation_m < 0 ? '−' : ''}${Math.abs(Math.round(r.elevation_m))} m`}
              </div>
            )}
          </Fragment>
        ))}
      </div>
    </div>
  )
}

/** Device or manual laps, shown only when there are two or more. */
function LapsCard({ rows, sport }: { rows: LapRow[]; sport: string }) {
  const showHr = rows.some(r => r.hr != null)
  const cols = `36px 1fr 1fr 1fr${showHr ? ' 44px' : ''}`
  return (
    <div style={cardStyle}>
      <div style={cardTitleStyle}>LAPS</div>
      <div style={{ display: 'grid', gridTemplateColumns: cols, columnGap: 10, rowGap: 9, alignItems: 'center' }}>
        <div style={headCellStyle}>LAP</div>
        <div style={headCellStyle}>DIST</div>
        <div style={headCellStyle}>TIME</div>
        <div style={headCellStyle}>{/ride|bike|cycling/i.test(sport) ? 'SPEED' : 'PACE'}</div>
        {showHr && <div style={{ ...headCellStyle, textAlign: 'right' }}>HR</div>}
        {rows.map(r => (
          <Fragment key={r.lap}>
            <div style={{ ...cellStyle, color: DIM }}>{r.lap}</div>
            <div style={cellStyle}>{r.distance_m > 0 ? `${(r.distance_m / 1000).toFixed(2)} km` : '—'}</div>
            <div style={cellStyle}>{clock(r.moving_s)}</div>
            <div style={cellStyle}>{r.speed_ms > 0 ? formatPace(r.speed_ms, sport) : '—'}</div>
            {showHr && <div style={{ ...cellStyle, textAlign: 'right' }}>{r.hr != null ? Math.round(r.hr) : '—'}</div>}
          </Fragment>
        ))}
      </div>
    </div>
  )
}

/** Per Strava brand guidelines, displays of Strava data must include a
 *  visible attribution. This is Strava's orange wordmark, inlined as the
 *  path is a single shape and avoiding a static asset keeps the bundle lean. */
export function StravaAttribution() {
  return (
    <div style={{
      marginTop: 12, padding: '10px 14px',
      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6,
    }}>
      <span style={{ fontSize: 10, fontWeight: 500, letterSpacing: 0.5, color: 'rgba(255,255,255,0.4)', textTransform: 'uppercase' }}>
        Powered by
      </span>
      <svg viewBox="0 0 432 91" width="64" height="13.5" aria-label="Strava" style={{ display: 'block' }}>
        <path fill="#FC4C02" d="M74.5 49.5c1.6 2.8 2.5 6.3 2.5 10.4v0.2c0 4.2-0.8 8-2.5 11.4 -1.7 3.4-4.1 6.2-7.1 8.6 -3.1 2.3-6.8 4.1-11.2 5.4 -4.4 1.3-9.3 1.9-14.7 1.9 -8.2 0-15.9-1.1-23-3.4 -7.1-2.3-13.2-5.7-18.3-10.2l14.4-17.1c4.4 3.4 9 5.8 13.8 7.2 4.8 1.5 9.6 2.2 14.4 2.2 2.5 0 4.2-0.3 5.3-0.9 1.1-0.6 1.6-1.5 1.6-2.5v-0.2c0-1.2-0.8-2.1-2.4-2.9 -1.6-0.8-4.5-1.6-8.8-2.4 -4.5-0.9-8.8-2-12.9-3.2 -4.1-1.2-7.7-2.8-10.8-4.7 -3.1-1.9-5.6-4.3-7.4-7.2C5.4 39 4.5 35.4 4.5 31.2V31c0-3.8 0.7-7.4 2.2-10.7 1.5-3.3 3.7-6.2 6.6-8.6 2.9-2.5 6.5-4.4 10.7-5.8 4.2-1.4 9.1-2.1 14.7-2.1 7.8 0 14.7 0.9 20.5 2.8 5.9 1.8 11.1 4.6 15.8 8.3L61.9 33c-3.8-2.8-7.9-4.8-12.1-6.1 -4.3-1.3-8.3-1.9-12-1.9 -2 0-3.5 0.3-4.4 0.9 -1 0.6-1.4 1.4-1.4 2.4v0.2c0 1.1 0.7 2 2.2 2.8 1.5 0.8 4.3 1.6 8.5 2.4 5.1 0.9 9.8 2 14 3.3 4.2 1.3 7.8 3 10.9 5C70.5 44.2 72.9 46.6 74.5 49.5zM75.5 28.1h23.7v57.8h26.9V28.1h23.7V5.3H75.5V28.1zM387.9 0.3l-43.3 85.6h25.8l17.5-34.6 17.6 34.6h25.8L387.9 0.3zM267.3 0.3l43.4 85.6h-25.8l-17.5-34.6 -17.5 34.6h-17.5 -8.3 -22.4l-15.2-23h-0.2 -5.5v23h-26.9V5.3H193c7.2 0 13.1 0.8 17.8 2.5 4.6 1.6 8.4 3.9 11.2 6.7 2.5 2.4 4.3 5.2 5.5 8.3 1.2 3.1 1.8 6.7 1.8 10.8v0.2c0 5.9-1.4 10.9-4.3 14.9 -2.8 4.1-6.7 7.3-11.6 9.7l14 20.4L267.3 0.3zM202.5 35.6c0-2.6-0.9-4.5-2.8-5.8 -1.8-1.3-4.3-1.9-7.5-1.9h-11.7v15.8h11.6c3.2 0 5.8-0.7 7.6-2.1 1.8-1.4 2.8-3.3 2.8-5.8V35.6zM345.2 5.3L327.6 40 310 5.3h-25.8l43.4 85.6 43.3-85.6H345.2z"/>
      </svg>
    </div>
  )
}

/** `byWhoop`: Whoop's own zones (a Whoop-only workout). Whoop draws its zone
 *  lines with its own formula and the API doesn't say where, so the bpm
 *  ranges are left off and the footer says whose zones these are. */
function HRZoneSummary({ zones, byWhoop = false }: { zones: HRZone[]; byWhoop?: boolean }) {
  const maxZone = zones.reduce((best, z) => z.seconds > best.seconds ? z : best, zones[0])
  const maxBarWidth = Math.max(...zones.map(z => z.seconds))
  const maxHR = getMaxHR()
  const boundaries = getZoneBoundaries(maxHR)

  return (
    <div style={{
      background: CARD_BG,
      borderRadius: 16,
      border: CARD_BORDER,
      padding: 16,
      marginTop: 12,
    }}>
      <div style={{ marginBottom: 14 }}>
        <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.5px', color: LABEL }}>HEART RATE SUMMARY</div>
        <div style={{ fontSize: 14, fontWeight: 500, color: '#fff', marginTop: 2 }}>
          Most time in Zone {maxZone.zone}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {zones.map((z, i) => {
          const pct = maxBarWidth > 0 ? (z.seconds / maxBarWidth) : 0
          return (
            <div key={z.zone} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{
                width: 4, height: 20, borderRadius: 2,
                background: z.seconds > 0 ? ZONE_COLORS[i] : 'rgba(255,255,255,0.1)',
                flexShrink: 0,
              }} />
              <div style={{ width: 120, flexShrink: 0 }}>
                <span style={{ fontSize: 13, fontWeight: 500, color: '#fff' }}>Zone {z.zone}</span>
                {!byWhoop && (
                  <span style={{ fontSize: 10, color: DIM, marginLeft: 6 }}>
                    {boundaries[i].max === -1 ? `${boundaries[i].min}+` : `${boundaries[i].min}–${boundaries[i].max}`}
                  </span>
                )}
              </div>
              <div style={{ flex: 1, height: 14, borderRadius: 3, background: 'rgba(255,255,255,0.06)', overflow: 'hidden' }}>
                <div style={{
                  width: `${Math.max(pct * 100, z.seconds > 0 ? 2 : 0)}%`,
                  height: '100%',
                  borderRadius: 3,
                  background: ZONE_COLORS[i],
                  transition: 'width 0.5s ease',
                }} />
              </div>
              <span style={{
                fontSize: 12, fontWeight: 500, minWidth: 32, textAlign: 'right',
                color: z.seconds > 0 ? '#fff' : 'rgba(255,255,255,0.2)',
              }}>
                {formatZoneTime(z.seconds)}
              </span>
            </div>
          )
        })}
      </div>

      <div style={{ marginTop: 14, paddingTop: 10, borderTop: '0.5px solid rgba(255,255,255,0.06)' }}>
        <div style={{ fontSize: 10, color: DIM }}>
          {byWhoop ? 'Zones by Whoop' : `Zones based on max HR of ${maxHR} bpm`}
        </div>
      </div>
    </div>
  )
}

/** Pills for circumstantial context the user can attach to a workout
 *  (e.g. "Felt strong", "Hot weather"). The catalog of available pills is
 *  loaded from `activity_tag_definitions` (per-user, edited from the
 *  Workout Planner's Run editor); selections are stored in `activity_tags`
 *  for later analysis. Negative IDs are treated as preview-only and toggle
 *  local state without writing to the DB. */
function ActivityTagsCard({ activity }: { activity: StravaActivityDetail }) {
  const isPreview = isPreviewActivity(activity)
  const [tags, setTags] = useState<AvailableTag[]>([])
  const [active, setActive] = useState<Set<string>>(new Set())
  const [pending, setPending] = useState<Set<string>>(new Set())

  useEffect(() => {
    let cancelled = false
    // Catalog is filtered to pills relevant to the activity's scheduled sport
    // (e.g. Strava "Ride" → "Cycling" → tags scoped to '*' or 'Cycling'). The
    // module-scoped cache in lib/activityTags.ts dedupes the network call
    // across this component's mounts and the Run editor.
    // Prefer the canonical activity_type_id; fall back to the raw sport string
    // only for preview mocks / stale caches that predate the field.
    const sport = activity.activity_type_id
      ? appliesToSportFromTypeId(activity.activity_type_id)
      : appliesToSportFromStrava(activity.sport_type)
    getTagDefinitions(sport)
      .then(defs => { if (!cancelled) setTags(defs) })
      .catch(err => { if (!cancelled) console.error('tag catalog load failed:', err) })

    // Preview activity ids are negative (and carry no uid) — selections start
    // empty so toggles demonstrate the on/off state locally without writing
    // to the DB.
    if (isPreview || !activity.uid) return () => { cancelled = true }

    getActivityTagKeys(activity.uid)
      .then(s => { if (!cancelled) setActive(s) })
      .catch(err => { if (!cancelled) console.error('activity tags load failed:', err) })
    return () => { cancelled = true }
  }, [activity.uid, activity.sport_type, activity.activity_type_id, isPreview])

  function toggle(tag: AvailableTag) {
    if (pending.has(tag.key)) return
    const wasActive = active.has(tag.key)
    const willBeActive = !wasActive

    // Optimistic flip
    setActive(prev => {
      const next = new Set(prev)
      if (willBeActive) next.add(tag.key); else next.delete(tag.key)
      return next
    })

    if (isPreview || !activity.uid) return

    setPending(prev => new Set(prev).add(tag.key))
    setActivityTag(activity.uid, tag, willBeActive)
      .catch(err => {
        console.error('activity tag toggle failed:', err)
        // Revert on failure so the UI matches the DB.
        setActive(prev => {
          const next = new Set(prev)
          if (willBeActive) next.delete(tag.key); else next.add(tag.key)
          return next
        })
      })
      .finally(() => {
        setPending(prev => {
          const next = new Set(prev)
          next.delete(tag.key)
          return next
        })
      })
  }

  // Empty catalog: don't render a hollow card. The user can add tags via
  // the Workout Planner's Run editor.
  if (tags.length === 0) return null

  return (
    <div style={{
      background: CARD_BG, borderRadius: 16, border: CARD_BORDER,
      padding: 16, marginBottom: 12,
    }}>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.5, color: LABEL, marginBottom: 10 }}>
        NOTES
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {tags.map(tag => {
          const on = active.has(tag.key)
          const busy = pending.has(tag.key)
          return (
            <button
              key={tag.key}
              type="button"
              onClick={() => toggle(tag)}
              disabled={busy}
              style={{
                padding: '7px 14px',
                borderRadius: 999,
                border: on ? `1px solid ${TEAL}` : '1px solid rgba(255,255,255,0.15)',
                background: on ? TEAL : 'rgba(255,255,255,0.04)',
                color: on ? '#000' : 'rgba(255,255,255,0.75)',
                fontSize: 12,
                fontWeight: 500,
                fontFamily: 'inherit',
                cursor: busy ? 'wait' : 'pointer',
                opacity: busy ? 0.6 : 1,
                transition: 'all 0.15s ease',
              }}
            >
              {tag.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** Activity Detail-style header: date/time, name (emoji-stripped), and the
 *  Strava sport label. Exported so the OnDeck strength-matched block can
 *  use the same visual idiom as the Activity Detail screen.
 */
export function ActivityHeader({ activity }: { activity: StravaActivityDetail }) {
  const localDate = activity.start_date_local
    ? new Date(activity.start_date_local)
    : new Date(activity.start_date)
  const dateLabel = localDate.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })
  const timeLabel = localDate.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  return (
    <div style={{ marginBottom: 16 }}>
      <div style={{ fontSize: 11, color: LABEL, fontWeight: 500, marginBottom: 4 }}>
        {dateLabel.toUpperCase()}, {timeLabel.toUpperCase()}
      </div>
      <div style={{ fontSize: 22, fontWeight: 700, color: '#fff', marginBottom: 2 }}>
        {activity.name.replace(/^[\p{Emoji}\p{Emoji_Presentation}\p{Emoji_Modifier}\p{Emoji_Component}\u{FE0F}\u{200D}]+\s*/u, '')}
      </div>
      <div style={{ fontSize: 12, fontWeight: 600, letterSpacing: '0.5px', color: BLUE, textTransform: 'uppercase' }}>
        {sportLabel(activity.sport_type)}
      </div>
    </div>
  )
}

interface StravaActivityCardsProps {
  activity: StravaActivityDetail
  /** Where tag pills get persisted. 'strava' (default) writes via the
   *  strava_activity_id column; 'workout_log' writes via workout_log_id —
   *  used for strength sessions where the workout_logs row is the canonical
   *  workout record (Strava is just sensor data). */
  tagsAnchor?: 'strava' | 'workout_log'
  /** Render the Activity Detail-style date/name/sport header above the
   *  stats card. Off by default since the Activity Detail screen renders
   *  its own header at the page level. */
  showHeader?: boolean
}

/** Stats grid + HR zone summary cards for a Strava activity.
 *  Shared by the Activity Detail screen and the OnDeck "matched workout" expansion. */
export function StravaActivityCards({ activity, tagsAnchor = 'strava', showHeader = false }: StravaActivityCardsProps) {
  const maxHR = getMaxHR()
  const byWhoop = zonesAreWhoops(activity)
  const zones: HRZone[] | null = (() => {
    if (byWhoop) return activity.hr_zones as HRZone[]
    if (activity.hr_zones?.length && activity.hr_zones_max_hr === maxHR) {
      return activity.hr_zones as HRZone[]
    }
    if (activity.streams?.time?.data && activity.streams?.heartrate?.data) {
      return computeZoneDurations(activity.streams.time.data, activity.streams.heartrate.data, maxHR)
    }
    return null
  })()
  const totalZoneSeconds = zones ? zones.reduce((s, z) => s + z.seconds, 0) : 0
  const splits = useMemo(() => splitRows(activity.splits), [activity.splits])
  const laps = useMemo(() => lapRows(activity.laps), [activity.laps])
  const workoutLogActivityType = activity.activity_type_id
    ? appliesToSportFromTypeId(activity.activity_type_id)
    : (STRAVA_MAP[activity.sport_type] ?? activity.sport_type)

  return (
    <>
      {showHeader && <ActivityHeader activity={activity} />}
      {tagsAnchor === 'workout_log'
        ? <WorkoutLogTagsCard activityType={workoutLogActivityType} isPreview={isPreviewActivity(activity)} />
        : <ActivityTagsCard activity={activity} />
      }
      <ActivityStatsCard activity={activity} />
      {splits && <SplitsCard rows={splits} sport={activity.sport_type} />}
      {laps && <LapsCard rows={laps} sport={activity.sport_type} />}
      {zones && totalZoneSeconds > 0 && <HRZoneSummary zones={zones} byWhoop={byWhoop} />}
      {/* Only on Strava data: `id` is the Strava activity id, '' for a row no
          Strava activity backs (Hevy, Whoop, or the retired Apple/Google Health). */}
      {hasStravaId(activity) && <StravaAttribution />}
    </>
  )
}
