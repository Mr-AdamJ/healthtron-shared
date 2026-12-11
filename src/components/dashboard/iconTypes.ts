import { STRAVA_MAP } from '../../lib/strava'

// Non-component exports for the dashboard activity icons. Kept out of
// icons.tsx so that file exports only components (react-refresh/
// only-export-components — Fast Refresh can't handle mixed exports).

export type ActivityIconType =
  | 'journal' | 'strength' | 'run' | 'cycling' | 'swimming'
  | 'yoga' | 'cardio' | 'sport' | 'rest' | 'bedtime'

// Canonical activity_type_id → icon. This is the provider-agnostic source of
// truth — activity_type_id is assigned at ingest for EVERY provider — so it is
// the right key for an icon. Prefer this over sportTypeToIconType below.
//
// sportTypeToIconType routes a provider's RAW sport string through STRAVA_MAP,
// which only knows Strava + Apple Health vocabulary. Google Health's humanized
// values ('Running', 'Workout', …) miss, fall to its `default`, and every row
// collapses to the same 'strength' glyph — the bug this replaces.
export function activityTypeIdToIconType(activityTypeId: string | null | undefined): ActivityIconType {
  switch (activityTypeId) {
    case 'run': return 'run'
    case 'cycling': return 'cycling'
    case 'swimming': return 'swimming'
    case 'strength_training': return 'strength'
    case 'yoga_mobility': return 'yoga'
    case 'cardio': return 'cardio'
    case 'sport': return 'sport'
    // 'other' / unmapped → a generic active glyph. 'cardio' is chosen so the
    // icon matches how Training Load already buckets untyped workouts (HR-zone
    // load), keeping the visual and the metric consistent.
    default: return 'cardio'
  }
}

// Legacy raw-sport-string path. Kept ONLY as a fallback for objects that lack
// activity_type_id (stale localStorage caches, preview mocks). New code should
// pass activity_type_id to activityTypeIdToIconType instead.
export function sportTypeToIconType(sportType: string): ActivityIconType {
  const mapped = STRAVA_MAP[sportType]
  if (mapped === 'Strength Training') return 'strength'
  switch (mapped) {
    case 'Run': return 'run'
    case 'Cycling': return 'cycling'
    case 'Swimming': return 'swimming'
    case 'Yoga / Mobility': return 'yoga'
    case 'Cardio': return 'cardio'
    case 'Sport': return 'sport'
    default: return 'strength'
  }
}
