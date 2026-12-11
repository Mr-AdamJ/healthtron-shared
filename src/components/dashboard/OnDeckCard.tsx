import { memo, useEffect, useState } from 'react'
import type { CSSProperties, ChangeEvent } from 'react'
import type { GymWorkout, TodayWorkout } from '../../hooks/useTodayWorkout'
import { JournalScreen } from '../../screens/JournalScreen'
import { journalStore } from '../../store/journalStore'
import { workoutStore } from '../../store/workoutStore'
import { toDateStr } from '../../lib/dates'
import { TEAL, RED, MUTED, CARD_BG, CARD_BORDER, CARD_TITLE } from '../../theme'
import { ActivityIcon } from './icons'
import type { ActivityIconType } from './iconTypes'
import { type StravaActivity, type StravaActivityDetail } from '../../lib/strava'
import { StravaActivityCards } from '../StravaActivityCards'
import { WorkoutLogTagsCard } from './WorkoutLogTagsCard'
import { SectionRow } from './CollapsibleCard'
import { Toast } from '../Toast'
import { anyLogged, gymProgress, setCount, swapDiscardsLogs } from '../../lib/gymSession'

function activityTypeToIconType(activity: string, isStrength: boolean): ActivityIconType {
  if (isStrength) return 'strength'
  switch (activity) {
    case 'Run': return 'run'
    case 'Cycling': return 'cycling'
    case 'Swimming': return 'swimming'
    case 'Yoga / Mobility': return 'yoga'
    case 'Cardio': return 'cardio'
    case 'Sport': return 'sport'
    case 'Rest': return 'rest'
    default: return 'strength'
  }
}

const DIVIDER_COLOR = 'rgba(255,255,255,0.08)'
const EX_DIVIDER_COLOR = 'rgba(255,255,255,0.07)'

// Module-scope static styles. The card is the densest DOM tree on the
// dashboard, so its perf wins compound through every workout-cycle render.
const chevronBaseStyle: CSSProperties = {
  fontSize: 12, color: 'rgba(255,255,255,0.2)',
  transition: 'transform 0.2s', display: 'inline-block',
}
const stravaBlockPadStyle: CSSProperties = { padding: '8px 14px 0' }
const stravaPlaceholderStyle: CSSProperties = {
  background: CARD_BG, borderRadius: 16, border: CARD_BORDER,
  padding: '20px 16px', textAlign: 'center',
  fontSize: 12, color: MUTED,
}
const skipInputFooterStyle: CSSProperties = { padding: '12px 18px 16px', borderTop: `0.5px solid ${EX_DIVIDER_COLOR}` }
const skipInputStyle: CSSProperties = {
  width: '100%', background: 'rgba(255,255,255,0.06)',
  border: '0.5px solid rgba(255,255,255,0.12)', borderRadius: 10,
  padding: '10px 12px', color: '#fff', fontSize: 13,
  fontFamily: 'inherit', outline: 'none', marginBottom: 10, boxSizing: 'border-box',
}
const confirmSkipBtnStyle: CSSProperties = {
  flex: 1, padding: 12, borderRadius: 24, border: 'none',
  background: 'rgba(226,75,74,0.2)', color: RED,
  fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
}
const doneFooterStyle: CSSProperties = { display: 'flex', gap: 10, padding: '14px 18px 16px', borderTop: `0.5px solid ${EX_DIVIDER_COLOR}` }
const exerciseNameContainerStyle: CSSProperties = { flex: 1, minWidth: 0 }
const launcherStyle: CSSProperties = { padding: '2px 14px 6px' }
const launcherRowStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left',
  padding: '11px 4px 11px 11px', background: 'none', border: 'none',
  borderTop: `0.5px solid ${EX_DIVIDER_COLOR}`, color: 'inherit', fontFamily: 'inherit', cursor: 'pointer',
}
const exerciseNotesStyle: CSSProperties = { fontSize: 11, color: 'rgba(255,255,255,0.35)', marginTop: 2, fontStyle: 'italic' }
const cardOuterStyle: CSSProperties = { margin: '8px 16px' }
const cardInnerStyle: CSSProperties = {
  background: CARD_BG, borderRadius: 16,
  border: CARD_BORDER, overflow: 'hidden',
}
const cardHeaderStyle: CSSProperties = { padding: '15px 18px 0' }
const bedtimeListStyle: CSSProperties = { padding: '4px 18px 14px' }
// Extra lift: the plan days (and Blank) it can start from.
const liftChoicesStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8, padding: '0 18px 16px' }
const liftChoiceStyle: CSSProperties = {
  width: '100%', padding: '11px 14px', borderRadius: 14, textAlign: 'left',
  border: '0.5px solid rgba(255,255,255,0.14)', background: 'rgba(255,255,255,0.05)',
  color: '#fff', fontSize: 13.5, fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer',
}
const liftLinksStyle: CSSProperties = { display: 'flex', gap: 22, padding: '0 18px 14px' }
const liftLinkStyle: CSSProperties = {
  background: 'none', border: 'none', padding: 0, color: MUTED,
  fontSize: 12.5, fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer',
}
const startBtnStyle: CSSProperties = {
  flex: 4, padding: 12, borderRadius: 24, border: 'none', background: TEAL,
  color: '#000', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
}

// ── Day-swap control ──────────────────────────────────────────────────
const restHintStyle: CSSProperties = {
  padding: '4px 18px 16px', fontSize: 12.5,
  color: MUTED, lineHeight: 1.5,
}
// Day/skip menu styled to match the Mark-as-Done button: a solid bright-teal
// pill, bold black centered text. Used full-width (text visible) in the skip
// panel and on rest days.
const menuButtonBaseStyle: CSSProperties = {
  padding: 12, borderRadius: 24, border: 'none',
  background: TEAL, color: '#000', fontSize: 13, fontWeight: 700,
  fontFamily: 'inherit', cursor: 'pointer', outline: 'none',
  textAlign: 'center', textAlignLast: 'center',
}
// Full-width text variant (shows the current selection / "Skip today…").
const menuFullStyle: CSSProperties = { ...menuButtonBaseStyle, width: '100%', boxSizing: 'border-box' }
// Compact icon-only variant — the 25% footer control beside Mark Complete.
// The select's own label is hidden (transparent) and a centered chevron is
// overlaid, so it reads as a plain green dropdown button with no text.
const menuIconWrapStyle: CSSProperties = { flex: 1, minWidth: 0, position: 'relative', display: 'flex' }
const menuIconSelectStyle: CSSProperties = {
  flex: 1, width: '100%',
  padding: 12, borderRadius: 24, border: 'none',
  backgroundColor: TEAL, color: 'transparent',
  appearance: 'none', WebkitAppearance: 'none',
  fontSize: 13, fontFamily: 'inherit', cursor: 'pointer', outline: 'none',
}
const menuIconChevronStyle: CSSProperties = {
  position: 'absolute', inset: 0, display: 'flex',
  alignItems: 'center', justifyContent: 'center', pointerEvents: 'none',
}
// Explicit option color so the open popup stays readable even though the
// icon-variant select paints its closed label transparent.
const menuOptionStyle: CSSProperties = { color: '#111' }

function titleCase(s: string): string {
  return s.replace(/\b\w/g, c => c.toUpperCase())
}

/** Resume opens the first exercise with sets left. */
function firstOpen(g: GymWorkout): number {
  return Math.max(0, g.exercises.findIndex(w => {
    const log = g.logs[w.name]
    return (log?.setsCompleted ?? []).filter(Boolean).length < setCount(w, log, g.lastSession?.[w.name])
  }))
}

/** A lift's exercises with each one's ticked sets, and (with
 *  `showProgress`) overall progress once a set is done; tapping one opens
 *  gym mode there. */
function LauncherList({ g, showProgress, onOpenGym }: { g: GymWorkout; showProgress: boolean; onOpenGym: (exercise: number) => void }) {
  const progress = showProgress ? gymProgress(g.exercises, g.logs, g.lastSession) : null
  return (
    <div style={launcherStyle}>
      {g.exercises.map((w, ei) => {
        const log = g.logs[w.name]
        const total = setCount(w, log, g.lastSession?.[w.name])
        const done = Math.min(total, (log?.setsCompleted ?? []).filter(Boolean).length)
        const allDone = done === total
        return (
          <button
            key={ei}
            type="button"
            onClick={() => onOpenGym(ei)}
            style={launcherRowStyle}
            aria-label={`${w.name}, ${done} of ${total} sets. Open in gym mode`}
          >
            <span style={{
              width: 15, height: 15, borderRadius: '50%', flexShrink: 0,
              border: allDone ? 'none' : '1.5px solid rgba(255,255,255,0.18)',
              background: allDone ? TEAL : 'transparent',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>
              {allDone && <svg width="9" height="9" viewBox="0 0 12 12"><path d="M2.5 6 L5 8.5 L9.5 3.5" fill="none" stroke="#000" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>}
            </span>
            <span style={exerciseNameContainerStyle}>
              <span style={{ display: 'block', fontSize: 14, fontWeight: 600, color: allDone ? 'rgba(255,255,255,0.4)' : '#fff' }}>{w.name}</span>
              {w.notes && <span style={{ ...exerciseNotesStyle, display: 'block' }}>{w.notes}</span>}
            </span>
            <span style={{ fontSize: 12, color: done > 0 ? TEAL : 'rgba(255,255,255,0.35)', fontVariantNumeric: 'tabular-nums' }}>
              {done > 0 ? `${done}/${total}` : `${total} ${total === 1 ? 'set' : 'sets'}`}
            </span>
          </button>
        )
      })}
      {progress && progress.setsDone > 0 && (
        <div style={{ padding: '10px 4px 0' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: MUTED, marginBottom: 6 }}>
            <span>{progress.exercisesDone} of {g.exercises.length} exercises</span>
            <span>{progress.setsDone} of {progress.setsTotal} sets</span>
          </div>
          <div style={{ height: 4, borderRadius: 2, background: 'rgba(255,255,255,0.1)', overflow: 'hidden' }}>
            <div style={{ height: '100%', width: `${Math.round(100 * progress.setsDone / Math.max(1, progress.setsTotal))}%`, background: TEAL }} />
          </div>
        </div>
      )}
    </div>
  )
}

interface Props {
  workout: TodayWorkout
  matchedStravaActivity: StravaActivity | null
  matchedStravaActivityDetail: StravaActivityDetail | null
  today: Date
  isToday: boolean
  onJournalSaved: () => void
  onViewJournalHistory: () => void
  // journalTick is consumed by the parent; it re-renders this component on
  // journal saves so `hasEntry` is read fresh and the banner self-collapses.
  journalTick: number
  bedtimeItems: string[]
  bedtimeChecked: string[]
  onBedtimeToggle: (item: string) => void
  // True when DashboardScreen is rendering a `?preview=…` mock. Threaded into
  // the standalone WorkoutLogTagsCard so unmatched-strength previews don't
  // create a real workout_logs row when the user toggles a tag.
  isPreview?: boolean
  /** Open gym mode at an exercise (index into workout.exercises). */
  onOpenGym: (exercise: number) => void
}

export const OnDeckCard = memo(function OnDeckCard({ workout, matchedStravaActivity, matchedStravaActivityDetail, today, isToday, onJournalSaved, onViewJournalHistory, bedtimeItems, bedtimeChecked, onBedtimeToggle, isPreview = false, onOpenGym }: Props) {
  const [showSkipInput, setShowSkipInput] = useState(false)
  const [skipDraft, setSkipDraft] = useState('')
  const [journalExpanded, setJournalExpanded] = useState(false)
  const [workoutExpanded, setWorkoutExpanded] = useState(false)
  const [bedtimeExpanded, setBedtimeExpanded] = useState(false)
  const [liftExpanded, setLiftExpanded] = useState(false)
  // "Change" on a started lift with nothing logged shows the choices again.
  const [liftPicking, setLiftPicking] = useState(false)
  const [unresolvedToast, setUnresolvedToast] = useState<{ tick: number; message: string }>({ tick: 0, message: '' })

  // Surface a toast when the most recent flush dropped sets because an
  // exercise name didn't match the library. Without this, those sets are
  // silently lost — the user sees "Mark Done" succeed but the data never
  // reaches Supabase. The tick forces Toast to remount per occurrence.
  useEffect(() => {
    return workoutStore.onUnresolvedExercises(names => {
      const list = names.length <= 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`
      setUnresolvedToast(t => ({
        tick: t.tick + 1,
        message: `Sets not saved for ${list}. Pick from the exercise library in Workout Planner to enable tracking.`,
      }))
    })
  }, [])

  const showJournalRow = isToday && !journalStore.hasEntry(toDateStr(today))
  const isReady = workout.status === 'ready'
  const hasJournal = showJournalRow
  // Days the user could pull a workout in from (everything except the real
  // weekday, which is the "today" reset option).
  const swapOtherDays = workout.swap.options.filter(o => o.day !== workout.swap.realDay)
  // Show the workout row when today is ready, OR when today is a Rest day but
  // there's another day to pull a workout in from — so the day-swap picker is
  // reachable even on a scheduled rest day.
  const canPullWorkout = isToday && workout.status === 'rest' && swapOtherDays.length > 0
  const hasWorkout = isReady || canPullWorkout
  const hasBedtime = bedtimeItems.length > 0
  // A lift alongside today's run, ride or rest day (never on a strength
  // day: that lift is the workout row above).
  const lift = isToday ? workout.extraLift : null

  if (!hasJournal && !hasWorkout && !lift && !hasBedtime) return null

  // Single footer menu that merges day-switching with Skip Today. The sentinel
  // '__skip__' opens the skip-reason flow; any other value switches which day's
  // plan is shown. The <select> is value-controlled to the active swap day, so
  // picking '__skip__' fires this handler but the menu snaps back to the day.
  // If a strength day's sets are already logged, confirm and discard them
  // before switching so they can't show under the swapped-in workout (see
  // workoutStore.resetTodayLogs). A lift done alongside a run, ride or rest
  // day is its own workout and stays (swapDiscardsLogs).
  const SKIP_VALUE = '__skip__'
  const onWorkoutMenuChange = (e: ChangeEvent<HTMLSelectElement>) => {
    const value = e.target.value
    if (value === SKIP_VALUE) {
      setShowSkipInput(true)
      return
    }
    const day = value || null
    if (swapDiscardsLogs(workout.isStrength, workout.logs)) {
      const ok = window.confirm(
        'You have logged sets for the current workout. Switching days will discard them. Continue?',
      )
      if (!ok) return
      workoutStore.resetTodayLogs()
    }
    // Picking a day bails out of any in-progress skip — selecting a workout is
    // the natural "actually, I'll do this instead" undo for an accidental Skip.
    setShowSkipInput(false)
    setSkipDraft('')
    workout.swap.setDay(day)
  }

  // ── Workout setup ──────────────────────────────────────────────────────

  const workoutTitle = workout.status === 'rest'
    ? 'Rest Day'
    : titleCase(workout.isStrength ? 'Strength Training' : workout.type)
  const workoutIconType = activityTypeToIconType(workout.type, workout.isStrength)

  // Strava data block: shown for non-strength workouts with a matched Strava
  // activity. Surfaces the full Activity Detail content (stats grid + HR
  // zones + tag pills scoped to the strava_activity_id) so the user can
  // review before tapping the complete button.
  const showStravaBlock = !workout.isStrength && !!matchedStravaActivity
  const stravaDataBlock = showStravaBlock ? (
    <div style={stravaBlockPadStyle}>
      {matchedStravaActivityDetail ? (
        <StravaActivityCards activity={matchedStravaActivityDetail} />
      ) : (
        <div style={stravaPlaceholderStyle}>
          Loading activity details…
        </div>
      )}
    </div>
  ) : null

  // For strength workouts that matched a Strava activity, render the full
  // Activity Detail-style block (header + stats grid + HR-zone summary +
  // attribution) above the per-exercise list. Tags anchor on workout_log_id
  // (not strava_activity_id) so they live with the user's planned workout
  // record — Strava is just sensor data here.
  const showStrengthStravaBlock = workout.isStrength && !!matchedStravaActivity
  const strengthStravaBlock = showStrengthStravaBlock ? (
    <div style={stravaBlockPadStyle}>
      {matchedStravaActivityDetail ? (
        <StravaActivityCards
          activity={matchedStravaActivityDetail}
          tagsAnchor="workout_log"
          showHeader
        />
      ) : (
        <div style={stravaPlaceholderStyle}>
          Loading activity details…
        </div>
      )}
    </div>
  ) : null

  // Any matched Strava activity (strength or not) means the workout was
  // already done — skipping no longer makes sense, only confirmation does.
  const hasStravaMatch = !!matchedStravaActivity

  // Strength days are logged in gym mode — unless an activity already
  // recorded the session (then the card only confirms it). A plan day with
  // no exercises opens a blank one (exercises are added there).
  const opensGym = workout.isStrength && !hasStravaMatch
  const firstOpenExercise = firstOpen(workout)

  // The combined day/skip menu shows when there's something it can do: a ready
  // workout (offers Skip + any day-switches) or a Rest day with other days to
  // pull a workout in from. Hidden once a Strava activity is matched (the
  // workout's already done — only Mark Complete remains).
  const showWorkoutMenu = !hasStravaMatch && (isReady || swapOtherDays.length > 0)
  // While skipping, the menu's value reads "Skip today…" so re-picking the
  // current day still fires onChange — that's how it doubles as Cancel (a
  // native <select> won't emit change when you re-select the already-selected
  // option, which would otherwise dead-end the not-swapped skip case).
  const menuValue = showSkipInput ? SKIP_VALUE : (workout.swap.activeDay ?? '')
  const menuOptions = (
    <>
      <option style={menuOptionStyle} value="">{workout.swap.realDay} (today)</option>
      {swapOtherDays.map(o => (
        <option style={menuOptionStyle} key={o.day} value={o.day}>{o.label}</option>
      ))}
      {isReady && <option style={menuOptionStyle} value={SKIP_VALUE}>Skip today…</option>}
    </>
  )
  // Text variant (full-width, label visible) — used in the skip panel and on
  // rest days where the label provides needed context.
  const renderWorkoutMenu = (style: CSSProperties) => showWorkoutMenu ? (
    <select value={menuValue} onChange={onWorkoutMenuChange} style={style} aria-label="Change or skip today's workout">
      {menuOptions}
    </select>
  ) : null
  // Icon-only variant — the compact 25% control beside Mark Complete.
  const iconMenu = showWorkoutMenu ? (
    <div style={menuIconWrapStyle}>
      <select value={menuValue} onChange={onWorkoutMenuChange} style={menuIconSelectStyle} aria-label="Change or skip today's workout">
        {menuOptions}
      </select>
      {/* Same chevron glyph the app uses elsewhere (see chevronBaseStyle /
          Chevron), rotated to point down and recolored for the teal pill. */}
      <span style={menuIconChevronStyle} aria-hidden>
        <span style={{ ...chevronBaseStyle, color: '#000', transform: 'rotate(180deg)' }}>⌃</span>
      </span>
    </div>
  ) : null

  // ── Skip / Done footer (ready workouts only) ───────────────────────────
  const skipFooter = showSkipInput ? (
    <div style={skipInputFooterStyle}>
      {/* The day menu doubles as Cancel here — picking a day (or today) undoes
          an accidental Skip and switches workouts in one step, so no separate
          Cancel button is needed. */}
      {renderWorkoutMenu({ ...menuFullStyle, marginBottom: 10 })}
      <input
        type="text"
        placeholder="Why are you skipping? (optional)"
        value={skipDraft}
        onChange={e => setSkipDraft(e.target.value)}
        style={skipInputStyle}
      />
      <button
        type="button"
        onClick={() => { workout.skip(skipDraft.trim() || undefined); setShowSkipInput(false); setSkipDraft('') }}
        style={{ ...confirmSkipBtnStyle, width: '100%' }}
      >Confirm Skip</button>
    </div>
  ) : isReady && opensGym ? (
    // Strength: 25% day/skip menu + 75% Start (or Resume) gym mode; gym
    // mode's Finish marks the workout done.
    <div style={doneFooterStyle}>
      {iconMenu}
      <button
        type="button"
        onClick={() => onOpenGym(firstOpenExercise)}
        style={{
          flex: 4, padding: 12, borderRadius: 24, border: 'none',
          background: TEAL,
          color: '#000', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
        }}
      >{workout.startedAt ? 'Resume Workout' : 'Start Workout'}</button>
    </div>
  ) : isReady ? (
    // Ready workout: 25% icon-only day/skip menu + 75% Mark Complete, both the
    // same solid bright-teal pill.
    <div style={doneFooterStyle}>
      {iconMenu}
      <button
        type="button"
        onClick={() => workout.markDone()}
        style={{
          flex: 4, padding: 12, borderRadius: 24, border: 'none',
          background: TEAL,
          color: '#000', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
        }}
      >{hasStravaMatch ? 'Mark Complete' : 'Mark as Done'}</button>
    </div>
  ) : (
    // Rest day: the full-width text menu is the sole control (pick a day to
    // pull a workout in); the label gives it context with no Mark button.
    <div style={doneFooterStyle}>
      {renderWorkoutMenu(menuFullStyle)}
    </div>
  )

  // ── Gym mode launcher ────────────────────────────────────────────────
  // Sets are logged in gym mode (a full screen). The card lists the lift's
  // exercises with each one's ticked sets; tapping one opens gym mode there.
  // Used for a ready strength day and for the lift alongside another day.
  const launcherFor = (g: GymWorkout, showProgress: boolean) => g.exercises.length > 0 && (
    <LauncherList g={g} showProgress={showProgress} onOpenGym={onOpenGym} />
  )
  // Progress shows only while gym mode is the way in (not once an activity
  // recorded the session).
  const exerciseList = isReady && workout.isStrength && launcherFor(workout, opensGym)

  // ── Lift alongside a run, ride or rest day ───────────────────────────
  const liftLogged = !!lift && anyLogged(lift.logs)
  const liftProgress = lift && lift.state !== 'none' ? gymProgress(lift.exercises, lift.logs, lift.lastSession) : null
  const liftRight = !lift ? null
    : lift.state === 'done' ? <span style={{ fontSize: 12, color: TEAL, fontWeight: 600 }}>Done</span>
    : lift.state === 'active' && liftProgress && liftProgress.setsDone > 0
      ? <span style={{ fontSize: 12, color: TEAL, fontVariantNumeric: 'tabular-nums' }}>{liftProgress.setsDone}/{liftProgress.setsTotal} sets</span>
    : lift.state === 'active' ? <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.5)' }}>Started</span>
    : <span style={{ fontSize: 12, color: 'rgba(255,255,255,0.35)' }}>Optional</span>
  const beginLift = (fromDay: string | null) => {
    if (!lift) return
    setLiftPicking(false)
    lift.begin(fromDay)
    onOpenGym(0)
  }
  const liftBody = !lift ? null : lift.state === 'none' || liftPicking ? (
    <>
      <div style={restHintStyle}>
        {liftPicking
          ? 'Pick what to lift instead.'
          : 'Not on today’s plan. Start from one of your lifting days, or a blank workout and add exercises as you go.'}
      </div>
      <div style={liftChoicesStyle}>
        {lift.sources.map(s => (
          <button key={s.day} type="button" onClick={() => beginLift(s.day)} style={liftChoiceStyle}>{s.label}</button>
        ))}
        <button type="button" onClick={() => beginLift(null)} style={{ ...liftChoiceStyle, color: TEAL }}>Blank workout</button>
      </div>
    </>
  ) : (
    <>
      {launcherFor(lift, true)}
      {lift.state === 'active' && (
        <div style={doneFooterStyle}>
          <button type="button" onClick={() => onOpenGym(firstOpen(lift))} style={startBtnStyle}>
            {lift.startedAt ? 'Resume Workout' : 'Start Workout'}
          </button>
        </div>
      )}
      {/* Before anything's logged a lift can be switched, or cancelled
          (started by mistake). */}
      {lift.state === 'active' && !liftLogged && (
        <div style={liftLinksStyle}>
          <button type="button" onClick={() => setLiftPicking(true)} style={liftLinkStyle}>Change workout</button>
          {lift.cancel && (
            <button type="button" onClick={() => { lift.cancel?.(); setLiftPicking(false) }} style={{ ...liftLinkStyle, color: RED }}>Cancel workout</button>
          )}
        </div>
      )}
    </>
  )

  // ── Bedtime summary (count or all-done message, shown next to chevron) ─
  const bedtimeAllChecked = hasBedtime && bedtimeItems.every(item => bedtimeChecked.includes(item))
  const bedtimeCount = bedtimeItems.filter(item => bedtimeChecked.includes(item)).length
  const bedtimeSummary = hasBedtime ? (
    <span style={{ fontSize: 12, color: bedtimeAllChecked ? TEAL : 'rgba(255,255,255,0.5)', fontWeight: bedtimeAllChecked ? 600 : 400 }}>
      {bedtimeAllChecked ? 'All done' : `${bedtimeCount} of ${bedtimeItems.length}`}
    </span>
  ) : null

  return (
    <div style={cardOuterStyle}>
      <div style={cardInnerStyle}>
        {/* Shared "ON DECK" header */}
        <div style={cardHeaderStyle}>
          <span style={CARD_TITLE}>On deck</span>
        </div>

        {/* Journal row */}
        {hasJournal && (
          <>
            <SectionRow
              icon={<ActivityIcon type="journal" />}
              title="Journal"
              open={journalExpanded}
              onClick={() => setJournalExpanded(j => !j)}
            />
            {journalExpanded && (
              <JournalScreen
                embedded
                today={today}
                onBack={() => setJournalExpanded(false)}
                onViewHistory={onViewJournalHistory}
                onSave={onJournalSaved}
              />
            )}
          </>
        )}

        {/* Workout row */}
        {hasWorkout && (
          <>
            <SectionRow
              icon={<ActivityIcon type={workoutIconType} />}
              title={workoutTitle}
              open={workoutExpanded}
              onClick={() => setWorkoutExpanded(w => !w)}
            />
            {workoutExpanded && (
              <>
                {isReady ? (
                  <>
                    {showStravaBlock && stravaDataBlock}
                    {strengthStravaBlock}
                    {exerciseList}
                    {workout.isStrength && !hasStravaMatch && (
                      <div style={stravaBlockPadStyle}>
                        <WorkoutLogTagsCard activityType={workout.type} isPreview={isPreview} />
                      </div>
                    )}
                  </>
                ) : (
                  <div style={restHintStyle}>
                    Rest day. Use the menu below to do another day's workout.
                  </div>
                )}
                {/* Footer: combined day-switch / Skip menu (+ Mark Done when ready) */}
                {skipFooter}
              </>
            )}
          </>
        )}

        {/* Lift alongside a run, ride or rest day: started from a plan day
            or blank, logged in gym mode on its own workout. */}
        {lift && (
          <>
            <SectionRow
              icon={<ActivityIcon type="strength" />}
              title="Strength Training"
              right={liftRight}
              open={liftExpanded}
              onClick={() => { setLiftExpanded(o => !o); setLiftPicking(false) }}
            />
            {liftExpanded && liftBody}
          </>
        )}

        {/* Bedtime row */}
        {hasBedtime && (
          <>
            <SectionRow
              icon={<ActivityIcon type="bedtime" />}
              title="Bedtime Routine"
              right={bedtimeSummary}
              open={bedtimeExpanded}
              onClick={() => setBedtimeExpanded(b => !b)}
            />
            {bedtimeExpanded && (
              <div style={bedtimeListStyle}>
                {bedtimeItems.map((item, i) => {
                  const checked = bedtimeChecked.includes(item)
                  const last = i === bedtimeItems.length - 1
                  return (
                    <div
                      key={i}
                      onClick={() => onBedtimeToggle(item)}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 12,
                        padding: '10px 0',
                        borderBottom: last ? 'none' : `0.5px solid ${DIVIDER_COLOR}`,
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{
                        width: 22, height: 22, borderRadius: '50%', flexShrink: 0,
                        border: checked ? 'none' : '1.5px solid rgba(255,255,255,0.22)',
                        background: checked ? TEAL : 'transparent',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        transition: 'all 0.2s',
                      }}>
                        {checked && <svg width="11" height="11" viewBox="0 0 12 12"><path d="M2.5 6 L5 8.5 L9.5 3.5" fill="none" stroke="#000" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>}
                      </div>
                      <div style={{
                        fontSize: 14,
                        color: checked ? '#555' : '#fff',
                        textDecoration: checked ? 'line-through' : 'none',
                      }}>{item}</div>
                    </div>
                  )
                })}
              </div>
            )}
          </>
        )}
      </div>
      {unresolvedToast.tick > 0 && (
        <Toast key={unresolvedToast.tick} message={unresolvedToast.message} />
      )}
    </div>
  )
})
