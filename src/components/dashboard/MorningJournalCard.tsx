import { memo, useEffect, useSyncExternalStore } from 'react'
import type { CSSProperties } from 'react'
import { CARD_BG, CARD_BORDER, CARD_TITLE } from '../../theme'
import { JOURNAL_URL, forgetStartedDay, hideUntilTomorrow, show, snapshot, stateFor, subscribe } from '../../lib/morningJournal'

// The Morning Journal card on Today. One tap runs a Shortcut that opens Apple
// Journal (lib/morningJournal has the shortcut and what's kept; its setup
// checklist is in Settings › Morning Journal). It's a plain link, so the
// hand-off is the browser's own navigation: no script touches Journal, and
// nothing comes back.

const ACCENT = '#60A5FA'
const SOFT = 'rgba(255,255,255,0.6)'

const cardStyle: CSSProperties = {
  margin: '8px 16px', background: CARD_BG, border: CARD_BORDER, borderRadius: 16,
  padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: 12,
}
const hiddenCardStyle: CSSProperties = { ...cardStyle, padding: '14px 18px', gap: 6 }
const headRowStyle: CSSProperties = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', minHeight: 20 }
const badgeStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, color: SOFT }
const buttonStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, height: 48,
  borderRadius: 12, background: ACCENT, color: '#0a0a0a', fontSize: 15, fontWeight: 600,
  textDecoration: 'none', WebkitTapHighlightColor: 'transparent',
}
const quietLinkStyle: CSSProperties = {
  alignSelf: 'center', margin: '-6px 0 -8px', padding: '10px 12px', background: 'none', border: 'none',
  font: 'inherit', fontSize: 13, color: 'rgba(255,255,255,0.65)', cursor: 'pointer',
}
const footStyle: CSSProperties = { fontSize: 12, lineHeight: 1.45, color: 'rgba(255,255,255,0.55)' }
const showBtnStyle: CSSProperties = {
  margin: '-10px -4px -10px 0', padding: '10px 4px 10px 8px', background: 'none', border: 'none',
  font: 'inherit', fontSize: 13, fontWeight: 600, color: ACCENT, cursor: 'pointer',
}

const LockIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" />
  </svg>
)
const OutIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M7 17L17 7M9 7h8v8" />
  </svg>
)

interface Props {
  /** Today's date at home (lib/dates), YYYY-MM-DD. */
  today: string
}

export const MorningJournalCard = memo(function MorningJournalCard({ today }: Props) {
  // Re-renders when what's stored changes.
  useSyncExternalStore(subscribe, snapshot)
  useEffect(forgetStartedDay, [])
  const state = stateFor(today)

  if (state === 'hidden') {
    return (
      <section aria-label="Morning journal" style={hiddenCardStyle}>
        <div style={headRowStyle}>
          <span style={CARD_TITLE}>Morning journal</span>
          <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ fontSize: 12, color: SOFT }}>Hidden until tomorrow</span>
            <button type="button" onClick={show} style={showBtnStyle}>Show</button>
          </span>
        </div>
        <span style={{ ...footStyle, color: SOFT }}>HealthTRON can’t see whether you wrote. That’s the privacy. Hiding the card is your call, and it’s remembered on this phone only.</span>
      </section>
    )
  }

  return (
    <section aria-label="Morning journal" style={cardStyle}>
      <div style={headRowStyle}>
        <span style={CARD_TITLE}>Morning journal</span>
        <span style={badgeStyle}><LockIcon />Private</span>
      </div>
      <a href={JOURNAL_URL} style={buttonStyle}>
        Write in Journal
        <OutIcon />
      </a>
      <button type="button" onClick={() => hideUntilTomorrow(today)} style={quietLinkStyle}>Hide until tomorrow</button>
    </section>
  )
})
