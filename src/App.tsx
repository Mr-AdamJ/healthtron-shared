import { useState, useEffect, useCallback, useRef, useSyncExternalStore, memo, lazy, Suspense, type ComponentType } from 'react'
import { supabase, getUserId } from './lib/supabase'
import { checkAccount } from './lib/accountData'
import { AuthScreen } from './screens/AuthScreen'
import { ErrorBoundary } from './components/ErrorBoundary'
import { SettingsGate } from './components/SettingsGate'
import { DashboardScreen } from './screens/DashboardScreen'
// JournalScreen is also imported by OnDeckCard (embedded journal-on-deck).
// Keeping it eager means a single shared chunk; lazy here would just bloat
// the OnDeckCard chunk instead.
import { JournalScreen } from './screens/JournalScreen'
import { journalSettingsLoaded, loadJournalSettings, settingsStore } from './store/settingsStore'
import { fetchUserSettingsRow, syncUserSettings, userSettingsLoaded } from './store/macroStore'
import { isNewPerson } from './store/personalInfo'
import { normalizePlanIds } from './lib/normalizePlan'
import { bedtimeLoaded, bedtimeStore, loadBedtime } from './store/bedtimeStore'
import { workoutStore } from './store/workoutStore'
import { syncEightSleepRecent } from './lib/eightSleep'
import { EIGHT_SLEEP_EVENT_KINDS } from './lib/eightSleepStatus'
import type { RecoveryNight } from './lib/recovery'
import { completeStravaAuthorization, getStravaConnection, syncStravaActivities, syncChangedData, STRAVA_ALERT_EVENT_KINDS } from './lib/strava'
import { syncHevy, hevyChangedData } from './lib/hevy'
import { completeWhoopAuthorization, syncWhoop, whoopChangedData } from './lib/whoop'
import { startBootstrap, type Bootstrap } from './lib/bootstrap'
import { storeRecentDays } from './lib/recentDays'
import { readLast, writeLast } from './lib/lastValue'
import { perfTrack } from './lib/perf'
import { fitnessPlanStore } from './store/fitnessPlanStore'
import { journalStore } from './store/journalStore'
import { getFavoriteMeals, getCachedFavorites, type FavoriteMeal } from './lib/favoriteMeals'
import type { MealAnalysis, Meal, MealType } from './lib/meals'
import { toDateStr, homeToday, getHomeDateStr } from './lib/dates'
import { normalizeBarcode } from '../supabase/functions/_shared/food.ts'

import { TEAL, BG, LABEL, MUTED } from './theme'

// Lazy-loaded screens — each becomes its own chunk. Vite/Rollup needs a
// literal import path to statically analyze, hence one arrow per screen.
// Screens are named exports, so lazyScreen adapts them to lazy()'s expected
// default shape, and records each loader so App can fetch every chunk in the
// background after launch (prefetchScreens) — the first visit to a screen
// then doesn't wait on a download.
const screenLoaders: Array<() => Promise<unknown>> = []
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function lazyScreen<K extends string, M extends { [P in K]: ComponentType<any> }>(load: () => Promise<M>, name: K) {
  screenLoaders.push(load)
  return lazy(() => load().then(m => ({ default: m[name] })))
}
function prefetchScreens() {
  for (const load of screenLoaders) load().catch(() => { /* retried on visit */ })
}
const HistoryScreen = lazyScreen(() => import('./screens/HistoryScreen'), 'HistoryScreen')
const InsightsScreen = lazyScreen(() => import('./screens/InsightsScreen'), 'InsightsScreen')
const JournalSettingsScreen = lazyScreen(() => import('./screens/JournalSettingsScreen'), 'JournalSettingsScreen')
const MorningJournalSetupScreen = lazyScreen(() => import('./screens/MorningJournalSetupScreen'), 'MorningJournalSetupScreen')
const WelcomeScreen = lazyScreen(() => import('./screens/WelcomeScreen'), 'WelcomeScreen')
const PersonalInfoScreen = lazyScreen(() => import('./screens/PersonalInfoScreen'), 'PersonalInfoScreen')
const MacroTargetsScreen = lazyScreen(() => import('./screens/MacroTargetsScreen'), 'MacroTargetsScreen')
const LogMealScreen = lazyScreen(() => import('./screens/LogMealScreen'), 'LogMealScreen')
const FoodScanScreen = lazyScreen(() => import('./screens/FoodScanScreen'), 'FoodScanScreen')
const GymModeRoute = lazyScreen(() => import('./screens/GymModeScreen'), 'GymModeRoute')
const MealResultScreen = lazyScreen(() => import('./screens/MealResultScreen'), 'MealResultScreen')
const BuildFavoriteMealScreen = lazyScreen(() => import('./screens/BuildFavoriteMealScreen'), 'BuildFavoriteMealScreen')
const OuraConnectScreen = lazyScreen(() => import('./screens/OuraConnectScreen'), 'OuraConnectScreen')
const EightSleepConnectScreen = lazyScreen(() => import('./screens/EightSleepConnectScreen'), 'EightSleepConnectScreen')
const StravaConnectScreen = lazyScreen(() => import('./screens/StravaConnectScreen'), 'StravaConnectScreen')
const HevyConnectScreen = lazyScreen(() => import('./screens/HevyConnectScreen'), 'HevyConnectScreen')
const WhoopConnectScreen = lazyScreen(() => import('./screens/WhoopConnectScreen'), 'WhoopConnectScreen')
const FitnessPlanScreen = lazyScreen(() => import('./screens/FitnessPlanScreen'), 'FitnessPlanScreen')
const ActivityDetailScreen = lazyScreen(() => import('./screens/ActivityDetailScreen'), 'ActivityDetailScreen')
const BedtimeRoutineScreen = lazyScreen(() => import('./screens/BedtimeRoutineScreen'), 'BedtimeRoutineScreen')
const WorkoutPlannerScreen = lazyScreen(() => import('./screens/WorkoutPlannerScreen'), 'WorkoutPlannerScreen')
const RecentWorkoutsScreen = lazyScreen(() => import('./screens/RecentWorkoutsScreen'), 'RecentWorkoutsScreen')
const SleepScoreScreen = lazyScreen(() => import('./screens/SleepScoreScreen'), 'SleepScoreScreen')
const SleepScreen = lazyScreen(() => import('./screens/SleepScreen'), 'SleepScreen')

// Unobtrusive fallback shown while a lazy chunk loads (typically <200ms).
const ScreenFallback = () => (
  <div style={{ padding: 24, color: MUTED, fontSize: 13, textAlign: 'center' }}>Loading…</div>
)

type Screen = 'dash' | 'journal' | 'history' | 'insights' | 'log-meal' | 'food-scan' | 'meal-result' | 'build-favorite' | 'fitness-plan' | 'activity-detail' | 'recent-workouts' | 'sleep-score' | 'sleep' | 'gym'

const SectionLabel = ({ children }: { children: React.ReactNode }) => (
  <div style={{ fontSize: 11, letterSpacing: 0.5, color: LABEL, textTransform: "uppercase", marginBottom: 8, marginTop: 16, padding: "0 4px" }}>{children}</div>
)

const SettingsRow = ({ label, onClick, last }: { label: string; onClick?: () => void; last?: boolean }) => (
  <div
    onClick={onClick}
    style={{
      display: "flex", justifyContent: "space-between", alignItems: "center",
      padding: "13px 14px", background: "rgba(255,255,255,0.03)",
      borderBottom: last ? "none" : "0.5px solid rgba(255,255,255,0.06)",
      cursor: onClick ? "pointer" : "default",
    }}
  >
    <span style={{ fontSize: 14, color: "rgba(255,255,255,0.7)" }}>{label}</span>
    {onClick && <span style={{ fontSize: 13, color: "rgba(255,255,255,0.2)" }}>›</span>}
  </div>
)

function getToday(): Date {
  // The calendar day in the person's home time zone (lib/dates), so meals,
  // journal and plan land on the same day as the workouts do. Everything
  // downstream derives "today" from this.
  return homeToday()
}

// Last known data-source connections (lib/lastValue), for the header badges.
const CONNECTIONS_SLOT = 'connections'
interface Connections { strava: boolean; eight_sleep: boolean; hevy: boolean; whoop?: boolean }

type SettingsView = 'main' | 'personal-info' | 'macro-targets' | 'journal-settings' | 'morning-journal' | 'bedtime-routine' | 'fitness-profile' | 'oura-connect' | 'strava-connect' | 'eight-sleep-connect' | 'hevy-connect' | 'whoop-connect'

const SETTINGS_ROWS = [
  {
    section: "PROFILE",
    items: [
      { label: "Personal Information", view: 'personal-info' as const },
      { label: "Macro & Calorie Targets", view: 'macro-targets' as const }
    ]
  },
  {
    section: "ON DECK",
    items: [
      { label: "Journal Setup", view: 'journal-settings' as const },
      { label: "Workout Planner", view: 'fitness-profile' as const },
      { label: "Bedtime Routine", view: 'bedtime-routine' as const }
    ]
  },
  {
    // Apple Journal, opened from the Today card; nothing of it is stored here.
    section: "MORNING JOURNAL",
    items: [
      { label: "Setup checklist", view: 'morning-journal' as const }
    ]
  },
  {
    section: "DATA SOURCES",
    items: [
      { label: "Oura", view: 'oura-connect' as const },
      { label: "Strava", view: 'strava-connect' as const },
      { label: "Eight Sleep", view: 'eight-sleep-connect' as const },
      { label: "Hevy", view: 'hevy-connect' as const },
      { label: "Whoop", view: 'whoop-connect' as const }
    ]
  },
]

interface SettingsDrawerProps {
  settingsView: SettingsView
  setSettingsView: (v: SettingsView) => void
  /** Result of a Strava OAuth return handled by App on mount, if any. */
  stravaReturn: { ok: boolean; error?: string } | null
  /** Same for Whoop. */
  whoopReturn: { ok: boolean; error?: string } | null
  onClose: () => void
  onSignOut: () => void
  onBack: (view: string) => void
  /** Eight Sleep nights were stored (the catch-up after a reconnect). */
  onSleepChanged: () => void
}

const SettingsDrawer = memo(function SettingsDrawer({ settingsView, setSettingsView, stravaReturn, whoopReturn, onClose, onSignOut, onBack, onSleepChanged }: SettingsDrawerProps) {
  const renderContent = () => {
    switch (settingsView) {
      case 'personal-info':
        return (
          <div className="settings-drawer-content" style={{ padding: "0 12px" }}>
            <SettingsGate title="Personal Information" onBack={() => onBack('personal-info')} loaded={userSettingsLoaded} load={syncUserSettings}>
              <PersonalInfoScreen onBack={() => onBack('personal-info')} />
            </SettingsGate>
          </div>
        )
      case 'macro-targets':
        return (
          <div className="settings-drawer-content" style={{ padding: "0 12px" }}>
            <SettingsGate title="Macro &amp; Calorie Targets" onBack={() => onBack('macro-targets')} loaded={userSettingsLoaded} load={syncUserSettings}>
              <MacroTargetsScreen onBack={() => onBack('macro-targets')} />
            </SettingsGate>
          </div>
        )
      case 'journal-settings':
        return (
          <div className="settings-drawer-content" style={{ padding: "0 12px" }}>
            <SettingsGate title="Journal Setup" onBack={() => onBack('journal-settings')} loaded={journalSettingsLoaded} load={loadJournalSettings}>
              <JournalSettingsScreen onBack={() => onBack('journal-settings')} />
            </SettingsGate>
          </div>
        )
      case 'morning-journal':
        return (
          <div className="settings-drawer-content" style={{ padding: "0 12px" }}>
            <MorningJournalSetupScreen onBack={() => onBack('morning-journal')} />
          </div>
        )
      case 'bedtime-routine':
        return (
          <div className="settings-drawer-content" style={{ padding: "0 12px" }}>
            <SettingsGate title="Bedtime Routine" onBack={() => onBack('bedtime-routine')} loaded={bedtimeLoaded} load={loadBedtime}>
              <BedtimeRoutineScreen onBack={() => onBack('bedtime-routine')} />
            </SettingsGate>
          </div>
        )
      case 'fitness-profile':
        return (
          <div className="settings-drawer-content" style={{ padding: "0 12px" }}>
            <SettingsGate title="Workout Planner" onBack={() => onBack('fitness-profile')} loaded={userSettingsLoaded} load={syncUserSettings}>
              <WorkoutPlannerScreen onBack={() => onBack('fitness-profile')} />
            </SettingsGate>
          </div>
        )
      case 'oura-connect':
        return (
          <div className="settings-drawer-content" style={{ padding: "0 12px" }}>
            <OuraConnectScreen onBack={() => onBack('oura-connect')} />
          </div>
        )
      case 'eight-sleep-connect':
        return (
          <div className="settings-drawer-content" style={{ padding: "0 12px" }}>
            <EightSleepConnectScreen onBack={() => onBack('eight-sleep-connect')} onNightsStored={onSleepChanged} />
          </div>
        )
      case 'hevy-connect':
        return (
          <div className="settings-drawer-content" style={{ padding: "0 12px" }}>
            <HevyConnectScreen onBack={() => onBack('hevy-connect')} />
          </div>
        )
      case 'whoop-connect':
        return (
          <div className="settings-drawer-content" style={{ padding: "0 12px" }}>
            <WhoopConnectScreen
              justConnected={whoopReturn?.ok ?? false}
              connectError={whoopReturn && !whoopReturn.ok ? (whoopReturn.error ?? 'unknown error') : null}
              onBack={() => onBack('whoop-connect')}
            />
          </div>
        )
      case 'strava-connect':
        return (
          <div className="settings-drawer-content" style={{ padding: "0 12px" }}>
            <StravaConnectScreen
              justConnected={stravaReturn?.ok ?? false}
              connectError={stravaReturn && !stravaReturn.ok ? (stravaReturn.error ?? 'unknown error') : null}
              onBack={() => onBack('strava-connect')}
            />
          </div>
        )
      default:
        return (
          <div style={{ padding: "0 12px" }}>
            {SETTINGS_ROWS.map((section, si) => (
              <div key={si}>
                <SectionLabel>{section.section}</SectionLabel>
                <div style={{ background: "rgba(255,255,255,0.04)", borderRadius: 12, overflow: "hidden", border: "0.5px solid rgba(255,255,255,0.06)" }}>
                  {section.items.map((item, i) => (
                    <SettingsRow
                      key={i}
                      label={item.label}
                      onClick={() => setSettingsView(item.view)}
                      last={i === section.items.length - 1}
                    />
                  ))}
                </div>
              </div>
            ))}
            <SectionLabel>ACCOUNT</SectionLabel>
            <div style={{ background: "rgba(255,255,255,0.04)", borderRadius: 12, overflow: "hidden", border: "0.5px solid rgba(255,255,255,0.06)" }}>
              <SettingsRow label="Sign Out" onClick={onSignOut} last />
            </div>
          </div>
        )
    }
  }

  return (
    <>
      <div onClick={onClose}
           style={{ position: "fixed", top: 0, left: 0, right: 0, bottom: 0, background: "rgba(0,0,0,0.8)", zIndex: 1000 }} />
      <div style={{
        position: "fixed",
        top: 0,
        left: 0,
        bottom: 0,
        paddingTop: "var(--safe-top)", // iOS status-bar blur, see index.css
        width: "90%",
        maxWidth: "none",
        background: "#1a1a1a",
        zIndex: 1001,
        display: "flex",
        flexDirection: "column",
        animation: "slideIn 0.25s ease-out",
      }}>
        {settingsView === 'main' && (
          <div style={{
            padding: "20px 24px 16px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            borderBottom: "0.5px solid rgba(255,255,255,0.06)"
          }}>
            <span style={{ fontSize: 18, fontWeight: 500, color: "#fff" }}>Settings</span>
            <span onClick={onClose}
                  style={{ fontSize: 20, color: MUTED, cursor: "pointer", padding: "0 4px" }}>×</span>
          </div>
        )}
        <div style={{ flex: 1, overflowY: "auto", paddingTop: settingsView === 'main' ? 20 : 0 }}>
          <ErrorBoundary screenName={`Settings (${settingsView})`} onReset={() => setSettingsView('main')}>
            <Suspense fallback={<ScreenFallback />}>
              {renderContent()}
            </Suspense>
          </ErrorBoundary>
        </div>
        {settingsView === 'main' && (
          <div style={{
            padding: "12px 24px",
            textAlign: "center",
            fontSize: 10,
            color: "rgba(255,255,255,0.25)",
            borderTop: "0.5px solid rgba(255,255,255,0.06)"
          }}>
            v{__BUILD_TIME__ ? (() => { const d = new Date(__BUILD_TIME__); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getFullYear()}.${p(d.getMonth()+1)}.${p(d.getDate())}.${p(d.getHours())}${p(d.getMinutes())}` })() : ''}
          </div>
        )}
      </div>
    </>
  )
})


interface PendingMeal {
  analysis: MealAnalysis
  mealType: MealType
  date: string
}

// Bottom navigation. Declared at module scope so React keeps the same
// component identity across App re-renders (inline declaration would remount
// the whole subtree — SVGs and all — on every unrelated state change).
const NavBar = memo(function NavBar({ screen, onHome, onLogMeal, onInsights }: {
  screen: Screen
  onHome: () => void
  onLogMeal: () => void
  onInsights: () => void
}) {
  return (
    <div style={{
      position: "fixed",
      bottom: 0,
      left: 0,
      right: 0,
      background: BG,
      display: "flex",
      justifyContent: "space-around",
      alignItems: "center",
      padding: "14px 0 24px",
      borderTop: "0.5px solid rgba(255,255,255,0.06)",
      zIndex: 1000
    }}>
      <div style={{ textAlign: "center", flex: 1, cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center" }}
           onClick={onHome}>
        {screen === 'dash' ? (
          <svg width="24" height="24" viewBox="0 0 24 24">
            <path d="M3 10.5L12 3L21 10.5V20C21 20.55 20.55 21 20 21H15V14H9V21H4C3.45 21 3 20.55 3 20V10.5Z" fill="#5DCAA5" stroke="none"/>
          </svg>
        ) : (
          <svg width="24" height="24" viewBox="0 0 24 24">
            <path d="M3 10.5L12 3L21 10.5V20C21 20.55 20.55 21 20 21H15V14H9V21H4C3.45 21 3 20.55 3 20V10.5Z" fill="none" stroke="rgba(255,255,255,0.3)" strokeWidth="1.5"/>
          </svg>
        )}
        <div style={{ fontSize: 10, color: screen === 'dash' ? TEAL : "rgba(255,255,255,0.3)", marginTop: 4 }}>Home</div>
      </div>
      <div style={{ textAlign: "center", flex: 1, cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center" }}
           onClick={onLogMeal}>
        <div style={{
          width: 42,
          height: 42,
          borderRadius: "50%",
          background: `linear-gradient(135deg, #378ADD, ${TEAL})`,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          marginTop: -10
        }}>
          <svg width="22" height="22" viewBox="0 0 24 24">
            <rect x="4" y="2" width="16" height="10" rx="2" fill="none" stroke="#fff" strokeWidth="1.2"/>
            <path d="M9 2L10.2 0.5H13.8L15 2" fill="none" stroke="#fff" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round"/>
            <circle cx="12" cy="7" r="2.8" fill="none" stroke="#fff" strokeWidth="1.1"/>
            <circle cx="12" cy="7" r="1" fill="#fff" opacity="0.5"/>
            <ellipse cx="12" cy="18.5" rx="7" ry="3.5" fill="none" stroke="#fff" strokeWidth="1.1"/>
            <ellipse cx="12" cy="18.5" rx="4.5" ry="2.2" fill="none" stroke="#fff" strokeWidth="0.6" opacity="0.4"/>
            <ellipse cx="10.5" cy="17.8" rx="1.3" ry="0.8" fill="#fff" opacity="0.7"/>
            <ellipse cx="13.5" cy="18" rx="1" ry="0.7" fill="#fff" opacity="0.6"/>
            <ellipse cx="12" cy="19.5" rx="1.1" ry="0.6" fill="#fff" opacity="0.65"/>
          </svg>
        </div>
        <div style={{ fontSize: 10, color: "rgba(255,255,255,0.4)", marginTop: 2 }}>Log Meal</div>
      </div>
      <div style={{ textAlign: "center", flex: 1, cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center" }}
           onClick={onInsights}>
        {screen === 'insights' ? (
          <svg width="24" height="24" viewBox="0 0 24 24">
            <rect x="2.5" y="10" width="5" height="10" rx="1" fill="#5DCAA5"/>
            <rect x="9.5" y="4" width="5" height="16" rx="1" fill="#5DCAA5"/>
            <rect x="16.5" y="14" width="5" height="6" rx="1" fill="#5DCAA5"/>
          </svg>
        ) : (
          <svg width="24" height="24" viewBox="0 0 24 24">
            <path d="M4 20V10M10 20V4M16 20V14" stroke="rgba(255,255,255,0.3)" strokeWidth="1.5" strokeLinecap="round"/>
          </svg>
        )}
        <div style={{ fontSize: 10, color: screen === 'insights' ? TEAL : "rgba(255,255,255,0.3)", marginTop: 4 }}>Insights</div>
      </div>
    </div>
  )
})

// Day the plan history was last rehydrated (see syncAll).
const BACKFILL_DAY_KEY = 'healthtron_plan_backfill_day'

/** The fitness-plan fields the Dashboard's progress depends on — compared
 *  across the app-open plan sync to decide whether it needs to re-read. */
function planSignature(): string {
  const p = fitnessPlanStore.getPlan()
  return p ? JSON.stringify([p.selections, p.targets, p.weekStart, p.weekEnd, p.weekNumber, p.status]) : ''
}

export default function App() {
  const [authReady, setAuthReady] = useState(false)
  const [authNotice, setAuthNotice] = useState('')
  const [user, setUser] = useState<object | null>(null)
  const [today, setToday] = useState(getToday)
  // ?scan opens the food scanner; ?scan=<barcode> opens that product's card
  // (a preview flag: a desktop browser has no camera to point at a package).
  const [scanFlag] = useState(() => new URLSearchParams(window.location.search).get('scan'))
  const [screen, setScreen] = useState<Screen>(() => (scanFlag !== null ? 'food-scan' : 'dash'))
  const [scanBarcode, setScanBarcode] = useState<string | null>(() => (scanFlag ? normalizeBarcode(scanFlag) : null))
  const [dashDate, setDashDate] = useState(new Date(today))
  const [journalDate, setJournalDate] = useState<Date | undefined>(undefined)
  // Scoped re-render tickers — bumped only when their topic actually changes.
  // Previously one saveTick covered all three, which caused Dashboard to refetch
  // meals on journal saves (and similar cross-talk).
  const [mealTick, setMealTick] = useState(0)
  const [journalTick, setJournalTick] = useState(0)
  const [settingsTick, setSettingsTick] = useState(0)
  const [gymExercise, setGymExercise] = useState(0)
  const [homeTick, setHomeTick] = useState(0)
  const [pendingMeal, setPendingMeal] = useState<PendingMeal | null>(null)
  const [selectedMeal, setSelectedMeal] = useState<Meal | null>(null)
  const [fabCamera, setFabCamera] = useState(false)
  const [favorites, setFavorites] = useState<FavoriteMeal[]>(() => getCachedFavorites() ?? [])
  const [editingFav, setEditingFav] = useState<FavoriteMeal | undefined>(undefined)
  // Data tickers for the Dashboard, one per source, so a sync that stored
  // Strava activities doesn't also re-read last night's sleep (and so on).
  // planTick: the fitness plan itself (selections, targets, week) changed.
  // activityTick: activities / workouts changed (Strava sync or backfill).
  // sleepTick: Eight Sleep nights changed.
  const [planTick, setPlanTick] = useState(0)
  const [activityTick, setActivityTick] = useState(0)
  const [sleepTick, setSleepTick] = useState(0)
  const [planInitialView, setPlanInitialView] = useState<'overview' | 'edit'>('overview')
  const [selectedActivityId, setSelectedActivityId] = useState<string | null>(null)
  // The night the Sleep Report and Overnight Vitals screens show, handed over from the
  // Recovery section that's already loaded it.
  const [recoveryNight, setRecoveryNight] = useState<RecoveryNight | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsView, setSettingsView] = useState<SettingsView>('main')
  // Header badges show only connected sources, so start from the last known
  // connections: otherwise every badge would pop in once the integrations
  // slice lands. Re-stored whenever any of them changes.
  const [stravaConnected, setStravaConnected] = useState(() => readLast<Connections>(CONNECTIONS_SLOT)?.strava ?? false)
  const [eightSleepConnected, setEightSleepConnected] = useState(() => readLast<Connections>(CONNECTIONS_SLOT)?.eight_sleep ?? false)
  const [hevyConnected, setHevyConnected] = useState(() => readLast<Connections>(CONNECTIONS_SLOT)?.hevy ?? false)
  const [whoopConnected, setWhoopConnected] = useState(() => readLast<Connections>(CONNECTIONS_SLOT)?.whoop ?? false)
  useEffect(() => {
    writeLast<Connections>(CONNECTIONS_SLOT, '', { strava: stravaConnected, eight_sleep: eightSleepConnected, hevy: hevyConnected, whoop: whoopConnected })
  }, [stravaConnected, eightSleepConnected, hevyConnected, whoopConnected])
  const [stravaReturn, setStravaReturn] = useState<{ ok: boolean; error?: string } | null>(null)
  const [whoopReturn, setWhoopReturn] = useState<{ ok: boolean; error?: string } | null>(null)

  // Swipe-to-open disabled for now — caused drawer instability on iOS
  // TODO: re-implement with proper gesture isolation

  // Refresh `today` when the day turns over at home so the app never shows a
  // stale date, and on visibilitychange so resuming from background picks up
  // the new day. A once-a-minute check rather than a timer set for midnight:
  // that timer fired at the DEVICE's midnight, which away from home
  // is hours off the day the app keys everything by. Also called when the home
  // time zone may have changed (settings read or edited). A no-op until the
  // date actually changes.
  const refreshToday = useCallback(() => {
    const fresh = getToday()
    setToday(prev => {
      if (prev.getTime() !== fresh.getTime()) {
        // Also advance dashDate if it was pointing at the old "today"
        setDashDate(old => old.getTime() === prev.getTime() ? new Date(fresh) : old)
        return fresh
      }
      return prev
    })
  }, [])
  useEffect(() => {
    function onVisible() {
      if (document.visibilityState === 'visible') refreshToday()
    }
    document.addEventListener('visibilitychange', onVisible)
    const id = setInterval(refreshToday, 60_000)
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVisible) }
  }, [refreshToday])

  const loadFavorites = useCallback(() => {
    getFavoriteMeals().then(setFavorites).catch(console.error)
  }, [])

  // Guards syncAll against re-firing within 60s — auth state events (notably
  // TOKEN_REFRESHED every ~55min) otherwise trigger an 8-way parallel fan-out
  // the user never asked for. Initial load and explicit sign-in pass `force`
  // to bypass the guard.
  const lastSyncAtRef = useRef(0)
  const SYNC_THROTTLE_MS = 60_000
  // The bootstrap the latest sync started (lib/bootstrap). The Dashboard
  // takes its views' reads from it, and re-reads from each new one.
  const [boot, setBoot] = useState<Bootstrap | null>(null)

  const syncAll = useCallback((force = false) => {
    const now = Date.now()
    const sinceLast = now - lastSyncAtRef.current
    if (!force && sinceLast < SYNC_THROTTLE_MS) {
      if (import.meta.env.DEV) {
        console.log(`[perf] syncAll skipped (${(sinceLast / 1000).toFixed(0)}s since last sync)`)
      }
      return
    }
    lastSyncAtRef.current = now

    const syncStart = performance.now()
    const tracked = <T,>(label: string, p: Promise<T>) => perfTrack(label, () => p)

    // One request for everything the first screen shows (lib/bootstrap).
    // Each store below takes its slice, called in this same synchronous
    // block so its race snapshot predates the read; the Dashboard takes its
    // views' slices. A slice the call didn't deliver falls back to that
    // store's or view's own read.
    const week = fitnessPlanStore.getQueryDates()
    const b = startBootstrap({
      day: getHomeDateStr(),
      weekStart: week?.weekStart ?? null,
      weekEnd: week?.weekEnd ?? null,
      stravaKinds: STRAVA_ALERT_EVENT_KINDS,
      eightSleepKinds: EIGHT_SLEEP_EVENT_KINDS,
    })
    setBoot(b)
    tracked('bootstrap', b.data)
      .then(d => { if (d) storeRecentDays(d.day, d.recent_nights, d.recent_day_activities) })
      .catch(console.error)

    // One read of the user_settings row feeds both stores that sync from it
    // (it also creates the row on a first login). Not in the bootstrap:
    // nothing on the first screen needs it fresh (its stores show their
    // local copy), so it's read once the bootstrap has landed. The stores
    // are still called here, so each one's race snapshot predates the read.
    const settingsRead = b.data.then(() => fetchUserSettingsRow())
    tracked('syncUserSettings', syncUserSettings(settingsRead))
      // Backfill missing exerciseIds BEFORE bumping the tick so the next
      // useTodayWorkout effect sees the normalized plan on its first read.
      // Without this ordering the first render reads the un-normalized plan
      // and goes through the name-match path (still correct, but defeats the
      // optimization). Failures are swallowed: a normalize miss never blocks
      // the rest of the app.
      .then(() => {
        refreshToday() // a new phone has just learned the home time zone
        return tracked('normalizePlanIds', normalizePlanIds())
      })
      .then(() => setSettingsTick(t => t + 1))
      .catch(console.error)
    tracked('bedtimeStore.sync', bedtimeStore.sync(settingsRead)).catch(console.error)
    tracked('workoutStore.sync', workoutStore.sync(
      b.data.then(d => d ? { date: d.day, rows: d.workouts, sets: d.workout_sets } : undefined),
    )).catch(console.error)
    // After loading the plan from Supabase, roll it forward if the active
    // week has ended. Previously this ran only inside usePlan
    // (FitnessPlanScreen) — so the active week stayed stale until that screen
    // was opened. Idempotent and race-protected; running it on every app open
    // keeps the dashboard's week current. The Dashboard re-reads only when
    // the plan actually changed: it already computed progress from the
    // cached plan on mount.
    const planBefore = planSignature()
    tracked('fitnessPlanStore.sync', fitnessPlanStore.sync(
      b.data.then(d => d ? { active: d.plans_active, completed: d.plans_completed } : undefined),
    ))
      .then(() => {
        fitnessPlanStore.autoRollIfStale()
        if (planSignature() !== planBefore) setPlanTick(t => t + 1)
        // Rehydrating past weeks (gap rows, missing snapshots) only matters
        // once a day, when a week may have ended; the Fitness Plan screen
        // runs it on open as well. Nothing on the Dashboard shows history.
        const day = getHomeDateStr()
        let last: string | null = null
        try { last = localStorage.getItem(BACKFILL_DAY_KEY) } catch { /* private mode */ }
        if (last === day) return
        return tracked('fitnessPlanStore.backfill', fitnessPlanStore.backfillHistoricalGoals())
          .then(() => { try { localStorage.setItem(BACKFILL_DAY_KEY, day) } catch { /* private mode */ } })
      })
      .catch(console.error)
    // Oura + Strava + Eight Sleep + Hevy + Whoop connection state.
    const integrationsRead = b.slice('integrations').then(async pre => {
      let rows = pre
      if (!rows) {
        const userId = await getUserId()
        if (!userId) return
        // Row presence, not the token: provider tokens are not readable
        // from the browser (column grants, migration 20260926020000).
        const { data, error } = await supabase
          .from('user_integrations')
          .select('service, athlete_id')
          .eq('user_id', userId)
          .in('service', ['oura', 'strava', 'eight_sleep', 'hevy', 'whoop'])
        if (error) throw error
        rows = (data ?? []) as { service: string; athlete_id: string | null }[]
      }
      const found = rows
      const row = (service: string) => found.find(r => r.service === service)
      setStravaConnected(!!row('strava')?.athlete_id)
      setEightSleepConnected(!!row('eight_sleep'))
      setHevyConnected(!!row('hevy'))
      setWhoopConnected(!!row('whoop'))
      return found
    })
    tracked('integrations check', integrationsRead).catch(console.error)

    // Everything the first screen doesn't show waits for the bootstrap: on a
    // slow backend these used to share its time with the reads the screen
    // was waiting on.
    b.data.then(d => {
      tracked('settingsStore.sync', settingsStore.sync()).catch(console.error)
      tracked('journalStore.sync', journalStore.sync()).then(() => setJournalTick(t => t + 1)).catch(console.error)
      loadFavorites()
      // Eight Sleep's scheduled pulls run at 07:00 and 10:00 Pacific; on an
      // earlier open this fetches last night so the sleep goal isn't a day
      // behind, and while the Recovery section is up it refreshes a copy
      // over an hour old. Re-reads sleep only when last night arrived or
      // changed. The bootstrap already read last night.
      const lastNight = d && d.day === getHomeDateStr() ? Promise.resolve(d.night) : undefined
      tracked('syncEightSleep', syncEightSleepRecent(lastNight))
        .then(arrived => { if (arrived) setSleepTick(t => t + 1) })
        .catch(console.error)
      // Strava is the main workout source. The webhook
      // usually delivers first; this on-open pull covers a missed delivery,
      // and when it stores something the workout store and dashboard re-read.
      tracked('syncStrava', syncStravaActivities())
        .then(r => {
          if (!syncChangedData(r)) return
          return workoutStore.sync().then(() => setActivityTick(t => t + 1))
        })
        .catch(console.error)
      // Hevy (strength sets) has no push; this pull is how a workout logged
      // since the last open arrives. Only when connected — no edge call
      // otherwise.
      integrationsRead.then(rows => {
        if (!rows?.some(r => r.service === 'hevy')) return
        return tracked('syncHevy', syncHevy()).then(r => {
          if (!hevyChangedData(r)) return
          return workoutStore.sync().then(() => setActivityTick(t => t + 1))
        })
      }).catch(console.error)
      // Whoop (lifts and swims) pushes through its webhook within minutes of
      // scoring a workout; this pull covers a missed delivery. Only when
      // connected.
      integrationsRead.then(rows => {
        if (!rows?.some(r => r.service === 'whoop')) return
        return tracked('syncWhoop', syncWhoop()).then(r => {
          if (!whoopChangedData(r)) return
          return workoutStore.sync().then(() => setActivityTick(t => t + 1))
        })
      }).catch(console.error)
    }).catch(console.error)

    if (import.meta.env.DEV || (typeof localStorage !== 'undefined' && localStorage.getItem('healthtron_perf') === '1')) {
      console.log(`[perf] syncAll fan-out dispatched in ${(performance.now() - syncStart).toFixed(0)}ms (individual sync durations logged above/below)`)
    }
  }, [loadFavorites, refreshToday])

  // The user the last sync ran for; see the auth listener below.
  const lastSyncUserRef = useRef<string | null>(null)

  useEffect(() => {
    // A different account than this device's data belongs to: reload, which
    // sets that data aside first (lib/accountData). Nothing may render or
    // sync for the new user until then.
    const admit = (userId: string | undefined) => {
      const result = userId ? checkAccount(userId) : 'ok'
      if (result === 'switch') window.location.reload()
      if (result === 'blocked') {
        setUser(null)
        setAuthReady(true)
        setAuthNotice('Couldn’t switch accounts: this device’s storage is full. Nothing was deleted. Close and reopen HealthTRON, or sign in with the previous account.')
        // Deferred out of the listener, like syncAll below.
        setTimeout(() => { supabase.auth.signOut({ scope: 'local' }).catch(console.error) }, 0)
      }
      return result === 'ok'
    }
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!admit(session?.user?.id)) return
      setUser(session?.user ?? null)
      setAuthReady(true)
    })
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!admit(session?.user?.id)) return
      setUser(session?.user ?? null)
      if (event === 'SIGNED_OUT') {
        lastSyncAtRef.current = 0 // allow a fresh full sync for the next user
        lastSyncUserRef.current = null
        return
      }
      if (!session) return
      // The first session this page sees (INITIAL_SESSION on open, SIGNED_IN
      // after signing in) and USER_UPDATED sync at once. Everything else
      // respects the throttle: TOKEN_REFRESHED, and the SIGNED_IN supabase-js
      // also emits for a session it already reported. The open used to sync
      // from both getSession() and the listener, with one of the two forced,
      // so every launch ran the whole fan-out twice.
      const force = event === 'USER_UPDATED' || session.user.id !== lastSyncUserRef.current
      lastSyncUserRef.current = session.user.id
      // Deferred out of the callback, as supabase-js asks of any listener
      // that calls back into the client.
      setTimeout(() => syncAll(force), 0)
    })
    return () => subscription.unsubscribe()
  }, [syncAll])

  // Once signed in, fetch every screen's chunk in the background — after the
  // launch syncs have had the network to themselves for a moment.
  const signedIn = user != null
  useEffect(() => {
    if (!signedIn) return
    const id = setTimeout(prefetchScreens, 2000)
    return () => clearTimeout(id)
  }, [signedIn])

  // Strava OAuth return: Strava appends ?code=&scope=&state= (or ?error=) to
  // the app URL. completeStravaAuthorization ignores any callback whose state
  // it didn't issue, and memoizes its result so StrictMode's double effect
  // run sees the same outcome instead of a consumed URL. On return, open the
  // Strava settings screen: it shows the result and, on success, runs the
  // history backfill in front of the user.
  useEffect(() => {
    let cancelled = false
    completeStravaAuthorization().then(res => {
      if (cancelled || !res) return
      if (res.ok) setStravaConnected(true)
      else console.error('[strava] authorization failed:', res.error)
      setStravaReturn(res)
      setSettingsOpen(true)
      setSettingsView('strava-connect')
    })
    return () => { cancelled = true }
  }, [])

  // Whoop OAuth return: the same ?code=&state= on the app URL as Strava's;
  // completeWhoopAuthorization claims only a return whose state this tab left
  // (lib/whoop), so the two never answer the same redirect.
  useEffect(() => {
    let cancelled = false
    completeWhoopAuthorization().then(res => {
      if (cancelled || !res) return
      if (res.ok) setWhoopConnected(true)
      else console.error('[whoop] authorization failed:', res.error)
      setWhoopReturn(res)
      setSettingsOpen(true)
      setSettingsView('whoop-connect')
    })
    return () => { cancelled = true }
  }, [])

  function goJournal(date?: Date) {
    setJournalDate(date ?? new Date(today))
    setScreen('journal')
  }

  const refreshWhoopConnected = useCallback(() => {
    getUserId().then(async uid => {
      if (!uid) return
      const { data } = await supabase
        .from('user_integrations')
        .select('service')
        .eq('user_id', uid)
        .eq('service', 'whoop')
        .maybeSingle()
      setWhoopConnected(!!data)
    }).catch(() => {})
  }, [])

  const refreshHevyConnected = useCallback(() => {
    getUserId().then(async uid => {
      if (!uid) return
      const { data } = await supabase
        .from('user_integrations')
        .select('service')
        .eq('user_id', uid)
        .eq('service', 'hevy')
        .maybeSingle()
      setHevyConnected(!!data)
    }).catch(() => {})
  }, [])

  const closeDrawer = useCallback(() => {
    // Settings drawer is the entry point for PI/MT/workout plan/journal config;
    // bump settingsTick so consumers (targets memo, useTodayWorkout) re-read.
    refreshToday()
    setSettingsTick(t => t + 1); setSettingsOpen(false); setSettingsView('main')
    // Closing from the Strava screen skips handleSettingsBack; clear the OAuth
    // return so reopening doesn't re-run the backfill, and bump activityTick
    // so the dashboard re-reads anything a backfill imported.
    setStravaReturn(null)
    setWhoopReturn(null)
    if (settingsView === 'strava-connect') setActivityTick(t => t + 1)
    if (settingsView === 'eight-sleep-connect') setSleepTick(t => t + 1)
    if (settingsView === 'hevy-connect') {
      workoutStore.sync().then(() => setActivityTick(t => t + 1)).catch(console.error)
      refreshHevyConnected()
    }
    if (settingsView === 'whoop-connect') {
      workoutStore.sync().then(() => setActivityTick(t => t + 1)).catch(console.error)
      refreshWhoopConnected()
    }
  }, [settingsView, refreshToday, refreshHevyConnected, refreshWhoopConnected])

  const handleSignOut = useCallback(() => {
    supabase.auth.signOut().then(() => window.location.reload())
    setSettingsOpen(false)
  }, [])

  // The Eight Sleep catch-up after a reconnect finishes in the background,
  // often after the user has left the screen (and its bump on the way out).
  const bumpSleep = useCallback(() => setSleepTick(t => t + 1), [])

  const handleSettingsBack = useCallback((view: string) => {
    if (view === 'personal-info' || view === 'macro-targets' || view === 'fitness-profile' || view === 'morning-journal') {
      refreshToday()
      setSettingsTick(t => t + 1)
    }
    if (view === 'strava-connect') {
      // A backfill may have just imported activities; re-read everything that
      // shows them, and don't re-trigger it on the next visit.
      setStravaReturn(null)
      getStravaConnection().then(id => setStravaConnected(!!id)).catch(() => {})
      workoutStore.sync().then(() => setActivityTick(t => t + 1)).catch(console.error)
    }
    if (view === 'hevy-connect') {
      // Connecting runs the first import; re-read everything that shows
      // workouts, and the row presence so the header badge matches.
      workoutStore.sync().then(() => setActivityTick(t => t + 1)).catch(console.error)
      refreshHevyConnected()
    }
    if (view === 'whoop-connect') {
      // Same as Hevy, and don't re-run the first import on the next visit.
      setWhoopReturn(null)
      workoutStore.sync().then(() => setActivityTick(t => t + 1)).catch(console.error)
      refreshWhoopConnected()
    }
    if (view === 'eight-sleep-connect') {
      // Connect/disconnect happened in the screen; re-read row presence so the
      // header icon matches without a reload.
      getUserId().then(async uid => {
        if (!uid) return
        const { data } = await supabase
          .from('user_integrations')
          .select('service')
          .eq('user_id', uid)
          .eq('service', 'eight_sleep')
          .maybeSingle()
        setEightSleepConnected(!!data)
      }).catch(() => {})
      setSleepTick(t => t + 1)
    }
    setSettingsView('main')
  }, [refreshToday, refreshHevyConnected, refreshWhoopConnected])

  // First-time setup: once this page has read the account's settings and
  // found nothing. `setupClosed` keeps it closed even if the device couldn't
  // store the answer.
  const [setupClosed, setSetupClosed] = useState(false)
  const newPerson = useSyncExternalStore(userSettingsLoaded.subscribe, () => userSettingsLoaded.get() && isNewPerson())
  const handleSetupDone = useCallback(() => {
    setSetupClosed(true)
    refreshToday()
    setSettingsTick(t => t + 1)
  }, [refreshToday])

  const handleNavHome = useCallback(() => {
    // No ticker bump — any save along the user's path already bumped its own
    // ticker. homeTick handles snap-back-to-today; that's the only signal home
    // legitimately owns.
    setSettingsOpen(false)
    setSettingsView('main')
    setDashDate(new Date(today))
    setJournalDate(undefined)
    setHomeTick(t => t + 1)
    setScreen('dash')
  }, [today])

  // Bottom FAB always logs to today, even if the user is currently looking
  // back at a past day. The "+ Add meal" button on the past-day card stays
  // unambiguously "add to this day" — that's the path for retroactive logs.
  const handleNavLogMeal = useCallback(() => {
    setFabCamera(true)
    setDashDate(new Date(today))
    setHomeTick(t => t + 1)
    setScreen('log-meal')
  }, [today])

  const handleNavInsights = useCallback(() => {
    setScreen('insights')
  }, [])

  // Stable so the memoized MealRow can actually bail. Inline arrows in the
  // JSX below would change identity on every App render and defeat memo().
  const handleMealClick = useCallback((meal: Meal) => {
    setSelectedMeal(meal); setScreen('meal-result')
  }, [])

  if (!authReady) return null
  if (!user) return <AuthScreen notice={authNotice} />
  if (newPerson && !setupClosed) {
    return (
      <ErrorBoundary screenName="Setup" onReset={() => setSetupClosed(true)}>
        <Suspense fallback={<ScreenFallback />}><WelcomeScreen onDone={handleSetupDone} /></Suspense>
      </ErrorBoundary>
    )
  }

  return (
    <div className="shell" style={{ background: BG }}>
      <div className="screens" style={{ paddingTop: 0, paddingBottom: 80 }}>
        <div className="screen active" style={{ display: screen === 'dash' ? 'block' : 'none' }}>
          <ErrorBoundary screenName="Dashboard">
            <DashboardScreen
              today={today}
              current={dashDate}
              mealTick={mealTick}
              journalTick={journalTick}
              settingsTick={settingsTick}
              planTick={planTick}
              activityTick={activityTick}
              sleepTick={sleepTick}
              homeTick={homeTick}
              onJournalClick={() => goJournal()}
              onJournalDayClick={d => goJournal(d)}
              onJournalSaved={() => setJournalTick(t => t + 1)}
              onViewJournalHistory={() => setScreen('history')}
              onAddMeal={() => setScreen('log-meal')}
              onMealClick={handleMealClick}
              onViewPlan={() => { setPlanInitialView('overview'); setScreen('fitness-plan') }}
              onActivityClick={id => { setSelectedActivityId(id); setScreen('activity-detail') }}
              onSleepScoreClick={night => { setRecoveryNight(night); setScreen('sleep-score') }}
              onSleepClick={night => { setRecoveryNight(night); setScreen('sleep') }}
              onRecentWorkoutsClick={() => setScreen('recent-workouts')}
              onOpenGym={i => { setGymExercise(i); setScreen('gym') }}
              onDateChange={(d: Date) => setDashDate(d)}
              onSettingsOpen={() => { setSettingsOpen(true); setSettingsView('main') }}
              onSetTargets={() => { setSettingsOpen(true); setSettingsView('personal-info') }}
              stravaConnected={stravaConnected}
              eightSleepConnected={eightSleepConnected}
              hevyConnected={hevyConnected}
              whoopConnected={whoopConnected}
              boot={boot}
            />
          </ErrorBoundary>
        </div>

        {/* Lazy screens — at most one is active at a time, so a single
            Suspense covers the whole set. Dashboard above is eager and
            stays outside. */}
        <Suspense fallback={<ScreenFallback />}>
        {screen === 'log-meal' && (
          <ErrorBoundary screenName="Log Meal" onReset={() => { setFabCamera(false); setScreen('dash') }}>
            <LogMealScreen
              date={toDateStr(dashDate)}
              autoCamera={fabCamera}
              favorites={favorites}
              onFavoritesChanged={loadFavorites}
              onBack={() => { setFabCamera(false); setScreen('dash') }}
              onAnalyzed={(analysis, mealType, date) => {
                setFabCamera(false)
                setPendingMeal({ analysis, mealType, date })
                setScreen('meal-result')
              }}
              onAddFavorite={() => { setEditingFav(undefined); setScreen('build-favorite') }}
              onEditFavorite={fav => { setEditingFav(fav); setScreen('build-favorite') }}
              onMealLogged={() => {
                setMealTick(t => t + 1)
                setFabCamera(false)
                setScreen('dash')
              }}
              onScan={barcode => {
                setFabCamera(false)
                setScanBarcode(barcode ?? null)
                setScreen('food-scan')
              }}
            />
          </ErrorBoundary>
        )}

        {screen === 'food-scan' && (
          <ErrorBoundary screenName="Scan Food" onReset={() => { setScanBarcode(null); setScreen('log-meal') }}>
            <FoodScanScreen
              date={toDateStr(dashDate)}
              initialBarcode={scanBarcode}
              onBack={() => { setScanBarcode(null); setScreen('log-meal') }}
              onLogged={() => {
                setScanBarcode(null)
                setMealTick(t => t + 1)
                setScreen('dash')
              }}
            />
          </ErrorBoundary>
        )}

        {screen === 'build-favorite' && (
          <ErrorBoundary screenName="Build Favorite Meal" onReset={() => { setEditingFav(undefined); setScreen('log-meal') }}>
            <BuildFavoriteMealScreen
              existingFav={editingFav}
              onSaved={() => {
                loadFavorites()
                setEditingFav(undefined)
                setScreen('log-meal')
              }}
              onBack={() => { setEditingFav(undefined); setScreen('log-meal') }}
            />
          </ErrorBoundary>
        )}

        {screen === 'meal-result' && (pendingMeal || selectedMeal) && (
          <ErrorBoundary screenName="Meal Result" onReset={() => { setPendingMeal(null); setSelectedMeal(null); setScreen('dash') }}>
            <MealResultScreen
              analysis={pendingMeal?.analysis}
              mealType={pendingMeal?.mealType}
              date={pendingMeal?.date}
              existingMeal={selectedMeal ?? undefined}
              onSaved={() => {
                setMealTick(t => t + 1)
                setPendingMeal(null)
                setSelectedMeal(null)
                setScreen('dash')
              }}
              onBack={() => {
                if (selectedMeal) { setSelectedMeal(null); setScreen('dash') }
                else setScreen('log-meal')
              }}
              onFavoritesChanged={loadFavorites}
            />
          </ErrorBoundary>
        )}

        {screen === 'journal' && (
          <div className="screen has-datebar active">
            <ErrorBoundary screenName="Journal" onReset={() => setScreen('dash')}>
              <JournalScreen
                key={journalDate?.toDateString() ?? 'today'}
                today={today}
                initialDate={journalDate}
                onBack={() => setScreen('dash')}
                onViewHistory={() => setScreen('history')}
                onSave={() => { setJournalTick(t => t + 1); setScreen('dash') }}
              />
            </ErrorBoundary>
          </div>
        )}

        {screen === 'history' && (
          <ErrorBoundary screenName="History" onReset={() => setScreen('journal')}>
            <HistoryScreen
              today={today}
              onBack={() => setScreen('journal')}
              onPickDate={d => goJournal(d)}
            />
          </ErrorBoundary>
        )}

        {screen === 'insights' && (
          <ErrorBoundary screenName="Insights" onReset={() => setScreen('dash')}>
            <InsightsScreen
              onBack={() => setScreen('dash')}
            />
          </ErrorBoundary>
        )}
        {screen === 'fitness-plan' && (
          <ErrorBoundary screenName="Fitness Plan" onReset={() => { setPlanTick(t => t + 1); setScreen('dash') }}>
            <FitnessPlanScreen
              initialView={planInitialView}
              onBack={() => { setPlanTick(t => t + 1); setScreen('dash') }}
            />
          </ErrorBoundary>
        )}
        {screen === 'gym' && (
          <ErrorBoundary screenName="Gym Mode" onReset={() => setScreen('dash')}>
            <GymModeRoute
              settingsTick={settingsTick}
              dateStr={toDateStr(today)}
              initialExercise={gymExercise}
              onClose={() => setScreen('dash')}
            />
          </ErrorBoundary>
        )}
        {screen === 'recent-workouts' && (
          <ErrorBoundary screenName="Recent Workouts" onReset={() => setScreen('dash')}>
            <RecentWorkoutsScreen
              onActivityClick={id => { setSelectedActivityId(id); setScreen('activity-detail') }}
              onBack={() => setScreen('dash')}
            />
          </ErrorBoundary>
        )}
        {screen === 'activity-detail' && selectedActivityId && (
          <ErrorBoundary screenName="Activity Detail" onReset={() => { setSelectedActivityId(null); setScreen('recent-workouts') }}>
            <ActivityDetailScreen
              activityId={selectedActivityId}
              onBack={() => { setSelectedActivityId(null); setScreen('recent-workouts') }}
            />
          </ErrorBoundary>
        )}
        {screen === 'sleep-score' && recoveryNight && (
          <ErrorBoundary screenName="Sleep Score" onReset={() => { setRecoveryNight(null); setScreen('dash') }}>
            <SleepScoreScreen
              night={recoveryNight}
              onBack={() => { setRecoveryNight(null); setScreen('dash') }}
            />
          </ErrorBoundary>
        )}
        {screen === 'sleep' && recoveryNight && (
          <ErrorBoundary screenName="Sleep" onReset={() => { setRecoveryNight(null); setScreen('dash') }}>
            <SleepScreen
              night={recoveryNight}
              onBack={() => { setRecoveryNight(null); setScreen('dash') }}
            />
          </ErrorBoundary>
        )}
        </Suspense>
      </div>

      {/* Gym mode is full screen: no tab bar. */}
      {screen !== 'gym' && (
        <NavBar screen={screen} onHome={handleNavHome} onLogMeal={handleNavLogMeal} onInsights={handleNavInsights} />
      )}
      {settingsOpen && (
        <SettingsDrawer
          settingsView={settingsView}
          setSettingsView={setSettingsView}
          stravaReturn={stravaReturn}
          whoopReturn={whoopReturn}
          onClose={closeDrawer}
          onSignOut={handleSignOut}
          onBack={handleSettingsBack}
          onSleepChanged={bumpSleep}
        />
      )}
    </div>
  )
}
