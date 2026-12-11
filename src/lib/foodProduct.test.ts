import { describe, it, expect } from 'vitest'
import {
  chooseVersion, expandUpcE, fromLabel, fromOff, fromUsda, hasValidCheckDigit, lookupCodes,
  normalizeBarcode, pickUsdaFood, tidyCase, validLabel, versionsDiffer,
} from '../../supabase/functions/_shared/food.ts'
import { QUEST_GTIN, QUEST_OFF, QUEST_USDA } from './foodScan.fixtures'

describe('barcodes', () => {
  it('checks GS1 check digits', () => {
    expect(hasValidCheckDigit('888849003907')).toBe(true)
    expect(hasValidCheckDigit('888849003908')).toBe(false)
    expect(hasValidCheckDigit('0888849003907')).toBe(true)
    expect(hasValidCheckDigit('96385074')).toBe(true) // EAN-8
  })

  it('normalizes every retail format to GTIN-13', () => {
    expect(normalizeBarcode('888849003907')).toBe(QUEST_GTIN) // UPC-A
    expect(normalizeBarcode('0888849003907')).toBe(QUEST_GTIN) // EAN-13
    expect(normalizeBarcode('00888849003907')).toBe(QUEST_GTIN) // GTIN-14
    expect(normalizeBarcode(' 8 88849 00390 7 ')).toBe(QUEST_GTIN) // typed with spaces
    expect(normalizeBarcode('96385074')).toBe('0000096385074') // EAN-8
    expect(normalizeBarcode('888849003908')).toBeNull() // bad check digit
    expect(normalizeBarcode('12345')).toBeNull()
  })

  it('expands UPC-E to UPC-A', () => {
    // 0 425261 4 → 042100005264 (a published example: last digit 1 → MMM00XXX pattern)
    expect(expandUpcE('04252614')).toBe('042100005264')
    expect(normalizeBarcode('04252614', 'upc_e')).toBe('0042100005264')
    expect(expandUpcE('12345')).toBeNull()
  })

  it('tries the 12-digit form for US codes', () => {
    expect(lookupCodes(QUEST_GTIN)).toEqual([QUEST_GTIN, '888849003907'])
    expect(lookupCodes('0000096385074')).toEqual(['0000096385074', '000096385074', '96385074'])
  })
})

describe('Open Food Facts', () => {
  const off = fromOff(QUEST_OFF, QUEST_GTIN)!

  it('maps the product', () => {
    expect(off.name).toBe('Chocolate Peanut Butter Protein Bar')
    expect(off.brand).toBe('Quest')
    expect(off.serving_g).toBe(60)
    expect(off.per_100g).toEqual({
      kcal: 316.7, protein_g: 33.33, carbs_g: 38.33, sugars_g: 1.67,
      fat_g: 11.67, sat_fat_g: 3.33, fiber_g: 23.3, salt_g: 0.833,
    })
    expect(off.additives).toEqual(['e1200', 'e322', 'e322i', 'e422', 'e955', 'e968'])
    expect(off.allergens).toEqual(['milk', 'nuts', 'peanuts', 'soybeans'])
    expect(off.nova_group).toBe(4)
    expect(off.nutriscore_grade).toBe('a')
    expect(off.source_date).toBe('2025-09-25')
    expect(off.is_beverage).toBe(false)
  })

  it('skips a registered barcode with nothing filled in', () => {
    expect(fromOff({ code: '123' }, QUEST_GTIN)).toBeNull()
    expect(fromOff(null, QUEST_GTIN)).toBeNull()
  })

  it('derives kcal from kJ and salt from sodium when missing', () => {
    const p = fromOff({ product_name: 'X', nutriments: { energy_100g: 418.4, sodium_100g: 0.4 } }, QUEST_GTIN)!
    expect(p.per_100g.kcal).toBe(100)
    expect(p.per_100g.salt_g).toBe(1)
  })
})

describe('USDA', () => {
  it('picks the hit whose gtinUpc matches', () => {
    expect(pickUsdaFood([{ gtinUpc: '000000000000' }, QUEST_USDA], QUEST_GTIN)).toBe(QUEST_USDA)
    expect(pickUsdaFood([{ gtinUpc: '012345678905' }], QUEST_GTIN)).toBeNull()
    expect(pickUsdaFood(undefined, QUEST_GTIN)).toBeNull()
  })

  it('maps the label', () => {
    const u = fromUsda(QUEST_USDA, QUEST_GTIN)!
    expect(u.name).toBe('Chocolate Peanut Butter Protein Bars, Chocolate Peanut Butter')
    expect(u.brand).toBe('Quest')
    expect(u.serving_label).toBe('1 bar (60 g)')
    expect(u.per_100g.kcal).toBe(333)
    expect(u.per_100g.fat_g).toBe(15)
    expect(u.per_100g.salt_g).toBe(0.833)
    expect(u.ingredients_text?.startsWith('Protein blend (milk i protein isolate')).toBe(true)
    expect(u.source_date).toBe('2022-12-22')
    expect(u.additives).toEqual([])
  })

  it('tidies capitals only', () => {
    expect(tidyCase('QUEST NUTRITION, LLC')).toBe('Quest Nutrition, Llc')
    expect(tidyCase('Quest')).toBe('Quest')
  })
})

describe('choosing a version', () => {
  const off = fromOff(QUEST_OFF, QUEST_GTIN)!
  const usda = fromUsda(QUEST_USDA, QUEST_GTIN)!

  it('keeps the newer label and notes the other', () => {
    const p = chooseVersion(off, usda)!
    expect(p.source).toBe('off')
    expect(p.alt_version?.source).toBe('usda')
    expect(p.alt_version?.source_date).toBe('2022-12-22')
    expect(Object.keys(p.upstream).sort()).toEqual(['off', 'usda'])
  })

  it('prefers USDA when its label is newer', () => {
    const p = chooseVersion({ ...off, source_date: '2020-01-01' }, usda)!
    expect(p.source).toBe('usda')
    expect(p.nova_group).toBe(4) // product-family fields come across
    expect(p.allergens).toEqual(['milk', 'nuts', 'peanuts', 'soybeans'])
    expect(p.alt_version?.source).toBe('off')
  })

  it('drops alt_version when the labels match', () => {
    const p = chooseVersion(off, { ...off, source: 'usda', source_date: '2020-01-01' })!
    expect(p.alt_version).toBeNull()
    expect(versionsDiffer(off, usda)).toBe(true)
  })

  it('works with one side missing', () => {
    expect(chooseVersion(off, null)).toBe(off)
    expect(chooseVersion(null, usda)).toBe(usda)
    expect(chooseVersion(null, null)).toBeNull()
  })
})

describe('label photos', () => {
  const label = {
    name: 'Trail mix', serving_g: 40, kcal: 200, protein_g: 6, carbs_g: 16, sugars_g: 8,
    fat_g: 13, sat_fat_g: 2, fiber_g: 3, sodium_mg: 100, ingredients_text: 'Peanuts, raisins',
  }

  it('validates what the app sends', () => {
    expect(validLabel(label)).toBe(true)
    expect(validLabel({ ...label, serving_g: 0 })).toBe(false)
    expect(validLabel({ ...label, name: ' ' })).toBe(false)
    expect(validLabel({ ...label, kcal: -1 })).toBe(false)
    expect(validLabel({ ...label, kcal: null })).toBe(true)
  })

  it('converts per serving to per 100 g', () => {
    const p = fromLabel(label, QUEST_GTIN, '2026-11-14')
    expect(p.per_100g.kcal).toBe(500)
    expect(p.per_100g.protein_g).toBe(15)
    expect(p.per_100g.salt_g).toBe(0.625) // 100 mg sodium per 40 g → 0.25 g salt per 40 g
    expect(p.serving_label).toBe('40 g')
    expect(p.source).toBe('label')
  })
})
