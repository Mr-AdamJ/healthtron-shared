#!/usr/bin/env node
// Rebuilds src/lib/foodAdditives.json from Open Food Facts' additive taxonomy.
//
//   node scripts/build-food-additives.mjs            # fetch the live taxonomy
//   node scripts/build-food-additives.mjs path.json  # or use a downloaded copy
//
// Output, keyed by E-code without the "en:" prefix:
//   { "e955": ["Sucralose", ["sweetener"], null, null],
//     "e250": ["Sodium nitrite", ["preservative"], "high", "https://…"] }
//   [name, functions, EFSA overexposure risk ('high' | 'moderate' | 'none' |
//    null = not assessed), EFSA evaluation URL (only when a risk is given)]
//
// The taxonomy is part of the Open Food Facts database (Open Database License);
// the scan screen credits Open Food Facts. Re-run when Open Food Facts adds
// EFSA assessments — it's a few hundred lines that change rarely.

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const SRC = 'https://static.openfoodfacts.org/data/taxonomies/additives.json'
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'lib', 'foodAdditives.json')

const arg = process.argv[2]
const taxonomy = arg
  ? JSON.parse(readFileSync(arg, 'utf8'))
  : await (await fetch(SRC, { headers: { 'User-Agent': 'HealthTRON/1.0 (personal app)' } })).json()

const strip = s => (typeof s === 'string' ? s.replace(/^en:/, '') : null)
const out = {}
for (const [key, entry] of Object.entries(taxonomy)) {
  if (!key.startsWith('en:e') || !entry || typeof entry !== 'object') continue
  const code = key.slice(3)
  const raw = entry.name?.en ?? entry.name?.xx ?? code.toUpperCase()
  // "E955 - Sucralose" → "Sucralose"; a bare "E1520" stays as is.
  const name = raw.replace(/^E\s?\d+[a-z]*(\([ivx]+\))?\s*-\s*/i, '').trim() || raw
  const fns = (entry.additives_classes?.en ?? '')
    .split(',').map(s => strip(s.trim())).filter(Boolean)
  const risk = strip(entry.efsa_evaluation_overexposure_risk?.en)
  const efsaRisk = risk === 'no' ? 'none' : risk === 'high' || risk === 'moderate' ? risk : null
  out[code] = [name, fns, efsaRisk, efsaRisk ? entry.efsa_evaluation_url?.en ?? null : null]
}

const sorted = Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true })))
writeFileSync(OUT, JSON.stringify(sorted) + '\n')
const assessed = Object.values(sorted).filter(v => v[2]).length
console.log(`wrote ${Object.keys(sorted).length} additives (${assessed} with an EFSA risk level) → ${OUT}`)
