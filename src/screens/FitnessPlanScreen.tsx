import { useState, useEffect } from 'react'
import type { PlanSelections } from '../types/fitnessPlan'
import {
  fitnessPlanStore,
  calcProgress, weekSnapshotGoals,
  type WeekRealData,
} from '../store/fitnessPlanStore'
import { usePlan } from '../hooks/usePlan'
import { loadWeekDataCache, fetchWeekData } from '../lib/weekDataCache'
import { RED } from '../theme'
import { PlanOverview } from '../components/fitness-plan/PlanOverview'
import { EditHub } from '../components/fitness-plan/EditHub'
import { MetricsSelect } from '../components/fitness-plan/MetricsSelect'
import { BehaviorsSelect } from '../components/fitness-plan/BehaviorsSelect'
import { ActivitiesSelect } from '../components/fitness-plan/ActivitiesSelect'

type SubView = 'overview' | 'edit' | 'metrics' | 'behaviors' | 'activities'

interface Props {
  onBack: () => void
  initialView?: SubView
}

export function FitnessPlanScreen({ onBack, initialView = 'overview' }: Props) {
  const [plan, refreshPlan] = usePlan()
  const hasGoals = plan && (plan.selections.metrics.length + plan.selections.behaviors.length + plan.selections.activities.length) > 0
  const [view, setView] = useState<SubView>(!hasGoals ? 'edit' : initialView)
  const [selected, setSelected] = useState<PlanSelections>(() => fitnessPlanStore.getSelections())
  const [targets, setTargets] = useState<Record<string, number>>(() => fitnessPlanStore.getTargets())
  // Real data for the plan's OWN week — the week PlanOverview shows, also
  // after it has ended and Roll / Adjust are on offer. (Not getQueryDates(),
  // which moves on to the new calendar week once the plan's week is over: the
  // ended week would show blank, and Roll would save a blank snapshot built
  // from the new week's data.)
  // Stored with the week it was read for, and whether every source read
  // cleanly: only a complete read of the ending week becomes its snapshot.
  const planWeekStart = plan?.weekStart
  const planWeekEnd = plan?.weekEnd
  const planWeekKey = plan ? `${plan.weekStart}|${plan.weekEnd}` : ''
  const [weekData, setWeekData] = useState<{ key: string; data: WeekRealData; complete: boolean } | null>(() => {
    const cached = plan ? loadWeekDataCache(plan.weekStart, plan.weekEnd) : null
    return cached ? { key: planWeekKey, data: cached, complete: false } : null
  })
  const realData = weekData?.key === planWeekKey ? weekData.data : null
  const [syncError, setSyncError] = useState<string | null>(null)

  // Fetch fresh data from Eight Sleep + Strava in the background
  useEffect(() => {
    if (!planWeekStart || !planWeekEnd) return
    const ws = planWeekStart, we = planWeekEnd
    const key = `${ws}|${we}`

    let cancelled = false
    fetchWeekData(ws, we).then(({ data, errors, complete }) => {
      if (!cancelled) {
        setWeekData({ key, data, complete })
        if (errors.length) setSyncError(`${errors.join(', ')} failed to sync`)
      }
    })
    // Hydrate history: fill in goals_snapshot for completed weeks that have
    // none (auto-rolled weeks land with a null snapshot — backfill
    // regenerates them from real historical data so PlanOverview's
    // back-button view isn't blank), and load every week beyond the 12-row
    // sync limit. One read of the table covers both.
    ;(async () => {
      try {
        await fitnessPlanStore.backfillHistoricalGoals()
        if (!cancelled) refreshPlan()
      } catch (err) {
        console.error('Fitness plan history hydrate error:', err)
      }
    })()
    return () => { cancelled = true }
  }, [planWeekStart, planWeekEnd, refreshPlan])

  function toggle(cat: keyof PlanSelections, item: { id: string; hasTarget?: boolean; trackDays?: boolean }) {
    setSelected(prev => {
      const list = prev[cat]
      const exists = list.some(s => s.id === item.id)
      if (!exists) {
        // Set default target for configurable items
        if (cat === 'metrics' && item.hasTarget) {
          const defaultTarget = (item.id === 'm4') ? 30
            : (item.id === 'm5') ? 120
            : 80
          setTargets(prev2 => prev2[item.id] != null ? prev2 : { ...prev2, [item.id]: defaultTarget })
        } else if (cat === 'activities' && item.trackDays) {
          setTargets(prev2 => prev2[item.id] != null ? prev2 : { ...prev2, [item.id]: 3 })
        }
      }
      return { ...prev, [cat]: exists ? list.filter(s => s.id !== item.id) : [...list, item] } as unknown as PlanSelections
    })
  }

  function setTarget(id: string, value: number) {
    setTargets(prev => ({ ...prev, [id]: value }))
  }

  function handleStartPlan() {
    // If a plan already exists, we're editing — preserve week number and
    // history. Only use startPlan() (which resets both) when there's no
    // existing plan. Also refresh the local plan state so PlanOverview
    // picks up the new selections immediately.
    if (plan) {
      fitnessPlanStore.updateSelections(selected)
      fitnessPlanStore.updateTargets(targets)
    } else {
      fitnessPlanStore.startPlan(selected, targets)
    }
    refreshPlan()
    setView('overview')
    window.scrollTo(0, 0)
  }

  // The ending week's goals to save as its snapshot: from a complete read of
  // that week, else none — the snapshot then stays null and
  // backfillHistoricalGoals rebuilds it from the stored data (it runs again
  // as soon as the roll changes the plan's week).
  function endingWeekGoals() {
    const snapshotData = weekData?.key === planWeekKey && weekData.complete ? weekData.data : null
    return weekSnapshotGoals(selected, targets, plan?.weekNumber ?? 1, plan?.weekStart, snapshotData)
  }

  function handleRoll() {
    const goals = endingWeekGoals()
    const progress = calcProgress(goals)
    fitnessPlanStore.rollToNextWeek(goals, progress)
    refreshPlan()
    window.scrollTo(0, 0)
  }

  function handleAdjust() {
    const goals = endingWeekGoals()
    const progress = calcProgress(goals)
    fitnessPlanStore.adjustPlan(goals, progress)
    refreshPlan()
    setView('edit')
    window.scrollTo(0, 0)
  }

  return (
    <div className="screen active">
      <div>
        {syncError && (
          <div style={{
            margin: '8px 16px 0',
            padding: '10px 14px',
            background: 'rgba(226,75,74,0.08)',
            border: '1px solid rgba(226,75,74,0.3)',
            borderRadius: 10,
            fontSize: 12,
            color: RED,
          }}>
            {syncError}
          </div>
        )}
        {view === 'overview' && (
          <PlanOverview
            plan={plan}
            targets={targets}
            realData={realData}
            onBack={onBack}
            onEditPlan={() => setView('edit')}
            onRoll={handleRoll}
            onAdjust={handleAdjust}
          />
        )}
        {view === 'edit' && (
          <EditHub
            selected={selected}
            targets={targets}
            onSetTarget={setTarget}
            onNavigate={setView}
            onBack={() => setView('overview')}
            onStartPlan={handleStartPlan}
          />
        )}
        {view === 'metrics' && (
          <MetricsSelect
            selected={selected.metrics}
            onToggle={m => toggle('metrics', m)}
            onBack={() => setView('edit')}
          />
        )}
        {view === 'behaviors' && (
          <BehaviorsSelect
            selected={selected.behaviors}
            onToggle={b => toggle('behaviors', b)}
            onBack={() => setView('edit')}
          />
        )}
        {view === 'activities' && (
          <ActivitiesSelect
            selected={selected.activities}
            onToggle={a => toggle('activities', a)}
            onBack={() => setView('edit')}
          />
        )}
      </div>
    </div>
  )
}
