import { useState, useEffect, useMemo } from 'react'
import { persistUserSettings, clearMacroOverrides, type Goal, GOAL_LABELS } from '../store/macroStore'
import { ACTIVITY_LEVELS, SEXES, loadPersonalInfo, saveHomeZone, savePersonalInfo, type PersonalInfo } from '../store/personalInfo'
import { homeZone } from '../lib/dates'
import { getDefaultZoneBoundaries, estimateMaxHR, type ZoneBoundary } from '../lib/hrZones'
import { PageHeader } from '../components/PageHeader'
import { ZoneSelect } from '../components/ZoneSelect'
import { CARD_BG, CARD_BORDER, LABEL, MUTED } from '../theme'

function formatDOB(dateStr: string): string {
  if (!dateStr) return '—'
  const d = new Date(dateStr + 'T00:00:00')
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

interface Props {
  onBack: () => void
}

/* ── Shared row components ─────────────────────────────────────────── */

function InfoRow({ label, children, last, onClick, required }: {
  label: string
  children: React.ReactNode
  last?: boolean
  onClick?: () => void
  required?: boolean
}) {
  return (
    <div
      onClick={onClick}
      style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        padding: '13px 14px',
        borderBottom: last ? 'none' : '0.5px solid rgba(255,255,255,0.06)',
        cursor: onClick ? 'pointer' : 'default',
      }}
    >
      <span style={{ fontSize: 14, color: 'rgba(255,255,255,0.7)' }}>
        {label}
        {required && <span style={{ color: 'var(--red)', marginLeft: 3, fontSize: 11 }}>*</span>}
      </span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        {children}
      </div>
    </div>
  )
}

function LinkRow({ label, value, onClick, last }: {
  label: string
  value: string
  onClick?: () => void
  last?: boolean
}) {
  return (
    <div
      onClick={onClick}
      style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        padding: '13px 14px', cursor: 'pointer',
        background: 'rgba(255,255,255,0.03)', borderRadius: 10, marginBottom: last ? 0 : 6,
      }}
    >
      <span style={{ fontSize: 14, color: 'rgba(255,255,255,0.7)' }}>{label}</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <span style={{ fontSize: 13, color: MUTED }}>{value}</span>
        <span style={{ fontSize: 13, color: 'rgba(255,255,255,0.2)' }}>›</span>
      </div>
    </div>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ fontSize: 11, letterSpacing: 0.5, color: LABEL, textTransform: 'uppercase', marginBottom: 8, marginTop: 20, padding: '0 4px' }}>
      {children}
    </div>
  )
}

/* ── Main component ────────────────────────────────────────────────── */

export function PersonalInfoScreen({ onBack }: Props) {
  const [initial] = useState(loadPersonalInfo)
  const [info, setInfo] = useState<PersonalInfo>(initial)
  const [zonesOpen, setZonesOpen] = useState(() => initial.hrZoneOverrides !== null)
  const [optionalOpen, setOptionalOpen] = useState(() => {
    const bf = parseFloat(initial.bodyFatPct)
    return !isNaN(bf) && bf > 3 && bf < 65
  })

  const [zone, setHomeZone] = useState(homeZone)

  // Inline editing states
  const [editingField, setEditingField] = useState<string | null>(null)

  function set(key: keyof PersonalInfo, value: string) {
    setInfo(prev => ({ ...prev, [key]: value }))
  }

  // Only what the user changed: opening the screen saves nothing.
  useEffect(() => {
    if (info === initial) return
    savePersonalInfo(info)
  }, [info, initial])

  // Capture "now" at mount so the age calc in useMemo stays pure across
  // concurrent renders. Re-mounting gets a fresh timestamp, which is fine —
  // the user's age only matters to the day.
  const [nowMs] = useState(() => Date.now())

  // Compute formula-based max HR from DOB (always available as fallback)
  const formulaMaxHR = useMemo(() => {
    if (info.dateOfBirth) {
      const age = Math.floor((nowMs - new Date(info.dateOfBirth).getTime()) / 31557600000)
      return estimateMaxHR(age, info.biologicalSex)
    }
    return 190
  }, [info.dateOfBirth, info.biologicalSex, nowMs])

  const bf = parseFloat(info.bodyFatPct)
  const hasBF = !isNaN(bf) && bf > 3 && bf < 65

  // Effective max HR: explicit override if set, otherwise formula
  const explicitMaxHR = parseInt(info.maxHR, 10)
  const hasExplicitMaxHR = !isNaN(explicitMaxHR) && explicitMaxHR > 0
  const maxHR = hasExplicitMaxHR ? explicitMaxHR : formulaMaxHR

  const defaultZones = useMemo(() => getDefaultZoneBoundaries(maxHR), [maxHR])
  const activeZones: ZoneBoundary[] = info.hrZoneOverrides ?? defaultZones

  function setZone(idx: number, field: 'min' | 'max', value: string) {
    const v = parseInt(value, 10)
    if (isNaN(v)) return
    const updated = activeZones.map((z, i) => i === idx ? { ...z, [field]: v } : z)
    setInfo(prev => ({ ...prev, hrZoneOverrides: updated }))
  }

  function resetZones() {
    setInfo(prev => ({ ...prev, hrZoneOverrides: null }))
  }

  const ZONE_COLORS = ['var(--green)', '#60A5FA', 'var(--yellow)', 'var(--orange)', 'var(--red)']
  const ZONE_LABELS = ['Recovery', 'Fat Burn', 'Cardio', 'Hard', 'Peak']

  const missing = {
    firstName:     info.firstName.trim() === '',
    dateOfBirth:   info.dateOfBirth === '',
    biologicalSex: info.biologicalSex === '',
    height:        info.heightFt === '' || info.heightFt === '0',
    weight:        info.weightLbs === '',
  }

  // Display helpers
  const heightDisplay = info.heightFt
    ? `${info.heightFt}${info.heightIn ? ` ft ${info.heightIn} in` : ' ft'}`
    : '—'
  const weightDisplay = info.weightLbs ? `${info.weightLbs} lbs` : '—'
  const maxHRDisplay = hasExplicitMaxHR ? `${maxHR} bpm` : `${maxHR} bpm (est)`
  const bodyFatDisplay = hasBF ? `${info.bodyFatPct}%` : '—'
  return (
    <div className="screen active" id="screen-personal-info">
      <PageHeader title="Personal Information" onBack={onBack} />

      <div style={{ padding: '4px 16px 0' }}>

        {/* ── Identity ──────────────────────────────────────────── */}
        <SectionLabel>Identity</SectionLabel>
        <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, overflow: 'hidden' }}>
          <InfoRow label="Name" required={missing.firstName}>
            {editingField === 'firstName' ? (
              <input
                autoFocus
                className="fi-input"
                value={info.firstName}
                onChange={e => set('firstName', e.target.value)}
                onBlur={() => setEditingField(null)}
                onKeyDown={e => e.key === 'Enter' && setEditingField(null)}
                placeholder="—"
                autoCapitalize="words"
                style={{ textAlign: 'right' }}
              />
            ) : (
              <span
                onClick={() => setEditingField('firstName')}
                style={{ fontSize: 13, fontWeight: 500, color: '#fff', cursor: 'pointer' }}
              >
                {info.firstName || '—'}
              </span>
            )}
          </InfoRow>

          <InfoRow label="Date of birth" required={missing.dateOfBirth}>
            {editingField === 'dateOfBirth' ? (
              <input
                autoFocus
                className="fi-input fi-input-date"
                type="date"
                value={info.dateOfBirth}
                onChange={e => { set('dateOfBirth', e.target.value); setEditingField(null) }}
                onBlur={() => setEditingField(null)}
              />
            ) : (
              <span
                onClick={() => setEditingField('dateOfBirth')}
                style={{ fontSize: 13, fontWeight: 500, color: '#fff', cursor: 'pointer' }}
              >
                {formatDOB(info.dateOfBirth)}
              </span>
            )}
          </InfoRow>

          <InfoRow label="Biological sex" required={missing.biologicalSex}>
            <div className="fi-select-wrap">
              <select
                className="fi-select"
                value={info.biologicalSex}
                onChange={e => set('biologicalSex', e.target.value)}
              >
                <option value="" disabled>Select…</option>
                {SEXES.map(s => <option key={s}>{s}</option>)}
              </select>
              <span style={{ fontSize: 13, color: 'rgba(255,255,255,0.2)' }}>›</span>
            </div>
          </InfoRow>

          <InfoRow label="Activity level">
            <div className="fi-select-wrap">
              <select
                className="fi-select"
                value={info.activityLevel}
                onChange={e => set('activityLevel', e.target.value)}
              >
                {ACTIVITY_LEVELS.map(l => <option key={l}>{l}</option>)}
              </select>
              <span style={{ fontSize: 13, color: 'rgba(255,255,255,0.2)' }}>›</span>
            </div>
          </InfoRow>

          {/* Home, not wherever the phone is: see lib/dates. */}
          <InfoRow label="Time zone" last>
            <ZoneSelect value={zone} onChange={z => { setHomeZone(z); saveHomeZone(z) }} />
          </InfoRow>
        </div>

        {/* ── Body Measurements ─────────────────────────────────── */}
        <SectionLabel>Body measurements</SectionLabel>
        <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, overflow: 'hidden', marginBottom: 8 }}>
          <InfoRow label="Height" required={missing.height}>
            {editingField === 'height' ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <input
                  autoFocus
                  className="fi-input"
                  style={{ width: 26, textAlign: 'right' }}
                  type="number"
                  inputMode="numeric"
                  min="0" max="8"
                  value={info.heightFt}
                  onChange={e => set('heightFt', e.target.value)}
                  onFocus={e => { if (e.target.value === '0') set('heightFt', '') }}
                />
                <span style={{ fontSize: 12, color: MUTED }}>ft</span>
                <input
                  className="fi-input"
                  style={{ width: 26, textAlign: 'right' }}
                  type="number"
                  inputMode="numeric"
                  min="0" max="11"
                  value={info.heightIn}
                  onChange={e => set('heightIn', e.target.value)}
                  onFocus={e => { if (e.target.value === '0') set('heightIn', '') }}
                  onBlur={() => setEditingField(null)}
                />
                <span style={{ fontSize: 12, color: MUTED }}>in</span>
              </div>
            ) : (
              <span
                onClick={() => setEditingField('height')}
                style={{ fontSize: 13, fontWeight: 500, color: '#fff', cursor: 'pointer' }}
              >
                {heightDisplay}
              </span>
            )}
          </InfoRow>

          <InfoRow label="Weight" required={missing.weight}>
            {editingField === 'weight' ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <input
                  autoFocus
                  className="fi-input"
                  style={{ width: 46, textAlign: 'right' }}
                  type="number"
                  inputMode="decimal"
                  min="0"
                  value={info.weightLbs}
                  onChange={e => set('weightLbs', e.target.value)}
                  onBlur={() => setEditingField(null)}
                  onKeyDown={e => e.key === 'Enter' && setEditingField(null)}
                  placeholder="—"
                />
                <span style={{ fontSize: 12, color: MUTED }}>lbs</span>
              </div>
            ) : (
              <span
                onClick={() => setEditingField('weight')}
                style={{ fontSize: 13, fontWeight: 500, color: '#fff', cursor: 'pointer' }}
              >
                {weightDisplay}
              </span>
            )}
          </InfoRow>

          <InfoRow label="Max heart rate" last>
            {editingField === 'maxHR' ? (
              <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <input
                  autoFocus
                  className="fi-input"
                  style={{ width: 46, textAlign: 'right' }}
                  type="number"
                  inputMode="numeric"
                  min="100" max="230"
                  value={info.maxHR}
                  onChange={e => set('maxHR', e.target.value)}
                  onBlur={() => setEditingField(null)}
                  onKeyDown={e => e.key === 'Enter' && setEditingField(null)}
                  placeholder={String(formulaMaxHR)}
                />
                <span style={{ fontSize: 12, color: MUTED }}>bpm</span>
                {hasExplicitMaxHR && (
                  <span
                    onClick={() => { set('maxHR', ''); setEditingField(null) }}
                    style={{ fontSize: 11, color: 'var(--hi)', cursor: 'pointer', whiteSpace: 'nowrap', marginLeft: 4 }}
                  >
                    reset
                  </span>
                )}
              </div>
            ) : (
              <span
                onClick={() => setEditingField('maxHR')}
                style={{ fontSize: 13, fontWeight: 500, color: '#fff', cursor: 'pointer' }}
              >
                {maxHRDisplay}
              </span>
            )}
          </InfoRow>
        </div>

        {/* ── Heart Rate Zones (collapsible link row) ───────────── */}
        <LinkRow
          label="Heart rate zones"
          value={`${maxHR} bpm max`}
          onClick={() => setZonesOpen(o => !o)}
        />

        {zonesOpen && (
          <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, overflow: 'hidden', marginTop: 6, marginBottom: 6 }}>
            {activeZones.map((z, i) => (
              <div key={z.zone} style={{
                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                padding: '10px 14px',
                borderBottom: i < activeZones.length - 1 ? '0.5px solid rgba(255,255,255,0.06)' : 'none',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1 }}>
                  <div style={{
                    width: 8, height: 8, borderRadius: '50%',
                    background: ZONE_COLORS[i], flexShrink: 0,
                  }} />
                  <span style={{ fontSize: 13, color: 'rgba(255,255,255,0.85)', whiteSpace: 'nowrap' }}>
                    Z{z.zone} {ZONE_LABELS[i]}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input
                    className="fi-input"
                    style={{ width: 40, textAlign: 'right' }}
                    type="number"
                    inputMode="numeric"
                    value={z.min}
                    onChange={e => setZone(i, 'min', e.target.value)}
                  />
                  <span style={{ fontSize: 12, color: 'var(--t3)' }}>–</span>
                  {z.max === -1 ? (
                    <span style={{ fontSize: 13, color: 'var(--t2)', width: 40, textAlign: 'right' }}>max</span>
                  ) : (
                    <input
                      className="fi-input"
                      style={{ width: 40, textAlign: 'right' }}
                      type="number"
                      inputMode="numeric"
                      value={z.max}
                      onChange={e => setZone(i, 'max', e.target.value)}
                    />
                  )}
                  <span style={{ fontSize: 12, color: MUTED }}>bpm</span>
                </div>
              </div>
            ))}

            {info.hrZoneOverrides && (
              <div style={{ textAlign: 'center', padding: '8px 14px 12px' }}>
                <span
                  onClick={resetZones}
                  style={{ fontSize: 13, color: 'var(--hi)', cursor: 'pointer' }}
                >
                  Reset to defaults
                </span>
              </div>
            )}
          </div>
        )}

        {/* ── Body Fat & Training (collapsible link row) ────────── */}
        <LinkRow
          label="Body fat & training"
          value={hasBF ? `${info.bodyFatPct}% BF` : 'Optional'}
          onClick={() => setOptionalOpen(o => !o)}
        />

        {optionalOpen && (
          <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, overflow: 'hidden', marginTop: 6, marginBottom: 6 }}>
            <InfoRow label="Body fat %">
              {editingField === 'bodyFatPct' ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <input
                    autoFocus
                    className="fi-input"
                    style={{ width: 46, textAlign: 'right' }}
                    type="number"
                    inputMode="decimal"
                    min="3" max="65"
                    value={info.bodyFatPct}
                    onChange={e => set('bodyFatPct', e.target.value)}
                    onBlur={() => setEditingField(null)}
                    onKeyDown={e => e.key === 'Enter' && setEditingField(null)}
                    placeholder="—"
                  />
                  <span style={{ fontSize: 12, color: MUTED }}>%</span>
                </div>
              ) : (
                <span
                  onClick={() => setEditingField('bodyFatPct')}
                  style={{ fontSize: 13, fontWeight: 500, color: '#fff', cursor: 'pointer' }}
                >
                  {bodyFatDisplay}
                </span>
              )}
            </InfoRow>

            <InfoRow label="Resistance training" last>
              <div className="fi-select-wrap">
                <select
                  className="fi-select"
                  value={info.hasResistance}
                  onChange={e => set('hasResistance', e.target.value)}
                  disabled={!hasBF}
                  style={{ opacity: hasBF ? 1 : 0.35 }}
                >
                  <option value="" disabled>Select…</option>
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                </select>
                <span style={{ fontSize: 13, color: 'rgba(255,255,255,0.2)' }}>›</span>
              </div>
            </InfoRow>
          </div>
        )}

        {/* ── Goal ─────────────────────────────────────────────── */}
        <SectionLabel>Goal</SectionLabel>
        <div style={{ background: CARD_BG, borderRadius: 16, border: CARD_BORDER, overflow: 'hidden' }}>
          <InfoRow label="Goal" last={info.goal !== 'performance'}>
            <div className="fi-select-wrap">
              <select
                className="fi-select"
                value={info.goal}
                onChange={e => {
                  set('goal', e.target.value)
                  clearMacroOverrides()
                  persistUserSettings('macro_targets').catch(console.error)
                }}
              >
                {(Object.entries(GOAL_LABELS) as [Goal, string][]).map(([key, label]) => (
                  <option key={key} value={key}>{label}</option>
                ))}
              </select>
              <span style={{ fontSize: 13, color: 'rgba(255,255,255,0.2)' }}>›</span>
            </div>
          </InfoRow>

          {info.goal === 'performance' && (
            <InfoRow label="Sport type" last>
              <div className="fi-select-wrap">
                <select
                  className="fi-select"
                  value={info.isEndurance}
                  onChange={e => set('isEndurance', e.target.value)}
                  >
                  <option value="no">Strength / power</option>
                  <option value="yes">Endurance</option>
                </select>
                <span style={{ fontSize: 13, color: 'rgba(255,255,255,0.2)' }}>›</span>
              </div>
            </InfoRow>
          )}
        </div>

      </div>

      <div style={{ height: 24 }} />
    </div>
  )
}
