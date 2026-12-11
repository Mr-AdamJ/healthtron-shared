# HealthTRON Smoke Test

Use this checklist before merging any refactor (especially god-component splits). The goal is to catch regressions that TypeScript and linting can't — broken state flow, missing handlers, wrong render conditions.

**How to run**: open the app in dev (`npm run dev`), enable perf logs (`localStorage.setItem('healthtron_perf','1')`), and walk each section. Check an item when you've seen it working. Anything that regresses goes on the PR as a blocker.

---

## Dashboard (`DashboardScreen.tsx`) — home screen

### Header + navigation
- [ ] Hamburger button opens the settings drawer
- [ ] Date header shows today's date
- [ ] Left/right date swipe (week scroller) navigates between days
- [ ] Tapping a past day switches to past-day view
- [ ] "Today" button returns to today view
- [ ] Bottom NavBar: Home / Log Meal / Insights buttons all route correctly

### Nutrition widget
- [ ] Calories total matches sum of logged meals
- [ ] Protein / Carbs / Fat / Fiber rings reflect current totals vs. targets
- [ ] Targets update after saving in Macro Targets settings
- [ ] Formula-based targets (BMR/TDEE) vs. manual targets both render correctly
- [ ] Tapping the nutrition widget expands the meal drawer

### Meals list
- [ ] Meals grouped by type (breakfast, lunch, dinner, snack)
- [ ] Only meal types with entries are shown
- [ ] Tapping a meal opens Meal Result screen
- [ ] FAB "Log Meal" opens the Log Meal flow with camera
- [ ] After logging a meal, dashboard refreshes with the new entry

### Fitness plan widget (Weekly Pulse)
- [ ] Plan name + percentage shows when a plan is active
- [ ] Tapping the widget opens Fitness Plan screen (overview)
- [ ] Goal dots / progress render correctly
- [ ] Empty-state shows correctly when no plan

### Today's workout widget
- [ ] Scheduled workout for today shows its details (exercise list, etc.)
- [ ] "Checked" / "Completed" state persists after tab reload
- [ ] Strava auto-completion: completing a matching activity updates status
- [ ] Workout weights inputs save correctly
- [ ] Skip reason UI works
- [ ] "Recent workouts" link routes to that screen

### Bedtime widget
- [ ] Appears only in the evening window (check `getDashboardWidgetMode`)
- [ ] Items reflect Bedtime Routine settings
- [ ] Checking items persists across reload
- [ ] "All done — sleep well!" shows when every item is checked

### Journal status
- [ ] Week-of-dots reflects journal entries for each day (saved / not)
- [ ] Tapping a dot opens journal for that day
- [ ] Tapping "Journal" label opens today's journal

### Integrations status
- [ ] Oura connection indicator
- [ ] Strava connection indicator
- [ ] Both reflect current connection state after settings changes

### Past-day view
- [ ] Shows correct date's data (meals, workouts, journal)
- [ ] Switching days doesn't bleed state from prior day

---

## Fitness Plan (`FitnessPlanScreen.tsx`)

### Overview mode
- [ ] Current week name + date range shows
- [ ] Goal list renders with per-goal progress
- [ ] Selected metrics / behaviors / activities display
- [ ] Week selector shows past weeks
- [ ] Days-remaining countdown is correct
- [ ] Back button returns to Dashboard

### Edit mode
- [ ] Switching into edit mode loads existing plan
- [ ] Metric selection (add/remove) persists
- [ ] Behavior selection (add/remove) persists
- [ ] Activity selection (add/remove) persists
- [ ] Target inputs save correctly
- [ ] Generate Goals button produces new goal set
- [ ] Save button writes to Supabase + updates Dashboard widget
- [ ] Cancel button exits without saving

---

## Workout Planner (`WorkoutPlannerScreen.tsx`)

- [ ] 7-day workout grid renders
- [ ] Each day's exercises list
- [ ] Add exercise row saves
- [ ] Edit exercise (sets / reps / rest / weight) saves
- [ ] Delete exercise row saves
- [ ] Rest day vs. workout day distinction
- [ ] Save button persists plan to `user_settings.workout_plan`
- [ ] Plan reload on page refresh matches last saved state
- [ ] "Today's workout" widget on Dashboard reflects changes here

---

## Journal (`JournalScreen.tsx`)

- [ ] Sleep Rating selection saves
- [ ] Sleep Location selection saves
- [ ] Sleep Ease selection saves
- [ ] Physical Symptoms (multi-select) saves
- [ ] Sleep Notes (free text) saves
- [ ] Bed Activities (multi-select) saves
- [ ] Digestion / Alcohol / Recharge selections save
- [ ] Supplements (multi-select) saves
- [ ] Custom questions render per Journal Settings
- [ ] Custom answers save into `custom_fields` (or dedicated column if promoted)
- [ ] Save button closes + flashes dashboard dot green
- [ ] View History routes to History screen

---

## Meal logging (`LogMealScreen.tsx` → `MealResultScreen.tsx`)

- [ ] Camera opens from FAB
- [ ] Photo capture flows to analysis (`analyze-meal`)
- [ ] Text description flow uses `analyze-meal-text`
- [ ] AI result renders macros + name + description
- [ ] Edit macros before save works
- [ ] Favorites list renders
- [ ] Selecting a favorite populates the form
- [ ] Build Favorite Meal flow saves a new favorite
- [ ] Save meal writes to `meals` and returns to Dashboard with updated totals
- [ ] Cancel flow doesn't leave orphan data

---

## Settings drawer screens

### First-time setup (a new account only)
- [ ] Shows after the first sign-in, with this device's time zone picked
- [ ] Finish and Skip both lead to Home, and it never shows again
- [ ] An account that already has details never sees it

### Personal Information
- [ ] Name, DOB, sex, height, weight save
- [ ] Changing the time zone changes what Home calls today
- [ ] Activity level save
- [ ] Goals (maintain / lose / gain) save
- [ ] Changes flow through to Macro Targets formula

### Macro Targets
- [ ] Formula-based vs. manual toggle
- [ ] Manual values save
- [ ] Computed values reflect Personal Info

### Journal Setup
- [ ] Default sections toggle on/off
- [ ] Add custom question persists
- [ ] Edit custom question persists
- [ ] Delete custom question removes it
- [ ] Reordering persists

### Bedtime Routine
- [ ] Add item saves
- [ ] Edit item saves
- [ ] Delete item saves
- [ ] Order persists

### Workout Planner — see dedicated section above

### Oura Connect
- [ ] Paste PAT saves to `user_integrations`
- [ ] Revoke clears it
- [ ] Subsequent Oura sync actually pulls data

### Strava Connect
- [ ] "Connect Strava" opens OAuth
- [ ] Post-auth redirect completes + tokens saved
- [ ] Revoke clears tokens
- [ ] Subsequent Strava sync pulls activities

---

## Cross-cutting

### Auth / session
- [ ] First-time login creates `user_settings` row
- [ ] Returning user login syncs without duplicate row
- [ ] Sign Out clears session + returns to AuthScreen
- [ ] Token refresh mid-session doesn't re-trigger sync storm (see throttle)

### Perf budget (with `healthtron_perf=1`)
- [ ] `[perf] syncAll fan-out dispatched` prints ~0–50ms
- [ ] Each individual store sync logs under ~500ms on warm cache
- [ ] `[perf] DashboardScreen render #N` under ~50ms after initial mount
- [ ] Render count during normal idle stays flat (no render storms)

### Error boundary
- [ ] Force a throw in a screen (temporary `throw new Error('test')` in render) — fallback UI appears, "Go back" / "Reload app" buttons work
- [ ] Removing the throw restores normal operation

### Data integrity
- [ ] Refresh the page — all previously-saved data still shows
- [ ] Sign out + sign in — all previously-saved data still shows
- [ ] Switch between `today` and past days — no meal/workout bleed between dates
