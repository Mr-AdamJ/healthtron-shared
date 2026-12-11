import { useState, useEffect } from 'react'
import { PageHeader } from '../components/PageHeader'
import { getActivityDetailByUuid, sportLabel, type StravaActivityDetail } from '../lib/strava'
import { StravaActivityCards } from '../components/StravaActivityCards'
import { ExerciseSetsCard } from '../components/ExerciseSetsCard'
import { ActivityMusclesCard } from '../components/ActivityMusclesCard'
import { ActivityIcon } from '../components/dashboard/icons'
import { activityTypeIdToIconType, sportTypeToIconType } from '../components/dashboard/iconTypes'
import { BLUE, MUTED, LABEL } from '../theme'

interface Props {
  activityId: string
  onBack: () => void
}

// Activities opened this session, by id: going back to the list and into the
// same activity again shows it at once while it re-reads.
const seenActivities = new Map<string, StravaActivityDetail>()

export function ActivityDetailScreen({ activityId, onBack }: Props) {
  const [activity, setActivity] = useState<StravaActivityDetail | null>(() => seenActivities.get(activityId) ?? null)
  const [loading, setLoading] = useState(() => !seenActivities.has(activityId))

  useEffect(() => {
    let cancelled = false
    getActivityDetailByUuid(activityId)
      .then(a => {
        if (a) seenActivities.set(activityId, a)
        if (!cancelled) setActivity(a)
      })
      .catch(err => { if (!cancelled) console.error(err) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [activityId])

  if (loading) {
    return (
      <div className="screen active">
        <PageHeader title="Activity" onBack={onBack} />
        <div style={{ textAlign: 'center', padding: '60px 20px', color: MUTED, fontSize: 13 }}>Loading…</div>
      </div>
    )
  }

  if (!activity) {
    return (
      <div className="screen active">
        <PageHeader title="Activity" onBack={onBack} />
        <div style={{ textAlign: 'center', padding: '60px 20px', color: MUTED, fontSize: 13 }}>Activity not found</div>
      </div>
    )
  }

  const localDate = activity.start_date_local
    ? new Date(activity.start_date_local)
    : new Date(activity.start_date)

  const dateLabel = localDate.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })
  const timeLabel = localDate.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

  return (
    <div className="screen active" id="screen-activity-detail">
      <PageHeader title="Activity" onBack={onBack} />

      <div style={{ padding: '8px 16px 20px', color: '#fff', fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif' }}>
        {/* Header */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 16 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 11, color: LABEL, fontWeight: 500, marginBottom: 4 }}>
              {dateLabel.toUpperCase()}, {timeLabel.toUpperCase()}
            </div>
            <div style={{ fontSize: 22, fontWeight: 700, color: '#fff', marginBottom: 2 }}>{activity.name.replace(/^[\p{Emoji}\p{Emoji_Presentation}\p{Emoji_Modifier}\p{Emoji_Component}\u{FE0F}\u{200D}]+\s*/u, '')}</div>
            <div style={{ fontSize: 12, fontWeight: 600, letterSpacing: '0.5px', color: BLUE, textTransform: 'uppercase' }}>
              {sportLabel(activity.sport_type)}
            </div>
          </div>
          <ActivityIcon type={activity.activity_type_id ? activityTypeIdToIconType(activity.activity_type_id) : sportTypeToIconType(activity.sport_type)} size={56} />
        </div>

        <StravaActivityCards activity={activity} />
        {activity.workout_id && <ExerciseSetsCard workoutId={activity.workout_id} />}
        <ActivityMusclesCard activity={activity} />
      </div>

      <div style={{ height: 24 }} />
    </div>
  )
}
