import { memo } from 'react'
import type { CSSProperties } from 'react'
import type { Meal, MealType } from '../../lib/meals'
import { BLUE, GREEN, AMBER, DIM, MUTED } from '../../theme'

const mealTypeLabels: Record<MealType, string> = {
  breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner', snack: 'Snack',
}

// Module-scope style objects — stable identity, no per-render allocation.
// Used by every MealRow in the nutrition + past-day drawers, so the savings
// scale with meal count.
const rowStyle: CSSProperties = {
  display: 'flex',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: 8,
  padding: '10px 16px',
  cursor: 'pointer',
  borderBottom: '0.5px solid rgba(255,255,255,0.04)',
}
const leftStyle: CSSProperties = { flex: 1, minWidth: 0 }
const nameStyle: CSSProperties = { fontSize: 14, color: '#fff', fontWeight: 500 }
const metaStyle: CSSProperties = { fontSize: 12, color: DIM, marginTop: 2 }
const rightStyle: CSSProperties = { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, flexShrink: 0 }
const kcalRowStyle: CSSProperties = { display: 'flex', alignItems: 'baseline', gap: 4 }
const kcalNumStyle: CSSProperties = { fontSize: 14, color: MUTED, fontWeight: 500 }
const kcalUnitStyle: CSSProperties = { fontSize: 11, color: DIM }

const pillBase: CSSProperties = {
  fontSize: 10,
  padding: '2px 8px',
  borderRadius: 20,
  whiteSpace: 'nowrap',
}
const pillStyles: Record<MealType, CSSProperties> = {
  breakfast: { ...pillBase, color: AMBER, background: 'rgba(239,159,39,0.12)' },
  lunch:     { ...pillBase, color: GREEN, background: 'rgba(151,196,89,0.12)' },
  dinner:    { ...pillBase, color: BLUE,  background: 'rgba(133,183,235,0.12)' },
  snack:     { ...pillBase, color: '#c084fc', background: 'rgba(192,132,252,0.12)' },
}

export const MealRow = memo(function MealRow({ meal, onClick }: { meal: Meal; onClick: (meal: Meal) => void }) {
  return (
    <div onClick={() => onClick(meal)} style={rowStyle}>
      <div style={leftStyle}>
        <div style={nameStyle}>{meal.name}</div>
        <div style={metaStyle}>
          {meal.protein_g != null && `P ${Math.round(meal.protein_g)}g`}
          {meal.carbs_g != null && ` · C ${Math.round(meal.carbs_g)}g`}
          {meal.fat_g != null && ` · F ${Math.round(meal.fat_g)}g`}
        </div>
      </div>
      <div style={rightStyle}>
        <div style={kcalRowStyle}>
          <span style={kcalNumStyle}>{meal.calories ? `${Math.round(meal.calories)}` : '—'}</span>
          <span style={kcalUnitStyle}>kcal</span>
        </div>
        <span style={pillStyles[meal.meal_type]}>{mealTypeLabels[meal.meal_type]}</span>
      </div>
    </div>
  )
})
