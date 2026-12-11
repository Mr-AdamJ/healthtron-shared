import { useEffect, useState } from 'react'
import {
  getTagDefinitions,
  getWorkoutLogTagKeys,
  setWorkoutLogTag,
  type AvailableTag,
} from '../../lib/activityTags'
import { TEAL, LABEL, CARD_BG, CARD_BORDER } from '../../theme'
import { readLast, writeLast } from '../../lib/lastValue'
import { getHomeDateStr } from '../../lib/dates'

/** NOTES tag picker for workouts that aren't tied to a Strava activity
 *  (primarily strength sessions). Reads/writes against the workout_logs
 *  row for today via activity_tags.workout_log_id; the row is created
 *  lazily on first toggle.
 *
 *  `activityType` is the scheduled-activity vocabulary value used to (a)
 *  filter the catalog to scope-relevant pills and (b) seed the
 *  activity_type column when the workout_logs row is first created.
 *
 *  `isPreview` (default false) skips the active-set fetch and all DB writes
 *  so the `?preview=…` flows can demonstrate toggling locally without
 *  creating a real workout_logs row or persisting tag selections. */
export function WorkoutLogTagsCard({ activityType, isPreview = false }: { activityType: string; isPreview?: boolean }) {
  // The pills and today's selection show from their last stored copies at
  // once (the card otherwise popped in after two or three round trips); the
  // fetches below replace them. Keys: the sport for the catalog, the day +
  // sport for the selection.
  const activeKey = `${getHomeDateStr()}|${activityType}`
  const [tags, setTags] = useState<AvailableTag[]>(() => readLast<AvailableTag[]>('tag_catalog', activityType) ?? [])
  const [active, setActive] = useState<Set<string>>(() =>
    new Set(isPreview ? [] : readLast<string[]>('tag_selection', activeKey) ?? []))
  const [pending, setPending] = useState<Set<string>>(new Set())

  useEffect(() => {
    let cancelled = false
    getTagDefinitions(activityType)
      .then(defs => {
        writeLast('tag_catalog', activityType, defs)
        if (!cancelled) setTags(defs)
      })
      .catch(err => { if (!cancelled) console.error('tag catalog load failed:', err) })

    // Preview mode: no workout_logs row exists for the synthetic state, so
    // skip the active-set query and let toggles be local-only.
    if (isPreview) return () => { cancelled = true }

    getWorkoutLogTagKeys(activityType)
      .then(s => {
        writeLast('tag_selection', activeKey, [...s])
        if (!cancelled) setActive(s)
      })
      .catch(err => { if (!cancelled) console.error('workout_log tags load failed:', err) })
    return () => { cancelled = true }
  }, [activityType, activeKey, isPreview])

  function toggle(tag: AvailableTag) {
    if (pending.has(tag.key)) return
    const wasActive = active.has(tag.key)
    const willBeActive = !wasActive

    setActive(prev => {
      const next = new Set(prev)
      if (willBeActive) next.add(tag.key); else next.delete(tag.key)
      return next
    })

    if (isPreview) return

    setPending(prev => new Set(prev).add(tag.key))
    setWorkoutLogTag(activityType, tag, willBeActive)
      .then(() => {
        const stored = new Set(readLast<string[]>('tag_selection', activeKey) ?? [])
        if (willBeActive) stored.add(tag.key); else stored.delete(tag.key)
        writeLast('tag_selection', activeKey, [...stored])
      })
      .catch(err => {
        console.error('workout_log tag toggle failed:', err)
        setActive(prev => {
          const next = new Set(prev)
          if (willBeActive) next.delete(tag.key); else next.add(tag.key)
          return next
        })
      })
      .finally(() => {
        setPending(prev => {
          const next = new Set(prev)
          next.delete(tag.key)
          return next
        })
      })
  }

  if (tags.length === 0) return null

  return (
    <div style={{
      background: CARD_BG, borderRadius: 16, border: CARD_BORDER,
      padding: 16, marginBottom: 12,
    }}>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.5, color: LABEL, marginBottom: 10 }}>
        NOTES
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {tags.map(tag => {
          const on = active.has(tag.key)
          const busy = pending.has(tag.key)
          return (
            <button
              key={tag.key}
              type="button"
              onClick={() => toggle(tag)}
              disabled={busy}
              style={{
                padding: '7px 14px',
                borderRadius: 999,
                border: on ? `1px solid ${TEAL}` : '1px solid rgba(255,255,255,0.15)',
                background: on ? TEAL : 'rgba(255,255,255,0.04)',
                color: on ? '#000' : 'rgba(255,255,255,0.75)',
                fontSize: 12,
                fontWeight: 500,
                fontFamily: 'inherit',
                cursor: busy ? 'wait' : 'pointer',
                opacity: busy ? 0.6 : 1,
                transition: 'all 0.15s ease',
              }}
            >
              {tag.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}
