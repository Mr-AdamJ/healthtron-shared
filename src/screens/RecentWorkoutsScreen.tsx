import { useState, useEffect } from 'react'
import { supabase } from '../lib/supabase'
import { safeSetItem, safeGetJSON } from '../lib/storage'
import { getSportStyle, buildActivitySummary, type StravaActivity as BaseStravaActivity } from '../lib/strava'
import { PageHeader } from '../components/PageHeader'
import { ActivityIcon } from '../components/dashboard/icons'
import { activityTypeIdToIconType, sportTypeToIconType } from '../components/dashboard/iconTypes'
import { BLUE, CARD_BG, CARD_BORDER, DIM, MUTED } from '../theme'

interface StravaActivity extends BaseStravaActivity {
  uid: string
  start_date_local: string
  average_heartrate: number | null
  max_heartrate: number | null
  kilojoules: number | null
  calories: number | null
  activity_type_id: string | null
}

interface Props {
  onActivityClick: (activityId: string) => void
  onBack: () => void
}

// _v3: added activity_type_id (icons now key off the canonical type, not the
// raw sport string). A stale v2 cache lacks it, so those rows would fall back
// to the old sport-string icon path; bumping the key drops them for a clean
// reload. (_v2 added `uid` when routing moved off the Strava numeric id.)
const WORKOUTS_CACHE_KEY = 'healthtron_workouts_list_v3'

function getCachedWorkouts(): StravaActivity[] | null {
  return safeGetJSON<StravaActivity[]>(WORKOUTS_CACHE_KEY)
}

export function RecentWorkoutsScreen({ onActivityClick, onBack }: Props) {
  const cached = getCachedWorkouts()
  const [activities, setActivities] = useState<StravaActivity[]>(cached ?? [])
  const [loading, setLoading] = useState(!cached)
  const [displayCount, setDisplayCount] = useState(5)

  useEffect(() => {
    let cancelled = false
    async function load() {
      const { data: { session } } = await supabase.auth.getSession()
      if (cancelled) return
      if (!session) { setLoading(false); return }

      // v2 cutover: read from `activities`, map back to legacy StravaActivity
      // shape so the JSX below stays unchanged. No provider filter — every
      // source (Strava, plus Jul–Sep 2026 Apple Health rows) surfaces here, keyed by the
      // canonical activities.id (uuid) rather than a Strava-only numeric id.
      const { data, error } = await supabase
        .from('activities')
        .select('id, external_ids, name, sport_type_raw, activity_type_id, started_at, distance_m, duration_s, avg_hr, max_hr, kilojoules, calories')
        .eq('user_id', session.user.id)
        .is('deleted_at', null)
        .order('started_at', { ascending: false })
        .limit(50)

      if (cancelled) return
      if (!error && data) {
        const mapped: StravaActivity[] = data.map(row => {
          const ext = (row.external_ids ?? {}) as { strava?: string }
          return {
            id: ext.strava ?? '',
            uid: row.id as string,
            name: (row.name as string | null) ?? '',
            sport_type: (row.sport_type_raw as string | null) ?? '',
            start_date: (row.started_at as string | null) ?? '',
            start_date_local: (row.started_at as string | null) ?? '',
            distance_m: (row.distance_m as number | null) ?? 0,
            moving_time_s: (row.duration_s as number | null) ?? 0,
            average_heartrate: row.avg_hr as number | null,
            max_heartrate: row.max_hr as number | null,
            kilojoules: row.kilojoules as number | null,
            calories: row.calories as number | null,
            activity_type_id: (row.activity_type_id as string | null) ?? null,
          }
        })
        setActivities(mapped)
        safeSetItem(WORKOUTS_CACHE_KEY, JSON.stringify(mapped))
      }
      setLoading(false)
    }
    load()
    return () => { cancelled = true }
  }, [])

  if (loading) {
    return (
      <div className="screen active" id="screen-recent-workouts">
        <PageHeader title="Recent Workouts" onBack={onBack} />
        <div style={{ padding: '60px 20px', textAlign: 'center', color: MUTED, fontSize: 13 }}>Loading…</div>
      </div>
    )
  }

  if (activities.length === 0) {
    return (
      <div className="screen active" id="screen-recent-workouts">
        <PageHeader title="Recent Workouts" onBack={onBack} />
        <div style={{ padding: '60px 20px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
          <div style={{ fontSize: 15, fontWeight: 600, color: '#fff' }}>No Recent Workouts Yet</div>
          <div style={{ fontSize: 13, color: MUTED, lineHeight: 1.6, maxWidth: 260 }}>
            Connect Strava in Settings and your workouts will show up here.
          </div>
        </div>
      </div>
    )
  }

  const displayedActivities = activities.slice(0, displayCount)
  const hasMore = displayCount < activities.length

  return (
    <div className="screen active" id="screen-recent-workouts">
      <PageHeader title="Recent Workouts" onBack={onBack} />

      <div style={{ padding: '8px 16px 20px' }}>
        {displayedActivities.map((activity) => {
          const localDate = activity.start_date_local
            ? new Date(activity.start_date_local)
            : new Date(activity.start_date)
          const dateLabel = localDate.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
          const style = getSportStyle(activity.sport_type)

          const iconType = activity.activity_type_id
            ? activityTypeIdToIconType(activity.activity_type_id)
            : sportTypeToIconType(activity.sport_type)
          return (
            <div
              key={activity.uid}
              onClick={() => onActivityClick(activity.uid)}
              style={{
                background: CARD_BG, borderRadius: 16, border: CARD_BORDER,
                padding: 16, marginBottom: 8, cursor: 'pointer',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                <div style={{
                  fontSize: 11, color: '#fff', letterSpacing: 0.5,
                  textTransform: 'uppercase', fontWeight: 500,
                }}>
                  {style.label}
                </div>
                <div style={{ fontSize: 12, color: DIM }}>{dateLabel}</div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <ActivityIcon type={iconType} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: 14, fontWeight: 500, color: '#fff', marginBottom: 4 }}>{activity.name}</div>
                  <div style={{ fontSize: 12, color: MUTED }}>{buildActivitySummary(activity)}</div>
                </div>
              </div>
            </div>
          )
        })}

        {hasMore && (
          <div
            onClick={() => setDisplayCount(c => Math.min(c + 10, activities.length))}
            style={{
              textAlign: 'center', padding: 11, background: 'rgba(133,183,235,0.12)',
              borderRadius: 10, fontSize: 13, color: BLUE, fontWeight: 500, cursor: 'pointer', marginBottom: 8,
            }}
          >
            Load more workouts
          </div>
        )}
      </div>
    </div>
  )
}
