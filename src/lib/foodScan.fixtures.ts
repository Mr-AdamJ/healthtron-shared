// Real upstream records for one product, trimmed (fetched 2026-11-14): Quest
// Chocolate Peanut Butter Protein Bar, UPC 888849003907. Open Food Facts has
// the Sept 2025 label (adds glycerin and sucralose); USDA has the Dec 2022
// one — the "two label versions" case.

export const QUEST_OFF = {
  product_name: 'Chocolate Peanut Butter Protein Bar',
  brands: 'Quest',
  serving_size: '1 bar (60 g)',
  serving_quantity: 60,
  nutriscore_grade: 'a',
  nova_group: 4,
  additives_tags: ['en:e1200', 'en:e322', 'en:e322i', 'en:e422', 'en:e955', 'en:e968'],
  allergens_tags: ['en:milk', 'en:nuts', 'en:peanuts', 'en:soybeans'],
  last_modified_t: 1758837967,
  ingredients_text: 'protein blend (milk protein isolate, whey protein isolate), peanuts, polydextrose (prebiotic fiber), water, erythritol, unsweetened chocolate, glycerin, cocoa butter, sodium caseinate, natural flavors, sea salt, stevia sweetener, lecithin (sunflower and/or soy lecithin), almonds, sucralose',
  nutriments: {
    'energy-kcal_100g': 316.666666666667,
    'energy_100g': 1324,
    'proteins_100g': 33.33,
    'carbohydrates_100g': 38.33,
    'sugars_100g': 1.67,
    'fat_100g': 11.67,
    'saturated-fat_100g': 3.33,
    'fiber_100g': 23.3,
    'salt_100g': 0.8325,
    'sodium_100g': 0.333,
  },
}

export const QUEST_USDA = {
  fdcId: 2411270,
  gtinUpc: '888849003907',
  description: 'CHOCOLATE PEANUT BUTTER PROTEIN BARS, CHOCOLATE PEANUT BUTTER',
  brandOwner: 'Quest Nutrition, LLC',
  brandName: 'QUEST',
  ingredients: 'PROTEIN BLEND (MILK I PROTEIN ISOLATE, WHEY PROTEIN ISOLATE), PEANUTS, POLYDEXTROSE (PREBIOTIC FIBER), WATER, ERYTHRITOL, NATURAL FLAVORS, UNSWEETENED CHOCOLATE, COCOA BUTTER. CONTAINS LESS THAN 2% OF THE FOLLOWING: SODIUM CASEINATE, SEA SALT, STEVIA SWEETENER, SUNFLOWER LECITHIN.',
  servingSize: 60.0,
  servingSizeUnit: 'g',
  householdServingFullText: '1 bar',
  publishedDate: '2022-12-22',
  foodCategory: 'Snack, Energy & Granola Bars',
  foodNutrients: [
    { nutrientName: 'Protein', unitName: 'G', value: 33.3 },
    { nutrientName: 'Total lipid (fat)', unitName: 'G', value: 15.0 },
    { nutrientName: 'Energy', unitName: 'KCAL', value: 333 },
    { nutrientName: 'Total Sugars', unitName: 'G', value: 1.67 },
    { nutrientName: 'Fiber, total dietary', unitName: 'G', value: 18.3 },
    { nutrientName: 'Sodium, Na', unitName: 'MG', value: 333 },
    { nutrientName: 'Fatty acids, total saturated', unitName: 'G', value: 5.0 },
  ],
}

export const QUEST_GTIN = '0888849003907'
