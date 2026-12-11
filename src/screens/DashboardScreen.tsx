import { useState, useEffect, useMemo, useCallback } from 'react'
import type { CSSProperties } from 'react'
import { supabase } from '../lib/supabase'
import { toDateStr, getHomeDateStr } from '../lib/dates'
import { getMealsForDate, getCachedMeals, type Meal } from '../lib/meals'
import { getEffectiveTargets } from '../store/macroStore'
import { getRecentStravaActivities, getCachedRecentActivities, getActivityDetailForDay, stravaAlertFrom, STRAVA_ALERT_EVENT_KINDS, type StravaActivity, type StravaActivityDetail, type StravaEventRow } from '../lib/strava'
import { backupAlertFrom, type BackupEventRow } from '../lib/backupStatus'
import { eightSleepAlertFrom, EIGHT_SLEEP_EVENT_KINDS, type EightSleepEventRow, type EightSleepNightRow } from '../lib/eightSleepStatus'
import { loadWeekDataCache, fetchWeekData, weekDataFromRows } from '../lib/weekDataCache'
import { readVia, type Bootstrap } from '../lib/bootstrap'
import { fitnessPlanStore, calcProgress, generateGoals, getDaysLeft, type WeekRealData } from '../store/fitnessPlanStore'
import { bedtimeStore, getDashboardWidgetMode, type DashboardWidgetMode } from '../store/bedtimeStore'
import { getRecoveryNight } from '../lib/eightSleep'
import { isRecoveryWindow, type RecoveryNight } from '../lib/recovery'
import { journalStore } from '../store/journalStore'
import { useTodayWorkout, type ExtraLift } from '../hooks/useTodayWorkout'
import { setPreviewLiftFrom } from '../hooks/usePreviewGymWorkout'
import { activityTypeToTypeId, STRENGTH } from '../store/workoutStore'
import { liftSources, loadWorkoutPlan } from '../lib/workoutPlan'
import { asPreviewMode, getPreviewMatchedDetail, getPreviewWorkoutShape } from '../lib/previewMocks'
import { BLUE, GREEN, AMBER, RED, DIM, MUTED } from '../theme'
import { perfRender } from '../lib/perf'
import { readLast, writeLast } from '../lib/lastValue'
import { EightSleepIcon, HamburgerIcon, HevyIcon, StravaIcon, WhoopIcon } from '../components/dashboard/icons'
import { OnDeckCard } from '../components/dashboard/OnDeckCard'
import { RecoveryCard } from '../components/dashboard/RecoveryCard'
import { MorningJournalCard } from '../components/dashboard/MorningJournalCard'
import { showsMorningJournal } from '../store/personalInfo'
import { CollapsibleCard, LoadingCard, SectionRow } from '../components/dashboard/CollapsibleCard'
import { WeeklyPulse } from '../components/dashboard/WeeklyPulse'
import { PastDayView } from '../components/dashboard/PastDayView'
import { MealRow } from '../components/dashboard/MealRow'

// lastValue slot for the Recovery section. Bump the suffix whenever
// RecoveryNight's shape changes (v3: score contributors, time slept and naps,
// day totals and sessions for the Sleep card; v4: syncedAt for the incomplete
// note).
const RECOVERY_SLOT = 'recovery_v4'

// Module-scope static styles — stable identity, no per-render allocation.
// Only styles that don't close over render-scope state live here; anything
// driven by view/mealsOpen/selectedPastDay/etc. stays inline below.
const rootStyle: CSSProperties = { color: '#fff', fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif' }
// Three columns with equal outer tracks, so the date label sits at the true
// center of the screen whatever the widths of the hamburger (left) and the
// connection icons (right). A flex row centered it in the space between them,
// which the wider icon row pushed off to the left.
const headerStyle: CSSProperties = { padding: '4px 16px 8px', display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'center', gap: 8 }
const headerCenterStyle: CSSProperties = { display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 8 }
const arrowBtnBase: CSSProperties = {
  width: 32, height: 32, borderRadius: '50%',
  background: 'rgba(255,255,255,0.08)',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
  cursor: 'pointer',
}
const arrowGlyphStyle: CSSProperties = { fontSize: 16, color: MUTED }
const dateLabelStyle: CSSProperties = { fontSize: 17.5, fontWeight: 600, color: '#fff', cursor: 'pointer', userSelect: 'none' }
const iconRowStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 6, justifySelf: 'end' }
// Calories and macros. With meals logged the Meals row follows; without,
// + Add meal sits 32px below the last bar, as it always has.
const nutritionBodyStyle: CSSProperties = { padding: '0 18px' }
const nutritionBodyLastStyle: CSSProperties = { padding: '0 18px 16px' }
const mealsCountStyle: CSSProperties = { fontSize: 12, color: 'rgba(255,255,255,0.5)' }
const sampleTargetsStyle: CSSProperties = {
  display: 'block', width: '100%', margin: '-6px 0 14px', padding: '6px 0', background: 'none', border: 'none',
  font: 'inherit', fontSize: 12, lineHeight: 1.45, textAlign: 'left', color: BLUE, cursor: 'pointer',
}
const calsRowStyle: CSSProperties = { display: 'flex', alignItems: 'baseline', gap: 6, marginBottom: 16 }
const calsNumStyle: CSSProperties = { fontSize: 28, fontWeight: 500, color: '#fff' }
const calsTargetStyle: CSSProperties = { fontSize: 14, color: DIM }
const macroColStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 16 }
const macroRowStyle: CSSProperties = { display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 5 }
const macroNameStyle: CSSProperties = { color: MUTED }
const macroValueStyle: CSSProperties = { color: 'rgba(255,255,255,0.6)' }
const macroTargetSubStyle: CSSProperties = { color: 'rgba(255,255,255,0.3)' }
const macroBarBgStyle: CSSProperties = { height: 6, background: 'rgba(255,255,255,0.08)', borderRadius: 3 }
const mealsDrawerInnerStyle: CSSProperties = { borderTop: '0.5px solid rgba(255,255,255,0.06)' }
/** Weekly plan progress (%) for the active plan over the query week. */
function planProgress(
  plan: NonNullable<ReturnType<typeof fitnessPlanStore.getPlan>>,
  realData: WeekRealData,
  weekStart: string,
  weekEnd: string,
): number {
  const daysLeft = getDaysLeft(new Date(weekEnd))
  const daysElapsed = daysLeft <= 0 ? 7 : Math.min(7 - daysLeft + 1, 7)
  const goals = generateGoals(
    plan.selections, daysElapsed, (plan.weekNumber ?? 1) * 100, plan.targets, realData, weekStart,
  )
  return calcProgress(goals)
}

const addMealBtnStyle: CSSProperties = {
  textAlign: 'center', padding: 11, margin: '0 18px 16px',
  background: 'rgba(133,183,235,0.12)', borderRadius: 10,
  fontSize: 13, color: BLUE, fontWeight: 500, cursor: 'pointer',
}

interface Props {
  today: Date
  current: Date
  // Topic-scoped re-render signals. Each is bumped only when its topic
  // actually changes, so unrelated effects don't re-fire.
  mealTick: number
  journalTick: number
  settingsTick: number
  planTick: number
  activityTick: number
  sleepTick: number
  homeTick: number
  onJournalClick: () => void
  onJournalDayClick: (d: Date) => void
  onJournalSaved: () => void
  onViewJournalHistory: () => void
  onAddMeal: () => void
  onMealClick: (meal: Meal) => void
  onViewPlan: () => void
  onActivityClick: (activityId: string) => void
  onSleepScoreClick: (night: RecoveryNight) => void
  onSleepClick: (night: RecoveryNight) => void
  onRecentWorkoutsClick: () => void
  /** Open gym mode at an exercise of today's strength workout. */
  onOpenGym: (exercise: number) => void
  onDateChange: (d: Date) => void
  onSettingsOpen: () => void
  /** Open Personal Information, which the targets are worked out from. */
  onSetTargets: () => void
  stravaConnected: boolean
  eightSleepConnected: boolean
  hevyConnected: boolean
  whoopConnected: boolean
  /** The latest app-open bootstrap (lib/bootstrap), null until the first
   *  sync starts one. Each view below reads through it when it's for the
   *  same day, and re-reads from each new one (an app resume). */
  boot: Bootstrap | null
}

/** The preview On Deck's Strength Training row on a non-strength preview:
 *  not started, with the real plan's days to pick from (read only). Its
 *  begin only tells the preview gym mode what to show; nothing is saved. */
function previewExtraLift(): ExtraLift {
  return {
    type: STRENGTH, exercises: [], logs: {}, lastSession: null, startedAt: null,
    saveState: { saving: false, failed: [] },
    start: () => {}, markDone: () => {}, retrySaves: () => {},
    editSet: () => {}, addSet: () => {}, removeSet: () => {},
    addExercise: () => {}, removeExercise: () => false,
    state: 'none', from: null,
    sources: liftSources(loadWorkoutPlan()?.days ?? []),
    begin: setPreviewLiftFrom,
  }
}

export function DashboardScreen(props: Props) {
  const renderMeasure = perfRender('DashboardScreen')
  const { today, current, mealTick, journalTick, settingsTick, planTick, activityTick, sleepTick, homeTick, boot, onJournalClick, onJournalDayClick, onAddMeal, onMealClick, onViewPlan, onActivityClick } = props

  // State
  const [view, setView] = useState<"today" | "past">("today")
  const [selectedPastDay, setSelectedPastDay] = useState(0)
  const [workouts, setWorkouts] = useState<StravaActivity[]>(() => getCachedRecentActivities() ?? [])
  const [bedtimeChecked, setBedtimeChecked] = useState<string[]>(() => bedtimeStore.getChecked())
  const [widgetMode, setWidgetMode] = useState<DashboardWidgetMode>(() => getDashboardWidgetMode())

  const dateStr = toDateStr(current)
  const isToday = dateStr === toDateStr(today)

  // Today's workout — single hook owns all workout state + actions.
  // settingsTick bumps when the workout plan or fitness profile changes;
  // those are the only saves that can alter today's exercise list.
  const workout = useTodayWorkout(settingsTick, dateStr)

  // bedtimeItems is recomputed per render only when widgetMode toggles;
  // useMemo keeps the array identity stable so OnDeckBedtime (memoized) can
  // skip re-rendering on unrelated parent updates.
  const bedtimeItems = useMemo(
    () => widgetMode === 'bedtime' ? bedtimeStore.getEnabledItems() : [],
    [widgetMode],
  )
  // Memoize macro targets — getEffectiveTargets reads several localStorage
  // keys and computes BMR/TDEE, which is wasted work on every render.
  // Recompute only on settings saves (personal info / macro targets).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const targets = useMemo(() => getEffectiveTargets(), [settingsTick])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const morningJournal = useMemo(() => showsMorningJournal(), [settingsTick])

  // The Recovery card: from 2 AM for the rest of the day (see
  // lib/recovery). `?recovery` in the URL forces it open at any hour, to
  // preview the card; `?recovery=loading` previews its place held while last
  // night loads.
  const forceRecovery = useMemo(
    () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('recovery'),
    [],
  )
  const previewRecoveryLoading = useMemo(
    () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('recovery') === 'loading',
    [],
  )
  const [recoveryWindow, setRecoveryWindow] = useState(() => forceRecovery || isRecoveryWindow())

  // Re-check widget mode (and the Recovery window) every 60s
  useEffect(() => {
    const id = setInterval(() => {
      setWidgetMode(getDashboardWidgetMode())
      setRecoveryWindow(forceRecovery || isRecoveryWindow())
    }, 60_000)
    return () => clearInterval(id)
  }, [forceRecovery])

  // Deploy-failure alert. The verify-deploy GitHub workflow records
  // deploy_ok / deploy_failed into integration_events after every push; if
  // the LATEST event is a recent failure, production is stale and this (old)
  // build is what the user is looking at — surface that here, since the app
  // is the one alert channel checked daily (GitHub's and Vercel's failure
  // emails are easy to miss). A later deploy_ok
  // clears the banner naturally by becoming the latest event.
  const [deployAlert, setDeployAlert] = useState<string | null>(null)
  useEffect(() => {
    if (!boot) return // the first sync starts one at once; read through it
    let cancelled = false
    readVia(boot, 'deploy_event', '', () => supabase
      .from('integration_events')
      .select('kind, created_at, payload')
      .eq('provider', 'vercel')
      .in('kind', ['deploy_ok', 'deploy_failed'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(({ data }) => data as { kind: string; created_at: string; payload: unknown } | null))
      .then(data => {
        if (cancelled) return
        if (!data || data.kind !== 'deploy_failed') { setDeployAlert(null); return }
        const ageMs = Date.now() - new Date(data.created_at).getTime()
        if (ageMs > 7 * 24 * 60 * 60 * 1000) { setDeployAlert(null); return } // stale alert; assume resolved
        const sha = ((data.payload as { sha?: string } | null)?.sha ?? '').slice(0, 7)
        setDeployAlert(`Production deploy failed${sha ? ` (${sha})` : ''} — the app may be running stale code.`)
      })
    return () => { cancelled = true }
  }, [boot])

  // Nightly database backup alert (.github/workflows/backup.yml → report-deploy).
  // Catches both a failed run and runs that stopped happening; the rules live
  // in backupAlertFrom, where they are unit-tested.
  const [backupAlert, setBackupAlert] = useState<string | null>(null)
  useEffect(() => {
    if (!boot) return
    let cancelled = false
    readVia(boot, 'backup_events', '', () => supabase
      .from('integration_events')
      .select('kind, created_at')
      .eq('provider', 'backup')
      .in('kind', ['backup_ok', 'backup_failed'])
      .order('created_at', { ascending: false })
      .limit(20)
      .then(({ data, error }) => {
        if (error) throw error
        return (data ?? []) as BackupEventRow[]
      }))
      .then(rows => { if (!cancelled) setBackupAlert(backupAlertFrom(rows)) })
      .catch(() => { /* no banner from a failed read */ })
    return () => { cancelled = true }
  }, [boot])

  // Strava health alert. Strava is the only workout source, so a broken
  // connection means workouts silently stop arriving — surface it here, the
  // one channel checked daily. The decision (connection problems first, then
  // a webhook the nightly run flagged as unregistered or silent) lives in
  // stravaAlertFrom, where it is unit-tested.
  const [stravaAlert, setStravaAlert] = useState<string | null>(null)
  useEffect(() => {
    if (!boot) return
    let cancelled = false
    readVia(boot, 'strava_events', '', () => supabase
      .from('integration_events')
      .select('kind, created_at')
      .eq('provider', 'strava')
      .in('kind', STRAVA_ALERT_EVENT_KINDS)
      .gte('created_at', new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString())
      .order('created_at', { ascending: false })
      .limit(200)
      .then(({ data, error }) => {
        if (error) throw error
        return (data ?? []) as StravaEventRow[]
      }))
      .then(rows => { if (!cancelled) setStravaAlert(stravaAlertFrom(rows)) })
      .catch(() => { /* no banner from a failed read */ })
    return () => { cancelled = true }
  }, [boot])

  // Eight Sleep health alert: a broken connection, a nightly sync that
  // stopped, or nights that stopped arriving. The rules live in
  // eightSleepAlertFrom, where they are unit-tested.
  const [eightSleepAlert, setEightSleepAlert] = useState<string | null>(null)
  useEffect(() => {
    if (!props.eightSleepConnected || !boot) return // banner render is gated on the prop too
    let cancelled = false
    Promise.all([
      readVia(boot, 'eight_sleep_events', '', () => supabase
        .from('integration_events')
        .select('kind, created_at, payload')
        .eq('provider', 'eight_sleep')
        .in('kind', EIGHT_SLEEP_EVENT_KINDS)
        .gte('created_at', new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString())
        .order('created_at', { ascending: false })
        .limit(100)
        .then(({ data, error }) => {
          if (error) throw error
          return (data ?? []) as EightSleepEventRow[]
        })),
      readVia(boot, 'latest_night', '', () => supabase
        .from('eight_sleep_nights')
        .select('day, sleep_end, presence_end')
        .order('day', { ascending: false })
        .limit(1)
        .maybeSingle()
        .then(({ data }) => (data as EightSleepNightRow | null) ?? null)),
    ]).then(([events, night]) => {
      if (!cancelled) setEightSleepAlert(eightSleepAlertFrom(events, night))
    }).catch(() => { /* no banner from a failed read */ })
    return () => { cancelled = true }
  }, [props.eightSleepConnected, boot])

  // Log render + commit duration (dev + opt-in prod)
  useEffect(() => {
    renderMeasure()
  })


  // Get fitness plan
  const plan = fitnessPlanStore.getPlan()

  // Load meals — read cache first for instant paint after a save, then fetch
  // fresh in the background. saveMeal() appends to cache, so a just-logged
  // meal shows up without waiting on the Supabase round-trip.
  // The fetched list is stored with the (date, save) it was fetched for; until
  // it matches, the cache for this date shows — never another day's meals.
  const mealsKey = `${dateStr}|${mealTick}`
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const cachedMeals = useMemo(() => getCachedMeals(dateStr), [mealsKey])
  const [fetchedMeals, setFetchedMeals] = useState<{ key: string; meals: Meal[] } | null>(null)
  const meals = useMemo(
    () => fetchedMeals?.key === mealsKey ? fetchedMeals.meals : (cachedMeals ?? []),
    [fetchedMeals, mealsKey, cachedMeals],
  )
  useEffect(() => {
    if (!boot) return
    let cancelled = false
    getMealsForDate(dateStr, boot.day === dateStr ? boot.take('meals', mealsKey) : undefined)
      .then(m => { if (!cancelled) setFetchedMeals({ key: mealsKey, meals: m }) })
      .catch(err => { if (!cancelled) console.error(err) })
    return () => { cancelled = true }
  }, [dateStr, mealsKey, boot])

  // Load recent activities. The Strava pull itself runs in App's syncAll
  // (and the webhook usually delivered first); when it stores something it
  // bumps activityTick, which re-runs this. Syncing = this tick's load hasn't
  // finished yet.
  const [workoutsLoadedTick, setWorkoutsLoadedTick] = useState<number | null>(null)
  const workoutSyncing = workoutsLoadedTick !== activityTick
  useEffect(() => {
    if (!boot) return
    let cancelled = false
    getRecentStravaActivities(boot.take('recent_activities', String(activityTick)))
      .then(fresh => { if (!cancelled) setWorkouts(fresh) })
      .catch(() => {})
      .finally(() => { if (!cancelled) setWorkoutsLoadedTick(activityTick) })
    return () => { cancelled = true }
  }, [activityTick, boot])

  // Last night from Eight Sleep, for the Recovery section. Re-read on
  // sleepTick, which App bumps when the app-open sync brings in last night
  // or a revised copy of it. The last stored copy for the same night shows at
  // once; the previous result stays up while a re-fetch for the same night
  // runs. The cache slot is versioned with RecoveryNight's shape, so a copy
  // stored by an older build is never rendered.
  const homeToday = getHomeDateStr()
  const recoveryDay = isToday && recoveryWindow ? homeToday : null
  const cachedRecovery = useMemo(
    () => recoveryDay ? readLast<RecoveryNight | null>(RECOVERY_SLOT, recoveryDay) : undefined,
    [recoveryDay],
  )
  const [fetchedRecovery, setFetchedRecovery] = useState<{ day: string; night: RecoveryNight | null } | null>(null)
  // A failed read ends the loading state; the next sync's bootstrap retries.
  const [recoveryFailedDay, setRecoveryFailedDay] = useState<string | null>(null)
  useEffect(() => {
    if (!recoveryDay || !boot) return
    let cancelled = false
    getRecoveryNight(recoveryDay, boot.day === recoveryDay ? boot.take('night', `${recoveryDay}|${sleepTick}`) : undefined)
      .then(night => {
        writeLast(RECOVERY_SLOT, recoveryDay, night)
        if (!cancelled) setFetchedRecovery({ day: recoveryDay, night })
      })
      .catch(err => {
        if (cancelled) return
        console.error('recovery load failed:', err)
        setRecoveryFailedDay(recoveryDay)
      })
    return () => { cancelled = true }
  }, [recoveryDay, sleepTick, boot])
  const recovery = !recoveryDay || previewRecoveryLoading ? null
    : fetchedRecovery?.day === recoveryDay ? fetchedRecovery.night
    : cachedRecovery ?? null
  // Last night hasn't been read on this device yet: hold its place, so the
  // card doesn't look missing while the read is out.
  const recoveryLoading = previewRecoveryLoading || (recoveryDay != null && cachedRecovery === undefined
    && fetchedRecovery?.day !== recoveryDay && recoveryFailedDay !== recoveryDay)

  // The Recovery card opens each morning and on every app launch. Folded, it
  // stays folded for the rest of the day, trips to past days included (the
  // card unmounts there, so the state lives here, reset on the day).
  const [recoveryOpen, setRecoveryOpen] = useState(true)
  const [recoveryOpenDay, setRecoveryOpenDay] = useState(homeToday)
  if (recoveryOpenDay !== homeToday) {
    setRecoveryOpenDay(homeToday)
    setRecoveryOpen(true)
  }

  // Calculate macro totals (memoized — recomputes only when meals change)
  const totals = useMemo(() => ({
    calories: meals.reduce((s, m) => s + (m.calories ?? 0), 0),
    protein_g: meals.reduce((s, m) => s + (m.protein_g ?? 0), 0),
    carbs_g: meals.reduce((s, m) => s + (m.carbs_g ?? 0), 0),
    fat_g: meals.reduce((s, m) => s + (m.fat_g ?? 0), 0),
    fiber_g: meals.reduce((s, m) => s + (m.fiber_g ?? 0), 0),
  }), [meals])

  // Journal status for the week — stable identity unless `current` or
  // journalTick changes, so WeeklyPulse (memoized) can skip re-rendering on
  // unrelated updates. journalTick gates recomputation on journal-save
  // events; the body doesn't reference it, which is intentional.
  const journalDays = useMemo(() => {
    const days = ['M', 'T', 'W', 'T', 'F', 'S', 'S']
    const statuses = []
    const weekStart = new Date(current)
    const dow = weekStart.getDay() // 0=Sun, 1=Mon...
    weekStart.setDate(weekStart.getDate() - (dow === 0 ? 6 : dow - 1)) // Monday

    for (let i = 0; i < 7; i++) {
      const d = new Date(weekStart)
      d.setDate(d.getDate() + i)
      const done = journalStore.hasEntry(toDateStr(d))
      statuses.push({ day: days[i], done })
    }
    return statuses
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, journalTick])

  // Fitness plan progress — computed live from real data. planTick is bumped
  // by every sync, navigation, and error-reset path that can change
  // plan.selections/targets/weekNumber, so keying on it plus weekStart/weekEnd
  // (for week rollover) is sufficient; plan fields themselves are not stable
  // dependencies. activityTick and sleepTick bring in new strength days, zone
  // minutes and sleep scores. Progress shows from the week's cached data at
  // once, then from the fetch once the fetch for this same key lands.
  const planKey = `${plan?.weekStart}|${plan?.weekEnd}|${planTick}|${activityTick}|${sleepTick}`
  const [planSyncError, setPlanSyncError] = useState<string | null>(null)
  const [fetchedProgress, setFetchedProgress] = useState<{ key: string; pct: number } | null>(null)
  const cachedProgress = useMemo(() => {
    const dates = plan && fitnessPlanStore.getQueryDates()
    if (!plan || !dates) return null
    const cached = loadWeekDataCache(dates.weekStart, dates.weekEnd)
    return cached ? planProgress(plan, cached, dates.weekStart, dates.weekEnd) : null
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey])
  const planPercentage = !plan ? 0
    : fetchedProgress?.key === planKey ? fetchedProgress.pct
    : cachedProgress ?? fetchedProgress?.pct ?? 0
  useEffect(() => {
    const dates = plan && fitnessPlanStore.getQueryDates()
    if (!plan || !dates || !boot) return
    const { weekStart: qs, weekEnd: qe } = dates
    let cancelled = false
    const preread = boot.weekKey === `${qs}_${qe}`
      ? boot.take('week', planKey)?.then(w => (w ? weekDataFromRows(w) : undefined))
      : undefined
    fetchWeekData(qs, qe, preread).then(({ data, errors }) => {
      if (cancelled) return
      setFetchedProgress({ key: planKey, pct: planProgress(plan, data, qs, qe) })
      if (errors.length) {
        setPlanSyncError(errors.length === 1
          ? `${errors[0]} sync failed`
          : `Sync failed: ${errors.join(', ')}`)
      }
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey, boot])


  // The two resets below adjust state during render when their input changes
  // (React's pattern for resetting state on a prop/state change), so the
  // first paint after the change is already correct — no effect, no second
  // render pass.

  // Nutrition folds down to its header. It opens on every app launch and
  // otherwise stays as the user left it.
  const [nutritionOpen, setNutritionOpen] = useState(true)

  // Close the meal drawer when switching views.
  const [mealsOpen, setMealsOpen] = useState(false)
  const [mealsDrawerView, setMealsDrawerView] = useState(view)
  if (mealsDrawerView !== view) {
    setMealsDrawerView(view)
    setMealsOpen(false)
  }

  // Back to today when App signals a "go home" action (bottom nav). Only
  // bumps count; the value at mount is the baseline.
  const [seenHomeTick, setSeenHomeTick] = useState(homeTick)
  if (seenHomeTick !== homeTick) {
    setSeenHomeTick(homeTick)
    setView("today")
    setSelectedPastDay(0)
  }

  // Nutrition card data (inlined in JSX below to preserve React identity for animations)
  const nutritionMacros = useMemo(() => [
    { name: "Protein", current: Math.round(totals.protein_g), target: targets.protein_g ?? 150, color: BLUE },
    { name: "Carbs", current: Math.round(totals.carbs_g), target: targets.carbs_g ?? 300, color: GREEN },
    { name: "Fat", current: Math.round(totals.fat_g), target: targets.fat_g ?? 80, color: AMBER },
    { name: "Fiber", current: Math.round(totals.fiber_g), target: targets.fiber_g ?? 30, color: GREEN },
  ], [totals, targets])

  // Stable callback for OnDeckBedtime so the memoized child doesn't re-render
  // on every parent update.
  const onBedtimeToggle = useCallback(
    (item: string) => setBedtimeChecked(bedtimeStore.toggleChecked(item)),
    [],
  )

  // ── Preview modes ────────────────────────────────────────────────────────
  // Read the `?preview=…` flag once and look up its mock workout shape +
  // matched StravaActivityDetail. See lib/previewMocks.ts for the full list
  // of supported modes (run/cycling/swimming/yoga/cardio/sport/strength,
  // each with optional -matched variant). Mocks are stable across renders.
  const previewMode = useMemo(() => {
    if (typeof window === 'undefined') return null
    return asPreviewMode(new URLSearchParams(window.location.search).get('preview'))
  }, [])
  const previewShape = useMemo(() => getPreviewWorkoutShape(previewMode), [previewMode])
  const previewMatchedDetail = useMemo(() => getPreviewMatchedDetail(previewMode), [previewMode])

  // Today's activity for the on-deck workout, shown on the card for review
  // before Mark Complete. Ingest links an activity to a planned workout only
  // if one already exists; when the activity arrives first (the usual case
  // for a ride or run, which has no sets to log beforehand) it gets its own
  // `imported` workout, and without this lookup the card kept offering
  // "Mark as Done" with no sign of it. Looked up by day + type, the same key
  // the server links on; Mark Complete then adopts that imported workout
  // (workoutStore.ensureTodayWorkout). activityTick bumps when a sync stores
  // a new activity. The last stored copy for this day + type shows at once,
  // and the last result stays up while a re-fetch for the same day + type
  // runs, so the card doesn't flicker back to "Mark as Done".
  const matchKey = !previewShape && isToday && workout.status === 'ready'
    ? `${dateStr}|${workout.type}` : null
  const cachedMatch = useMemo(
    () => matchKey ? readLast<StravaActivityDetail | null>('ondeck_activity', matchKey) : undefined,
    [matchKey],
  )
  const [fetchedMatch, setFetchedMatch] = useState<{ key: string; detail: StravaActivityDetail | null } | null>(null)
  useEffect(() => {
    if (!matchKey) return
    let cancelled = false
    getActivityDetailForDay(dateStr, activityTypeToTypeId(workout.type))
      .then(detail => {
        // Streams are only a fallback for HR zones and can run to hundreds
        // of KB; the stored copy goes without them until the fetch lands.
        writeLast('ondeck_activity', matchKey, detail && { ...detail, streams: null })
        if (!cancelled) setFetchedMatch({ key: matchKey, detail })
      })
      .catch(err => { if (!cancelled) console.error('on-deck activity lookup failed:', err) })
    return () => { cancelled = true }
    // matchKey encodes dateStr + workout.type.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchKey, activityTick])
  const matchedActivity = !matchKey ? null
    : fetchedMatch?.key === matchKey ? fetchedMatch.detail
    : cachedMatch ?? null

  // Preview-only overrides for the workout (so the row renders as a synthetic
  // type regardless of today's actual plan) and for the action buttons (so
  // demo clicks don't mutate real workout_logs). Built inline because they
  // wrap the live `workout` object.
  const previewAlert = (label: string) => () => window.alert(
    `Preview: ${label} — no real changes were made. Remove ?preview=… from the URL to exit.`
  )

  const cardWorkout = previewShape
    ? {
        ...workout,
        type: previewShape.type,
        isStrength: previewShape.isStrength,
        status: 'ready' as const,
        exercises: previewShape.exercises ?? [],
        logs: {},
        lastSession: previewShape.lastSession ?? null,
        markDone: previewAlert('Mark complete pressed'),
        skip: previewAlert('Skip pressed'),
        // Gym mode's preview has its own in-memory workout (GymModeRoute);
        // these stubs keep the card from touching the real one.
        startedAt: null,
        start: () => {},
        editSet: () => {},
        addSet: previewAlert('Add set'),
        removeSet: previewAlert('Remove set'),
        addExercise: () => {},
        removeExercise: () => false,
        extraLift: previewShape.isStrength ? null : previewExtraLift(),
      }
    : workout
  const cardMatchedActivity = previewShape ? previewMatchedDetail : matchedActivity
  const cardMatchedDetail = previewShape ? previewMatchedDetail : matchedActivity

  return (
    <div style={rootStyle}>
      {deployAlert && (
        <div style={{
          margin: '8px 16px 0', padding: '10px 14px',
          background: 'rgba(226,75,74,0.08)', border: '1px solid rgba(226,75,74,0.3)',
          borderRadius: 10, fontSize: 12, color: RED,
        }}>
          {deployAlert}
        </div>
      )}
      {backupAlert && (
        <div style={{
          margin: '8px 16px 0', padding: '10px 14px',
          background: 'rgba(226,75,74,0.08)', border: '1px solid rgba(226,75,74,0.3)',
          borderRadius: 10, fontSize: 12, color: RED,
        }}>
          {backupAlert}
        </div>
      )}
      {stravaAlert && (
        <div
          onClick={props.onSettingsOpen}
          style={{
            margin: '8px 16px 0', padding: '10px 14px',
            background: 'rgba(226,75,74,0.08)', border: '1px solid rgba(226,75,74,0.3)',
            borderRadius: 10, fontSize: 12, color: RED, cursor: 'pointer',
          }}
        >
          {stravaAlert}
        </div>
      )}
      {props.eightSleepConnected && eightSleepAlert && (
        <div
          onClick={props.onSettingsOpen}
          style={{
            margin: '8px 16px 0', padding: '10px 14px',
            background: 'rgba(226,75,74,0.08)', border: '1px solid rgba(226,75,74,0.3)',
            borderRadius: 10, fontSize: 12, color: RED, cursor: 'pointer',
          }}
        >
          {eightSleepAlert}
        </div>
      )}
      {/* Header with hamburger, date navigation, and connection status */}
      <div style={headerStyle}>
        <HamburgerIcon onClick={props.onSettingsOpen} />

        <div style={headerCenterStyle}>
          {view === "past" && (
            <div
              onClick={() => {
                const next = selectedPastDay + 1
                const nd = new Date(today)
                nd.setDate(nd.getDate() - next)
                setSelectedPastDay(next)
                props.onDateChange(nd)
              }}
              style={arrowBtnBase}
            >
              <span style={arrowGlyphStyle}>‹</span>
            </div>
          )}
          <div
            onClick={() => {
              if (view === "past") {
                setView("today")
                setSelectedPastDay(0)
                props.onDateChange(new Date(today))
              } else {
                setView("past")
              }
            }}
            style={dateLabelStyle}
          >
            {view === "today" ? (isToday ? "Today" : current.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })) : "Home"}
          </div>
          {view === "past" && (
            <div
              onClick={() => {
                const next = Math.max(0, selectedPastDay - 1)
                const nd = new Date(today)
                nd.setDate(nd.getDate() - next)
                setSelectedPastDay(next)
                props.onDateChange(nd)
              }}
              style={{
                ...arrowBtnBase,
                opacity: selectedPastDay > 0 ? 1 : 0.3,
                pointerEvents: selectedPastDay > 0 ? "auto" : "none",
              }}
            >
              <span style={arrowGlyphStyle}>›</span>
            </div>
          )}
        </div>

        {/* Connected sources only; nothing for one that isn't connected. */}
        <div style={iconRowStyle}>
          {props.eightSleepConnected && <EightSleepIcon />}
          {props.stravaConnected && <StravaIcon />}
          {props.hevyConnected && <HevyIcon />}
          {props.whoopConnected && <WhoopIcon />}
        </div>
      </div>

      {view === "today" && (
        <>
          {isToday && morningJournal && (
            <MorningJournalCard today={dateStr} />
          )}
          <OnDeckCard
            workout={cardWorkout}
            matchedStravaActivity={cardMatchedActivity}
            matchedStravaActivityDetail={cardMatchedDetail}
            today={today}
            isToday={isToday}
            journalTick={journalTick}
            onJournalSaved={props.onJournalSaved}
            onViewJournalHistory={props.onViewJournalHistory}
            bedtimeItems={bedtimeItems}
            bedtimeChecked={bedtimeChecked}
            onBedtimeToggle={onBedtimeToggle}
            isPreview={previewMode != null}
            onOpenGym={props.onOpenGym}
          />
          {recovery ? (
            <RecoveryCard
              night={recovery}
              open={recoveryOpen}
              onToggle={() => setRecoveryOpen(o => !o)}
              onOpenScore={props.onSleepScoreClick}
              onOpenSleep={props.onSleepClick}
            />
          ) : recoveryLoading && (
            <LoadingCard label="Recovery" text="Loading last night…" />
          )}
          {/* Nutrition card — inlined to preserve DOM identity for the meals
              drawer's slide animation */}
          <CollapsibleCard
            label="Nutrition"
            summary={`${Math.round(totals.calories).toLocaleString()} / ${(targets.calories ?? 2000).toLocaleString()} kcal`}
            open={nutritionOpen}
            onToggle={() => setNutritionOpen(o => !o)}
          >
            <div style={meals.length > 0 ? nutritionBodyStyle : nutritionBodyLastStyle}>
              <div style={calsRowStyle}>
                <span style={calsNumStyle}>{Math.round(totals.calories).toLocaleString()}</span>
                <span style={calsTargetStyle}>/ {(targets.calories ?? 2000).toLocaleString()} kcal</span>
              </div>
              {targets.calories == null && (
                <button type="button" onClick={props.onSetTargets} style={sampleTargetsStyle}>
                  These are sample targets. Add your details to get your own ›
                </button>
              )}
              <div style={macroColStyle}>
                {nutritionMacros.map((m, i) => (
                  <div key={i}>
                    <div style={macroRowStyle}>
                      <span style={macroNameStyle}>{m.name}</span>
                      <span style={macroValueStyle}>{m.current} <span style={macroTargetSubStyle}>/ {m.target}g</span></span>
                    </div>
                    <div style={macroBarBgStyle}>
                      <div style={{ width: `${Math.min((m.current / m.target) * 100, 100)}%`, height: "100%", background: m.color, borderRadius: 3, transition: "width 0.4s ease" }} />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {meals.length > 0 && (
              <SectionRow
                title="Meals"
                right={<span style={mealsCountStyle}>{meals.length}</span>}
                open={mealsOpen}
                onClick={() => setMealsOpen(o => !o)}
              />
            )}

            {/* Meals drawer — chronological by created_at */}
            <div style={{
              maxHeight: mealsOpen ? 600 : 0,
              overflow: "hidden",
              transition: "max-height 0.3s ease",
            }}>
              <div style={mealsDrawerInnerStyle}>
                {meals.map(meal => (
                  <MealRow key={meal.id} meal={meal} onClick={onMealClick} />
                ))}
              </div>
            </div>

            <div onClick={onAddMeal} style={addMealBtnStyle}>+ Add meal</div>
          </CollapsibleCard>
          <WeeklyPulse
            workouts={workouts}
            workoutSyncing={workoutSyncing}
            planPercentage={planPercentage}
            planSyncError={planSyncError}
            journalDays={journalDays}
            onViewPlan={onViewPlan}
            onJournalClick={onJournalClick}
            onRecentWorkoutsClick={props.onRecentWorkoutsClick}
          />
        </>
      )}

      {view === "past" && (
        <PastDayView
          today={today}
          selectedPastDay={selectedPastDay}
          mealTick={mealTick}
          targets={targets}
          onSelectPastDay={setSelectedPastDay}
          onDateChange={props.onDateChange}
          onMealClick={onMealClick}
          onAddMeal={onAddMeal}
          onJournalDayClick={onJournalDayClick}
          onActivityClick={onActivityClick}
        />
      )}
    </div>
  )
}
