import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { PageHeader } from './PageHeader'
import type { LoadedFlag } from '../lib/settingsSync'
import { MUTED, TEAL } from '../theme'

interface Props {
  title: string
  onBack: () => void
  loaded: LoadedFlag
  /** Reads the server's copy and sets `loaded`. A stable function. */
  load: () => Promise<void>
  children: ReactNode
}

/** Holds back a settings screen until this page has read the server's copy.
 *  The screen starts from the device's copy, so on a new device (or one
 *  that's been away) an edit made before the read would save blanks, or old
 *  values, over the real ones. */
export function SettingsGate({ title, onBack, loaded, load, children }: Props) {
  const ready = useSyncExternalStore(loaded.subscribe, loaded.get)
  const [failed, setFailed] = useState(false)

  // App's own sync usually gets there first; this covers one that failed.
  const tryLoad = useCallback(() => {
    load().catch(console.error).finally(() => setFailed(!loaded.get()))
  }, [load, loaded])
  useEffect(() => { if (!loaded.get()) tryLoad() }, [loaded, tryLoad])

  if (ready) return children
  return (
    <div className="screen active">
      <PageHeader title={title} onBack={onBack} />
      <div style={{ padding: '60px 20px', textAlign: 'center', color: MUTED, fontSize: 13, lineHeight: 1.5 }}>
        {failed ? "Couldn't load your settings. Check your connection, then try again." : 'Loading your settings…'}
        {failed && (
          <div onClick={() => { setFailed(false); tryLoad() }} style={{ marginTop: 14, color: TEAL, fontSize: 14, cursor: 'pointer' }}>
            Try again
          </div>
        )}
      </div>
    </div>
  )
}
