import { useState, useSyncExternalStore } from 'react'
import type { CSSProperties } from 'react'
import { PageHeader } from '../components/PageHeader'
import { CARD_BG, CARD_BORDER } from '../theme'
import { userSettingsLoaded } from '../store/macroStore'
import { loadPersonalInfo, savePersonalInfo, showsMorningJournal } from '../store/personalInfo'
import { JOURNAL_URL, SETUP_STEPS, readSetup, writeSetup, type SetupStepId, type SetupTicks } from '../lib/morningJournal'

// Settings › Morning Journal: the four things to do once so the Today card's
// button works and the journal stays private. Ticks live on this phone only;
// whether the card shows at all is saved with the account.

const ACCENT = '#60A5FA'
const BODY = 'rgba(255,255,255,0.68)'

const stepStyle: CSSProperties = {
  background: CARD_BG, border: CARD_BORDER, borderRadius: 16, padding: 14,
  display: 'flex', gap: 12, alignItems: 'flex-start',
}
const tickBtnStyle: CSSProperties = {
  flexShrink: 0, width: 44, height: 44, margin: '-6px 0 -6px -6px', border: 'none', background: 'transparent',
  padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
}
const doneDotStyle: CSSProperties = {
  width: 28, height: 28, borderRadius: 14, background: ACCENT, color: '#0a0a0a',
  display: 'flex', alignItems: 'center', justifyContent: 'center',
}
const todoDotStyle: CSSProperties = {
  width: 28, height: 28, boxSizing: 'border-box', borderRadius: 14, border: '1.5px solid rgba(255,255,255,0.45)',
  color: 'rgba(255,255,255,0.8)', fontSize: 13, fontWeight: 600,
  display: 'flex', alignItems: 'center', justifyContent: 'center',
}
const tryStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'center', height: 48, borderRadius: 12,
  background: ACCENT, color: '#0a0a0a', fontSize: 15, fontWeight: 600, textDecoration: 'none',
}

/** Saved with the personal details, so it only shows once the account's copy
 *  of those has been read: saving sooner could put blanks over them. */
function ShowOnHome() {
  const [shown, setShown] = useState(showsMorningJournal)
  const toggle = () => {
    setShown(!shown)
    savePersonalInfo({ ...loadPersonalInfo(), morningJournal: !shown })
  }
  return (
    <div style={{ ...stepStyle, alignItems: 'center', justifyContent: 'space-between', margin: '4px 0' }}>
      <span id="mj-shown" style={{ fontSize: 15, fontWeight: 600 }}>Show the button on Home</span>
      <button
        type="button" role="switch" aria-checked={shown} aria-labelledby="mj-shown"
        className={`js-toggle${shown ? ' on' : ''}`} onClick={toggle}
      />
    </div>
  )
}

interface Props {
  onBack: () => void
}

export function MorningJournalSetupScreen({ onBack }: Props) {
  const [ticks, setTicks] = useState<SetupTicks>(readSetup)
  const settingsRead = useSyncExternalStore(userSettingsLoaded.subscribe, userSettingsLoaded.get)
  const done = SETUP_STEPS.filter(s => ticks[s.id]).length

  const toggle = (id: SetupStepId) => {
    const next = { ...ticks, [id]: !ticks[id] }
    setTicks(next)
    writeSetup(next)
  }

  return (
    <div style={{ color: '#fff', fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif' }}>
      <PageHeader title="Morning Journal" onBack={onBack} />
      <div style={{ padding: '12px 16px 0', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <p style={{ margin: '0 4px', fontSize: 13, lineHeight: 1.45, color: BODY }}>
          Your journal lives in Apple Journal, encrypted so only you can read it. HealthTRON just opens it. Four things to do once:
        </p>
        {settingsRead && <ShowOnHome />}
        <span style={{ margin: '0 4px 4px', fontSize: 12, color: 'rgba(255,255,255,0.6)' }}>{done} of {SETUP_STEPS.length} done</span>

        {SETUP_STEPS.map((step, i) => {
          const isDone = !!ticks[step.id]
          return (
            <div key={step.id} style={stepStyle}>
              <button
                type="button"
                onClick={() => toggle(step.id)}
                aria-label={`${isDone ? 'Mark not done' : 'Mark done'}: ${step.title}`}
                aria-pressed={isDone}
                style={tickBtnStyle}
              >
                {isDone ? (
                  <span style={doneDotStyle}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10" /></svg>
                  </span>
                ) : (
                  <span style={todoDotStyle}>{i + 1}</span>
                )}
              </button>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
                <span style={{ fontSize: 15, fontWeight: 600 }}>{step.title}</span>
                <span style={{ fontSize: 13, lineHeight: 1.45, color: BODY }}>{step.body}</span>
              </div>
            </div>
          )
        })}

        <a href={JOURNAL_URL} style={{ ...tryStyle, marginTop: 8 }}>
          Try it now
        </a>
        <span style={{ textAlign: 'center', fontSize: 12, color: 'rgba(255,255,255,0.6)', marginBottom: 24 }}>
          Your ticks are saved on this phone only.
        </span>
      </div>
    </div>
  )
}
