import { useEffect, useState } from 'react'
import {
  getTagDefinitions,
  createTagDefinition,
  deleteTagDefinition,
  type AvailableTag,
} from '../../lib/activityTags'
import { TEAL, MUTED } from '../../theme'

/** CRUD UI for the user's per-sport pill catalog. Used by every workout-type
 *  editor (Strength, Run, Swim, FreeText) so the user can manage the pills
 *  that show up on the OnDeck card and Activity Detail screen for that sport.
 *
 *  `sport` filters the catalog AND scopes new tags created here. Pass the
 *  scheduled-activity vocabulary value (e.g. 'Run', 'Strength Training',
 *  'Cycling'). Tags scoped to '*' or `sport` show; new tags default to
 *  `applies_to: [sport]`. */
export function TagCatalogEditor({ sport }: { sport: string }) {
  const [tags, setTags] = useState<AvailableTag[]>([])
  // The sport whose tags have finished loading; loading is derived from it
  // so a sport change needs no synchronous setState in the effect.
  const [loadedFor, setLoadedFor] = useState<string | null>(null)
  const loading = loadedFor !== sport
  const [adding, setAdding] = useState(false)
  const [draft, setDraft] = useState('')
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    getTagDefinitions(sport)
      .then(defs => { if (!cancelled) setTags(defs) })
      .catch(err => {
        console.error('tag catalog load failed:', err)
        if (!cancelled) setError('Could not load tags')
      })
      .finally(() => { if (!cancelled) setLoadedFor(sport) })
    return () => { cancelled = true }
  }, [sport])

  async function handleAdd() {
    const label = draft.trim()
    if (!label) { setAdding(false); setDraft(''); return }
    setError(null)
    try {
      const created = await createTagDefinition(label, 'general', [sport])
      setTags(prev => [...prev, created])
      setDraft('')
      setAdding(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add tag')
    }
  }

  async function handleDelete(tag: AvailableTag) {
    setBusyKey(tag.key)
    setError(null)
    try {
      await deleteTagDefinition(tag.key)
      setTags(prev => prev.filter(t => t.key !== tag.key))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete tag')
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <div style={{ padding: '8px 0' }}>
      <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.5, color: MUTED, marginBottom: 8 }}>
        NOTES
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        {loading && tags.length === 0 ? (
          <span style={{ fontSize: 12, color: MUTED }}>Loading…</span>
        ) : (
          <>
            {tags.map(tag => {
              const busy = busyKey === tag.key
              return (
                <span
                  key={tag.key}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: 6,
                    padding: '6px 4px 6px 12px', borderRadius: 16,
                    border: '1.5px solid rgba(255,255,255,0.12)',
                    background: 'rgba(255,255,255,0.04)',
                    color: '#fff', fontSize: 12, fontWeight: 500,
                    opacity: busy ? 0.5 : 1,
                  }}
                >
                  {tag.label}
                  <button
                    type="button"
                    onClick={() => handleDelete(tag)}
                    disabled={busy}
                    aria-label={`Delete ${tag.label}`}
                    style={{
                      width: 18, height: 18, borderRadius: '50%',
                      border: 'none', background: 'rgba(255,255,255,0.06)',
                      color: 'rgba(255,255,255,0.5)', fontSize: 11, lineHeight: 1,
                      cursor: busy ? 'wait' : 'pointer', padding: 0,
                      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                      fontFamily: 'inherit',
                    }}
                  >×</button>
                </span>
              )
            })}
            {adding ? (
              <span style={{
                display: 'inline-flex', alignItems: 'center', gap: 4,
                padding: '4px 6px 4px 10px', borderRadius: 16,
                border: `1.5px solid ${TEAL}`,
                background: 'rgba(93,202,165,0.10)',
              }}>
                <input
                  autoFocus
                  type="text"
                  value={draft}
                  onChange={e => setDraft(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') { e.preventDefault(); handleAdd() }
                    if (e.key === 'Escape') { setAdding(false); setDraft('') }
                  }}
                  onBlur={handleAdd}
                  placeholder="New tag…"
                  style={{
                    background: 'transparent', border: 'none', outline: 'none',
                    color: '#fff', fontSize: 12, fontFamily: 'inherit', width: 120,
                  }}
                />
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setAdding(true)}
                style={{
                  padding: '6px 12px', borderRadius: 16,
                  border: '1.5px dashed rgba(255,255,255,0.18)',
                  background: 'transparent',
                  color: MUTED, fontSize: 12, fontWeight: 500,
                  cursor: 'pointer', fontFamily: 'inherit',
                }}
              >+ Add tag</button>
            )}
          </>
        )}
      </div>
      {error && (
        <div style={{ marginTop: 8, fontSize: 11, color: 'var(--red, #e24b4a)' }}>{error}</div>
      )}
    </div>
  )
}
