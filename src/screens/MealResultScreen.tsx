import { useState } from 'react'
import { saveMeal, updateMeal, deleteMeal, MEAL_TYPES, MEAL_LABELS, type MealAnalysis, type Meal, type MealType } from '../lib/meals'
import { saveFavoriteMeal } from '../lib/favoriteMeals'

function formatTime(iso: string): string {
  const d = new Date(iso)
  return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

interface Props {
  // New meal from AI analysis
  analysis?: MealAnalysis
  mealType?: MealType
  date?: string
  // Existing meal from DB (edit mode)
  existingMeal?: Meal
  onSaved: () => void
  onBack: () => void
  onFavoritesChanged?: () => void
}

export function MealResultScreen({ analysis, mealType: initialMealType, date, existingMeal, onSaved, onBack, onFavoritesChanged }: Props) {
  const isEditing = !!existingMeal

  const [name, setName] = useState(existingMeal?.name ?? analysis?.name ?? '')
  const [calories, setCalories] = useState((existingMeal?.calories ?? analysis?.calories)?.toString() ?? '')
  const [protein, setProtein] = useState((existingMeal?.protein_g ?? analysis?.protein_g)?.toString() ?? '')
  const [carbs, setCarbs] = useState((existingMeal?.carbs_g ?? analysis?.carbs_g)?.toString() ?? '')
  const [fat, setFat] = useState((existingMeal?.fat_g ?? analysis?.fat_g)?.toString() ?? '')
  const [fiber, setFiber] = useState((existingMeal?.fiber_g ?? analysis?.fiber_g)?.toString() ?? '')
  const [mealType, setMealType] = useState<MealType>(
    existingMeal?.meal_type ?? analysis?.meal_type_suggestion ?? initialMealType ?? 'dinner'
  )
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [savingFav, setSavingFav] = useState(false)
  const [favSaved, setFavSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const macroPayload = {
    meal_type: mealType,
    name: name.trim() || (existingMeal?.name ?? analysis?.name ?? 'Meal'),
    calories: calories ? Math.round(Number(calories)) : null,
    protein_g: protein ? Number(protein) : null,
    carbs_g: carbs ? Number(carbs) : null,
    fat_g: fat ? Number(fat) : null,
    fiber_g: fiber ? Number(fiber) : null,
  }

  async function handleSave() {
    if (saving) return
    setSaving(true)
    setError(null)
    try {
      if (isEditing) {
        await updateMeal(existingMeal!.id, macroPayload)
      } else {
        await saveMeal({ date: date!, ...macroPayload, description: analysis?.description ?? null, ai_raw: analysis })
      }
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save meal')
      setSaving(false)
    }
  }

  async function handleDelete() {
    if (deleting) return
    setDeleting(true)
    try {
      await deleteMeal(existingMeal!.id, date ?? existingMeal!.date)
      onSaved()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete meal')
      setDeleting(false)
    }
  }

  async function handleAddToFavorites() {
    if (savingFav || favSaved) return
    setSavingFav(true)
    try {
      await saveFavoriteMeal({
        name: macroPayload.name,
        calories: macroPayload.calories,
        protein_g: macroPayload.protein_g,
        carbs_g: macroPayload.carbs_g,
        fat_g: macroPayload.fat_g,
        fiber_g: macroPayload.fiber_g,
      })
      setFavSaved(true)
      onFavoritesChanged?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save favorite')
    }
    setSavingFav(false)
  }

  const conf = analysis?.confidence
  const confColor = conf === 'high' ? 'var(--green)' : conf === 'medium' ? 'var(--yellow)' : 'var(--orange)'
  const confBg = conf === 'high' ? 'var(--gd)' : conf === 'medium' ? 'var(--yd)' : 'var(--od)'

  const macroFields = [
    { lbl: 'Calories', unit: 'kcal', val: calories, set: setCalories, color: 'var(--t1)' },
    { lbl: 'Protein', unit: 'g', val: protein, set: setProtein, color: 'var(--hi)' },
    { lbl: 'Carbs', unit: 'g', val: carbs, set: setCarbs, color: 'var(--purple)' },
    { lbl: 'Fat', unit: 'g', val: fat, set: setFat, color: 'var(--green)' },
    { lbl: 'Fiber', unit: 'g', val: fiber, set: setFiber, color: 'var(--yellow)' },
  ]

  // Build subtitle with timestamp when editing
  const subtitle = isEditing
    ? existingMeal!.meal_type.charAt(0).toUpperCase() + existingMeal!.meal_type.slice(1) + ' · ' + existingMeal!.date + ' · ' + formatTime(existingMeal!.created_at)
    : 'Edit if needed, then save'

  return (
    <div className="screen active" id="screen-meal-result">
      <div className="back-top">
        <div className="back-btn" onClick={onBack}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="M10 12L6 8l4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </div>
        <div style={{ flex: 1 }}>
          <div className="back-lbl">{isEditing ? 'Edit Meal' : 'Review Meal'}</div>
          <div style={{ fontSize: 11, color: 'var(--t3)', marginTop: 1 }}>
            {subtitle}
          </div>
        </div>
        {isEditing && (
          <div
            onClick={handleDelete}
            style={{ marginLeft: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: '50%', border: '1px solid var(--line2)', cursor: 'pointer', color: deleting ? 'var(--t3)' : 'var(--red)', flexShrink: 0 }}
          >
            <svg width="13" height="14" viewBox="0 0 13 14" fill="none">
              <path d="M1 3.5h11M4.5 3.5V2.5a.5.5 0 0 1 .5-.5h3a.5.5 0 0 1 .5.5v1M2 3.5l.8 8a.5.5 0 0 0 .5.5h6.4a.5.5 0 0 0 .5-.5l.8-8" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round"/>
            </svg>
          </div>
        )}
      </div>

      {/* Meal name */}
      <div className="f-wrap">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
          <label className="f-lbl">Meal name</label>
          {conf && (
            <div className="conf-pill" style={{ background: confBg, color: confColor }}>
              AI Confidence: {conf.charAt(0).toUpperCase() + conf.slice(1)}
            </div>
          )}
        </div>
        <input className="f-in" type="text" value={name} onChange={e => setName(e.target.value)} />
      </div>

      {conf && conf !== 'high' && (
        <div className="conf-hint">
          {conf === 'medium' ? 'Glance at the macros and tweak if needed.' : 'Double-check the macros before saving.'}
        </div>
      )}

      {!isEditing && analysis?.description && (
        <div style={{ margin: '6px 16px 0', fontSize: 12, color: 'var(--t3)', lineHeight: 1.5 }}>
          {analysis.description}
        </div>
      )}

      {/* Macro grid */}
      <div style={{ margin: '14px 16px 0', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        {macroFields.map(({ lbl, unit, val, set, color }) => (
          <div key={lbl} style={{ background: 'var(--s1)', border: '1px solid var(--line)', borderRadius: 'var(--r2)', padding: '10px 12px' }}>
            <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--t3)', letterSpacing: '0.5px', textTransform: 'uppercase', marginBottom: 4 }}>
              {lbl} <span style={{ fontWeight: 400 }}>({unit})</span>
            </div>
            <input
              type="number"
              value={val}
              onChange={e => set(e.target.value)}
              placeholder="—"
              style={{ background: 'transparent', border: 'none', outline: 'none', fontSize: 22, fontWeight: 700, color, fontFamily: 'var(--font)', width: '100%', MozAppearance: 'textfield' } as React.CSSProperties}
            />
          </div>
        ))}
      </div>

      {/* Meal type */}
      <div className="f-wrap">
        <label className="f-lbl">Meal type</label>
        <div className="bgrid c4" style={{ marginTop: 6 }}>
          {MEAL_TYPES.map(type => (
            <div
              key={type}
              className={`sbtn${mealType === type ? ' active' : ''}`}
              onClick={() => setMealType(type)}
            >
              {MEAL_LABELS[type]}
            </div>
          ))}
        </div>
      </div>

      {!isEditing && analysis?.notes && (
        <div style={{ margin: '12px 16px 0', fontSize: 11, color: 'var(--t3)', background: 'var(--s1)', border: '1px solid var(--line)', borderRadius: 'var(--r2)', padding: '10px 12px', lineHeight: 1.5 }}>
          Note: {analysis.notes}
        </div>
      )}

      {error && (
        <div style={{ margin: '10px 16px 0', fontSize: 12, color: 'var(--red)', textAlign: 'center' }}>
          {error}
        </div>
      )}

      <div
        className="save-btn"
        style={{ margin: '20px 16px 0', ...(saving ? { opacity: 0.5, pointerEvents: 'none' as const } : {}) }}
        onClick={handleSave}
      >
        {saving ? 'Saving…' : isEditing ? 'Save Changes' : 'Save Meal'}
      </div>

      {/* Add to Favorites button */}
      <div
        className="mr-fav-btn"
        style={savingFav ? { opacity: 0.5, pointerEvents: 'none' } : favSaved ? { borderColor: 'var(--green)', color: 'var(--green)' } : undefined}
        onClick={handleAddToFavorites}
      >
        {favSaved ? (
          <>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--green)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
            Added to favorites
          </>
        ) : (
          <>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 000-7.78z"/></svg>
            {savingFav ? 'Saving…' : 'Add to favorite meals'}
          </>
        )}
      </div>
    </div>
  )
}
