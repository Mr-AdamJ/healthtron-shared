import { useState, useEffect, useCallback, useRef } from 'react'
import {
  backfillStrava,
  disconnectStrava,
  getLatestStravaActivityStart,
  getStravaConnection,
  isStravaConfigured,
  startStravaAuthorization,
  type StravaSyncResult,
} from '../lib/strava'
import { PageHeader } from '../components/PageHeader'
import { SourceBadge, StravaGlyph } from '../components/dashboard/icons'
import { TEAL, RED, AMBER, CARD_BG, CARD_BORDER, DIM, MUTED } from '../theme'

interface Props {
  onBack: () => void
  /** Set by App right after a successful OAuth return: run the history
   *  backfill immediately so the connection proves itself on screen. */
  justConnected?: boolean
  /** Set by App when the OAuth return failed. */
  connectError?: string | null
}

type Status = 'checking' | 'idle' | 'redirecting' | 'connected' | 'error'

/** A backfill always re-checks at least this far back. Stored activities are
 *  skipped server-side before any detail fetch, so the only cost of the wide
 *  window is list calls (one per 100 activities) — cheap insurance against a
 *  gap hiding behind a newer activity. */
const MIN_LOOKBACK_DAYS = 120

function fmtDate(iso: string | null): string {
  if (!iso) return ''
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

export function StravaConnectScreen({ onBack, justConnected, connectError }: Props) {
  const [status, setStatus] = useState<Status>(connectError ? 'error' : 'checking')
  const [athlete, setAthlete] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState(connectError ?? '')
  const [backfill, setBackfill] = useState<{ running: boolean; since: string; totals: StravaSyncResult | null; error?: string } | null>(null)
  const autoRan = useRef(false)

  const runBackfill = useCallback(async () => {
    // Start from whichever is EARLIER: the newest stored Strava activity, or
    // MIN_LOOKBACK_DAYS ago, so reconnecting after a long break imports the
    // whole gap. The floor matters on a RESUME: once
    // the webhook has stored today's activity, "since the newest" alone would
    // start at today and silently skip whatever a rate-limited first run had
    // not reached yet. Sessions already stored by Apple Health / Google Health
    // in the window are adopted in place, not duplicated.
    const floor = Date.now() - MIN_LOOKBACK_DAYS * 86400_000
    const latest = await getLatestStravaActivityStart()
    const since = new Date(Math.min(floor, latest ? new Date(latest).getTime() : floor)).toISOString()
    setBackfill({ running: true, since, totals: null })
    try {
      const totals = await backfillStrava(since, t => setBackfill({ running: true, since, totals: t }))
      setBackfill({ running: false, since, totals })
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'unknown error'
      setBackfill(b => ({ running: false, since, totals: b?.totals ?? null, error: msg }))
    }
  }, [])

  useEffect(() => {
    if (connectError) return
    let cancelled = false
    getStravaConnection().then(id => {
      if (cancelled) return
      setAthlete(id)
      setStatus(id ? 'connected' : 'idle')
      if (id && justConnected && !autoRan.current) {
        autoRan.current = true
        runBackfill()
      }
    }).catch(() => { if (!cancelled) setStatus('idle') })
    return () => { cancelled = true }
  }, [connectError, justConnected, runBackfill])

  async function connect() {
    setStatus('redirecting')
    try {
      await startStravaAuthorization()
    } catch (e) {
      setStatus('error')
      setErrorMsg(e instanceof Error ? e.message : 'Could not start the Strava connection.')
    }
  }

  async function disconnect() {
    const ok = window.confirm(
      'Disconnect Strava? New activities will stop syncing. Your already-synced activity history stays in HealthTRON.',
    )
    if (!ok) return
    try {
      await disconnectStrava()
      setAthlete(null)
      setBackfill(null)
      setStatus('idle')
    } catch (e) {
      setStatus('error')
      setErrorMsg(e instanceof Error ? e.message : 'Could not disconnect.')
    }
  }

  const connected = status === 'connected'
  const statusLabel = status === 'checking' ? 'Checking…' : connected ? 'Connected' : 'Disconnected'
  const statusColor = status === 'checking' ? DIM : connected ? TEAL : RED
  const card = { background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: 16, marginBottom: 8 }
  const primaryBtn = {
    textAlign: 'center' as const, padding: 13, borderRadius: 12, fontSize: 14, fontWeight: 500,
    color: '#04342C', background: TEAL, cursor: 'pointer', marginBottom: 8,
  }
  const t = backfill?.totals

  return (
    <div style={{ color: '#fff', fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif' }}>
      <PageHeader title="Strava" onBack={onBack} />
      <div style={{ padding: '12px 16px 0' }}>
        {/* Status card */}
        <div style={card}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <SourceBadge state={status === 'checking' ? 'checking' : connected ? 'connected' : 'disconnected'}>
                {c => <StravaGlyph size={18} color={c} />}
              </SourceBadge>
              <div>
                <div style={{ fontSize: 14, fontWeight: 500, color: '#fff' }}>Strava</div>
                <div style={{ fontSize: 12, color: DIM }}>OAuth 2.0</div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <div style={{ width: 6, height: 6, borderRadius: '50%', background: statusColor }} />
              <span style={{ fontSize: 12, color: statusColor }}>{statusLabel}</span>
            </div>
          </div>
        </div>

        {(status === 'checking' || status === 'redirecting') && (
          <div style={card}>
            <div style={{ fontSize: 12, color: MUTED, textAlign: 'center' }}>
              {status === 'checking' ? 'Checking connection…' : 'Opening Strava…'}
            </div>
          </div>
        )}

        {connected ? (
          <>
            <div style={card}>
              <div style={{ fontSize: 12, color: MUTED, lineHeight: 1.6 }}>
                Strava is your workout source. Activities sync within seconds of saving, and a nightly check fills in anything missed.
                {athlete && <div style={{ marginTop: 8, color: DIM }}>Athlete ID: {athlete}</div>}
              </div>
            </div>

            {backfill && (
              <div style={card}>
                <div style={{ fontSize: 12, lineHeight: 1.6, color: backfill.error ? RED : backfill.totals?.rate_limited ? AMBER : MUTED }}>
                  {backfill.running
                    ? `Importing activities since ${fmtDate(backfill.since)}…`
                    : backfill.error
                      ? `Import stopped: ${backfill.error}`
                      : t?.rate_limited
                        ? `Paused at Strava's rate limit (15-minute window). Tap "Import history" again in 15 minutes to continue.`
                        : `Import complete since ${fmtDate(backfill.since)}.`}
                  {t && (
                    <div style={{ marginTop: 6, color: DIM }}>
                      {t.inserted} new · {t.adopted} matched to existing workouts
                      {t.excluded > 0 ? ` · ${t.excluded} walks skipped` : ''}
                      {t.through ? ` · through ${fmtDate(t.through)}` : ''}
                      {t.errors.length > 0 ? ` · ${t.errors.length} errors` : ''}
                    </div>
                  )}
                </div>
              </div>
            )}

            {!backfill?.running && (
              <div onClick={runBackfill} style={{
                textAlign: 'center', padding: 11, borderRadius: 10, fontSize: 13, fontWeight: 500,
                color: TEAL, background: 'rgba(93,202,165,0.08)', border: '0.5px solid rgba(93,202,165,0.25)',
                cursor: 'pointer', marginBottom: 8,
              }}>
                Import history
              </div>
            )}

            <div onClick={disconnect} style={{
              textAlign: 'center', padding: 11, borderRadius: 10, fontSize: 13, fontWeight: 500,
              color: RED, background: 'rgba(226,75,74,0.08)', border: '0.5px solid rgba(226,75,74,0.2)',
              cursor: 'pointer', marginBottom: 8,
            }}>
              Disconnect
            </div>
          </>
        ) : status === 'error' ? (
          <>
            <div style={card}>
              <div style={{ fontSize: 12, color: RED, lineHeight: 1.6 }}>Connection failed: {errorMsg}</div>
            </div>
            <div onClick={connect} style={primaryBtn}>Try again</div>
          </>
        ) : status === 'idle' ? (
          <>
            <div style={card}>
              <div style={{ fontSize: 12, color: MUTED, lineHeight: 1.6 }}>
                {isStravaConfigured()
                  ? 'Connect your Strava account to import workouts, runs, heart-rate zones and routes.'
                  : 'Strava isn’t set up in this copy of HealthTRON yet. To add it, open the project in Claude Code and type /setup-healthtron.'}
              </div>
            </div>
            {isStravaConfigured() && <div onClick={connect} style={primaryBtn}>Connect Strava</div>}
          </>
        ) : null}
      </div>
    </div>
  )
}
