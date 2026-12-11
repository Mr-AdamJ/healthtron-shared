import { useRef, useState, type ReactNode } from 'react'
import { ZoneSelect } from '../components/ZoneSelect'
import { deviceZone } from '../lib/dates'
import { GOAL_LABELS, type Goal } from '../store/macroStore'
import { ACTIVITY_LEVELS, SEXES, finishSetup, loadPersonalInfo, type PersonalInfo } from '../store/personalInfo'
import { CARD_BG, CARD_BORDER, MUTED } from '../theme'

// First-time setup, shown once to an account that has no personal details yet
// (App decides). Three short steps, every answer optional, nothing saved until
// the end. All of it can be changed later in Settings.

const BODY = 'rgba(255,255,255,0.68)'
const STEPS = 3

function Row({ label, children, last }: { label: string; children: ReactNode; last?: boolean }) {
  return (
    <label style={{
      display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, minHeight: 48, padding: '0 14px',
      borderBottom: last ? 'none' : '0.5px solid rgba(255,255,255,0.06)',
    }}>
      <span style={{ fontSize: 14, color: 'rgba(255,255,255,0.7)', flexShrink: 0 }}>{label}</span>
      <span style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>{children}</span>
    </label>
  )
}

const Card = ({ children }: { children: ReactNode }) => (
  <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, overflow: 'hidden' }}>{children}</div>
)
const Unit = ({ children }: { children: ReactNode }) => <span style={{ fontSize: 12, color: MUTED }}>{children}</span>
const Note = ({ children }: { children: ReactNode }) => (
  <p style={{ margin: '10px 4px 0', fontSize: 12, lineHeight: 1.5, color: 'rgba(255,255,255,0.55)' }}>{children}</p>
)

export function WelcomeScreen({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState(0)
  const [zone, setZone] = useState(deviceZone)
  const [info, setInfo] = useState<PersonalInfo>(() => ({ ...loadPersonalInfo(), morningJournal: false }))
  const top = useRef<HTMLDivElement>(null)

  const set = (key: keyof PersonalInfo, value: string) => setInfo(prev => ({ ...prev, [key]: value }))
  const go = (to: number) => { setStep(to); top.current?.scrollTo({ top: 0 }) }
  const finish = (skipped: boolean) => { finishSetup(zone, skipped ? null : info); onDone() }

  const number = (key: 'heightFt' | 'heightIn' | 'weightLbs', label: string, max: number, width: number) => (
    <input
      className="fi-input" style={{ width, fontSize: 14 }} type="number" inputMode={key === 'weightLbs' ? 'decimal' : 'numeric'}
      min="0" max={max} aria-label={label} placeholder="—" value={info[key]} onChange={e => set(key, e.target.value)}
    />
  )
  const select = (key: 'biologicalSex' | 'activityLevel' | 'goal', label: string, options: Array<[string, string]>) => (
    <span className="fi-select-wrap">
      <select className="fi-select" style={{ fontSize: 14 }} aria-label={label} value={info[key]} onChange={e => set(key, e.target.value)}>
        {info[key] === '' && <option value="" disabled>Choose…</option>}
        {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
      <span style={{ fontSize: 13, color: 'rgba(255,255,255,0.2)' }}>›</span>
    </span>
  )
  const same = (values: string[]) => values.map((v): [string, string] => [v, v])

  const steps: Array<{ title: string; sub: string; body: ReactNode }> = [
    {
      title: 'Welcome to HealthTRON',
      sub: 'This copy is yours alone. Three quick steps set it up, and you can change every answer later in Settings.',
      body: (
        <>
          <Card>
            <Row label="Your name">
              <input
                className="fi-input" style={{ fontSize: 14 }} placeholder="Optional" aria-label="Your name" autoCapitalize="words"
                autoComplete="given-name" value={info.firstName} onChange={e => set('firstName', e.target.value)}
              />
            </Row>
            <Row label="Home time zone" last><ZoneSelect value={zone} onChange={setZone} /></Row>
          </Card>
          <Note>A new day starts at midnight in this time zone, even while you’re traveling.</Note>
        </>
      ),
    },
    {
      title: 'About you',
      sub: 'Used for your calorie and macro targets and your heart-rate zones. Leave out anything you’d rather not say.',
      body: (
        <>
          <Card>
            <Row label="Date of birth">
              <span className={`fi-date${info.dateOfBirth ? '' : ' empty'}`}>
                <input
                  className="fi-input fi-input-date" style={{ fontSize: 14 }} type="date" aria-label="Date of birth"
                  value={info.dateOfBirth} onChange={e => set('dateOfBirth', e.target.value)}
                />
              </span>
            </Row>
            <Row label="Biological sex">{select('biologicalSex', 'Biological sex', same(SEXES))}</Row>
            <Row label="Height">
              {number('heightFt', 'Height, feet', 8, 28)}<Unit>ft</Unit>
              {number('heightIn', 'Height, inches', 11, 28)}<Unit>in</Unit>
            </Row>
            <Row label="Weight">{number('weightLbs', 'Weight in pounds', 999, 56)}<Unit>lbs</Unit></Row>
            <Row label="Activity level">{select('activityLevel', 'Activity level', same(ACTIVITY_LEVELS))}</Row>
            <Row label="Goal" last>{select('goal', 'Goal', Object.entries(GOAL_LABELS) as Array<[Goal, string]>)}</Row>
          </Card>
          <Note>Your targets need your date of birth, height and weight. Until then, you’ll see sample ones.</Note>
        </>
      ),
    },
    {
      title: 'Your Home screen',
      sub: 'It starts with a daily journal, your workouts and your meals. Make it yours in Settings whenever you like.',
      body: (
        <>
          <Card>
            <div style={{ display: 'flex', alignItems: 'center', gap: 14, padding: 14 }}>
              <div style={{ flex: 1 }}>
                <div id="welcome-mj" style={{ fontSize: 14, fontWeight: 500 }}>Apple Journal button</div>
                <div style={{ fontSize: 12, lineHeight: 1.45, color: BODY, marginTop: 3 }}>
                  iPhone only. It needs a shortcut you make once: Settings › Morning Journal has the steps.
                </div>
              </div>
              <button
                type="button" role="switch" aria-checked={info.morningJournal === true} aria-labelledby="welcome-mj"
                className={`js-toggle${info.morningJournal ? ' on' : ''}`}
                onClick={() => setInfo(prev => ({ ...prev, morningJournal: !prev.morningJournal }))}
              />
            </div>
          </Card>
          <div style={{ margin: '18px 4px 0', fontSize: 13, lineHeight: 1.5, color: BODY, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <span><b style={{ color: '#fff', fontWeight: 600 }}>Journal Setup:</b> choose the questions and answers.</span>
            <span><b style={{ color: '#fff', fontWeight: 600 }}>Bedtime Routine:</b> your evening checklist, shown from 8 PM.</span>
            <span><b style={{ color: '#fff', fontWeight: 600 }}>Workout Planner:</b> what you do on each day of the week.</span>
            <span><b style={{ color: '#fff', fontWeight: 600 }}>Data Sources:</b> connect Strava, Eight Sleep, Hevy or Whoop.</span>
          </div>
        </>
      ),
    },
  ]
  const { title, sub, body } = steps[step]
  const last = step === STEPS - 1

  return (
    <div className="shell" style={{ background: '#111', color: '#fff', fontFamily: 'var(--font)' }}>
      <div ref={top} style={{ flex: 1, overflowY: 'auto', padding: 'calc(var(--safe-top) + 12px) 20px 20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', minHeight: 44 }}>
          {step > 0
            ? <button type="button" onClick={() => go(step - 1)} style={{ ...textBtn, marginLeft: -12 }}>‹ Back</button>
            : <span />}
          <button type="button" onClick={() => finish(true)} style={{ ...textBtn, marginRight: -12 }}>Skip setup</button>
        </div>
        <div role="img" aria-label={`Step ${step + 1} of ${STEPS}`} style={{ display: 'flex', gap: 6, margin: '8px 0 24px' }}>
          {steps.map((s, i) => (
            <span key={s.title} style={{ flex: 1, height: 3, borderRadius: 2, background: i <= step ? 'var(--hi)' : 'rgba(255,255,255,0.12)' }} />
          ))}
        </div>
        <h1 style={{ fontSize: 26, fontWeight: 700, letterSpacing: -0.6, margin: 0 }}>{title}</h1>
        <p style={{ margin: '8px 0 22px', fontSize: 14, lineHeight: 1.5, color: BODY }}>{sub}</p>
        {body}
      </div>
      <div style={{ flexShrink: 0, padding: '12px 20px 28px' }}>
        <button type="button" className="auth-btn" onClick={() => (last ? finish(false) : go(step + 1))}>
          {last ? 'Start using HealthTRON' : 'Continue'}
        </button>
      </div>
    </div>
  )
}

const textBtn = {
  minHeight: 44, padding: '0 12px', background: 'none', border: 'none', font: 'inherit', fontSize: 14,
  color: 'rgba(255,255,255,0.6)', cursor: 'pointer',
} as const
