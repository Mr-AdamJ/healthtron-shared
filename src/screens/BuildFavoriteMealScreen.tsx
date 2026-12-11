import { useState } from 'react'
import { saveFavoriteMeal, updateFavoriteMeal, type FavoriteMeal } from '../lib/favoriteMeals'

function calcKcal(p: number, c: number, f: number): number {
  return Math.round(p * 4 + c * 4 + f * 9)
}

interface Props {
  existingFav?: FavoriteMeal
  onSaved: (fav: FavoriteMeal) => void
  onBack: () => void
}

export function BuildFavoriteMealScreen({ existingFav, onSaved, onBack }: Props) {
  const isEditing = !!existingFav

  const [name, setName] = useState(existingFav?.name ?? '')
  const [protein, setProtein] = useState(existingFav?.protein_g?.toString() ?? '0')
  const [carbs, setCarbs] = useState(existingFav?.carbs_g?.toString() ?? '0')
  const [fat, setFat] = useState(existingFav?.fat_g?.toString() ?? '0')
  const [fiber, setFiber] = useState(existingFav?.fiber_g?.toString() ?? '0')
  const [notes, setNotes] = useState(existingFav?.notes ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const p = parseInt(protein) || 0
  const c = parseInt(carbs) || 0
  const f = parseInt(fat) || 0
  const kcal = calcKcal(p, c, f)

  function handleFocus(val: string, set: (v: string) => void) {
    if (val === '0') set('')
  }
  function handleBlur(val: string, set: (v: string) => void) {
    if (val === '') set('0')
  }

  async function handleSave() {
    if (saving) return
    const trimmed = name.trim()
    if (!trimmed) { setError('Please enter a meal name'); return }
    if (kcal === 0) { setError('Add some macros first'); return }
    setSaving(true)
    setError(null)
    try {
      const payload = {
        name: trimmed,
        protein_g: p || null,
        carbs_g: c || null,
        fat_g: f || null,
        fiber_g: parseInt(fiber) || null,
        calories: kcal,
        notes: notes.trim() || null,
      }
      const saved = isEditing
        ? await updateFavoriteMeal(existingFav!.id, payload)
        : await saveFavoriteMeal(payload)
      onSaved(saved)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save')
      setSaving(false)
    }
  }

  const macroFields = [
    { id: 'protein', label: 'Protein', color: 'bfm-macro-protein', val: protein, set: setProtein },
    { id: 'carbs', label: 'Carbs', color: 'bfm-macro-carbs', val: carbs, set: setCarbs },
    { id: 'fat', label: 'Fat', color: 'bfm-macro-fat', val: fat, set: setFat },
    { id: 'fiber', label: 'Fiber', color: 'bfm-macro-fiber', val: fiber, set: setFiber },
  ]

  return (
    <div className="screen active" id="screen-build-fav">
      <div className="back-top">
        <div className="back-btn" onClick={onBack}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="M10 12L6 8l4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </div>
        <div>
          <div className="back-lbl">{isEditing ? 'Edit favorite meal' : 'Build a favorite meal'}</div>
        </div>
      </div>

      <div className="bfm-body">
        {/* Meal name */}
        <div className="bfm-field">
          <div className="bfm-label">Meal name</div>
          <input
            className="bfm-text-input"
            type="text"
            placeholder="e.g. Post-workout shake"
            value={name}
            onChange={e => setName(e.target.value)}
          />
        </div>

        {/* Macros grid */}
        <div className="bfm-field">
          <div className="bfm-label">Macros</div>
          <div className="bfm-macros-grid">
            {macroFields.map(({ id, label, color, val, set }) => (
              <div key={id} className="bfm-macro-card">
                <div className={`bfm-macro-label ${color}`}>{label}</div>
                <div className="bfm-macro-input-wrap">
                  <input
                    type="number"
                    className="bfm-macro-input"
                    value={val}
                    min="0"
                    onChange={e => set(e.target.value)}
                    onFocus={() => handleFocus(val, set)}
                    onBlur={() => handleBlur(val, set)}
                  />
                  <span className="bfm-macro-unit">g</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Kcal display */}
        <div className="bfm-kcal-display">
          <span className="bfm-kcal-label">Estimated total</span>
          <div>
            <span className="bfm-kcal-value">{kcal}</span>
            <span className="bfm-kcal-unit">kcal</span>
          </div>
        </div>

        {/* Notes */}
        <div className="bfm-field">
          <div className="bfm-label">Notes</div>
          <textarea
            className="bfm-notes-input"
            placeholder="Ingredients, prep tips, portion reminders..."
            value={notes}
            onChange={e => setNotes(e.target.value)}
          />
          <div className="bfm-helper">Optional — helps you remember how to make this meal</div>
        </div>

        {error && (
          <div style={{ fontSize: 12, color: 'var(--red)', textAlign: 'center', marginTop: 8 }}>{error}</div>
        )}

        <div
          className="bfm-save-btn"
          style={saving ? { opacity: 0.5, pointerEvents: 'none' } : undefined}
          onClick={handleSave}
        >
          {saving ? 'Saving...' : isEditing ? 'Save changes' : 'Save to favorites'}
        </div>
      </div>
    </div>
  )
}
