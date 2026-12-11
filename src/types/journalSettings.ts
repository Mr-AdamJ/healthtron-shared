export type QuestionType = 'single-select' | 'multi-select' | 'text'

export type ColorMode =
  | 'none'           // all 'on' (blue) when selected
  | 'scale-5'        // Terrible→Great: on-r on-o on-y on-g on
  | 'good-bad-2'     // first=on-g, second=on-r
  | 'good-bad-3'     // first=on-g, rest=on-r
  | 'alcohol-4'      // 0→3+: on-g on-y on-o on-r
  | 'none-green'     // first option=green, rest=red (replaces exclusive-green)

export interface QuestionConfig {
  id: string
  label: string
  type: QuestionType
  options?: string[]
  colorMode?: ColorMode
  optionColors?: Record<string, 'g' | 'r'>  // per-option color overrides (e.g. Reading=g, ScreenTime=r)
  disabledOptions?: string[] // options hidden from the journal entry form
  placeholder?: string       // for text type
  enabled: boolean
  builtIn?: boolean          // built-in questions can be disabled/edited but not deleted
}

export interface SectionConfig {
  id: string
  label: string
  questions: QuestionConfig[]
  enabled: boolean
  builtIn?: boolean
}

export interface JournalSettings {
  sections: SectionConfig[]
}

// A starting point for a new account, saved to it on the first open. Everyone
// changes it in Settings › Journal Setup, so keep it to what suits anyone.
export const DEFAULT_JOURNAL_SETTINGS: JournalSettings = {
  sections: [
    {
      id: 'sleep',
      label: 'Sleep',
      builtIn: true,
      enabled: true,
      questions: [
        {
          id: 'sleepRating',
          label: 'How did you sleep',
          type: 'single-select',
          options: ['Terrible', 'Poor', 'Okay', 'Good', 'Great'],
          colorMode: 'scale-5',
          enabled: true,
          builtIn: true,
        },
        {
          id: 'sleepLocation',
          label: 'Where?',
          type: 'single-select',
          options: ['Home', 'Other'],
          colorMode: 'none',
          enabled: true,
          builtIn: true,
        },
        {
          id: 'sleepEase',
          label: 'Ease of falling asleep',
          type: 'single-select',
          options: ['Easy', 'Difficult'],
          colorMode: 'good-bad-2',
          enabled: true,
          builtIn: true,
        },
        {
          id: 'physicalSymptoms',
          label: 'Physical symptoms',
          type: 'multi-select',
          options: ['None', 'Headache', 'Neck Pain', 'Back Pain', 'Sore Muscles', 'Other'],
          colorMode: 'none-green',
          enabled: true,
          builtIn: true,
        },
        {
          id: 'sleepNotes',
          label: 'Notes',
          type: 'text',
          placeholder: 'e.g. Woke at 3am…',
          enabled: true,
          builtIn: true,
        },
      ],
    },
    {
      id: 'lastNight',
      label: 'Last Night',
      builtIn: true,
      enabled: true,
      questions: [
        {
          id: 'bedActivities',
          label: 'Before bed activities',
          type: 'multi-select',
          options: ['Nothing', 'Reading', 'TV Time', 'Phone', 'Shower', 'Stretching', 'Meditation'],
          colorMode: 'none',
          enabled: true,
          builtIn: true,
        },
        {
          id: 'digestion',
          label: 'Digestion before bed',
          type: 'single-select',
          options: ['Normal', 'Gassy', 'Bloated'],
          colorMode: 'good-bad-3',
          enabled: true,
          builtIn: true,
        },
      ],
    },
    {
      id: 'yesterday',
      label: 'Yesterday',
      builtIn: true,
      enabled: true,
      questions: [
        {
          id: 'alcohol',
          label: 'Alcohol',
          type: 'single-select',
          options: ['0', '1', '2', '3+'],
          colorMode: 'alcohol-4',
          enabled: true,
          builtIn: true,
        },
        {
          id: 'recharge',
          label: 'Midday recharge',
          type: 'single-select',
          options: ['None', 'Meditation', '<20 min rest', '20+ min rest'],
          colorMode: 'none',
          enabled: true,
          builtIn: true,
        },
        {
          id: 'supplements',
          label: 'Supplements',
          type: 'multi-select',
          options: ['Multivitamin', 'Vitamin D', 'Omega-3', 'Magnesium', 'Creatine', 'Protein Powder'],
          colorMode: 'none',
          enabled: true,
          builtIn: true,
        },
      ],
    },
  ],
}
