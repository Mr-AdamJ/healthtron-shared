import type { LabelImage, LabelReading, MealAnalysis, VisionProvider } from './types.ts'

const GEMINI_API_URL = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent'

const ANALYSIS_PROMPT = `You are a nutrition analysis expert. Analyze the image provided.

If it shows a NUTRITION FACTS LABEL: read the values exactly as printed. Don't answer until you're sure.
If it shows a MEAL or FOOD: estimate macros based on typical portion sizes for what you see. Don't answer until you're sure.
If it shows an INGREDIENT LIST: estimate macros for a typical serving. Don't answer until you're sure.

Return ONLY a valid JSON object with exactly these fields:
{
  "name": "short meal or food name (max 40 chars)",
  "description": "brief description of what you see (max 100 chars)",
  "meal_type_suggestion": "breakfast" | "lunch" | "dinner" | "snack" | null,
  "calories": integer or null,
  "protein_g": number or null,
  "carbs_g": number or null,
  "fat_g": number or null,
  "fiber_g": number or null,
  "confidence": "high" (nutrition label) | "medium" (clear meal) | "low" (unclear),
  "notes": "any important caveats, e.g. portion size assumed" or null
}

Do not include markdown, code fences, or any text outside the JSON.`

const LABEL_PROMPT = `You are reading the packaging of one food product: its Nutrition Facts panel and, if shown, its ingredient list and front of pack. There may be one or two photos of the same product.

Copy values EXACTLY as printed. Never estimate or invent a value: use null for anything not visible. Don't answer until you're sure.
- Values are PER SERVING, as the panel prints them (the "per serving" column when there are two).
- serving_g: the serving size in grams (or ml for drinks), from the parentheses, e.g. "1 bar (60g)" → 60.
- sodium_mg: sodium in milligrams.
- ingredients_text: the full ingredient list as printed, in normal sentence case, without the word "Ingredients:".

Return ONLY a valid JSON object with exactly these fields:
{
  "name": "product name from the front of pack, or null (max 80 chars)",
  "brand": "brand, or null",
  "serving_label": "serving size as printed, e.g. \\"1 bar (60g)\\", or null",
  "serving_g": number or null,
  "is_beverage": true | false,
  "kcal": number or null,
  "protein_g": number or null,
  "carbs_g": number or null,
  "sugars_g": number or null,
  "fat_g": number or null,
  "sat_fat_g": number or null,
  "fiber_g": number or null,
  "sodium_mg": number or null,
  "ingredients_text": "string or null",
  "confidence": "high" | "medium" | "low"
}

Do not include markdown, code fences, or any text outside the JSON.`

export class GeminiProvider implements VisionProvider {
  name = 'gemini'
  private apiKey: string

  constructor(apiKey: string) {
    this.apiKey = apiKey
  }

  async analyzeMeal({ imageBase64, mimeType, textDescription }: {
    imageBase64: string
    mimeType: string
    textDescription?: string
  }): Promise<MealAnalysis> {
    const parts: unknown[] = [
      { inline_data: { mime_type: mimeType, data: imageBase64 } },
      { text: textDescription ? `${ANALYSIS_PROMPT}\n\nUser note: ${textDescription}` : ANALYSIS_PROMPT },
    ]
    return await this.generate(parts, 1024) as MealAnalysis
  }

  async readLabel(images: LabelImage[]): Promise<LabelReading> {
    const parts: unknown[] = [
      ...images.map(i => ({ inline_data: { mime_type: i.mimeType, data: i.base64 } })),
      { text: LABEL_PROMPT },
    ]
    // Ingredient lists run long; 2048 leaves room for the whole thing.
    return await this.generate(parts, 2048) as LabelReading
  }

  private async generate(parts: unknown[], maxOutputTokens: number): Promise<unknown> {
    const res = await fetch(`${GEMINI_API_URL}?key=${this.apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: { temperature: 0.1, maxOutputTokens, responseMimeType: 'application/json' },
      }),
    })

    if (!res.ok) {
      const err = await res.text()
      throw new Error(`Gemini API error ${res.status}: ${err}`)
    }

    const data = await res.json()
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? ''

    // Extract JSON object regardless of surrounding markdown or text
    const match = text.match(/\{[\s\S]*\}/)
    if (!match) throw new Error(`No JSON in Gemini response: ${text.slice(0, 200)}`)
    try {
      return JSON.parse(match[0])
    } catch (e) {
      throw new Error(`Failed to parse Gemini JSON: ${e instanceof Error ? e.message : e} — raw: ${match[0].slice(0, 200)}`)
    }
  }
}
