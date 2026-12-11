// ── Catalog items (available for selection) ────────────────────────────────

export interface MetricItem {
  id: string
  name: string
  value: string
  unit: string
  progress: number
  color: string
  hasTarget?: boolean
  /** 'time' = target is minutes (displayed as H:MM), 'score' (default) = numeric score */
  targetType?: 'time' | 'score'
}

export interface BehaviorItem {
  id: string
  name: string
}

export interface ActivityItem {
  id: string
  name: string
  trackDays?: boolean
}

// ── Selected items stored in the plan ──────────────────────────────────────

export interface PlanSelections {
  metrics: MetricItem[]
  behaviors: BehaviorItem[]
  activities: ActivityItem[]
}

// ── Goal types (generated from selections for display) ─────────────────────

export interface DailyMetricDay {
  day: string
  value: number | null
  met: boolean | null
}

export interface DailyMetricGoal {
  id: string
  type: 'daily_metric'
  title: string
  target: number
  daysTarget: number
  daysMet: number
  daily: DailyMetricDay[]
  description: string
}

export interface CumulativeGoal {
  id: string
  type: 'cumulative'
  title: string
  targetValue: string
  targetMinutes: number
  currentValue: string
  currentMinutes: number
  activities: { label: string; value: string }[]
  description: string
}

export interface HabitDay {
  day: string
  status: 'done' | 'missed' | 'upcoming' | 'future'
}

export interface HabitGoal {
  id: string
  type: 'habit'
  title: string
  daysTarget: number
  daysMet: number
  daily: HabitDay[]
}

export interface ActivityDaysDay {
  day: string
  status: 'done' | 'rest' | 'upcoming' | 'future'
}

export interface ActivityDaysGoal {
  id: string
  type: 'activity_days'
  title: string
  daysTarget: number
  daysMet: number
  daily: ActivityDaysDay[]
  description: string
}

export type PlanGoal = DailyMetricGoal | CumulativeGoal | HabitGoal | ActivityDaysGoal

// ── Week snapshot (stored per week) ────────────────────────────────────────

export interface WeekSnapshot {
  weekNumber: number
  label: string
  goals: PlanGoal[]
  progress: number
  selected: PlanSelections
}

// ── Supabase row shape ─────────────────────────────────────────────────────

export interface FitnessPlanRow {
  id: string
  user_id: string
  week_start: string       // YYYY-MM-DD (Monday)
  week_end: string         // YYYY-MM-DD (Sunday)
  week_number: number
  selected_metrics: MetricItem[]
  selected_behaviors: BehaviorItem[]
  selected_activities: ActivityItem[]
  targets: Record<string, number>
  status: 'active' | 'completed'
  goals_snapshot: PlanGoal[] | null
  created_at: string
}

// ── Catalog data ───────────────────────────────────────────────────────────

export const AVAILABLE_METRICS: MetricItem[] = [
  { id: 'm1', name: 'Sleep Consistency', value: '80', unit: 'score', progress: 0.35, color: '#e8a33c', hasTarget: true },
  { id: 'm2', name: 'Daily Steps', value: '7,600', unit: 'steps', progress: 0.4, color: '#e8a33c' },
  { id: 'm3', name: 'Strength Activity Time', value: '0:21', unit: 'hours', progress: 0.3, color: '#e8a33c' },
  { id: 'm4', name: 'Heart Rate Zones 4-5', value: '0:08', unit: 'hours', progress: 0.45, color: '#f87171', hasTarget: true, targetType: 'time' },
  { id: 'm5', name: 'Heart Rate Zones 1-3', value: '1:54', unit: 'hours', progress: 0.5, color: '#60A5FA', hasTarget: true, targetType: 'time' },
  { id: 'm6', name: 'Sleep Performance', value: '79', unit: '%', progress: 0.55, color: 'rgba(255,255,255,0.25)' },
  { id: 'm7', name: 'Day Strain', value: '8.9', unit: '', progress: 0, color: 'rgba(255,255,255,0.25)' },
  { id: 'm8', name: 'Weight', value: '167.1', unit: 'lbs', progress: 0, color: 'rgba(255,255,255,0.25)' },
  { id: 'm9', name: 'Hours of Sleep', value: '7:00', unit: 'hours', progress: 0.7, color: '#2ee67a' },
]

export const AVAILABLE_BEHAVIORS: BehaviorItem[] = [
  { id: 'b1', name: 'Stretching' },
  { id: 'b2', name: 'Meditation' },
  { id: 'b3', name: 'Hydration' },
  { id: 'b4', name: 'Cold Exposure' },
  { id: 'b5', name: 'Journaling' },
  { id: 'b6', name: 'Reading' },
  { id: 'b7', name: 'No Alcohol' },
  { id: 'b8', name: 'Breathwork' },
]

export const GENERIC_ACTIVITIES: ActivityItem[] = [
  { id: 'a-gen-1', name: 'Any Workout', trackDays: true },
  { id: 'a-gen-2', name: 'Strength Training', trackDays: true },
  { id: 'a-gen-3', name: 'Any Recovery Activity' },
]

export const RECENT_ACTIVITIES: ActivityItem[] = [
  { id: 'a-rec-1', name: 'Strength Trainer' },
  { id: 'a-rec-2', name: 'Running' },
]
