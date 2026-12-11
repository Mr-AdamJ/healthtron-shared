import { useState, useEffect } from 'react'
import { PageHeader } from '../components/PageHeader'
import { EightSleepGlyph, SourceBadge } from '../components/dashboard/icons'
import { TEAL, RED, CARD_BG, CARD_BORDER, DIM, MUTED, LABEL } from '../theme'
import { catchUpEightSleep, connectEightSleep, disconnectEightSleep, getEightSleepStatus, type EightStatus } from '../lib/eightSleep'

interface Props {
  onBack: () => void
  /** The catch-up after connecting stored nights; may fire after onBack. */
  onNightsStored?: () => void
}

export function EightSleepConnectScreen({ onBack, onNightsStored }: Props) {
  const [status, setStatus]     = useState<EightStatus | null>(null)
  const [checking, setChecking] = useState(true)
  const [email, setEmail]       = useState('')
  const [password, setPassword] = useState('')
  const [saving, setSaving]     = useState(false)
  const [error, setError]       = useState('')

  useEffect(() => {
    // Live check, not just row presence: the function refreshes the token and
    // calls Eight Sleep, so "Connected" means the API actually answered.
    getEightSleepStatus()
      .then(setStatus)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Status check failed'))
      .finally(() => setChecking(false))
  }, [])

  const connected = !!status?.connected
  const canSubmit = email.includes('@') && password.length > 0 && !saving

  async function connect() {
    if (!canSubmit) return
    setSaving(true)
    setError('')
    try {
      const next = await connectEightSleep(email.trim(), password)
      setStatus(next)
      setEmail('')
      // Fill any nights missed while disconnected; runs in the background,
      // and the sleep views re-read once it stored something — the user may
      // have left this screen by then.
      if (next.connected) {
        void catchUpEightSleep().then(nights => { if (nights) onNightsStored?.() })
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Something went wrong')
    } finally {
      // Never keep the password in state longer than the request.
      setPassword('')
      setSaving(false)
    }
  }

  async function disconnect() {
    try {
      await disconnectEightSleep()
      setStatus({ connected: false })
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to disconnect')
    }
  }

  const acct = status?.account
  const statusLabel = checking ? 'Checking…' : connected ? (status?.healthy === false ? 'Degraded' : 'Connected') : 'Disconnected'
  const statusColor = checking ? DIM : connected && status?.healthy !== false ? TEAL : RED

  return (
    <div style={{ color: "#fff", fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif" }}>
      <PageHeader title="Eight Sleep" onBack={onBack} />
      <div style={{ padding: "12px 16px 0" }}>
        {/* Status card */}
        <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 16, marginBottom: 8 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <SourceBadge state={checking ? 'checking' : connected ? 'connected' : 'disconnected'}>
                {c => <EightSleepGlyph height={18} color={c} />}
              </SourceBadge>
              <div>
                <div style={{ fontSize: 14, fontWeight: 500, color: "#fff" }}>Eight Sleep Pod</div>
                <div style={{ fontSize: 12, color: DIM }}>
                  {acct ? [acct.firstName, acct.side && `${acct.side} side`, acct.timeZone].filter(Boolean).join(' · ') : 'Account login'}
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
        </div>

        {connected && (
          <div onClick={disconnect} style={{
            textAlign: "center", padding: 11, borderRadius: 10, fontSize: 13, fontWeight: 500,
            color: RED, background: "rgba(226,75,74,0.08)", border: "0.5px solid rgba(226,75,74,0.2)",
            cursor: "pointer", marginBottom: 16,
          }}>
            Disconnect
          </div>
        )}

        {!checking && !connected && (
          <>
            <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 16, marginBottom: 8 }}>
              <div style={{ fontSize: 12, color: MUTED, lineHeight: 1.6 }}>
                Sign in with your Eight Sleep app login. Your password is used once to get an access token and is never stored. Eight Sleep has no official API, so this connection may break if they change their app.
              </div>
            </div>

            <div style={{ marginBottom: 8 }}>
              <div style={{ fontSize: 11, letterSpacing: 0.5, color: LABEL, textTransform: "uppercase", marginBottom: 8 }}>
                Eight Sleep login
              </div>
              <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 4, display: "flex", flexDirection: "column", gap: 2 }}>
                <input className="f-in-bare" type="email" value={email} placeholder="Email"
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="username" autoCapitalize="none"
                  style={{ width: "100%", padding: "10px 12px" }} />
                <input className="f-in-bare" type="password" value={password} placeholder="Password"
                  onChange={(e) => setPassword(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') connect() }}
                  autoComplete="current-password"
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
            {saving ? 'Connecting…' : 'Connect'}
          </div>
        )}
      </div>
    </div>
  )
}
