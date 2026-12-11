// Lightweight perf instrumentation. Enabled in dev, or in prod when the user
// sets localStorage.healthtron_perf = '1'. Safe to call in any environment —
// when disabled, all functions are cheap no-ops.

const ENABLED: boolean = (() => {
  if (import.meta.env.DEV) return true
  try {
    return localStorage.getItem('healthtron_perf') === '1'
  } catch {
    return false
  }
})()

export function perfMark(label: string): void {
  if (!ENABLED) return
  console.time(`[perf] ${label}`)
}

export function perfMeasure(label: string): void {
  if (!ENABLED) return
  try {
    console.timeEnd(`[perf] ${label}`)
  } catch {
    // timeEnd throws if the label was never started; ignore.
  }
}

export async function perfTrack<T>(label: string, fn: () => Promise<T>): Promise<T> {
  if (!ENABLED) return fn()
  const start = performance.now()
  try {
    return await fn()
  } finally {
    const ms = (performance.now() - start).toFixed(0)
    console.log(`[perf] ${label}: ${ms}ms`)
  }
}

// Call at the top of a component render; call the returned fn inside a useEffect
// with no deps (runs every commit) to log render+commit duration.
// Also tracks render count so we can spot re-render storms.
const renderCounts = new Map<string, number>()
export function perfRender(label: string): () => void {
  if (!ENABLED) return () => {}
  const start = performance.now()
  const count = (renderCounts.get(label) ?? 0) + 1
  renderCounts.set(label, count)
  return () => {
    const ms = (performance.now() - start).toFixed(1)
    console.log(`[perf] ${label} render #${count}: ${ms}ms`)
  }
}
