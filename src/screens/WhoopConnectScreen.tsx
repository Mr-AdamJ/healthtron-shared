import { useState, useEffect, useCallback, useRef } from 'react'
import { PageHeader } from '../components/PageHeader'
import { SourceBadge, WhoopGlyph } from '../components/dashboard/icons'
import { TEAL, RED, CARD_BG, CARD_BORDER, DIM, MUTED } from '../theme'
import {
  describeWhoopSync, disconnectWhoop, getWhoopStatus, startWhoopAuthorization, syncWhoop,
  type WhoopStatus,
} from '../lib/whoop'

interface Props {
  onBack: () => void
  /** Set by App right after a successful OAuth return: run the first import
   *  at once so the connection proves itself on screen. */
  justConnected?: boolean
  /** Set by App when the OAuth return failed. */
  connectError?: string | null
}

/** First import and Sync now reach this far back. */
const IMPORT_DAYS = 30

function ago(iso: string): string {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} h ago`
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export function WhoopConnectScreen({ onBack, justConnected, connectError }: Props) {
  const [status, setStatus]     = useState<WhoopStatus | null>(null)
  const [checking, setChecking] = useState(!connectError)
  const [busy, setBusy]         = useState<'connect' | 'sync' | null>(null)
  const [error, setError]       = useState(connectError ?? '')
  const [note, setNote]         = useState('')
  const autoRan = useRef(false)

  const refresh = useCallback(() => getWhoopStatus().then(setStatus), [])

  const sync = useCallback(async () => {
    setBusy('sync')
    setError('')
    setNote('')
    try {
      const r = await syncWhoop({ days: IMPORT_DAYS })
      if (r) {
        setNote(describeWhoopSync(r))
        if (r.errors.length) setError(r.errors[0])
      }
      await refresh()
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Sync failed')
    } finally {
      setBusy(null)
    }
  }, [refresh])

  useEffect(() => {
    if (connectError) return
    let cancelled = false
    // Live check: the function calls Whoop with the saved tokens, so
    // "Connected" means Whoop actually answered.
    refresh()
      .then(() => {
        if (!cancelled && justConnected && !autoRan.current) {
          autoRan.current = true
          return sync()
        }
      })
      .catch((e: unknown) => { if (!cancelled) setError(e instanceof Error ? e.message : 'Status check failed') })
      .finally(() => { if (!cancelled) setChecking(false) })
    return () => { cancelled = true }
  }, [connectError, justConnected, refresh, sync])

  async function connect() {
    setBusy('connect')
    setError('')
    try {
      await startWhoopAuthorization()
      // The page is leaving for Whoop's sign-in.
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Could not start the Whoop connection.')
      setBusy(null)
    }
  }

  async function disconnect() {
    const ok = window.confirm('Disconnect Whoop? New workouts will stop syncing. Workouts already imported stay in HealthTRON.')
    if (!ok) return
    try {
      await disconnectWhoop()
      setStatus({ connected: false })
      setNote('')
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to disconnect')
    }
  }

  const connected = !!status?.connected
  const healthy = connected && status?.healthy !== false
  const statusLabel = checking ? 'Checking…' : connected ? (healthy ? 'Connected' : 'Sign-in expired') : 'Disconnected'
  const statusColor = checking ? DIM : healthy ? TEAL : RED
  const card = { background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 16, marginBottom: 8 }
  const primaryBtn = (enabled: boolean) => ({
    textAlign: 'center' as const, padding: 13, borderRadius: 12, fontSize: 14, fontWeight: 500,
    color: '#04342C', background: enabled ? TEAL : 'rgba(93,202,165,0.3)',
    cursor: enabled ? 'pointer' : 'default', marginBottom: 8,
  })
  const workouts = status?.counts?.workouts
  const last = status?.last_sync
  const lastOk = !!last && ['sync_ok', 'webhook_processed'].includes(last.kind)

  return (
    <div style={{ color: '#fff', fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif' }}>
      <PageHeader title="Whoop" onBack={onBack} />
      <div style={{ padding: '12px 16px 0' }}>
        <div style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <SourceBadge state={checking ? 'checking' : connected ? 'connected' : 'disconnected'}>
                {c => <WhoopGlyph width={19} color={c} />}
              </SourceBadge>
              <div>
                <div style={{ fontSize: 14, fontWeight: 500, color: '#fff' }}>Whoop</div>
                <div style={{ fontSize: 12, color: DIM }}>
                  {status?.profile?.first_name ? `${status.profile.first_name}’s band` : 'Heart-rate band'}
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <div style={{ width: 6, height: 6, borderRadius: '50%', background: statusColor }} />
              <span style={{ fontSize: 12, color: statusColor }}>{statusLabel}</span>
            </div>
          </div>
          {status?.message && <div style={{ fontSize: 12, color: RED, marginTop: 10 }}>{status.message}</div>}
          {connected && (workouts != null || last) && (
            <div style={{ fontSize: 12, color: MUTED, marginTop: 12, lineHeight: 1.6 }}>
              {workouts != null && plural(workouts, 'Whoop workout')}
              {last && (
                <div style={{ color: lastOk ? DIM : RED }}>
                  Last sync {ago(last.created_at)}{lastOk ? '' : last.kind.includes('auth') ? ' — sign-in expired' : ' — had errors'}
                </div>
              )}
            </div>
          )}
        </div>

        {checking && (
          <div style={card}>
            <div style={{ fontSize: 12, color: MUTED, textAlign: 'center' }}>Checking connection…</div>
          </div>
        )}

        {connected && healthy && (
          <>
            <div style={card}>
              <div style={{ fontSize: 12, color: MUTED, lineHeight: 1.6 }}>
                Workouts arrive a few minutes after Whoop scores them. A swim or lift on the Whoop shows up on its own, with Whoop’s heart rate, calories, strain and zones. If another device recorded the same session (your Apple Watch through Strava), that workout stays as it is and Whoop’s strain is added. A Hevy log of the same lift becomes one workout, with Hevy’s sets and Whoop’s heart rate.
              </div>
            </div>
            <div onClick={busy ? undefined : sync} style={primaryBtn(!busy)}>
              {busy === 'sync' ? 'Syncing…' : 'Sync now'}
            </div>
            {note && <div style={{ fontSize: 12, color: MUTED, marginBottom: 8, textAlign: 'center' }}>{note}</div>}
          </>
        )}

        {!checking && (!connected || !healthy) && (
          <>
            {!connected && (
              <div style={card}>
                <div style={{ fontSize: 12, color: MUTED, lineHeight: 1.6 }}>
                  Connect Whoop to import the workouts you wear it for, with Whoop’s heart rate, calories, strain and heart-rate zones. You’ll sign in on Whoop’s site and come back here.
                </div>
              </div>
            )}
            <div onClick={busy ? undefined : connect} style={primaryBtn(!busy)}>
              {busy === 'connect' ? 'Opening Whoop…' : connected ? 'Connect again' : 'Connect Whoop'}
            </div>
          </>
        )}

        {error && <div style={{ fontSize: 12, color: RED, marginBottom: 8, textAlign: 'center' }}>{error}</div>}

        {connected && (
          <>
            <div onClick={disconnect} style={{
              textAlign: 'center', padding: 11, borderRadius: 10, fontSize: 13, fontWeight: 500,
              color: RED, background: 'rgba(226,75,74,0.08)', border: '0.5px solid rgba(226,75,74,0.2)',
              cursor: 'pointer', marginBottom: 8,
            }}>
              Disconnect
            </div>
            <div style={{ fontSize: 11, color: DIM, lineHeight: 1.5, marginBottom: 16, textAlign: 'center' }}>
              Disconnecting stops new syncs. Workouts already imported stay.
            </div>
          </>
        )}
      </div>
    </div>
  )
}
