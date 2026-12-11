import { useState, useCallback } from 'react'
import { fitnessPlanStore } from '../store/fitnessPlanStore'

type CachedPlan = ReturnType<typeof fitnessPlanStore.getPlan>

// The week roll (autoRollIfStale) is not done here: App.syncAll runs it after
// every plan sync — on open and on each return from background — and a roll
// inside a useState initializer mutated the store (and wrote to Supabase)
// from render.
export function usePlan(): [CachedPlan, () => void] {
  const [plan, setPlan] = useState<CachedPlan>(() => fitnessPlanStore.getPlan())

  const refresh = useCallback(() => {
    setPlan(fitnessPlanStore.getPlan())
  }, [])

  return [plan, refresh]
}
