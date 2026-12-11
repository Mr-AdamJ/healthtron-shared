import { useState, useEffect } from 'react'
import { supabase, getUserId } from '../lib/supabase'
import { PageHeader } from '../components/PageHeader'
import { SourceBadge } from '../components/dashboard/icons'
import { TEAL, RED, CARD_BG, CARD_BORDER, DIM, MUTED, LABEL } from '../theme'

interface Props {
  onBack: () => void
}

export function OuraConnectScreen({ onBack }: Props) {
  const [token, setToken]       = useState('')
  const [saved, setSaved]       = useState(false)
  const [saving, setSaving]     = useState(false)
  const [connected, setConnected] = useState(false)
  const [checking, setChecking] = useState(true)
  const [error, setError]       = useState('')

  useEffect(() => {
    // Check if an Oura token is already stored. Row presence only: the token
    // itself is write-only from the browser (column grants, migration
    // 20260926020000) — sync-oura reads it server-side.
    getUserId().then(async userId => {
      if (!userId) return
      const { data } = await supabase
        .from('user_integrations')
        .select('service')
        .eq('user_id', userId)
        .eq('service', 'oura')
        .maybeSingle()
      if (data) setConnected(true)
    }).finally(() => setChecking(false))
  }, [])

  async function save() {
    const t = token.trim()
    if (!t) return
    setSaving(true)
    setError('')
    try {
      if (!await getUserId()) throw new Error('Not signed in')

      // Through an RPC, not an upsert: the browser has no write access to the
      // token columns, and an upsert can't work under column grants anyway
      // (see migration 20260926020000). The function writes only the
      // caller's own row.
      const { error: dbErr } = await supabase.rpc('set_oura_token', { p_token: t })
      if (dbErr) throw dbErr

      setConnected(true)
      setSaved(true)
      setToken('')
      setTimeout(() => setSaved(false), 3000)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Something went wrong')
    } finally {
      setSaving(false)
    }
  }

  async function disconnect() {
    try {
      const userId = await getUserId()
      if (!userId) return
      const { error: dbErr } = await supabase
        .from('user_integrations')
        .delete()
        .eq('user_id', userId)
        .eq('service', 'oura')
      if (dbErr) throw dbErr
      setConnected(false)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to disconnect')
    }
  }

  const statusLabel = checking ? 'Checking…' : connected ? 'Connected' : 'Disconnected'
  const statusColor = checking ? DIM : connected ? TEAL : RED

  return (
    <div style={{ color: "#fff", fontFamily: "-apple-system, BlinkMacSystemFont, sans-serif" }}>
      <PageHeader title="Oura" onBack={onBack} />
      <div style={{ padding: "12px 16px 0" }}>
        {/* Status card */}
        <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 16, marginBottom: 8 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {/* Oura icon */}
              <SourceBadge state={checking ? 'checking' : connected ? 'connected' : 'disconnected'}>
                {c => (
                  <svg width="18" height="18" viewBox="0 0 250 250" fill="none" aria-hidden="true">
                    <path fill={c} fillRule="evenodd" d="M170.662 18H81.727v19.455h88.935V18Zm43.078 125.76c0 48.733-39.506 88.24-88.24 88.24-48.734 0-88.24-39.507-88.24-88.24 0-48.734 39.506-88.24 88.24-88.24 48.734 0 88.24 39.506 88.24 88.24Zm-18.065 0c0 38.757-31.418 70.175-70.175 70.175s-70.175-31.418-70.175-70.175S86.743 73.585 125.5 73.585s70.175 31.418 70.175 70.175Z" clipRule="evenodd"/>
                  </svg>
                )}
              </SourceBadge>
              <div>
                <div style={{ fontSize: 14, fontWeight: 500, color: "#fff" }}>Oura Ring</div>
                <div style={{ fontSize: 12, color: DIM }}>Personal access token</div>
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <div style={{ width: 6, height: 6, borderRadius: "50%", background: statusColor }} />
              <span style={{ fontSize: 12, color: statusColor }}>{statusLabel}</span>
            </div>
          </div>
        </div>

        {/* Connected actions */}
        {connected && (
          <div onClick={disconnect} style={{
            textAlign: "center", padding: 11, borderRadius: 10, fontSize: 13, fontWeight: 500,
            color: RED, background: "rgba(226,75,74,0.08)", border: "0.5px solid rgba(226,75,74,0.2)",
            cursor: "pointer", marginBottom: 16,
          }}>
            Disconnect
          </div>
        )}

        {/* Instructions */}
        <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 16, marginBottom: 8 }}>
          <div style={{ fontSize: 12, color: MUTED, lineHeight: 1.6 }}>
            Generate a Personal Access Token at <span style={{ color: TEAL }}>cloud.ouraring.com/personal-access-tokens</span> and paste it below. Your token is stored securely and never shared.
          </div>
        </div>

        {/* Token input */}
        <div style={{ marginBottom: 8 }}>
          <div style={{ fontSize: 11, letterSpacing: 0.5, color: LABEL, textTransform: "uppercase", marginBottom: 8 }}>
            {connected ? "Update token" : "Enter token"}
          </div>
          <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 4 }}>
            <input className="f-in-bare" type="password" value={token} placeholder="Paste your Oura PAT here"
              onChange={(e) => setToken(e.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              style={{ width: "100%", padding: "10px 12px" }} />
          </div>
        </div>

        {/* Error message */}
        {error && (
          <div style={{ fontSize: 12, color: RED, marginBottom: 8, textAlign: 'center' }}>{error}</div>
        )}

        {/* Save button */}
        <div onClick={!token.trim() || saving ? undefined : save} style={{
          textAlign: "center", padding: 13, borderRadius: 12, fontSize: 14, fontWeight: 500,
          color: "#04342C", cursor: (token.trim() && !saving) ? "pointer" : "default", marginBottom: 8,
          background: saved ? "rgba(93,202,165,0.3)" : (token.trim() && !saving) ? TEAL : "rgba(93,202,165,0.3)",
          opacity: (token.trim() && !saving) || saved ? 1 : 0.5, transition: "background 0.2s",
        }}>
          {saving ? 'Saving…' : saved ? "Saved ✓" : "Save token"}
        </div>
      </div>
    </div>
  )
}
