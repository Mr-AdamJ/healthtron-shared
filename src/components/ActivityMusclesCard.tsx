// Activity Detail → "Muscles worked": what a swim, ride, run or hike counts
// toward on the muscle charts (lib/activityMuscles), and for swims the
// strokes you swam — Strava doesn't send them, so you tag them here.

import { useEffect, useState } from 'react'
import { BodyMap } from './muscles/BodyMap'
import { PRIMARY_FILL, SECONDARY_FILL } from './muscles/bodyShapes'
import {
  STROKES, STROKE_CATEGORY, activityMuscleSets, isSwim, profilesFor, type ActivityForMuscles,
} from '../lib/activityMuscles'
import { getActivityTagKeys, setActivityTag } from '../lib/activityTags'
import { invalidateActivityLog } from '../lib/exerciseStats'
import { formatSets, muscleLabel } from '../lib/muscles'
import type { StravaActivityDetail } from '../lib/strava'
import { CARD_BG, CARD_BORDER, DIM, LABEL, MUTED, TEAL } from '../theme'

export function ActivityMusclesCard({ activity }: { activity: StravaActivityDetail }) {
  const uid = activity.uid
  const swim = isSwim({ activity_type_id: activity.activity_type_id ?? null, sport_type_raw: activity.sport_type })
  const [strokes, setStrokes] = useState<string[] | null>(swim ? null : [])
  const [saveFailed, setSaveFailed] = useState(false)

  useEffect(() => {
    if (!swim || !uid) return
    let cancelled = false
    getActivityTagKeys(uid).then(keys => {
      if (!cancelled) setStrokes(STROKES.map(s => s.key).filter(k => keys.has(k)))
    })
    return () => { cancelled = true }
  }, [swim, uid])

  const input: ActivityForMuscles = {
    id: uid ?? '',
    local_date: '',
    activity_type_id: activity.activity_type_id ?? null,
    sport_type_raw: activity.sport_type || null,
    duration_s: activity.moving_time_s,
    hr_zones: activity.hr_zones,
    strokes: strokes ?? [],
  }
  const profiles = profilesFor(input)
  const sets = activityMuscleSets(input)
  if (profiles.length === 0) return null

  // Primary anywhere wins over secondary.
  const fills: Record<string, string> = {}
  for (const { profile } of profiles) for (const m of profile.secondary) fills[m] = SECONDARY_FILL
  for (const { profile } of profiles) for (const m of profile.primary) fills[m] = PRIMARY_FILL
  const ranked = [...sets].sort((a, b) => b[1] - a[1])

  async function toggle(key: string) {
    if (!uid || strokes === null) return
    const on = !strokes.includes(key)
    const next = on ? [...strokes, key] : strokes.filter(k => k !== key)
    setStrokes(STROKES.map(s => s.key).filter(k => next.includes(k)))
    setSaveFailed(false)
    const stroke = STROKES.find(s => s.key === key)!
    try {
      await setActivityTag(uid, { key, label: stroke.label, category: STROKE_CATEGORY }, on)
      invalidateActivityLog()
    } catch (err) {
      console.error('stroke tag save failed:', err)
      setStrokes(strokes)
      setSaveFailed(true)
    }
  }

  return (
    <div style={{ background: CARD_BG, border: CARD_BORDER, borderRadius: 16, padding: 16, marginTop: 12 }}>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.5, color: LABEL, marginBottom: 12 }}>MUSCLES WORKED</div>

      {swim && (
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 12, color: MUTED, marginBottom: 8 }}>Strokes you swam</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {STROKES.map(s => {
              const on = !!strokes?.includes(s.key)
              return (
                <button key={s.key} type="button" disabled={strokes === null || !uid} onClick={() => void toggle(s.key)} aria-pressed={on} style={{
                  border: on ? `0.5px solid ${TEAL}` : '0.5px solid rgba(255,255,255,0.12)', borderRadius: 14, padding: '6px 12px',
                  background: on ? 'rgba(93,202,165,0.18)' : 'rgba(255,255,255,0.05)', color: on ? '#fff' : 'rgba(255,255,255,0.75)',
                  font: 'inherit', fontSize: 13, cursor: 'pointer', opacity: strokes === null ? 0.5 : 1,
                }}>{s.label}</button>
              )
            })}
          </div>
          <div style={{ fontSize: 11, color: saveFailed ? '#E24B4A' : DIM, marginTop: 8 }}>
            {saveFailed ? 'Couldn’t save that — try again.' : strokes && strokes.length > 0 ? 'Time is split evenly across the strokes you pick.' : 'None picked — counted as freestyle.'}
          </div>
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
        <BodyMap fills={fills} figureWidth={64} labels={false} />
        <div style={{ flex: 1, minWidth: 0 }}>
          {ranked.slice(0, 7).map(([m, n]) => (
            <div key={m} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', padding: '2px 0' }}>
              <span style={{ fontSize: 13, color: fills[m] === PRIMARY_FILL ? '#fff' : 'rgba(255,255,255,0.7)' }}>{muscleLabel(m)}</span>
              <span style={{ fontSize: 13, color: '#fff', fontVariantNumeric: 'tabular-nums' }}>{formatSets(n)}</span>
            </div>
          ))}
          {ranked.length === 0 && <div style={{ fontSize: 12, color: MUTED }}>Too short to count.</div>}
          <div style={{ fontSize: 10, color: DIM, marginTop: 6, lineHeight: 1.45 }}>
            Estimated sets on the Muscles chart, from time and heart-rate zones.
          </div>
        </div>
      </div>
    </div>
  )
}
