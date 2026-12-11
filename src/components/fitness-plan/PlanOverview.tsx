import { useState, useMemo } from 'react'
import {
  fitnessPlanStore, formatWeekLabel, getDaysLeft,
  generateGoals, calcProgress,
  type WeekRealData,
} from '../../store/fitnessPlanStore'
import type { PlanGoal } from '../../types/fitnessPlan'
import { PageHeader } from '../PageHeader'
import { TEAL, AMBER, CARD_BG, CARD_BORDER, DIM, MUTED, LABEL } from '../../theme'
import { BadgePill } from './BadgePill'

const dayLabels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]

// Module-level fallback so the useMemo for `selections` doesn't rebuild the
// empty object on each render when there's no plan cached yet.
const EMPTY_SELECTIONS = { metrics: [], behaviors: [], activities: [] }

export function PlanOverview({ plan, targets, realData, onBack, onEditPlan, onRoll, onAdjust }: {
  plan: ReturnType<typeof fitnessPlanStore.getPlan>
  targets: Record<string, number>
  realData: WeekRealData | null
  onBack: () => void
  onEditPlan: () => void
  onRoll: () => void
  onAdjust: () => void
}) {
  const selections = useMemo(
    () => plan?.selections ?? EMPTY_SELECTIONS,
    [plan?.selections],
  )
  const weekStart = plan?.weekStart ?? ''
  const weekEnd = plan?.weekEnd ?? ''
  const weekNumber = plan?.weekNumber ?? 1
  const weekExpired = fitnessPlanStore.isWeekExpired()
  const history = plan?.history ?? []

  const start = new Date(weekStart + 'T12:00:00')
  const end = new Date(weekEnd + 'T12:00:00')
  const daysLeft = weekExpired ? 0 : getDaysLeft(end)
  const weekLabel = formatWeekLabel(start, end)
  const daysElapsed = Math.min(7 - daysLeft + 1, 7)
  const hasGoals = selections.metrics.length + selections.behaviors.length + selections.activities.length > 0

  const currentGoals = useMemo(
    () => generateGoals(
      selections, weekExpired ? 7 : daysElapsed, weekNumber * 100, targets,
      realData ?? undefined, weekStart || undefined,
    ),
    [selections, daysElapsed, weekExpired, weekNumber, targets, realData, weekStart],
  )
  const currentProgress = calcProgress(currentGoals)

  const allWeeks = [
    // Recomputed from each week's goals rather than trusting the cached
    // `progress`, which can predate a change to calcProgress.
    ...history.map(w => ({ ...w, progress: calcProgress(w.goals ?? []), isPast: true })),
    { label: weekLabel, goals: currentGoals, progress: currentProgress, isPast: false, weekNumber, selected: selections },
  ]

  const [viewIdx, setViewIdx] = useState(allWeeks.length - 1)
  // Pin the view to the latest week whenever the week count changes (e.g., a
  // new week rolls in while the user is on this screen) — adjusted during
  // render, React's pattern for state that must follow a prop.
  const [weekCount, setWeekCount] = useState(allWeeks.length)
  if (weekCount !== allWeeks.length) {
    setWeekCount(allWeeks.length)
    setViewIdx(allWeeks.length - 1)
  }

  const week = allWeeks[Math.min(viewIdx, allWeeks.length - 1)]
  const isCurrentWeek = !week.isPast
  const canPrev = viewIdx > 0
  const canNext = viewIdx < allWeeks.length - 1
  const isComplete = week.isPast || weekExpired

  function handleRoll() {
    onRoll()
    window.scrollTo(0, 0)
  }

  function handleAdjust() {
    onAdjust()
    window.scrollTo(0, 0)
  }

  // Helper to render goal cards with new styling
  function renderGoal(goal: PlanGoal) {
    if (goal.type === 'daily_metric') {
      // Sleep consistency card
      return (
        <div key={goal.id} style={{ background: CARD_BG, borderRadius: 16, padding: 16, border: CARD_BORDER, marginBottom: 8 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
            <div style={{ fontSize: 14, fontWeight: 500, color: "#fff" }}>{goal.title}</div>
            <BadgePill value={`${goal.daysMet}/${goal.daysTarget}`} complete={goal.daysMet === goal.daysTarget} />
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 12 }}>
            {goal.daily.map((d, i) => {
              const met = d.met === true
              const empty = d.met === null
              return (
                <div key={i} style={{ textAlign: "center" }}>
                  <div style={{ fontSize: 10, color: LABEL, marginBottom: 6 }}>{dayLabels[i]}</div>
                  {empty ? (
                    <div style={{ width: 34, height: 34, borderRadius: "50%", border: "2px solid rgba(255,255,255,0.12)" }} />
                  ) : (
                    <div style={{
                      width: 34,
                      height: 34,
                      borderRadius: "50%",
                      border: `2px solid ${met ? TEAL : "rgba(255,255,255,0.12)"}`,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: 11,
                      fontWeight: 500,
                      color: met ? TEAL : DIM
                    }}>
                      {d.value}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
          <div style={{ fontSize: 12, color: DIM }}>{goal.description}</div>
        </div>
      )
    }

    if (goal.type === 'cumulative') {
      // Heart rate zones card
      return (
        <div key={goal.id} style={{ background: CARD_BG, borderRadius: 16, padding: 16, border: CARD_BORDER, marginBottom: 8 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
            <div style={{ fontSize: 14, fontWeight: 500, color: "#fff" }}>{goal.title}</div>
            <BadgePill value={`${Math.round(goal.currentMinutes)}/${goal.targetMinutes}`} complete={goal.currentMinutes >= goal.targetMinutes} />
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 10 }}>
            <span style={{ fontSize: 20, fontWeight: 500, color: goal.currentMinutes >= goal.targetMinutes ? TEAL : "#fff" }}>{goal.currentValue}</span>
            <span style={{ fontSize: 20, fontWeight: 500, color: "#fff" }}>{goal.targetValue}</span>
          </div>
          <div style={{ height: 6, background: "rgba(255,255,255,0.08)", borderRadius: 3, marginBottom: 12 }}>
            <div style={{
              width: `${Math.min((goal.currentMinutes / goal.targetMinutes) * 100, 100)}%`,
              height: "100%",
              background: goal.currentMinutes >= goal.targetMinutes ? TEAL : AMBER,
              borderRadius: 3,
              transition: "width 0.4s ease"
            }} />
          </div>
          <div style={{ fontSize: 12, color: DIM }}>{goal.description}</div>
        </div>
      )
    }

    if (goal.type === 'activity_days') {
      // Strength training card
      return (
        <div key={goal.id} style={{ background: CARD_BG, borderRadius: 16, padding: 16, border: CARD_BORDER, marginBottom: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
            <div style={{ fontSize: 14, fontWeight: 500, color: "#fff" }}>{goal.title}</div>
            <BadgePill value={`${goal.daysMet}/${goal.daysTarget}`} complete={goal.daysMet === goal.daysTarget} />
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 12 }}>
            {goal.daily.map((d, i) => {
              const done = d.status === 'done'
              // d.status may be 'future' or 'upcoming' (not yet reached)
              return (
                <div key={i} style={{ textAlign: "center" }}>
                  <div style={{ fontSize: 10, color: LABEL, marginBottom: 6 }}>{dayLabels[i]}</div>
                  <div style={{
                    width: 34,
                    height: 34,
                    borderRadius: "50%",
                    border: done ? "none" : "2px solid rgba(255,255,255,0.12)",
                    background: done ? TEAL : "transparent",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center"
                  }}>
                    {done && (
                      <svg width="14" height="14" viewBox="0 0 12 12">
                        <path d="M2.5 6 L5 8.5 L9.5 3.5" fill="none" stroke="#04342C" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
          <div style={{ fontSize: 12, color: DIM }}>{goal.description}</div>
        </div>
      )
    }

    return null
  }

  return (
    <>
      <PageHeader title="Fitness Plan" onBack={onBack} />

      {/* Week selector */}
      <div style={{ padding: "12px 20px 0", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span
          onClick={() => canPrev && setViewIdx(i => i - 1)}
          style={{
            fontSize: 16,
            color: canPrev ? MUTED : "rgba(255,255,255,0.1)",
            cursor: canPrev ? "pointer" : "default",
            padding: "4px 8px"
          }}
        >
          ‹
        </span>
        <div style={{ textAlign: "center" }}>
          <div style={{ fontSize: 13, color: "#fff", fontWeight: 500 }}>{week.label}</div>
          <div style={{
            display: "inline-block",
            fontSize: 11,
            color: isComplete ? MUTED : TEAL,
            background: isComplete ? "rgba(255,255,255,0.06)" : "rgba(93,202,165,0.12)",
            padding: "2px 10px",
            borderRadius: 20,
            marginTop: 4
          }}>
            {isComplete ? "Complete" : `${daysLeft} day${daysLeft !== 1 ? 's' : ''} left`}
          </div>
        </div>
        <span
          onClick={() => canNext && setViewIdx(i => i + 1)}
          style={{
            fontSize: 16,
            color: canNext ? MUTED : "rgba(255,255,255,0.1)",
            cursor: canNext ? "pointer" : "default",
            padding: "4px 8px"
          }}
        >
          ›
        </span>
      </div>

      <div style={{ padding: "12px 16px 0" }}>
        {/* Progress */}
        <div style={{ marginBottom: 12 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 6, marginBottom: 8 }}>
            <span style={{ fontSize: 28, fontWeight: 500, color: "#fff" }}>{week.progress}%</span>
            <span style={{ fontSize: 14, color: DIM }}>goals accomplished</span>
          </div>
          <div style={{ height: 6, background: "rgba(255,255,255,0.08)", borderRadius: 3, overflow: "hidden" }}>
            <div style={{
              width: `${week.progress}%`,
              height: "100%",
              background: week.progress >= 100 ? TEAL : AMBER,
              borderRadius: 3,
              transition: "width 0.4s ease"
            }} />
          </div>
        </div>

        {/* Week expired banner */}
        {isCurrentWeek && weekExpired && week.goals.length > 0 && (
          <div style={{
            background: "rgba(239,159,39,0.08)",
            border: "1px solid rgba(239,159,39,0.3)",
            borderRadius: 12,
            padding: 16,
            marginBottom: 16
          }}>
            <div style={{ fontSize: 11, letterSpacing: 0.5, color: AMBER, textTransform: "uppercase", marginBottom: 6 }}>Week Complete</div>
            <h3 style={{ fontSize: 16, fontWeight: 600, color: "#fff", marginBottom: 8 }}>Your week has ended</h3>
            <p style={{ fontSize: 13, color: MUTED, lineHeight: 1.5, marginBottom: 12 }}>Roll your current goals into next week, or adjust your plan.</p>
            <div style={{ display: "flex", gap: 8 }}>
              <div
                onClick={handleRoll}
                style={{
                  flex: 1,
                  textAlign: "center",
                  padding: 10,
                  borderRadius: 8,
                  fontSize: 12,
                  fontWeight: 500,
                  color: "#04342C",
                  background: TEAL,
                  cursor: "pointer"
                }}
              >
                Roll to Next Week
              </div>
              <div
                onClick={handleAdjust}
                style={{
                  flex: 1,
                  textAlign: "center",
                  padding: 10,
                  borderRadius: 8,
                  fontSize: 12,
                  fontWeight: 500,
                  color: MUTED,
                  background: "rgba(255,255,255,0.06)",
                  border: CARD_BORDER,
                  cursor: "pointer"
                }}
              >
                Adjust Plan
              </div>
            </div>
          </div>
        )}

        {/* Goals */}
        {week.goals.length > 0 ? (
          <div>{week.goals.map(renderGoal)}</div>
        ) : (
          <div style={{ textAlign: "center", padding: "40px 20px" }}>
            <p style={{ fontSize: 14, color: DIM, lineHeight: 1.5 }}>
              No goals added yet. Tap Edit Plan to build your weekly fitness plan.
            </p>
          </div>
        )}

        {isCurrentWeek && !weekExpired && hasGoals && (
          <div
            onClick={onEditPlan}
            style={{
              textAlign: "center",
              padding: 11,
              borderRadius: 10,
              fontSize: 13,
              fontWeight: 500,
              color: MUTED,
              background: "rgba(255,255,255,0.06)",
              border: CARD_BORDER,
              cursor: "pointer",
              marginBottom: 8,
              marginTop: 12
            }}
          >
            Edit plan
          </div>
        )}

        {!hasGoals && (
          <div
            onClick={onEditPlan}
            style={{
              textAlign: "center",
              padding: 13,
              borderRadius: 12,
              fontSize: 14,
              fontWeight: 500,
              color: "#04342C",
              background: TEAL,
              cursor: "pointer",
              marginTop: 12
            }}
          >
            Create a plan
          </div>
        )}
      </div>
    </>
  )
}
