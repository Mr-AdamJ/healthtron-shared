import { describe, it, expect } from 'vitest'
import { chooseVersion, fromOff, fromUsda } from '../../supabase/functions/_shared/food.ts'
import {
  additiveInfo, amountFor, detectAdditives, effectiveAdditives, energyLevel, fitsYourDay, goodAndBad,
  goodLevel, gramsFor, mealFromItems, mealItem, trafficLevel, versionNote, type ScannedProduct,
} from './foodScan'
import { EWG_FOOD_CHEMICALS_2026, FOOD_ALIASES } from './foodFlags'
import additives from './foodAdditives.json'
import { QUEST_GTIN, QUEST_OFF, QUEST_USDA } from './foodScan.fixtures'

const quest = chooseVersion(fromOff(QUEST_OFF, QUEST_GTIN), fromUsda(QUEST_USDA, QUEST_GTIN)) as ScannedProduct

describe('additives', () => {
  it('reads label names and printed numbers', () => {
    expect(detectAdditives('Sugar, FD&C Red No. 40, Yellow 5 Lake, soy lecithin, E330').sort())
      .toEqual(['e102', 'e129', 'e322', 'e330'].sort())
    expect(detectAdditives('Contains BHT to preserve freshness')).toEqual(['e321'])
    // Word boundaries: "bhat" isn't BHA, "agarwood" isn't agar
    expect(detectAdditives('bhatura, agarwood')).toEqual([])
    expect(detectAdditives(null)).toEqual([])
  })

  it('merges tags with the ingredient text and drops general codes', () => {
    expect(effectiveAdditives(quest)).toEqual(['e322i', 'e422', 'e955', 'e968', 'e1200'])
  })

  it('names who flags what', () => {
    const sucralose = additiveInfo('e955')
    expect(sucralose.name).toBe('Sucralose')
    expect(sucralose.tone).toBe('amber')
    expect(sucralose.flags.map(f => f.source)).toEqual(['ewg'])

    const nitrite = additiveInfo('e250')
    expect(nitrite.tone).toBe('red')
    expect(nitrite.flags.map(f => f.source)).toEqual(['efsa', 'ewg'])

    const red3 = additiveInfo('e127')
    expect(red3.name).toBe('Red 3')
    expect(red3.flags.map(f => f.source).sort()).toEqual(['california', 'ewg', 'fda'])

    // EWG lists Red 40; EFSA finds no overexposure risk — both shown.
    const red40 = additiveInfo('e129')
    expect(red40.flags.map(f => [f.source, f.tone])).toEqual([['ewg', 'amber'], ['efsa', 'neutral']])

    const lecithin = additiveInfo('e322i')
    expect(lecithin.name).toBe('Lecithin')
    expect(lecithin.tone).toBe('none')
    expect(lecithin.functions).toEqual(['antioxidant', 'emulsifier'])
  })

  it('has every flagged and aliased code in the reference file', () => {
    const ref = additives as Record<string, unknown>
    expect(Object.keys(EWG_FOOD_CHEMICALS_2026).filter(c => !ref[c])).toEqual([])
    expect([...new Set(Object.values(FOOD_ALIASES))].filter(c => !ref[c])).toEqual([])
  })
})

describe('levels', () => {
  it('uses UK traffic lights', () => {
    expect(trafficLevel('salt', 0.83, false)).toBe('moderate')
    expect(trafficLevel('salt', 0.3, false)).toBe('low')
    expect(trafficLevel('sugars', 22.6, false)).toBe('high')
    expect(trafficLevel('sugars', 10.6, true)).toBe('moderate') // a cola: 10.6 g / 100 ml
    expect(trafficLevel('sugars', 11.3, true)).toBe('high')
  })

  it('scores energy, protein and fiber with Nutri-Score points', () => {
    expect(energyLevel(316.7, false)).toBe('moderate') // 1325 kJ → 3 points
    expect(energyLevel(60, false)).toBe('low')
    expect(energyLevel(500, false)).toBe('high')
    expect(energyLevel(42, true)).toBe('moderate') // cola
    expect(goodLevel('protein', 33.3)).toBe('excellent')
    expect(goodLevel('protein', 8)).toBe('good')
    expect(goodLevel('protein', 3)).toBeNull()
    expect(goodLevel('fiber', 23.3)).toBe('excellent')
  })

  it('builds the Quest bar breakdown', () => {
    const { negatives, positives } = goodAndBad(quest, effectiveAdditives(quest).map(additiveInfo))
    expect(negatives.map(r => [r.key, r.tone, r.detail])).toEqual([
      ['nova', 'red', 'Ultra-processed (NOVA 4)'],
      ['additives', 'amber', '1 of 5 flagged'],
      ['sat_fat', 'amber', 'Moderate'],
      ['salt', 'amber', 'Moderate'],
      ['kcal', 'amber', 'Moderate'],
    ])
    expect(positives.map(r => [r.key, r.detail])).toEqual([
      ['protein', 'Excellent amount'],
      ['fiber', 'Excellent amount'],
      ['sugars', 'Low'],
    ])
  })
})

describe('amounts', () => {
  it('scales per 100 g to servings', () => {
    expect(gramsFor(quest, 1)).toBe(60)
    expect(gramsFor({ serving_g: null }, 1.5)).toBe(150)
    const a = amountFor(quest.per_100g, 60)
    expect(a.kcal).toBe(190)
    expect(a.protein_g).toBe(20)
    expect(a.fat_g).toBe(7)
  })

  it('relates an amount to the targets', () => {
    expect(fitsYourDay(amountFor(quest.per_100g, 60), { calories: 2600, protein_g: 142 }))
      .toBe('14% of your 142 g protein target, 7% of your 2,600 kcal.')
    expect(fitsYourDay(amountFor(quest.per_100g, 60), { calories: null, protein_g: null })).toBeNull()
  })

  it('says how the two label versions differ', () => {
    expect(versionNote(quest)).toBe(
      'Two label versions found. Showing Sep 2025 (Open Food Facts). USDA’s Dec 2022 label: 200 kcal, 9 g fat, no sucralose.',
    )
    expect(versionNote({ ...quest, alt_version: null })).toBeNull()
  })

  it('builds a meal from scanned items', () => {
    const one = mealItem(quest, 1)
    expect(one).toMatchObject({ barcode: QUEST_GTIN, grams: 60, kcal: 190, protein_g: 20, flagged_additives: ['e955'] })
    const meal = mealFromItems([one, mealItem(quest, 0.5)])
    expect(meal.name).toBe('Chocolate Peanut Butter Protein Bar + 1 more')
    expect(meal.calories).toBe(285)
    expect(meal.protein_g).toBe(30)
    expect(meal.description).toBe('1 × Quest Chocolate Peanut Butter Protein Bar (60 g); 0.5 × Quest Chocolate Peanut Butter Protein Bar (30 g)')
  })
})
