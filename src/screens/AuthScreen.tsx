import { useState, useRef } from 'react'
import { supabase } from '../lib/supabase'

type Mode = 'idle' | 'loading' | 'magic_sent'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function AuthScreen({ notice = '' }: { notice?: string }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [mode, setMode] = useState<Mode>('idle')
  const [error, setError] = useState('')
  const [cooldown, setCooldown] = useState(false)
  const cooldownTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  function startCooldown() {
    setCooldown(true)
    if (cooldownTimer.current) clearTimeout(cooldownTimer.current)
    cooldownTimer.current = setTimeout(() => setCooldown(false), 3000)
  }

  function validateEmail(): boolean {
    if (!EMAIL_RE.test(email)) {
      setError('Please enter a valid email address.')
      return false
    }
    return true
  }

  // Map Supabase auth errors to generic strings so we don't leak whether
  // an email exists ("Email not confirmed" / "Signups not allowed" / etc.).
  // Rate-limit errors are passed through so the UI can explain the wait.
  function genericAuthError(msg: string): string {
    if (/rate limit|too many/i.test(msg)) return msg
    return 'Invalid email or password.'
  }

  async function handleSignIn() {
    if (!email || !password) { setError('Enter your email and password.'); return }
    if (!validateEmail()) return
    setError(''); setMode('loading')
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) { setError(genericAuthError(error.message)); setMode('idle'); startCooldown() }
    // On success, App.tsx reacts to onAuthStateChange — no need to navigate manually
  }

  async function handleMagicLink() {
    if (!email) { setError('Enter your email first.'); return }
    if (!validateEmail()) return
    setError(''); setMode('loading')
    const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false } })
    // Always show a generic success message — don't reveal whether the email exists.
    if (error && /rate limit|too many/i.test(error.message)) {
      setError(error.message); setMode('idle'); startCooldown()
    } else {
      setMode('magic_sent')
    }
  }

  function handleKey(e: React.KeyboardEvent) {
    if (e.key === 'Enter') handleSignIn()
  }

  const isDisabled = mode === 'loading' || cooldown

  return (
    <div className="auth-screen">
      <div className="auth-logo">HealthTRON</div>
      <div className="auth-title">Welcome back</div>
      <div className="auth-sub">Sign in to your health dashboard</div>

      <div className="auth-card">
        <div className="auth-field">
          <label>Email</label>
          <input
            className="auth-input"
            type="email"
            placeholder="you@example.com"
            value={email}
            onChange={e => setEmail(e.target.value)}
            onKeyDown={handleKey}
            autoComplete="email"
            autoCapitalize="none"
          />
        </div>
        <div className="auth-field">
          <label>Password</label>
          <input
            className="auth-input"
            type="password"
            placeholder="••••••••"
            value={password}
            onChange={e => setPassword(e.target.value)}
            onKeyDown={handleKey}
            autoComplete="current-password"
          />
        </div>
        <button
          className="auth-btn"
          onClick={handleSignIn}
          disabled={isDisabled}
        >
          {mode === 'loading' ? 'Signing in…' : cooldown ? 'Please wait…' : 'Sign In'}
        </button>
      </div>

      <div className="auth-err">{error || notice}</div>

      {mode === 'magic_sent' ? (
        <div className="auth-magic-sent">✓ Magic link sent — check your email</div>
      ) : (
        <div className="auth-magic" onClick={isDisabled ? undefined : handleMagicLink}>
          Forgot password? <span>Send magic link</span>
        </div>
      )}
    </div>
  )
}
