import { GeminiProvider } from './gemini.ts'
import { createClient } from 'npm:@supabase/supabase-js@2.117.2'
import type { VisionProvider } from './types.ts'
import { corsHeaders } from '../_shared/cors.ts'
import { checkAiQuota, incrementAiUsage, AI_DAILY_LIMIT } from '../_shared/rateLimit.ts'
import { publicKey, serviceKey } from '../_shared/keys.ts'

function getProvider(): VisionProvider {
  const provider = Deno.env.get('AI_PROVIDER') ?? 'gemini'

  if (provider === 'gemini') {
    const key = Deno.env.get('GEMINI_API_KEY')
    if (!key) throw new Error('AI service not configured')
    return new GeminiProvider(key)
  }

  // Future providers:
  // if (provider === 'openai') return new OpenAIProvider(Deno.env.get('OPENAI_API_KEY')!)
  // if (provider === 'claude') return new ClaudeProvider(Deno.env.get('ANTHROPIC_API_KEY')!)

  throw new Error('AI service not configured')
}

Deno.serve(async (req: Request) => {
  const CORS = corsHeaders(req)
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  // Require a valid Supabase JWT
  const authHeader = req.headers.get('Authorization') ?? ''
  const token = authHeader.replace(/^Bearer\s+/i, '')
  if (!token) return json({ error: 'Unauthorized' }, 401)

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!
  const supabaseKey = publicKey()
  const supabase = createClient(supabaseUrl, supabaseKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
  })
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) return json({ error: 'Unauthorized' }, 401)

  // Per-user daily rate limit. Protects Gemini budget from runaway clients.
  const service = createClient(supabaseUrl, serviceKey())
  if (!(await checkAiQuota(service, user.id))) {
    return json({
      error: 'rate_limit',
      message: `Daily analysis limit of ${AI_DAILY_LIMIT} reached. Try again tomorrow.`,
    }, 429)
  }

  let body: {
    imageBase64?: string
    mimeType?: string
    textDescription?: string
    // mode 'label': read a packaged food's label exactly (food scanning, for a
    // barcode neither food database knows). One or two photos.
    mode?: string
    images?: { base64?: unknown; mimeType?: unknown }[]
  }
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Invalid JSON body' }, 400)
  }

  // Input validation: prevent abuse and ensure safe payloads
  const MAX_IMAGE_BYTES = 10 * 1024 * 1024 // ~10MB base64
  const ALLOWED_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']
  const MAX_DESCRIPTION_LENGTH = 500

  if (body.mode === 'label') {
    const images = Array.isArray(body.images) ? body.images : []
    if (images.length < 1 || images.length > 2) return json({ error: 'Send one or two label photos' }, 400)
    const valid = images.every(i =>
      typeof i?.base64 === 'string' && i.base64.length <= MAX_IMAGE_BYTES
      && typeof i.mimeType === 'string' && ALLOWED_MIMES.includes(i.mimeType))
    if (!valid) return json({ error: 'Unsupported or oversized image' }, 400)
    try {
      const provider = getProvider()
      const reading = await provider.readLabel(images as { base64: string; mimeType: string }[])
      await incrementAiUsage(service, user.id).catch(() => { /* logged inside */ })
      return json({ data: reading, provider: provider.name })
    } catch (err: unknown) {
      console.error('analyze-meal label error:', err instanceof Error ? err.message : String(err))
      return json({ error: 'analysis_failed', message: 'Could not read the label. Try a sharper, closer photo.' }, 500)
    }
  }

  const { imageBase64, mimeType, textDescription } = body

  if (!imageBase64 || !mimeType) {
    return json({ error: 'imageBase64 and mimeType are required' }, 400)
  }

  if (imageBase64.length > MAX_IMAGE_BYTES) {
    return json({ error: 'Image too large (max 10MB)' }, 413)
  }
  if (!ALLOWED_MIMES.includes(mimeType)) {
    return json({ error: 'Unsupported image type' }, 400)
  }
  if (textDescription && textDescription.length > MAX_DESCRIPTION_LENGTH) {
    return json({ error: 'Description too long (max 500 chars)' }, 400)
  }

  try {
    const provider = getProvider()
    const analysis = await provider.analyzeMeal({ imageBase64, mimeType, textDescription })
    // Only charge quota on a successful analysis so transient Gemini failures
    // don't penalize the user.
    // Awaited: a fire-and-forget write can be dropped when the worker exits
    // after the response, which silently disables the daily quota.
    await incrementAiUsage(service, user.id).catch(() => { /* logged inside */ })
    return json({ data: analysis, provider: provider.name })
  } catch (err: unknown) {
    const internal = err instanceof Error ? err.message : String(err)
    console.error('analyze-meal error:', internal)
    // Never forward internal API details to the client
    return json({ error: 'analysis_failed', message: 'Could not analyze the image. Please try again.' }, 500)
  }
})
