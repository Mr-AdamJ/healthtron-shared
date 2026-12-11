export type SleepRating = 'Terrible' | 'Poor' | 'Okay' | 'Good' | 'Great'
export type SleepEase = 'Easy' | 'Difficult'
export type Digestion = 'Normal' | 'Gassy' | 'Bloated'
export type AlcoholCount = '0' | '1' | '2' | '3+'
export type Recharge = 'None' | 'Meditation' | '<20 min rest' | '20+ min rest'

// The answers to choose from are each person's own (types/journalSettings), so
// the lists hold any text.
export interface JournalEntry {
  date: string // YYYY-MM-DD
  // Sleep
  sleepRating?: SleepRating
  sleepLocation?: string
  sleepEase?: SleepEase
  physicalSymptoms: string[]
  sleepNotes: string
  // Last Night
  bedActivities: string[]
  digestion?: Digestion
  // Yesterday
  alcohol?: AlcoholCount
  recharge?: Recharge
  supplements: string[]
  // Custom question answers (keyed by question id)
  extras: Record<string, string | string[]>
  // Meta
  savedAt: string // ISO timestamp
}

export function emptyEntry(date: string): JournalEntry {
  return {
    date,
    physicalSymptoms: [],
    sleepNotes: '',
    bedActivities: [],
    supplements: [],
    extras: {},
    savedAt: '',
  }
}
