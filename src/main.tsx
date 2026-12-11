import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary'
import { finishAccountSwitch } from './lib/accountData'

// A deploy replaces every hashed chunk, so an app opened before it can ask
// for a screen's chunk that no longer exists. Reload once to pick up the new
// build instead of showing the error screen. The timestamp guard stops a
// reload loop if the chunk is missing for some other reason.
window.addEventListener('vite:preloadError', event => {
  const KEY = 'healthtron_chunk_reload_at'
  let last = 0
  try { last = Number(sessionStorage.getItem(KEY) ?? 0) } catch { /* private mode */ }
  if (Date.now() - last < 10_000) return
  try { sessionStorage.setItem(KEY, String(Date.now())) } catch { /* private mode */ }
  event.preventDefault()
  window.location.reload()
})

// Before anything reads its cache: if a different account just signed in,
// set the previous one's data aside.
finishAccountSwitch()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary screenName="App">
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
