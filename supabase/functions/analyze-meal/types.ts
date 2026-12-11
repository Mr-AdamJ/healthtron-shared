export interface MealAnalysis {
  name: string
  description: string
  meal_type_suggestion: 'breakfast' | 'lunch' | 'dinner' | 'snack' | null
  calories: number | null
  protein_g: number | null
  carbs_g: number | null
  fat_g: number | null
  fiber_g: number | null
  confidence: 'high' | 'medium' | 'low'
  notes: string | null
}

/** A packaged food's label as printed (mode 'label', for a scanned barcode
 *  neither food database knows). Values are PER SERVING. */
export interface LabelReading {
  name: string | null
  brand: string | null
  serving_label: string | null
  serving_g: number | null
  is_beverage: boolean
  kcal: number | null
  protein_g: number | null
  carbs_g: number | null
  sugars_g: number | null
  fat_g: number | null
  sat_fat_g: number | null
  fiber_g: number | null
  sodium_mg: number | null
  ingredients_text: string | null
  confidence: 'high' | 'medium' | 'low'
}

export interface LabelImage { base64: string; mimeType: string }

export interface VisionProvider {
  name: string
  analyzeMeal(params: {
    imageBase64: string
    mimeType: string
    textDescription?: string
  }): Promise<MealAnalysis>
  readLabel(images: LabelImage[]): Promise<LabelReading>
}
