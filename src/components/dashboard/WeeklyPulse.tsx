import { memo } from 'react'
import { sportLabel, type StravaActivity } from '../../lib/strava'
import { TEAL, RED, CARD_BG, CARD_BORDER, CARD_TITLE, MUTED } from '../../theme'
import { JournalDot } from './icons'

export const WeeklyPulse = memo(function WeeklyPulse({
  workouts, workoutSyncing, planPercentage, planSyncError,
  journalDays, onViewPlan, onJournalClick, onRecentWorkoutsClick,
}: {
  workouts: StravaActivity[]
  workoutSyncing: boolean
  planPercentage: number
  planSyncError: string | null
  journalDays: { day: string; done: boolean }[]
  onViewPlan: () => void
  onJournalClick: () => void
  onRecentWorkoutsClick: () => void
}) {
  const lastWorkout = workouts[0]
  const workoutText = lastWorkout
    ? `${sportLabel(lastWorkout.sport_type)} · ${new Date(lastWorkout.start_date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
    : "No recent workouts"

  return (
    <div style={{ margin: "8px 16px" }}>
      <div style={{ background: CARD_BG, borderRadius: 16, padding: 12, border: CARD_BORDER }}>
        <div style={{ ...CARD_TITLE, marginBottom: 8, padding: "0 6px" }}>Weekly pulse</div>
        <div onClick={onViewPlan} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: 12, borderRadius: 10, background: "rgba(255,255,255,0.03)", marginBottom: 4, cursor: "pointer" }}>
          <span style={{ fontSize: 14, color: "rgba(255,255,255,0.7)" }}>Fitness Plan</span>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <div
              role="progressbar"
              aria-valuenow={planPercentage}
              aria-valuemin={0}
              aria-valuemax={100}
              style={{ width: 122, height: 8, background: "rgba(255,255,255,0.08)", borderRadius: 4, overflow: "hidden" }}
            >
              <div style={{ width: `${Math.max(0, Math.min(100, planPercentage))}%`, height: "100%", background: TEAL, transition: "width 0.3s ease-out" }} />
            </div>
            <span style={{ fontSize: 13, color: "rgba(255,255,255,0.2)", marginLeft: 2 }}>›</span>
          </div>
        </div>
        {planSyncError && (
          <div style={{ padding: '4px 12px 8px', fontSize: 11, color: RED, opacity: 0.8 }}>
            {planSyncError}
          </div>
        )}
        <div onClick={onJournalClick} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: 12, borderRadius: 10, background: "rgba(255,255,255,0.03)", marginBottom: 4, cursor: "pointer" }}>
          <span style={{ fontSize: 14, color: "rgba(255,255,255,0.7)" }}>Journal</span>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
              {journalDays.map((d, i) => <JournalDot key={i} done={d.done} />)}
            </div>
            <span style={{ fontSize: 13, color: "rgba(255,255,255,0.2)", marginLeft: 2 }}>›</span>
          </div>
        </div>
        <div onClick={onRecentWorkoutsClick} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: 12, borderRadius: 10, background: "rgba(255,255,255,0.03)", cursor: "pointer" }}>
          <span style={{ fontSize: 14, color: "rgba(255,255,255,0.7)" }}>Recent Workouts</span>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {workoutSyncing && <span style={{ fontSize: 12, color: MUTED, padding: "4px 0" }}>Syncing...</span>}
            {!workoutSyncing && <span style={{ fontSize: 14, color: MUTED }}>{workoutText}</span>}
            <span style={{ fontSize: 13, color: "rgba(255,255,255,0.2)", marginLeft: 2 }}>›</span>
          </div>
        </div>
      </div>
    </div>
  )
})
