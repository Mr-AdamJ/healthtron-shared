import { useState, useRef, useEffect } from 'react'
import { supabase, ensureFreshSession } from '../lib/supabase'
import { saveMeal, type MealAnalysis, type MealType } from '../lib/meals'
import { deleteFavoriteMeal, type FavoriteMeal } from '../lib/favoriteMeals'
import { getRecentFoods, readRecentFoods, writeRecentFoods } from '../lib/foodApi'
import type { ScannedProduct } from '../lib/foodScan'
import { useSwipe } from '../hooks/useSwipe'

function getDefaultMealType(): MealType {
  const h = new Date().getHours()
  if (h < 10) return 'breakfast'
  if (h < 14) return 'lunch'
  if (h < 17) return 'snack'
  return 'dinner'
}

async function compressImage(file: File): Promise<{ base64: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onload = () => {
      URL.revokeObjectURL(url)
      const MAX = 1024
      let { width, height } = img
      if (width > MAX || height > MAX) {
        if (width > height) { height = Math.round(height * MAX / width); width = MAX }
        else { width = Math.round(width * MAX / height); height = MAX }
      }
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(img, 0, 0, width, height)
      resolve({ base64: canvas.toDataURL('image/jpeg', 0.85).split(',')[1], mimeType: 'image/jpeg' })
    }
    img.onerror = reject
    img.src = url
  })
}

interface Props {
  date: string
  autoCamera?: boolean
  favorites: FavoriteMeal[]
  onFavoritesChanged: () => void
  onBack: () => void
  onAnalyzed: (analysis: MealAnalysis, mealType: MealType, date: string) => void
  onAddFavorite: () => void
  onEditFavorite: (fav: FavoriteMeal) => void
  onMealLogged: () => void
  /** Open the barcode scanner, or a remembered product directly. */
  onScan: (barcode?: string) => void
}

export function LogMealScreen({ date, autoCamera, favorites, onFavoritesChanged, onBack, onAnalyzed, onAddFavorite, onEditFavorite, onMealLogged, onScan }: Props) {
  // Last-known list paints instantly; the read below refreshes it.
  const [recentFoods, setRecentFoods] = useState<ScannedProduct[]>(readRecentFoods)
  useEffect(() => {
    let cancelled = false
    getRecentFoods().then(list => {
      if (cancelled) return
      setRecentFoods(list)
      writeRecentFoods(list)
    }).catch(() => { /* keep the cached list */ })
    return () => { cancelled = true }
  }, [])
  const [mealType] = useState<MealType>(getDefaultMealType())
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [imageData, setImageData] = useState<{ base64: string; mimeType: string } | null>(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<string | null>(null)
  const [loggingFavId, setLoggingFavId] = useState<string | null>(null)
  const [textDesc, setTextDesc] = useState('')
  const [textAnalyzing, setTextAnalyzing] = useState(false)
  const cameraRef = useRef<HTMLInputElement>(null)
  const libraryRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (autoCamera) cameraRef.current?.click()
  }, [autoCamera])

  useEffect(() => {
    return () => { if (previewUrl) URL.revokeObjectURL(previewUrl) }
  }, [previewUrl])

  function showToast(msg: string) {
    setToast(msg)
    setTimeout(() => setToast(null), 2000)
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setError(null)
    const preview = URL.createObjectURL(file)
    setPreviewUrl(prev => { if (prev) URL.revokeObjectURL(prev); return preview })
    compressImage(file).then(img => {
      setImageData(img)
      analyzeWith(img)
    }).catch(() => setError('Could not read image'))
  }

  async function analyzeWith(img: { base64: string; mimeType: string }) {
    setAnalyzing(true)
    setError(null)
    try {
      await ensureFreshSession()
      const { data, error: fnError } = await supabase.functions.invoke('analyze-meal', {
        body: {
          imageBase64: img.base64,
          mimeType: img.mimeType,
        },
      })
      if (fnError) {
        let msg = fnError.message ?? 'Analysis failed'
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const ctx = (fnError as any).context
          if (ctx && typeof ctx.json === 'function') {
            const body = await ctx.json()
            msg = body?.message ?? body?.error ?? msg
          }
        } catch { /* ignore */ }
        throw new Error(msg)
      }
      if (data?.error) throw new Error(data.message ?? data.error)
      setImageData(null)
      onAnalyzed(data.data as MealAnalysis, mealType, date)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Analysis failed. Please try again.')
      setAnalyzing(false)
    }
  }

  async function analyzeText() {
    if (!textDesc.trim()) return
    setTextAnalyzing(true)
    setError(null)
    try {
      await ensureFreshSession()
      const { data, error: fnError } = await supabase.functions.invoke('analyze-meal-text', {
        body: { text: textDesc.trim() },
      })
      if (fnError) {
        let msg = fnError.message ?? 'Analysis failed'
        try {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const ctx = (fnError as any).context
          if (ctx && typeof ctx.json === 'function') {
            const body = await ctx.json()
            msg = body?.message ?? body?.error ?? msg
          }
        } catch { /* ignore */ }
        throw new Error(msg)
      }
      if (data?.error) throw new Error(data.message ?? data.error)
      onAnalyzed(data.data as MealAnalysis, mealType, date)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Analysis failed. Please try again.')
      setTextAnalyzing(false)
    }
  }

  async function logFavorite(fav: FavoriteMeal) {
    if (loggingFavId) return
    setLoggingFavId(fav.id)
    try {
      await saveMeal({
        date,
        meal_type: mealType,
        name: fav.name,
        calories: fav.calories,
        protein_g: fav.protein_g,
        carbs_g: fav.carbs_g,
        fat_g: fav.fat_g,
        fiber_g: fav.fiber_g,
        description: fav.notes,
      })
      showToast(`\u2713 ${fav.name} logged`)
      setTimeout(() => onMealLogged(), 250)
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not log meal')
      setLoggingFavId(null)
    }
  }

  async function handleDeleteFav(fav: FavoriteMeal) {
    try {
      await deleteFavoriteMeal(fav.id)
      onFavoritesChanged()
      showToast(`Deleted ${fav.name}`)
    } catch {
      showToast('Could not delete')
    }
  }

  return (
    <div className="screen active" id="screen-log">
      {/* Camera — opens directly to camera */}
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={handleFileChange} />
      {/* Library — opens photo picker only (no capture attr) */}
      <input ref={libraryRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={handleFileChange} />

      <div className="back-top">
        <div className="back-btn" onClick={onBack}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="M10 12L6 8l4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
          </svg>
        </div>
        <div>
          <div className="back-lbl">Log meal</div>
          <div style={{ fontSize: 11, color: 'var(--t3)', marginTop: 1 }}>Scan, photo or description</div>
        </div>
      </div>

      {!analyzing && !textAnalyzing ? (
        <div id="log-form">
          {/* Favorites */}
          {favorites.length > 0 && (
            <div style={{ margin: '12px 16px 0' }}>
              <div className="fav-section-label">Favorites</div>
              <div className="fav-list">
                {favorites.map(fav => (
                  <FavItem
                    key={fav.id}
                    fav={fav}
                    logging={loggingFavId === fav.id}
                    onTap={() => logFavorite(fav)}
                    onEdit={() => onEditFavorite(fav)}
                    onDelete={() => handleDeleteFav(fav)}
                  />
                ))}
              </div>
            </div>
          )}

          {/* Recently scanned products: one tap re-opens the product card */}
          {recentFoods.length > 0 && (
            <div style={{ margin: '12px 16px 12px' }}>
              <div className="fav-section-label">Recent foods</div>
              <div className="fs-recent">
                {recentFoods.map(p => {
                  const kcal = p.per_100g?.kcal != null ? Math.round(p.per_100g.kcal * (p.serving_g ?? 100) / 100) : null
                  return (
                    <div key={p.barcode} className="fs-recent-item" onClick={() => onScan(p.barcode)}>
                      <b>{p.name}</b>
                      <span>{[p.brand, kcal != null ? `${kcal} kcal` : null].filter(Boolean).join(' · ')}</span>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Add favorite button */}
          <div style={{ margin: '0 16px' }}>
            <div className="fav-add-btn" onClick={onAddFavorite}>
              <span className="fav-add-plus">+</span>
              <span className="fav-add-label">Meal favorite</span>
            </div>
          </div>

          {/* Divider */}
          <div className="div-row">
            <div className="div-line" />
            <div className="div-txt">log manually</div>
            <div className="div-line" />
          </div>

          {/* Camera/Library + Description row */}
          <div className="lm-manual-row">
            <div className="lm-photo-buttons">
              <div className="lm-photo-btn primary" onClick={() => onScan()}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 7V5a2 2 0 012-2h2M17 3h2a2 2 0 012 2v2M21 17v2a2 2 0 01-2 2h-2M7 21H5a2 2 0 01-2-2v-2"/>
                  <path d="M7 8v8M10 8v8M13 8v8M16 8v8"/>
                </svg>
                <span>Scan</span>
              </div>
              <div className="lm-photo-btn" onClick={() => cameraRef.current?.click()}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M23 19a2 2 0 01-2 2H3a2 2 0 01-2-2V8a2 2 0 012-2h4l2-3h6l2 3h4a2 2 0 012 2z"/>
                  <circle cx="12" cy="13" r="4"/>
                </svg>
                <span>Camera</span>
              </div>
              <div className="lm-photo-btn" onClick={() => libraryRef.current?.click()}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                  <circle cx="8.5" cy="8.5" r="1.5"/>
                  <polyline points="21 15 16 10 5 21"/>
                </svg>
                <span>Library</span>
              </div>
            </div>
            <div className="lm-desc-input">
              <textarea
                className="lm-desc-field"
                placeholder="Describe your meal…"
                value={textDesc}
                onChange={e => setTextDesc(e.target.value)}
                maxLength={500}
              />
              {textDesc.trim() && (
                <button
                  className="lm-desc-go"
                  onClick={analyzeText}
                  disabled={textAnalyzing}
                >
                  {textAnalyzing ? '…' : '→'}
                </button>
              )}
            </div>
          </div>

          {/* Preview of captured image */}
          {previewUrl && (
            <div style={{ margin: '8px 16px 0', borderRadius: 'var(--r)', overflow: 'hidden', position: 'relative' }}>
              <img src={previewUrl} alt="Meal" style={{ width: '100%', display: 'block', maxHeight: 200, objectFit: 'cover' }} />
            </div>
          )}

          {error && (
            <div style={{ margin: '10px 16px 0', textAlign: 'center' }}>
              <div style={{ fontSize: 12, color: 'var(--red)', marginBottom: 8 }}>{error}</div>
              {imageData && (
                <div className="analyze-btn" onClick={() => analyzeWith(imageData)}>
                  Retry Analysis →
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="analyzing-overlay show">
          <div className="analyze-spinner" />
          <div className="analyzing-lbl">{textAnalyzing ? 'Estimating macros…' : 'Analyzing your meal…'}</div>
          <div className="analyzing-sub">{textAnalyzing ? 'Looking up nutrition for your description' : 'Identifying ingredients and calculating macros'}</div>
        </div>
      )}

      <div className={`toast${toast ? ' show' : ''}`}>{toast}</div>
    </div>
  )
}

/* ── Swipeable favorite item ──────────────────────────────────────────── */

function FavItem({ fav, logging, onTap, onEdit, onDelete }: {
  fav: FavoriteMeal
  logging: boolean
  onTap: () => void
  onEdit: () => void
  onDelete: () => void
}) {
  const { ref, actionsRef, onTouchStart, onTouchMove, onTouchEnd, resetSwipe, isTap } = useSwipe()

  return (
    <div className="fav-item-outer">
      <div className="fav-actions" ref={actionsRef} style={{ visibility: 'hidden' }}>
        <div className="fav-action-edit" onClick={() => { resetSwipe(); onEdit() }}>Edit</div>
        <div className="fav-action-delete" onClick={() => { resetSwipe(); onDelete() }}>Delete</div>
      </div>
      <div
        ref={ref}
        className={`fav-item${logging ? ' fav-item-logging' : ''}`}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onClick={() => { if (isTap()) onTap() }}
      >
        <div>
          <div className="fav-name">{fav.name}</div>
          <div className="fav-macros">
            {fav.protein_g != null && `P ${Math.round(fav.protein_g)}g`}
            {fav.carbs_g != null && ` · C ${Math.round(fav.carbs_g)}g`}
            {fav.fat_g != null && ` · F ${Math.round(fav.fat_g)}g`}
          </div>
        </div>
        <div className="fav-kcal">{fav.calories ? `${Math.round(fav.calories)} kcal` : ''}</div>
      </div>
    </div>
  )
}
