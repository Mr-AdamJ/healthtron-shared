import { useState, useEffect, useCallback } from 'react'
import { PageHeader } from '../components/PageHeader'
import { HevyGlyph, SourceBadge } from '../components/dashboard/icons'
import { TEAL, RED, CARD_BG, CARD_BORDER, DIM, MUTED, LABEL } from '../theme'
import { connectHevy, disconnectHevy, getHevyStatus, syncHevy, type HevyStatus } from '../lib/hevy'

interface Props {
  onBack: () => void
}

function ago(iso: string): string {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  if (h < 24) return `${h} h ago`
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

const plural = (n: number | null | undefined, one: string, many = `${one}s`) =>
  n == null ? null : `${n} ${n === 1 ? one : many}`

export function HevyConnectScreen({ onBack }: Props) {
  const [status, setStatus]     = useState<HevyStatus | null>(null)
  const [checking, setChecking] = useState(true)
  const [apiKey, setApiKey]     = useState('')
  const [busy, setBusy]         = useState<'connect' | 'sync' | null>(null)
  const [error, setError]       = useState('')
  const [note, setNote]         = useState('')

  const refresh = useCallback(() => getHevyStatus().then(setStatus), [])

  useEffect(() => {
    // Live check: the function calls Hevy with the saved key, so "Connected"
    // means Hevy actually answered.
    refresh()
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Status check failed'))
      .finally(() => setChecking(false))
  }, [refresh])

  const connected = !!status?.connected
  const canSubmit = apiKey.trim().length >= 30 && busy === null

  async function sync() {
    setBusy('sync')
    setError('')
    setNote('')
    try {
      const r = await syncHevy({ full: true })
      if (r) {
        const changed = r.inserted + r.updated + r.linked + r.deleted
        const added = r.inserted + r.linked
        const parts = [
          added > 0 ? plural(added, 'new workout') : null,
          r.updated > 0 ? `${r.updated} updated` : null,
          r.deleted > 0 ? `${r.deleted} removed` : null,
        ].filter(Boolean)
        setNote(changed > 0 ? `Synced: ${parts.join(', ')}.` : 'Up to date.')
        if (r.more) setNote(n => `${n} More to import — tap Sync now again.`)
        if (r.errors.length) setError(r.errors[0])
      }
      await refresh()
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Sync failed')
    } finally {
      setBusy(null)
    }
  }

  async function connect() {
    if (!canSubmit) return
    setBusy('connect')
    setError('')
    try {
      setStatus(await connectHevy(apiKey.trim()))
      setApiKey('')
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Something went wrong')
      setBusy(null)
      return
    }
    setBusy(null)
    // First import right away: the whole Hevy history.
    await sync()
  }

  async function disconnect() {
    try {
      await disconnectHevy()
      setStatus({ connected: false })
      setNote('')
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to disconnect')
    }
  }

  const acct = status?.account
  const statusLabel = checking ? 'Checking…' : connected ? (status?.healthy === false ? 'Key rejected' : 'Connected') : 'Disconnected'
  const statusColor = checking ? DIM : connected && status?.healthy !== false ? TEAL : RED
  const counts = status?.counts
  const last = status?.last_sync

  return (
    <div style={{ color: "#fff", fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif" }}>
      <PageHeader title="Hevy" onBack={onBack} />
      <div style={{ padding: "12px 16px 0" }}>
        <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 16, marginBottom: 8 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <SourceBadge state={checking ? 'checking' : connected ? 'connected' : 'disconnected'}>
                {c => <HevyGlyph width={19} color={c} />}
              </SourceBadge>
              <div>
                <div style={{ fontSize: 14, fontWeight: 500, color: "#fff" }}>Hevy</div>
                <div style={{ fontSize: 12, color: DIM }}>
                  {acct ? [acct.username && `@${acct.username}`, acct.is_pro ? 'Pro' : null].filter(Boolean).join(' · ') : 'Strength workouts'}
                </div>
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <div style={{ width: 6, height: 6, borderRadius: "50%", background: statusColor }} />
              <span style={{ fontSize: 12, color: statusColor }}>{statusLabel}</span>
            </div>
          </div>
          {status?.message && (
            <div style={{ fontSize: 12, color: RED, marginTop: 10 }}>{status.message}</div>
          )}
          {connected && counts && (
            <div style={{ fontSize: 12, color: MUTED, marginTop: 12, lineHeight: 1.6 }}>
              {[plural(counts.workouts, 'workout'), plural(counts.routines, 'routine'), plural(counts.measurements, 'body measurement')].filter(Boolean).join(' · ')}
              {last && (
                <div style={{ color: last.kind === 'sync_ok' ? DIM : RED }}>
                  Last sync {ago(last.created_at)}{last.kind === 'sync_ok' ? '' : last.kind === 'sync_bad_key' ? ' — key rejected' : ' — had errors'}
                </div>
              )}
            </div>
          )}
        </div>

        {connected && (
          <>
            <div onClick={busy ? undefined : sync} style={{
              textAlign: "center", padding: 12, borderRadius: 12, fontSize: 14, fontWeight: 500,
              color: "#04342C", background: busy ? "rgba(93,202,165,0.3)" : TEAL,
              cursor: busy ? "default" : "pointer", marginBottom: 8,
            }}>
              {busy === 'sync' ? 'Syncing…' : 'Sync now'}
            </div>
            {note && <div style={{ fontSize: 12, color: MUTED, marginBottom: 8, textAlign: 'center' }}>{note}</div>}
            <div onClick={disconnect} style={{
              textAlign: "center", padding: 11, borderRadius: 10, fontSize: 13, fontWeight: 500,
              color: RED, background: "rgba(226,75,74,0.08)", border: "0.5px solid rgba(226,75,74,0.2)",
              cursor: "pointer", marginBottom: 8,
            }}>
              Disconnect
            </div>
            <div style={{ fontSize: 11, color: DIM, lineHeight: 1.5, marginBottom: 16, textAlign: 'center' }}>
              Disconnecting stops new syncs. Workouts already imported stay.
            </div>
          </>
        )}

        {!checking && !connected && (
          <>
            <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 16, marginBottom: 8 }}>
              <div style={{ fontSize: 12, color: MUTED, lineHeight: 1.6 }}>
                Imports your Hevy workouts with every exercise and set, plus your routines and body measurements. Hevy's API needs Hevy Pro. Get your API key at <span style={{ color: '#fff' }}>hevy.com/settings?developer</span> and paste it below. It's stored on the server and never shown again.
              </div>
            </div>

            <div style={{ marginBottom: 8 }}>
              <div style={{ fontSize: 11, letterSpacing: 0.5, color: LABEL, textTransform: "uppercase", marginBottom: 8 }}>
                Hevy API key
              </div>
              <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 4 }}>
                <input className="f-in-bare" type="password" value={apiKey} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                  onChange={(e) => setApiKey(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') connect() }}
                  autoComplete="off" autoCapitalize="none" spellCheck={false}
                  style={{ width: "100%", padding: "10px 12px" }} />
              </div>
            </div>
          </>
        )}

        {error && (
          <div style={{ fontSize: 12, color: RED, marginBottom: 8, textAlign: 'center' }}>{error}</div>
        )}

        {!checking && !connected && (
          <div onClick={canSubmit ? connect : undefined} style={{
            textAlign: "center", padding: 13, borderRadius: 12, fontSize: 14, fontWeight: 500,
            color: "#04342C", cursor: canSubmit ? "pointer" : "default", marginBottom: 8,
            background: canSubmit ? TEAL : "rgba(93,202,165,0.3)",
            opacity: canSubmit ? 1 : 0.5, transition: "background 0.2s",
          }}>
            {busy === 'connect' ? 'Connecting…' : busy === 'sync' ? 'Importing…' : 'Connect'}
          </div>
        )}
      </div>
    </div>
  )
}
