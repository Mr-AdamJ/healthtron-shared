// food-lookup — find a scanned barcode's product, and remember it per user.
//
//   { action: 'lookup', barcode, format? }
//       → { found: true, product, cached } | { found: false, barcode }
//       food_products first (fresh for CACHE_DAYS; a photographed label never
//       expires), else Open Food Facts + USDA FoodData Central in parallel,
//       newer label wins (_shared/food.ts chooseVersion). Every lookup counts
//       as a scan: last_scanned_at / scan_count drive "Recent foods".
//   { action: 'save_label', barcode, label }
//       → { found: true, product }
//       The product neither database has: the label as Gemini read it
//       (analyze-meal { mode: 'label' }) and the user checked it.
//
// USDA is used only when the USDA_API_KEY secret is set (a free api.data.gov
// key). Without it, lookups use Open Food Facts alone.

import { corsHeaders } from '../_shared/cors.ts'
import { rest } from '../_shared/stravaIngest.ts'
import {
  CACHE_DAYS, OFF_API, OFF_FIELDS, OFF_USER_AGENT, USDA_API,
  chooseVersion, fromLabel, fromOff, fromUsda, lookupCodes, normalizeBarcode,
  pickUsdaFood, validLabel, type FoodProduct,
} from '../_shared/food.ts'
import { serviceKey } from '../_shared/keys.ts'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!
const SERVICE_KEY = serviceKey()
const USDA_KEY = Deno.env.get('USDA_API_KEY') ?? ''
const UPSTREAM_TIMEOUT_MS = 8000

// What the app reads back (upstream stays server-side).
const PRODUCT_COLUMNS = [
  'barcode', 'name', 'brand', 'serving_label', 'serving_g', 'per_100g', 'ingredients_text',
  'additives', 'nova_group', 'nutriscore_grade', 'allergens', 'is_beverage', 'source',
  'source_date', 'alt_version', 'fetched_at', 'last_scanned_at', 'scan_count',
].join(',')

async function fetchOff(gtin13: string): Promise<FoodProduct | null> {
  for (const code of lookupCodes(gtin13)) {
    const res = await fetch(`${OFF_API}/${code}.json?fields=${OFF_FIELDS}`, {
      headers: { 'User-Agent': OFF_USER_AGENT },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    })
    if (res.status === 404) continue
    if (!res.ok) throw new Error(`open food facts ${res.status}`)
    const body = await res.json()
    // Open Food Facts answers 200 with status 0 for an unknown code.
    if (body?.status !== 1 || !body.product) continue
    const product = fromOff(body.product, gtin13)
    if (product) return product
  }
  return null
}

async function fetchUsda(gtin13: string): Promise<FoodProduct | null> {
  if (!USDA_KEY) return null
  // Full-text search on the 12-digit UPC, then keep the hit whose gtinUpc
  // matches (lookupCodes gives the 12-digit form second for US barcodes).
  const query = lookupCodes(gtin13).at(-1) ?? gtin13
  const url = `${USDA_API}?api_key=${encodeURIComponent(USDA_KEY)}&dataType=Branded&pageSize=10&query=${query}`
  const res = await fetch(url, { signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`usda ${res.status}`)
  const body = await res.json()
  return fromUsda(pickUsdaFood(body?.foods, gtin13), gtin13)
}

Deno.serve(async (req: Request) => {
  const CORS = corsHeaders(req)
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)

  const authHeader = req.headers.get('Authorization') ?? ''
  if (!authHeader.startsWith('Bearer ')) return json({ error: 'unauthorized' }, 401)
  const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SERVICE_KEY, Authorization: authHeader },
  })
  if (!userRes.ok) return json({ error: 'unauthorized' }, 401)
  const userId: string | undefined = (await userRes.json())?.id
  if (!userId) return json({ error: 'unauthorized' }, 401)

  let body: { action?: unknown; barcode?: unknown; format?: unknown; label?: unknown }
  try { body = await req.json() } catch { return json({ error: 'invalid_json' }, 400) }

  const barcode = typeof body.barcode === 'string'
    ? normalizeBarcode(body.barcode, typeof body.format === 'string' ? body.format : undefined)
    : null
  if (!barcode) return json({ error: 'invalid_barcode', message: 'That isn’t a valid product barcode.' }, 400)

  const now = new Date().toISOString()
  const key = `user_id=eq.${userId}&barcode=eq.${barcode}`

  const save = async (product: FoodProduct, scanCount: number) => {
    const res = await rest(`food_products?on_conflict=user_id,barcode&select=${PRODUCT_COLUMNS}`, 'POST', {
      ...product,
      user_id: userId,
      fetched_at: now,
      last_scanned_at: now,
      scan_count: scanCount,
    }, { Prefer: 'resolution=merge-duplicates,return=representation' })
    if (res.status < 200 || res.status >= 300) throw new Error(`food_products upsert ${res.status}`)
    return Array.isArray(res.data) ? res.data[0] : null
  }

  try {
    if (body.action === 'save_label') {
      if (!validLabel(body.label)) return json({ error: 'invalid_label', message: 'Some label values are missing or out of range.' }, 400)
      const existing = await rest(`food_products?${key}&select=scan_count`, 'GET')
      const prior = Array.isArray(existing.data) ? (existing.data[0] as { scan_count?: number } | undefined) : undefined
      const product = await save(fromLabel(body.label, barcode, now.slice(0, 10)), (prior?.scan_count ?? 0) + 1)
      return json({ found: true, product, cached: false })
    }

    if (body.action !== 'lookup') return json({ error: 'invalid_action' }, 400)

    const cachedRes = await rest(`food_products?${key}&select=${PRODUCT_COLUMNS}`, 'GET')
    const cached = Array.isArray(cachedRes.data)
      ? (cachedRes.data[0] as (Record<string, unknown> & { source: string; fetched_at: string; scan_count: number }) | undefined)
      : undefined
    const fresh = cached && (cached.source === 'label'
      || Date.now() - Date.parse(cached.fetched_at) < CACHE_DAYS * 86_400_000)

    if (cached && fresh) {
      const scanCount = (cached.scan_count ?? 0) + 1
      await rest(`food_products?${key}`, 'PATCH', { last_scanned_at: now, scan_count: scanCount }, { Prefer: 'return=minimal' })
      return json({ found: true, product: { ...cached, last_scanned_at: now, scan_count: scanCount }, cached: true })
    }

    // Each database is optional: one failing (or USDA having no key) still
    // lets the other answer.
    const [off, usda] = await Promise.all([
      fetchOff(barcode).catch(e => { console.error('food-lookup off:', e instanceof Error ? e.message : e); return undefined }),
      fetchUsda(barcode).catch(e => { console.error('food-lookup usda:', e instanceof Error ? e.message : e); return undefined }),
    ])
    const product = chooseVersion(off ?? null, usda ?? null)

    if (!product) {
      // Both failed outright (not "not found"): keep showing a stale copy.
      if (cached && off === undefined && (usda === undefined || !USDA_KEY)) {
        return json({ found: true, product: cached, cached: true, stale: true })
      }
      return json({ found: false, barcode, checked: USDA_KEY ? ['off', 'usda'] : ['off'] })
    }
    const saved = await save(product, (cached?.scan_count ?? 0) + 1)
    return json({ found: true, product: saved, cached: false })
  } catch (e) {
    console.error('food-lookup:', e instanceof Error ? e.message : e)
    return json({ error: 'lookup_failed', message: 'Couldn’t look that up. Try again shortly.' }, 502)
  }
})
