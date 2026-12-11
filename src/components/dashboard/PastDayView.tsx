import { memo, useState, useEffect, useMemo } from 'react'
import type { CSSProperties } from 'react'
import { toDateStr } from '../../lib/dates'
import { getMealsForDate, getCachedMeals, type Meal } from '../../lib/meals'
import { getEightSleepScore } from '../../lib/eightSleep'
import { formatDistance, sportLabel, type StravaActivity } from '../../lib/strava'
import { getRecentDay, rememberRecentDay, pastDayWorkoutFromRow } from '../../lib/recentDays'
import { journalStore } from '../../store/journalStore'
import { supabase, getUserId } from '../../lib/supabase'
import type { EffectiveTargets } from '../../store/macroStore'
import { TEAL, BLUE, GREEN, AMBER, CARD_BG, CARD_BORDER, CARD_TITLE, DIM, MUTED } from '../../theme'
import { MealRow } from './MealRow'

// Module-scope static styles. Patterns intentionally mirror DashboardScreen's
// nutrition card so the two views stay visually identical, but live locally
// here rather than shared to avoid coupling the two screens.
const weekRowOuter: CSSProperties = { padding: '0 18px', marginBottom: 14, marginTop: 8 }
const weekRowInner: CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center' }
const dateLabelOuter: CSSProperties = { padding: '0 18px 10px' }
const dateLabelStyle: CSSProperties = { fontSize: 18, fontWeight: 500, color: '#fff' }
const nutritionOuter: CSSProperties = { margin: '8px 16px' }
const nutritionInner: CSSProperties = { background: CARD_BG, borderRadius: 16, border: CARD_BORDER, overflow: 'hidden' }
const nutritionHeaderRow: CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }
const calsRow: CSSProperties = { display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 16 }
const calsNum: CSSProperties = { fontSize: 28, fontWeight: 500, color: '#fff' }
const calsTarget: CSSProperties = { fontSize: 14, color: DIM }
const macroCol: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 10 }
const macroRow: CSSProperties = { display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 5 }
const macroName: CSSProperties = { color: MUTED }
const macroValue: CSSProperties = { color: 'rgba(255,255,255,0.6)' }
const macroTargetSub: CSSProperties = { color: 'rgba(255,255,255,0.3)' }
const macroBarBg: CSSProperties = { height: 6, background: 'rgba(255,255,255,0.08)', borderRadius: 3 }
const pastMealsDrawerInner: CSSProperties = { borderTop: '0.5px solid rgba(255,255,255,0.06)', paddingBottom: 8 }
const addMealBtn: CSSProperties = {
  textAlign: 'center', padding: 11, margin: '0 18px 16px',
  background: 'rgba(133,183,235,0.12)', borderRadius: 10,
  fontSize: 13, color: BLUE, fontWeight: 500, cursor: 'pointer',
}
const statusCardOuter: CSSProperties = { margin: '6px 16px' }
const statusCardInner: CSSProperties = {
  display: 'flex', justifyContent: 'space-between', alignItems: 'center',
  padding: '12px 14px', background: CARD_BG, borderRadius: 14, border: CARD_BORDER, cursor: 'pointer',
}
const statusCardInnerNoClick: CSSProperties = { ...statusCardInner, cursor: undefined }
const statusLeft: CSSProperties = { display: 'flex', alignItems: 'center', gap: 10 }
const statusDotTeal: CSSProperties = { width: 8, height: 8, borderRadius: '50%', background: TEAL }
const statusDotAmber: CSSProperties = { width: 8, height: 8, borderRadius: '50%', background: AMBER }
const statusDotBlue: CSSProperties = { width: 8, height: 8, borderRadius: '50%', background: BLUE }
const statusName: CSSProperties = { fontSize: 14, color: 'rgba(255,255,255,0.7)' }
const statusRight: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8 }
const chevron: CSSProperties = { fontSize: 13, color: 'rgba(255,255,255,0.2)' }

// Sleep scores and workouts come from lib/recentDays, which every app open
// fills with the last two weeks: a day shows at once while it re-reads (the
// view used to blank every card on each tap, and a cold open showed nothing
// until each read landed). Meals come from the meals cache in lib/meals,
// which keeps the last two weeks.

export const PastDayView = memo(function PastDayView({
  today, selectedPastDay, mealTick, targets,
  onSelectPastDay, onDateChange, onMealClick, onAddMeal,
  onJournalDayClick, onActivityClick,
}: {
  today: Date
  selectedPastDay: number
  // mealTick triggers refetch of past-day meals when the user retroactively
  // logs to a previous day. Sleep + workout for past days only change via
  // external sync, so they don't need a tick.
  mealTick: number
  targets: EffectiveTargets
  onSelectPastDay: (days: number) => void
  onDateChange: (d: Date) => void
  onMealClick: (meal: Meal) => void
  onAddMeal: () => void
  onJournalDayClick: (d: Date) => void
  onActivityClick: (activityId: string) => void
}) {
  // Get week dates for past view — today is always rightmost, scrolls left into past.
  // useMemo is LOAD-BEARING: without it, a new weekDates array is built on every
  // internal re-render, which makes selectedDate a new object reference, which
  // re-fires the data-load useEffect below and cancels in-flight fetches before
  // they can settle (the original had this stability because weekDates lived in
  // the parent closure).
  const weekDates = useMemo(() => {
    const dayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    const fullDayLabels = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
    const windowShift = Math.max(0, selectedPastDay - 6)
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(today)
      d.setDate(d.getDate() - windowShift - (6 - i))
      const dow = d.getDay()
      return {
        label: dayLabels[dow],
        num: d.getDate(),
        full: fullDayLabels[dow],
        date: d,
        dateStr: toDateStr(d),
        daysBack: windowShift + (6 - i)
      }
    })
  }, [today, selectedPastDay])

  const selectedDate = useMemo(
    () => weekDates.find(d => d.daysBack === selectedPastDay) ?? weekDates[6],
    [weekDates, selectedPastDay],
  )
  const [pastMeals, setPastMeals] = useState<Meal[]>([])
  const [pastSleep, setPastSleep] = useState<number | null>(null)
  const [pastWorkout, setPastWorkout] = useState<StravaActivity | null>(null)
  const [pastMealsOpen, setPastMealsOpen] = useState(false)

  useEffect(() => {
    if (!selectedDate) return
    let cancelled = false

    // Show what's known for the new date at once (nothing, for a day not
    // seen yet) and close the drawer on date change.
    const dateStr = selectedDate.dateStr
    const seen = getRecentDay(dateStr)
    setPastMeals(getCachedMeals(dateStr) ?? [])
    setPastSleep(seen?.sleep ?? null)
    setPastWorkout(seen?.workout ?? null)
    setPastMealsOpen(false)

    // Load meals for selected date
    getMealsForDate(dateStr)
      .then(m => { if (!cancelled) setPastMeals(m) })
      .catch(() => {})

    // Load sleep score (Eight Sleep; the night ending on this date)
    getEightSleepScore(dateStr)
      .then(score => {
        rememberRecentDay(dateStr, { sleep: score })
        if (!cancelled) setPastSleep(score)
      })
      .catch(() => {})

    // Check for workouts on that date. Use .limit(1).maybeSingle() so
    // days with zero or multiple activities don't throw. v2 cutover: read
    // from `activities` filtered by local_date (date column, not timestamptz
    // range). No provider filter — Apple Health workouts surface here too.
    // Maps back to the legacy StravaActivity shape so the rendering path
    // below doesn't change; routed by the canonical activities.id (uuid).
    getUserId().then(userId => {
      if (!userId || cancelled) return
      supabase.from('activities')
        .select('id, external_ids, name, sport_type_raw, started_at, distance_m, duration_s')
        .eq('user_id', userId)
        .eq('local_date', dateStr)
        .is('deleted_at', null)
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle()
        .then(({ data, error }) => {
          if (error) return
          if (!data) {
            rememberRecentDay(dateStr, { workout: null })
            if (!cancelled) setPastWorkout(null)
            return
          }
          const workout = pastDayWorkoutFromRow(data as Record<string, unknown>)
          rememberRecentDay(dateStr, { workout })
          if (!cancelled) setPastWorkout(workout)
        })
    })

    return () => { cancelled = true }
  }, [selectedDate, mealTick])

  const pastTotals = {
    calories: pastMeals.reduce((s, m) => s + (m.calories ?? 0), 0),
    protein_g: pastMeals.reduce((s, m) => s + (m.protein_g ?? 0), 0),
    carbs_g: pastMeals.reduce((s, m) => s + (m.carbs_g ?? 0), 0),
    fat_g: pastMeals.reduce((s, m) => s + (m.fat_g ?? 0), 0),
    fiber_g: pastMeals.reduce((s, m) => s + (m.fiber_g ?? 0), 0),
  }

  const pastMacros = [
    { name: "Protein", current: Math.round(pastTotals.protein_g), target: targets.protein_g ?? 150, color: BLUE },
    { name: "Carbs", current: Math.round(pastTotals.carbs_g), target: targets.carbs_g ?? 300, color: GREEN },
    { name: "Fat", current: Math.round(pastTotals.fat_g), target: targets.fat_g ?? 80, color: AMBER },
    { name: "Fiber", current: Math.round(pastTotals.fiber_g), target: targets.fiber_g ?? 30, color: GREEN },
  ]

  return (
    <>
      <div style={weekRowOuter}>
        <div style={weekRowInner}>
          {weekDates.map((d, i) => {
            const isSelected = d.daysBack === selectedPastDay
            return (
              <div key={i} onClick={() => { onSelectPastDay(d.daysBack); onDateChange(d.date) }} style={{ textAlign: "center", padding: "6px 0", width: 42, background: isSelected ? "rgba(133,183,235,0.15)" : "transparent", borderRadius: 10, cursor: "pointer" }}>
                <div style={{ fontSize: 10, color: isSelected ? BLUE : "rgba(255,255,255,0.3)" }}>{d.label}</div>
                <div style={{ fontSize: 15, color: isSelected ? BLUE : "rgba(255,255,255,0.4)", fontWeight: isSelected ? 500 : 400, marginTop: 2 }}>{d.num}</div>
              </div>
            )
          })}
        </div>
      </div>
      <div style={dateLabelOuter}>
        <div style={dateLabelStyle}>{selectedDate.full}, {selectedDate.date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</div>
      </div>

      {/* Past Nutrition Card with expandable meal drawer */}
      <div style={nutritionOuter}>
        <div style={nutritionInner}>
          <div
            onClick={() => pastMeals.length > 0 && setPastMealsOpen(o => !o)}
            style={{ padding: '16px 18px', cursor: pastMeals.length > 0 ? "pointer" : "default" }}
          >
            <div style={nutritionHeaderRow}>
              <div style={CARD_TITLE}>Nutrition</div>
              {pastMeals.length > 0 && (
                <span style={{ fontSize: 12, color: "rgba(255,255,255,0.2)", transform: pastMealsOpen ? "rotate(180deg)" : "rotate(0deg)", transition: "transform 0.2s", display: "inline-block" }}>⌃</span>
              )}
            </div>
            <div style={calsRow}>
              <span style={calsNum}>{Math.round(pastTotals.calories).toLocaleString()}</span>
              <span style={calsTarget}>/ {(targets.calories ?? 2000).toLocaleString()} kcal{targets.calories == null ? ' (sample target)' : ''}</span>
            </div>
            <div style={macroCol}>
              {pastMacros.map((m, i) => (
                <div key={i}>
                  <div style={macroRow}>
                    <span style={macroName}>{m.name}</span>
                    <span style={macroValue}>{m.current} <span style={macroTargetSub}>/ {m.target}g</span></span>
                  </div>
                  <div style={macroBarBg}>
                    <div style={{ width: `${Math.min((m.current / m.target) * 100, 100)}%`, height: "100%", background: m.color, borderRadius: 3, transition: "width 0.4s ease" }} />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Past meals drawer — chronological by created_at */}
          <div style={{
            maxHeight: pastMealsOpen ? 600 : 0,
            overflow: "hidden",
            transition: "max-height 0.3s ease",
          }}>
            <div style={pastMealsDrawerInner}>
              {pastMeals.map(meal => (
                <MealRow key={meal.id} meal={meal} onClick={onMealClick} />
              ))}
            </div>
          </div>

            <div onClick={onAddMeal} style={addMealBtn}>+ Add meal</div>
        </div>
      </div>

      {/* Journal Status */}
      <div onClick={() => onJournalDayClick(selectedDate.date)} style={statusCardOuter}>
        <div style={statusCardInner}>
          <div style={statusLeft}>
            <div style={statusDotTeal} />
            <span style={statusName}>Journal</span>
          </div>
          <div style={statusRight}>
            <span style={{ fontSize: 13, color: journalStore.hasEntry(selectedDate.dateStr) ? TEAL : MUTED }}>
              {journalStore.hasEntry(selectedDate.dateStr) ? "Completed" : "Not logged"}
            </span>
            <span style={chevron}>›</span>
          </div>
        </div>
      </div>

      {/* Workout Status */}
      {pastWorkout?.uid && (
        <div onClick={() => onActivityClick(pastWorkout.uid!)} style={statusCardOuter}>
          <div style={statusCardInner}>
            <div style={statusLeft}>
              <div style={statusDotAmber} />
              <span style={statusName}>Workout</span>
            </div>
            <div style={statusRight}>
              <span style={{ fontSize: 13, color: MUTED }}>
                {sportLabel(pastWorkout.sport_type)} · {formatDistance(pastWorkout.distance_m, pastWorkout.sport_type)}
              </span>
              <span style={chevron}>›</span>
            </div>
          </div>
        </div>
      )}

      {/* Sleep Score if available */}
      {pastSleep && (
        <div style={statusCardOuter}>
          <div style={statusCardInnerNoClick}>
            <div style={statusLeft}>
              <div style={statusDotBlue} />
              <span style={statusName}>Last Night's Sleep Score</span>
            </div>
            <div style={statusRight}>
              <span style={{ fontSize: 13, color: pastSleep >= 80 ? TEAL : pastSleep >= 60 ? AMBER : MUTED }}>{pastSleep}</span>
            </div>
          </div>
        </div>
      )}
    </>
  )
})
