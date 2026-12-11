import { createClient } from 'npm:@supabase/supabase-js@2.117.2'
import { corsHeaders } from '../_shared/cors.ts'
import { checkAiQuota, incrementAiUsage, AI_DAILY_LIMIT } from '../_shared/rateLimit.ts'
import { publicKey, serviceKey } from '../_shared/keys.ts'

const GEMINI_API_URL = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent'

const ANALYSIS_PROMPT = `You are a nutrition analysis expert. The user will describe a meal or food item in plain text. Estimate the macronutrient content based on typical portion sizes and common preparations.

If the user specifies a quantity (e.g. "2 hotdogs"), use that quantity. Don't answer until you're sure.
If no quantity is specified, assume one standard serving. Don't answer until you're sure.

Return ONLY a valid JSON object with exactly these fields:
{
  "name": "short meal or food name (max 40 chars)",
  "description": "brief description of what was described and portion assumptions (max 100 chars)",
  "meal_type_suggestion": "breakfast" | "lunch" | "dinner" | "snack" | null,
  "calories": integer or null,
  "protein_g": number or null,
  "carbs_g": number or null,
  "fat_g": number or null,
  "fiber_g": number or null,
  "confidence": "high" (well-known food with clear portion) | "medium" (common food, portion assumed) | "low" (vague description),
  "notes": "any important caveats, e.g. portion size assumed" or null
}

Do not include markdown, code fences, or any text outside the JSON.`

Deno.serve(async (req: Request) => {
  const CORS = corsHeaders(req)
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    })
  if (req.method === 'OPTIONS') return json({ ok: true }, 200)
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

  // Per-user daily rate limit shared with analyze-meal.
  const service = createClient(supabaseUrl, serviceKey())
  if (!(await checkAiQuota(service, user.id))) {
    return json({
      error: 'rate_limit',
      message: `Daily analysis limit of ${AI_DAILY_LIMIT} reached. Try again tomorrow.`,
    }, 429)
  }

  let body: { text?: string }
  try {
    body = await req.json()
  } catch {
    return json({ error: 'Invalid JSON body' }, 400)
  }

  const { text } = body
  if (!text || typeof text !== 'string' || text.trim().length === 0) {
    return json({ error: 'text is required' }, 400)
  }
  if (text.length > 500) {
    return json({ error: 'Text too long (max 500 chars)' }, 400)
  }

  const geminiKey = Deno.env.get('GEMINI_API_KEY')
  if (!geminiKey) return json({ error: 'AI service not configured' }, 500)

  try {
    const res = await fetch(`${GEMINI_API_URL}?key=${geminiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `${ANALYSIS_PROMPT}\n\nUser input: ${text.trim()}` }] }],
        generationConfig: { temperature: 0.1, maxOutputTokens: 1024, responseMimeType: 'application/json' },
      }),
    })

    if (!res.ok) {
      const err = await res.text()
      throw new Error(`Gemini API error ${res.status}: ${err}`)
    }

    const data = await res.json()
    const raw = data.candidates?.[0]?.content?.parts?.[0]?.text ?? ''

    const match = raw.match(/\{[\s\S]*\}/)
    if (!match) throw new Error(`No JSON in Gemini response: ${raw.slice(0, 200)}`)

    const analysis = JSON.parse(match[0])
    // Awaited: a fire-and-forget write can be dropped when the worker exits
    // after the response, which silently disables the daily quota.
    await incrementAiUsage(service, user.id).catch(() => { /* logged inside */ })
    return json({ data: analysis, provider: 'gemini' })
  } catch (err: unknown) {
    const internal = err instanceof Error ? err.message : String(err)
    console.error('analyze-meal-text error:', internal)
    return json({ error: 'analysis_failed', message: 'Could not analyze the description. Please try again.' }, 500)
  }
})
