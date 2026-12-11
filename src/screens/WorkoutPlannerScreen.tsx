import { useState, useEffect } from "react"
import { PageHeader } from '../components/PageHeader'
import { persistUserSettings } from '../store/macroStore'
import {
  FP_KEY, PLAN_KEY, loadProfile, loadWorkoutPlan,
  type FitnessProfile, type WorkoutExercise, type WorkoutDay, type WorkoutPlan,
} from '../lib/workoutPlan'
import { TEAL, BLUE, CARD_BG, CARD_BORDER, DIM, MUTED, LABEL } from '../theme'
import { CollapsedHint } from '../components/workout-planner/CollapsedHint'
import { StrengthEditor } from '../components/workout-planner/StrengthEditor'
import { RunEditor } from '../components/workout-planner/RunEditor'
import { SwimEditor } from '../components/workout-planner/SwimEditor'
import { FreeTextEditor } from '../components/workout-planner/FreeTextEditor'
import { toDateStr, homeToday } from '../lib/dates'

// ── Constants ─────────────────────────────────────────────────────────
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const

const ACTIVITY_OPTIONS = [
  'Rest',
  'Strength Training',
  'Run',
  'Cycling',
  'Swimming',
  'Cardio',
  'Yoga / Mobility',
  'Sport',
] as const

type ActivityType = (typeof ACTIVITY_OPTIONS)[number]

// ── Persistence helpers ───────────────────────────────────────────────

function savePlan(plan: WorkoutPlan) {
  localStorage.setItem(PLAN_KEY, JSON.stringify(plan))
  persistUserSettings('workout_plan').catch(console.error)
}

/** Get the Monday of the current week as YYYY-MM-DD */
function currentWeekStart(): string {
  // "Today" at home (lib/dates), at local noon, formatted with LOCAL components. The old
  // `new Date()` + toISOString() used the current instant in UTC, so every
  // evening after 5pm Pacific it named tomorrow's date — on Monday evenings, a
  // Tuesday "week start".
  const today = homeToday()
  const day = today.getDay() // 0=Sun, 1=Mon ...
  const diff = day === 0 ? 6 : day - 1
  const mon = new Date(today)
  mon.setDate(today.getDate() - diff)
  return toDateStr(mon)
}

function emptyExercise(): WorkoutExercise {
  return { name: '', sets: 3, reps: '10', rest: '60s', notes: '' }
}

function emptySwimSet(): WorkoutExercise {
  return { name: '', sets: 1, reps: '100m', rest: '', notes: '' }
}

function emptyDay(day: string, activityType: string): WorkoutDay {
  return { day, activityType, summary: '', warmup: '', exercises: [], cooldown: '' }
}

function ensurePlanDays(plan: WorkoutPlan | null, schedule: Record<string, string>): WorkoutPlan {
  const weekStart = currentWeekStart()

  const days: WorkoutDay[] = DAYS
    .filter(d => schedule[d] !== 'Rest')
    .map(d => {
      const prev = plan?.days.find(pd => pd.day === d)
      if (prev) return { ...prev, activityType: schedule[d] }
      return emptyDay(d, schedule[d])
    })

  return {
    weekStart,
    generatedAt: plan?.generatedAt ?? new Date().toISOString(),
    days,
    weekNotes: plan?.weekNotes ?? '',
  }
}

/** Which activity types get a free-text notes field only */
function isFreeTextType(type: string): boolean {
  return type === 'Cardio' || type === 'Yoga / Mobility' || type === 'Sport' || type === 'Cycling'
}

// ── Main component ────────────────────────────────────────────────────

interface Props {
  onBack: () => void
}

export function WorkoutPlannerScreen({ onBack }: Props) {
  const [initialProfile] = useState(loadProfile)
  const [profile, setProfile] = useState<FitnessProfile>(initialProfile)
  // The stored plan, reconciled with the schedule on open (current week
  // start; a day for every non-rest day) and on every schedule change below.
  const [plan, setPlan] = useState<WorkoutPlan>(() => ensurePlanDays(loadWorkoutPlan(), initialProfile.schedule))
  const [expandedDay, setExpandedDay] = useState<string | null>(null)

  // Only what the user changed: opening the screen saves nothing. The plan
  // saves with each edit below.
  useEffect(() => {
    if (profile === initialProfile) return
    localStorage.setItem(FP_KEY, JSON.stringify(profile))
    persistUserSettings('fitness_profile').catch(console.error)
  }, [profile, initialProfile])

  function setDay(day: string, activity: ActivityType) {
    const schedule = { ...profile.schedule, [day]: activity }
    setProfile(prev => ({ ...prev, schedule }))
    setPlan(prev => {
      const next = ensurePlanDays(prev, schedule)
      savePlan(next)
      return next
    })
  }

  function updateDay(dayName: string, updates: Partial<WorkoutDay>) {
    setPlan(prev => {
      if (!prev) return prev
      const next = {
        ...prev,
        days: prev.days.map(d => d.day === dayName ? { ...d, ...updates } : d),
      }
      savePlan(next)
      return next
    })
  }

  function addExercise(dayName: string, factory: () => WorkoutExercise = emptyExercise) {
    setPlan(prev => {
      if (!prev) return prev
      const next = {
        ...prev,
        days: prev.days.map(d =>
          d.day === dayName
            ? { ...d, exercises: [...d.exercises, factory()] }
            : d
        ),
      }
      savePlan(next)
      return next
    })
  }

  function updateExercise(dayName: string, idx: number, updates: Partial<WorkoutExercise>) {
    setPlan(prev => {
      if (!prev) return prev
      const next = {
        ...prev,
        days: prev.days.map(d =>
          d.day === dayName
            ? { ...d, exercises: d.exercises.map((ex, i) => i === idx ? { ...ex, ...updates } : ex) }
            : d
        ),
      }
      savePlan(next)
      return next
    })
  }

  function removeExercise(dayName: string, idx: number) {
    setPlan(prev => {
      if (!prev) return prev
      const next = {
        ...prev,
        days: prev.days.map(d =>
          d.day === dayName
            ? { ...d, exercises: d.exercises.filter((_, i) => i !== idx) }
            : d
        ),
      }
      savePlan(next)
      return next
    })
  }

  function moveExercise(dayName: string, from: number, to: number) {
    setPlan(prev => {
      if (!prev) return prev
      const next = {
        ...prev,
        days: prev.days.map(d => {
          if (d.day !== dayName) return d
          if (to < 0 || to >= d.exercises.length) return d
          const exs = [...d.exercises]
          ;[exs[from], exs[to]] = [exs[to], exs[from]]
          return { ...d, exercises: exs }
        }),
      }
      savePlan(next)
      return next
    })
  }

  const toggleDay = (day: string) => setExpandedDay(expandedDay === day ? null : day)

  const getTypePill = (type: string) => {
    if (type === 'Strength Training') return { color: TEAL, bg: "rgba(93,202,165,0.12)" }
    if (type === 'Run') return { color: BLUE, bg: "rgba(133,183,235,0.12)" }
    if (type === 'Swimming') return { color: BLUE, bg: "rgba(133,183,235,0.12)" }
    if (type === 'Cycling') return { color: BLUE, bg: "rgba(133,183,235,0.12)" }
    if (type === 'Rest') return { color: MUTED, bg: "rgba(255,255,255,0.06)" }
    return { color: "#c084fc", bg: "rgba(192,132,252,0.12)" }
  }

  return (
    <div className="screen active" id="screen-workout-planner">
      <PageHeader title="Workout Planner" onBack={onBack} />

      <div style={{ padding: "12px 16px 0" }}>
        <div style={{ fontSize: 11, letterSpacing: 0.5, color: LABEL, textTransform: "uppercase", marginBottom: 10 }}>
          Weekly workouts
        </div>

        {DAYS.map(day => {
          const activity = profile.schedule[day] as ActivityType
          const isRest = activity === 'Rest'
          const planDay = plan?.days.find(d => d.day === day)
          const isOpen = expandedDay === day
          const pill = getTypePill(activity)

          return (
            <div
              key={day}
              style={{
                background: CARD_BG,
                borderRadius: 16,
                border: isOpen ? "0.5px solid rgba(93,202,165,0.2)" : CARD_BORDER,
                marginBottom: 8,
                overflow: "hidden"
              }}
            >
              {/* Day header row */}
              <div
                onClick={() => { if (!isRest) toggleDay(day) }}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  padding: "14px 16px",
                  cursor: isRest ? "default" : "pointer"
                }}
              >
                <div>
                  <div style={{ fontSize: 12, fontWeight: 500, color: isRest ? DIM : TEAL, textTransform: "uppercase", letterSpacing: 0.5 }}>
                    {day}
                  </div>
                  <div style={{ fontSize: 12, color: DIM, marginTop: 2 }}>
                    <CollapsedHint activity={activity} planDay={planDay} isOpen={isOpen} />
                  </div>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }} onClick={e => e.stopPropagation()}>
                  <select
                    value={activity}
                    onChange={e => {
                      const newActivity = e.target.value as ActivityType
                      setDay(day, newActivity)
                      if (newActivity === 'Rest' && expandedDay === day) setExpandedDay(null)
                    }}
                    style={{
                      fontSize: 11,
                      color: pill.color,
                      background: pill.bg,
                      padding: "3px 10px",
                      borderRadius: 20,
                      border: "none",
                      outline: "none",
                      cursor: "pointer",
                      fontFamily: "inherit",
                      appearance: "none",
                      WebkitAppearance: "none",
                      width: 140,
                      textAlign: "center",
                      textAlignLast: "center",
                    }}
                  >
                    {ACTIVITY_OPTIONS.map(opt => (
                      <option key={opt} value={opt} style={{ background: "#222", color: "#fff" }}>{opt}</option>
                    ))}
                  </select>
                  <span style={{
                    fontSize: 12,
                    color: "rgba(255,255,255,0.2)",
                    transition: "transform 0.2s",
                    display: "inline-block",
                    transform: isOpen ? "rotate(180deg)" : "rotate(0deg)",
                    visibility: isRest ? "hidden" : "visible",
                  }}>
                    &#8963;
                  </span>
                </div>
              </div>

              {/* Expanded editing */}
              {!isRest && isOpen && planDay && (
                <div style={{ padding: "0 16px 14px", borderTop: "0.5px solid rgba(255,255,255,0.06)" }} onClick={e => e.stopPropagation()}>

                  {activity === 'Strength Training' && (
                    <StrengthEditor
                      planDay={planDay}
                      dayName={day}
                      updateDay={updateDay}
                      addExercise={() => addExercise(day)}
                      updateExercise={(i, u) => updateExercise(day, i, u)}
                      removeExercise={i => removeExercise(day, i)}
                      onReorder={(from, to) => moveExercise(day, from, to)}
                    />
                  )}

                  {activity === 'Run' && (
                    <RunEditor planDay={planDay} dayName={day} updateDay={updateDay} />
                  )}

                  {activity === 'Swimming' && (
                    <SwimEditor
                      planDay={planDay}
                      dayName={day}
                      updateDay={updateDay}
                      addSet={() => addExercise(day, emptySwimSet)}
                      updateSet={(i, u) => updateExercise(day, i, u)}
                      removeSet={i => removeExercise(day, i)}
                      onReorder={(from, to) => moveExercise(day, from, to)}
                    />
                  )}

                  {isFreeTextType(activity) && (
                    <FreeTextEditor planDay={planDay} dayName={day} activity={activity} updateDay={updateDay} />
                  )}
                </div>
              )}

              {isOpen && isRest && (
                <div style={{ padding: "0 16px 14px", borderTop: "0.5px solid rgba(255,255,255,0.06)" }}>
                  <div style={{ fontSize: 12, color: DIM, paddingTop: 12 }}>
                    No workout scheduled. Change the type to add exercises.
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
