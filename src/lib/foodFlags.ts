// Who flags which food additives — the hand-kept lists behind the scan
// screen's additive chips. Each flag names its source; they are never blended
// into one score, because the sources disagree (EWG lists Red 40; EFSA finds
// no overexposure risk for it).
//
// Automatic (src/lib/foodAdditives.json, from Open Food Facts):
//   EFSA overexposure risk — high / moderate / none, for the 65 additives
//   whose intake EFSA has estimated. Rebuild: scripts/build-food-additives.mjs
//
// By hand (this file) — short lists that change a few times a year at most.
// Re-check them yearly, or when a ban is in the news:
//   EWG       Dirty Dozen Guide to Food Chemicals, 2026 edition (read from
//             EWG's published PDF, 2026-11-14). Names only; EWG's text stays
//             on EWG's site, linked.
//   FDA       revoked authorizations
//   California  AB 418, the California Food Safety Act
//   EU        additives not permitted in EU food
//
// Codes are Open Food Facts' E-codes (US labels use names; FOOD_ALIASES maps
// them for products whose ingredients come from USDA or a label photo).

export type FlagTone = 'red' | 'amber' | 'neutral'
export type FlagSourceId = 'efsa' | 'ewg' | 'fda' | 'california' | 'eu'

export interface FlagSource {
  id: FlagSourceId
  name: string
  url: string
}

export const FLAG_SOURCES: Record<FlagSourceId, FlagSource> = {
  efsa: { id: 'efsa', name: 'EFSA', url: 'https://www.efsa.europa.eu/en/topics/topic/food-additives' },
  ewg: {
    id: 'ewg',
    name: 'EWG',
    url: 'https://www.ewg.org/consumer-guides/ewgs-dirty-dozentm-guide-food-chemicals-top-12-avoid',
  },
  fda: {
    id: 'fda',
    name: 'FDA',
    url: 'https://www.fda.gov/food/food-additives-petitions/food-chemical-safety',
  },
  california: {
    id: 'california',
    name: 'California',
    url: 'https://leginfo.legislature.ca.gov/faces/billNavClient.xhtml?bill_id=202320240AB418',
  },
  eu: { id: 'eu', name: 'EU', url: 'https://food.ec.europa.eu/safety/food-improvement-agents/additives_en' },
}

export interface ListedFlag {
  source: FlagSourceId
  tone: FlagTone
  label: string
}

/** EWG's Dirty Dozen Guide to Food Chemicals (2026): 12 entries, 18
 *  chemicals counting the seven dyes. */
export const EWG_FOOD_CHEMICALS_2026: Record<string, string> = {
  e924: 'Potassium bromate',
  e216: 'Propylparaben',
  e320: 'BHA',
  e321: 'BHT',
  e171: 'Titanium dioxide',
  e127: 'Red 3',
  e129: 'Red 40',
  e102: 'Yellow 5',
  e110: 'Yellow 6',
  e133: 'Blue 1',
  e132: 'Blue 2',
  e143: 'Green 3',
  e951: 'Aspartame',
  e310: 'Propyl gallate',
  e955: 'Sucralose',
  e927a: 'Azodicarbonamide (ADA)',
  e319: 'TBHQ',
  e250: 'Sodium nitrite',
}

const BY_CODE: Record<string, ListedFlag[]> = {}
const add = (codes: string[], flag: ListedFlag) => {
  for (const c of codes) (BY_CODE[c] ??= []).push(flag)
}

add(Object.keys(EWG_FOOD_CHEMICALS_2026), { source: 'ewg', tone: 'amber', label: 'On EWG’s Dirty Dozen (2026)' })
// FDA revoked Red No. 3 for food on 2025-01-15; manufacturers have until
// 2027-01-15. Brominated vegetable oil: revoked 2024 (effective 2024-08-02).
add(['e127'], { source: 'fda', tone: 'red', label: 'FDA: banned in food Jan 2027' })
add(['e443'], { source: 'fda', tone: 'red', label: 'FDA: no longer allowed (2024)' })
// AB 418: Red 3, potassium bromate, propylparaben and BVO, from 2027-01-01.
add(['e127', 'e924', 'e216', 'e443'], { source: 'california', tone: 'red', label: 'California: banned Jan 2027' })
// Not permitted in EU food: titanium dioxide (banned 2022), propylparaben
// (removed 2006), potassium bromate, azodicarbonamide, BVO.
add(['e171', 'e216', 'e924', 'e927a', 'e443'], { source: 'eu', tone: 'amber', label: 'Not allowed in the EU' })

export function listedFlags(code: string): ListedFlag[] {
  return BY_CODE[code] ?? []
}

/** US label names for additives whose Open Food Facts name reads oddly here
 *  ("Allura red" is what a US label calls Red 40). */
export const US_NAMES: Record<string, string> = {
  e127: 'Red 3', e129: 'Red 40', e102: 'Yellow 5', e110: 'Yellow 6', e133: 'Blue 1',
  e132: 'Blue 2', e143: 'Green 3', e320: 'BHA', e321: 'BHT', e319: 'TBHQ',
  e924: 'Potassium bromate', e216: 'Propylparaben', e422: 'Glycerin',
  e927a: 'Azodicarbonamide (ADA)', e950: 'Acesulfame potassium', e322: 'Lecithin',
  e322i: 'Lecithin', e471: 'Mono- and diglycerides', e150a: 'Caramel color',
  e150c: 'Caramel color (ammonia)', e150d: 'Caramel color (sulfite ammonia)',
  e960: 'Steviol glycosides', e466: 'Cellulose gum', e621: 'Monosodium glutamate (MSG)',
}

/** Ingredient-list wording → E-code, for USDA and label-photo products
 *  (Open Food Facts products arrive already tagged). Lowercase; matched on
 *  word boundaries, longest first. */
export const FOOD_ALIASES: Record<string, string> = {
  'fd&c red no. 3': 'e127', 'red no. 3': 'e127', 'red 3': 'e127', 'erythrosine': 'e127',
  'fd&c red no. 40': 'e129', 'red no. 40': 'e129', 'red 40': 'e129', 'allura red': 'e129',
  'fd&c yellow no. 5': 'e102', 'yellow no. 5': 'e102', 'yellow 5': 'e102', 'tartrazine': 'e102',
  'fd&c yellow no. 6': 'e110', 'yellow no. 6': 'e110', 'yellow 6': 'e110', 'sunset yellow': 'e110',
  'fd&c blue no. 1': 'e133', 'blue no. 1': 'e133', 'blue 1': 'e133', 'brilliant blue': 'e133',
  'fd&c blue no. 2': 'e132', 'blue no. 2': 'e132', 'blue 2': 'e132', 'indigo carmine': 'e132', 'indigotine': 'e132',
  'fd&c green no. 3': 'e143', 'green no. 3': 'e143', 'green 3': 'e143', 'fast green': 'e143',
  'titanium dioxide': 'e171',
  'butylated hydroxyanisole': 'e320', 'bha': 'e320',
  'butylated hydroxytoluene': 'e321', 'bht': 'e321',
  'tertiary butylhydroquinone': 'e319', 'tert-butylhydroquinone': 'e319', 'tbhq': 'e319',
  'propyl gallate': 'e310', 'propylparaben': 'e216', 'propyl paraben': 'e216',
  'potassium bromate': 'e924', 'bromated flour': 'e924', 'azodicarbonamide': 'e927a',
  'brominated vegetable oil': 'e443',
  'sodium nitrite': 'e250', 'potassium nitrite': 'e249', 'sodium nitrate': 'e251', 'potassium nitrate': 'e252',
  'aspartame': 'e951', 'sucralose': 'e955', 'acesulfame potassium': 'e950', 'acesulfame k': 'e950',
  'ace-k': 'e950', 'saccharin': 'e954', 'erythritol': 'e968', 'xylitol': 'e967', 'sorbitol': 'e420',
  'maltitol': 'e965', 'steviol glycosides': 'e960', 'rebaudioside a': 'e960',
  'lecithin': 'e322', 'glycerin': 'e422', 'glycerol': 'e422', 'polydextrose': 'e1200',
  'carrageenan': 'e407', 'xanthan gum': 'e415', 'guar gum': 'e412', 'gum arabic': 'e414',
  'acacia gum': 'e414', 'cellulose gum': 'e466', 'carboxymethylcellulose': 'e466', 'pectin': 'e440',
  'agar': 'e406', 'locust bean gum': 'e410', 'gellan gum': 'e418',
  'citric acid': 'e330', 'ascorbic acid': 'e300', 'sodium ascorbate': 'e301', 'sodium erythorbate': 'e316',
  'mixed tocopherols': 'e306', 'malic acid': 'e296', 'lactic acid': 'e270', 'phosphoric acid': 'e338',
  'sodium benzoate': 'e211', 'potassium sorbate': 'e202', 'sorbic acid': 'e200',
  'calcium propionate': 'e282', 'sodium propionate': 'e281',
  'monosodium glutamate': 'e621', 'msg': 'e621', 'disodium inosinate': 'e631', 'disodium guanylate': 'e627',
  'caramel color': 'e150a', 'mono and diglycerides': 'e471', 'mono- and diglycerides': 'e471',
  'polysorbate 80': 'e433', 'sodium stearoyl lactylate': 'e481', 'datem': 'e472e',
  'disodium phosphate': 'e339', 'trisodium phosphate': 'e339', 'sodium phosphate': 'e339',
  'sodium tripolyphosphate': 'e452', 'sodium hexametaphosphate': 'e452',
  'sodium aluminum phosphate': 'e541', 'sodium bicarbonate': 'e500', 'calcium carbonate': 'e170',
  'annatto': 'e160b', 'beta carotene': 'e160a', 'paprika extract': 'e160c', 'curcumin': 'e100',
  'silicon dioxide': 'e551', 'calcium chloride': 'e509', 'potassium chloride': 'e508',
}
