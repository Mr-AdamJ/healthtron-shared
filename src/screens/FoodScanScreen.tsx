import { useEffect, useMemo, useRef, useState } from 'react'
import { saveMeal, MEAL_TYPES, MEAL_LABELS, type MealType } from '../lib/meals'
import { startScanner, decodeImageFile, CameraUnavailableError, type BarcodeHit } from '../lib/barcodeScanner'
import {
  lookupBarcode, readLabel, recentFood, rememberFood, saveLabelProduct, type LabelInput, type LabelReading,
} from '../lib/foodApi'
import {
  additiveInfo, allergenNames, amountFor, effectiveAdditives, ewgSearchUrl, fitsYourDay, goodAndBad,
  gramsFor, mealFromItems, mealItem, servingsLabel, versionNote, SOURCE_NAMES,
  type MealItem, type PointRow, type ScannedProduct,
} from '../lib/foodScan'
import { getEffectiveTargets } from '../store/macroStore'
import { normalizeBarcode } from '../../supabase/functions/_shared/food.ts'

function defaultMealType(): MealType {
  const h = new Date().getHours()
  if (h < 10) return 'breakfast'
  if (h < 14) return 'lunch'
  if (h < 17) return 'snack'
  return 'dinner'
}

/** Labels need to stay legible: up to 1600 px, JPEG 0.85. */
async function compressLabel(file: File): Promise<{ base64: string; mimeType: string; url: string }> {
  const url = URL.createObjectURL(file)
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const i = new Image()
    i.onload = () => resolve(i)
    i.onerror = reject
    i.src = url
  })
  const MAX = 1600
  const k = Math.min(1, MAX / Math.max(img.width, img.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(img.width * k)
  canvas.height = Math.round(img.height * k)
  canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
  return { base64: canvas.toDataURL('image/jpeg', 0.85).split(',')[1], mimeType: 'image/jpeg', url }
}

type View =
  | { kind: 'scan' }
  | { kind: 'looking'; barcode: string }
  | { kind: 'result'; product: ScannedProduct }
  | { kind: 'missing'; barcode: string; checked: string[] }
  | { kind: 'reading'; barcode: string }
  | { kind: 'review'; barcode: string; reading: LabelReading }
  | { kind: 'error'; barcode: string | null; message: string }

interface Props {
  date: string
  /** Open straight to this product (Recent foods, or the ?scan= preview flag). */
  initialBarcode?: string | null
  onBack: () => void
  onLogged: () => void
}

/** A product scanned before shows at once from this device's copy;
 *  food-lookup still runs to refresh it and count the scan. */
const viewFor = (barcode: string): View => {
  const known = recentFood(barcode)
  return known ? { kind: 'result', product: known } : { kind: 'looking', barcode }
}

export function FoodScanScreen({ date, initialBarcode, onBack, onLogged }: Props) {
  const [view, setView] = useState<View>(() => (initialBarcode ? viewFor(initialBarcode) : { kind: 'scan' }))
  const [pending, setPending] = useState<string | null>(initialBarcode ?? null)
  const [basket, setBasket] = useState<MealItem[]>([])
  const [mealType, setMealType] = useState<MealType>(defaultMealType)
  const [saving, setSaving] = useState(false)

  const open = (barcode: string) => {
    setView(viewFor(barcode))
    setPending(barcode)
  }

  useEffect(() => {
    if (!pending) return
    let cancelled = false
    lookupBarcode(pending)
      .then(r => {
        if (cancelled) return
        if (r.found) rememberFood(r.product)
        setView(v => {
          // Only act if the screen is still on this barcode.
          if (v.kind === 'looking' && v.barcode === pending) {
            return r.found ? { kind: 'result', product: r.product } : { kind: 'missing', barcode: pending, checked: r.checked ?? ['off'] }
          }
          if (v.kind === 'result' && v.product.barcode === pending && r.found) return { kind: 'result', product: r.product }
          return v
        })
      })
      .catch(e => {
        if (cancelled) return
        setView(v => (v.kind === 'looking' && v.barcode === pending
          ? { kind: 'error', barcode: pending, message: e instanceof Error ? e.message : 'Lookup failed' }
          : v))
      })
      .finally(() => { if (!cancelled) setPending(null) })
    return () => { cancelled = true }
  }, [pending])

  const scanAnother = () => setView({ kind: 'scan' })

  async function log(items: MealItem[]) {
    if (saving || !items.length) return
    setSaving(true)
    try {
      await saveMeal({ date, meal_type: mealType, ...mealFromItems(items), ai_provider: 'barcode', items })
      onLogged()
    } catch (e) {
      setSaving(false)
      setView({ kind: 'error', barcode: null, message: e instanceof Error ? e.message : 'Could not log the meal' })
    }
  }

  const subtitle = view.kind === 'result' ? 'Scanned product'
    : view.kind === 'review' || view.kind === 'missing' || view.kind === 'reading' ? 'New product' : 'Point at a barcode'

  return (
    <div className="screen active">
      <div className="back-top">
        <div className="back-btn" onClick={onBack} role="button" aria-label="Back">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <path d="M10 12L6 8l4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <div>
          <div className="back-lbl">Scan food</div>
          <div style={{ fontSize: 11, color: 'var(--t3)', marginTop: 1 }}>{subtitle}</div>
        </div>
      </div>

      <div className="fs-body">
        {basket.length > 0 && view.kind !== 'result' && <Basket items={basket} />}

        {view.kind === 'scan' && (
          <ScannerView onBarcode={open} />
        )}

        {(view.kind === 'looking' || view.kind === 'reading') && (
          <div className="analyzing-overlay show" style={{ height: 320 }}>
            <div className="analyze-spinner" />
            <div className="analyzing-lbl">{view.kind === 'looking' ? 'Looking it up…' : 'Reading the label…'}</div>
            <div className="analyzing-sub">
              {view.kind === 'looking' ? `Barcode ${view.barcode}` : 'Copying the numbers exactly as printed'}
            </div>
          </div>
        )}

        {view.kind === 'result' && (
          <ProductView
            key={view.product.barcode}
            product={view.product}
            basket={basket}
            mealType={mealType}
            setMealType={setMealType}
            saving={saving}
            onLog={item => log([...basket, item])}
            onAddAndScan={item => { setBasket(b => [...b, item]); scanAnother() }}
            onScanAnother={scanAnother}
          />
        )}

        {view.kind === 'missing' && (
          <MissingView
            barcode={view.barcode}
            checked={view.checked}
            onRead={async images => {
              setView({ kind: 'reading', barcode: view.barcode })
              try {
                const reading = await readLabel(images)
                setView({ kind: 'review', barcode: view.barcode, reading })
              } catch (e) {
                setView({ kind: 'error', barcode: view.barcode, message: e instanceof Error ? e.message : 'Could not read the label' })
              }
            }}
            onScanAnother={scanAnother}
          />
        )}

        {view.kind === 'review' && (
          <LabelReview
            reading={view.reading}
            onSave={async label => {
              const r = await saveLabelProduct(view.barcode, label)
              if (r.found) {
                rememberFood(r.product)
                setView({ kind: 'result', product: r.product })
              }
            }}
            onCancel={scanAnother}
          />
        )}

        {view.kind === 'error' && (
          <div style={{ textAlign: 'center', padding: '40px 0' }}>
            <div style={{ fontSize: 13, color: 'var(--red)', marginBottom: 14 }}>{view.message}</div>
            <div className="fs-actions">
              {view.barcode && <button className="fs-btn primary" onClick={() => open(view.barcode!)}>Try again</button>}
              <button className="fs-btn" onClick={scanAnother}>Scan another</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

/* ── Scanner ──────────────────────────────────────────────────────────── */

function ScannerView({ onBarcode }: { onBarcode: (gtin13: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const photoRef = useRef<HTMLInputElement>(null)
  const [cameraError, setCameraError] = useState<string | null>(null)
  const [typed, setTyped] = useState('')
  const [typedError, setTypedError] = useState<string | null>(null)
  const [photoBusy, setPhotoBusy] = useState(false)
  const onBarcodeRef = useRef(onBarcode)
  useEffect(() => { onBarcodeRef.current = onBarcode })

  useEffect(() => {
    let stop: (() => void) | null = null
    let cancelled = false
    const video = videoRef.current
    if (!video) return
    startScanner(video, (hit: BarcodeHit) => onBarcodeRef.current(hit.gtin13))
      .then(s => { if (cancelled) s(); else stop = s })
      .catch(e => { if (!cancelled) setCameraError(e instanceof CameraUnavailableError ? e.message : 'Couldn’t start the camera.') })
    return () => { cancelled = true; stop?.() }
  }, [])

  function submitTyped() {
    const code = normalizeBarcode(typed)
    if (!code) { setTypedError('Check the numbers: that isn’t a valid barcode.'); return }
    onBarcode(code)
  }

  async function onPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setPhotoBusy(true)
    try {
      const hit = await decodeImageFile(file)
      if (hit) onBarcode(hit.gtin13)
      else setTypedError('No barcode found in that photo. Try closer, or type the numbers.')
    } catch {
      setTypedError('Couldn’t read that photo.')
    } finally {
      setPhotoBusy(false)
    }
  }

  return (
    <div>
      <input ref={photoRef} type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={onPhoto} />
      {cameraError ? (
        <div className="fs-note amber" style={{ marginTop: 0 }}>{cameraError}</div>
      ) : (
        <>
          <div className="fs-video-wrap">
            <video ref={videoRef} className="fs-video" playsInline muted />
            <div className="fs-frame" />
          </div>
          <div className="fs-hint">Hold the barcode inside the frame</div>
        </>
      )}
      <div className="fs-row-in">
        <input
          className="fs-input"
          inputMode="numeric"
          placeholder="Or type the barcode numbers"
          value={typed}
          onChange={e => { setTyped(e.target.value); setTypedError(null) }}
          onKeyDown={e => { if (e.key === 'Enter') submitTyped() }}
        />
        <button className="fs-btn primary" onClick={submitTyped} disabled={!typed.trim()}>Look up</button>
      </div>
      {typedError && <div style={{ fontSize: 12, color: 'var(--red)', marginTop: 6 }}>{typedError}</div>}
      <button className="fs-link" onClick={() => photoRef.current?.click()} disabled={photoBusy}>
        {photoBusy ? 'Reading photo…' : 'Take a photo of the barcode instead'}
      </button>
    </div>
  )
}

/* ── Product ──────────────────────────────────────────────────────────── */

const GRADE_TONE: Record<string, string> = { a: 'green', b: 'green', c: 'amber', d: 'red', e: 'red' }
const NOVA_PILL: Record<number, [string, string]> = {
  1: ['Unprocessed', 'green'], 2: ['Culinary ingredient', 'neutral'], 3: ['Processed', 'amber'], 4: ['Ultra-processed', 'red'],
}

function Basket({ items }: { items: MealItem[] }) {
  const m = mealFromItems(items)
  return (
    <div className="fs-basket">
      <b>In this meal:</b> {items.map(i => i.name).join(', ')}{m.calories != null ? ` · ${m.calories} kcal` : ''}
    </div>
  )
}

function ProductView({ product: p, basket, mealType, setMealType, saving, onLog, onAddAndScan, onScanAnother }: {
  product: ScannedProduct
  basket: MealItem[]
  mealType: MealType
  setMealType: (t: MealType) => void
  saving: boolean
  onLog: (item: MealItem) => void
  onAddAndScan: (item: MealItem) => void
  onScanAnother: () => void
}) {
  const [servings, setServings] = useState(1)
  const [showIngredients, setShowIngredients] = useState(false)
  const targets = useMemo(() => getEffectiveTargets(), [])
  const additives = useMemo(() => effectiveAdditives(p).map(additiveInfo), [p])
  const points = useMemo(() => goodAndBad(p, additives), [p, additives])
  const grams = gramsFor(p, servings)
  const amount = amountFor(p.per_100g, grams)
  const fits = fitsYourDay(amount, { calories: targets.calories, protein_g: targets.protein_g })
  const note = versionNote(p)
  const flagged = additives.filter(a => a.tone !== 'none')
  const allergens = allergenNames(p.allergens)
  const unit = p.is_beverage ? 'ml' : 'g'
  const step = p.serving_g ? 0.5 : 0.25
  const item = mealItem(p, servings)
  const shown = (v: number | null, suffix = ' g') => (v == null ? '–' : `${Math.round(v)}${suffix}`)
  const sourceWhen = p.source_date
    ? new Date(`${p.source_date}T12:00:00`).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
    : null

  return (
    <div>
      {basket.length > 0 && <Basket items={basket} />}
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--t3)' }}>
        <span>{p.source === 'label' ? 'From your label photo' : `Label: ${SOURCE_NAMES[p.source]}${sourceWhen ? `, ${sourceWhen}` : ''}`}</span>
        <span>{p.barcode.replace(/^0(?=\d{12}$)/, '')}</span>
      </div>
      <div className="fs-title" style={{ marginTop: 6 }}>{p.name}</div>
      <div className="fs-sub">{[p.brand, p.serving_label].filter(Boolean).join(' · ')}</div>
      <div className="fs-pills">
        {p.nutriscore_grade && <span className={`fs-pill ${GRADE_TONE[p.nutriscore_grade]}`}>Nutri-Score {p.nutriscore_grade.toUpperCase()}</span>}
        {p.nova_group && <span className={`fs-pill ${NOVA_PILL[p.nova_group][1]}`}>{NOVA_PILL[p.nova_group][0]}</span>}
        {flagged.length > 0 && (
          <span className={`fs-pill ${flagged.some(a => a.tone === 'red') ? 'red' : 'amber'}`}>
            {flagged.length} flagged additive{flagged.length === 1 ? '' : 's'}
          </span>
        )}
      </div>

      <div className="fs-amount">
        <button className="fs-step" aria-label="Less" onClick={() => setServings(s => Math.max(step, Math.round((s - step) * 100) / 100))}>−</button>
        <div className="fs-amount-lbl">
          {servingsLabel(servings, p)}
          <small>{p.serving_g ? `${Math.round(grams)} ${unit}` : 'no serving size on file'}</small>
        </div>
        <button className="fs-step" aria-label="More" onClick={() => setServings(s => Math.round((s + step) * 100) / 100)}>+</button>
      </div>
      <div className="fs-grid4">
        <div><b>{amount.kcal ?? '–'}</b><span>kcal</span></div>
        <div><b>{shown(amount.protein_g)}</b><span>protein</span></div>
        <div><b>{shown(amount.carbs_g)}</b><span>carbs</span></div>
        <div><b>{shown(amount.fat_g)}</b><span>fat</span></div>
      </div>
      {fits && <div className="fs-note teal">{fits}</div>}
      {note && <div className="fs-note amber">{note}</div>}

      {points.negatives.length > 0 && (
        <>
          <div className="fs-sec"><span>Negatives</span><span>per 100 {unit}</span></div>
          {points.negatives.map(r => <PointLine key={r.key} row={r} />)}
        </>
      )}
      {points.positives.length > 0 && (
        <>
          <div className="fs-sec"><span>Positives</span>{points.negatives.length === 0 && <span>per 100 {unit}</span>}</div>
          {points.positives.map(r => <PointLine key={r.key} row={r} />)}
        </>
      )}

      {additives.length > 0 && (
        <>
          <div className="fs-sec"><span>Additives · who flags them</span></div>
          {additives.map(a => (
            <div className="fs-row" key={a.code} style={{ display: 'block' }}>
              <div style={{ fontSize: 13 }}>
                <b style={{ fontWeight: 600 }}>{a.eNumber} · {a.name}</b>
                {a.functions.length > 0 && <span style={{ color: 'var(--t2)', fontSize: 12 }}> · {a.functions.join(', ')}</span>}
              </div>
              <div className="fs-chips">
                {a.flags.length === 0 && <span className="fs-chip green">No flags</span>}
                {a.flags.map(f => (
                  f.url
                    ? <a key={f.label} className={`fs-chip ${f.tone}`} href={f.url} target="_blank" rel="noreferrer">{f.label}</a>
                    : <span key={f.label} className={`fs-chip ${f.tone}`}>{f.label}</span>
                ))}
              </div>
            </div>
          ))}
        </>
      )}

      {allergens.length > 0 && (
        <>
          <div className="fs-sec"><span>Allergens</span></div>
          <div className="fs-text">{allergens.join(' · ')}</div>
        </>
      )}

      {p.ingredients_text && (
        <>
          <div className="fs-sec" onClick={() => setShowIngredients(s => !s)} style={{ cursor: 'pointer' }}>
            <span>Ingredients</span><span>{showIngredients ? 'Hide' : 'Show'}</span>
          </div>
          {showIngredients && <div className="fs-text">{p.ingredients_text}</div>}
        </>
      )}

      <a className="fs-row" href={ewgSearchUrl(p)} target="_blank" rel="noreferrer" style={{ color: '#5DCAA5', textDecoration: 'none', marginTop: 14, fontSize: 13 }}>
        <span style={{ flex: 1 }}>Find this product on EWG</span><span aria-hidden="true">↗</span>
      </a>

      <div className="fs-types">
        {MEAL_TYPES.map(t => (
          <button key={t} className={`fs-type${t === mealType ? ' on' : ''}`} onClick={() => setMealType(t)}>{MEAL_LABELS[t]}</button>
        ))}
      </div>
      <div className="fs-actions">
        <button className="fs-btn primary" disabled={saving} onClick={() => onLog(item)}>
          {saving ? 'Logging…' : basket.length ? `Log meal (${basket.length + 1} items)` : `Log ${servingsLabel(servings, p)}`}
        </button>
        <button className="fs-btn" disabled={saving} onClick={() => onAddAndScan(item)}>Add + scan next</button>
      </div>
      <button className="fs-link" onClick={onScanAnother}>Just checking: scan another</button>

      <div className="fs-credit">
        {p.source === 'label'
          ? 'Product data: your label photo, read by Gemini and checked by you.'
          : `Product data: ${p.source === 'usda' ? 'USDA FoodData Central' : 'Open Food Facts (Open Database License)'}${p.alt_version ? `, compared with ${p.alt_version.source === 'usda' ? 'USDA FoodData Central' : 'Open Food Facts'}` : ''}.`}
        Additive flags: EFSA via Open Food Facts, EWG’s Dirty Dozen Guide to Food Chemicals (2026), FDA, California AB 418, EU rules.
        Ratings: Nutri-Score points and UK traffic-light levels. No flag means no source flagged it, not that it’s proven safe.
      </div>
    </div>
  )
}

function PointLine({ row }: { row: PointRow }) {
  const [open, setOpen] = useState(false)
  const s = row.scale
  return (
    <div className="fs-row" style={{ flexWrap: 'wrap', cursor: s ? 'pointer' : undefined }} onClick={() => s && setOpen(o => !o)}>
      <div className="fs-row-main"><b>{row.label}</b><span>{row.detail}</span></div>
      {row.value && <span className="fs-val">{row.value}</span>}
      <span className={`fs-dot ${row.tone}`} />
      {s && open && (
        <div style={{ width: '100%', padding: '8px 0 2px' }}>
          <div className="fs-scale">
            <div style={{ background: '#97C459', borderRadius: '3px 0 0 3px' }} />
            <div style={{ background: '#EF9F27' }} />
            <div style={{ background: '#E24B4A', borderRadius: '0 3px 3px 0' }} />
            <span style={{
              position: 'absolute', top: -4, width: 2, height: 14, background: '#fff',
              left: `${Math.min(99, scalePosition(s.edges, s.value))}%`,
            }} />
          </div>
          <div className="fs-scale-marks">
            {s.edges.slice(0, 3).map(e => <span key={e}>{e}</span>)}<span>{s.edges[3]}+ {s.unit}</span>
          </div>
        </div>
      )}
    </div>
  )
}

/** Where a value sits on three equal segments [e0,e1] [e1,e2] [e2,e3]. */
function scalePosition(edges: number[], v: number): number {
  for (let i = 0; i < 3; i++) {
    const [a, b] = [edges[i], edges[i + 1]]
    if (v <= b || i === 2) return (i + Math.min(1, Math.max(0, (v - a) / (b - a)))) * (100 / 3)
  }
  return 100
}

/* ── Not found → label photo ──────────────────────────────────────────── */

function MissingView({ barcode, checked, onRead, onScanAnother }: {
  barcode: string
  checked: string[]
  onRead: (images: { base64: string; mimeType: string }[]) => void
  onScanAnother: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [photos, setPhotos] = useState<{ base64: string; mimeType: string; url: string }[]>([])
  useEffect(() => () => photos.forEach(p => URL.revokeObjectURL(p.url)), [photos])

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const img = await compressLabel(file).catch(() => null)
    if (img) setPhotos(p => [...p, img].slice(0, 2))
  }

  return (
    <div>
      <input ref={inputRef} type="file" accept="image/*" capture="environment" style={{ display: 'none' }} onChange={onFile} />
      <div className="fs-title">Not found yet</div>
      <div className="fs-text" style={{ marginTop: 6 }}>
        Barcode {barcode.replace(/^0(?=\d{12}$)/, '')} isn’t in {checked.includes('usda') ? 'Open Food Facts or USDA' : 'Open Food Facts'}. Photograph the Nutrition Facts panel
        and, if you can, the ingredient list. HealthTRON reads them and remembers the product for next time.
      </div>
      {photos.length > 0 && (
        <div className="fs-thumbs">{photos.map(p => <img key={p.url} src={p.url} alt="Label" />)}</div>
      )}
      <div className="fs-actions" style={{ marginTop: 16 }}>
        {photos.length < 2 && (
          <button className={`fs-btn${photos.length === 0 ? ' primary' : ''}`} onClick={() => inputRef.current?.click()}>
            {photos.length === 0 ? 'Photograph the label' : 'Add ingredients photo'}
          </button>
        )}
        {photos.length > 0 && <button className="fs-btn primary" onClick={() => onRead(photos)}>Read label</button>}
      </div>
      <button className="fs-link" onClick={onScanAnother}>Scan something else</button>
    </div>
  )
}

const LABEL_FIELDS: [keyof LabelInput, string][] = [
  ['kcal', 'Calories'], ['protein_g', 'Protein (g)'], ['carbs_g', 'Carbs (g)'], ['sugars_g', 'Sugars (g)'],
  ['fat_g', 'Fat (g)'], ['sat_fat_g', 'Saturated fat (g)'], ['fiber_g', 'Fiber (g)'], ['sodium_mg', 'Sodium (mg)'],
]

function LabelReview({ reading, onSave, onCancel }: {
  reading: LabelReading
  onSave: (label: LabelInput) => Promise<void>
  onCancel: () => void
}) {
  const initial = (v: number | null) => (v == null ? '' : String(v))
  const [form, setForm] = useState<Record<string, string>>(() => ({
    name: reading.name ?? '',
    brand: reading.brand ?? '',
    serving_label: reading.serving_label ?? '',
    serving_g: initial(reading.serving_g),
    ingredients_text: reading.ingredients_text ?? '',
    ...Object.fromEntries(LABEL_FIELDS.map(([k]) => [k, initial(reading[k as keyof LabelReading] as number | null)])),
  }))
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setForm(f => ({ ...f, [k]: e.target.value }))
    setError(null)
  }
  const numOrNull = (s: string) => (s.trim() === '' ? null : Number(s))

  async function save() {
    const serving = Number(form.serving_g)
    if (!form.name.trim()) { setError('Add the product name.'); return }
    if (!(serving > 0)) { setError('Add the serving size in grams (it’s in brackets on the label).'); return }
    const nums = Object.fromEntries(LABEL_FIELDS.map(([k]) => [k, numOrNull(form[k])]))
    if (Object.values(nums).some(v => v != null && !(v >= 0))) { setError('Numbers only, please check the values.'); return }
    setSaving(true)
    try {
      await onSave({
        name: form.name.trim(),
        brand: form.brand.trim() || null,
        serving_label: form.serving_label.trim() || null,
        serving_g: serving,
        is_beverage: reading.is_beverage,
        ingredients_text: form.ingredients_text.trim() || null,
        ...(nums as Pick<LabelInput, 'kcal' | 'protein_g' | 'carbs_g' | 'sugars_g' | 'fat_g' | 'sat_fat_g' | 'fiber_g' | 'sodium_mg'>),
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save')
      setSaving(false)
    }
  }

  return (
    <div>
      <div className="fs-title">Check what was read</div>
      <div className="fs-text" style={{ marginTop: 6 }}>
        Values per serving, as printed.{reading.confidence !== 'high' ? ' Some parts were hard to read, so check them against the package.' : ''}
      </div>
      <div className="fs-form">
        <label className="wide">Product name<input className="fs-input" value={form.name} onChange={set('name')} /></label>
        <label>Brand<input className="fs-input" value={form.brand} onChange={set('brand')} /></label>
        <label>Serving size (g)<input className="fs-input" inputMode="decimal" value={form.serving_g} onChange={set('serving_g')} /></label>
        <label className="wide">Serving as printed<input className="fs-input" value={form.serving_label} onChange={set('serving_label')} placeholder="1 bar (60g)" /></label>
        {LABEL_FIELDS.map(([k, label]) => (
          <label key={k}>{label}<input className="fs-input" inputMode="decimal" value={form[k]} onChange={set(k)} /></label>
        ))}
        <label className="wide">Ingredients
          <textarea className="fs-input" rows={4} value={form.ingredients_text} onChange={set('ingredients_text')} />
        </label>
      </div>
      {error && <div style={{ fontSize: 12, color: 'var(--red)', marginTop: 10 }}>{error}</div>}
      <div className="fs-actions" style={{ marginTop: 14 }}>
        <button className="fs-btn primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save product'}</button>
        <button className="fs-btn" disabled={saving} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  )
}
