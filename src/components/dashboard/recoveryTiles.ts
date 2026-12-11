import type { CSSProperties } from 'react'
import { CARD_BG, CARD_BORDER, LABEL } from '../../theme'

// The shared look of the Recovery card's two Dashboard tiles, Overnight
// Vitals and Sleep report: an 11 pt title across the top, 10 pt labels over
// 28 pt numbers, and the › centered on the right edge in a gutter the tile
// keeps clear (TileChevron in RecoveryCards). Both tiles are buttons that open
// a screen one level deeper.

export const VITAL_NUMBER_SIZE = 28
export const TILE_GUTTER = 30

export const tileStyle: CSSProperties = {
  background: CARD_BG, borderRadius: 16, border: CARD_BORDER,
  padding: `13px ${TILE_GUTTER}px 12px 16px`, position: 'relative', display: 'block',
  width: '100%', textAlign: 'left', color: 'inherit', font: 'inherit', cursor: 'pointer', appearance: 'none',
}
export const tileTitleStyle: CSSProperties = {
  fontSize: 11, fontWeight: 600, letterSpacing: '0.5px', color: LABEL, marginBottom: 9,
}
export const tileLabelStyle: CSSProperties = {
  fontSize: 10, fontWeight: 600, letterSpacing: '0.5px', color: LABEL, marginBottom: 3, whiteSpace: 'nowrap',
}
/** Wraps the number (and any unit beside it); sets the line height. */
export const tileValueStyle: CSSProperties = { whiteSpace: 'nowrap', lineHeight: 1.05 }
export const tileNumberStyle: CSSProperties = { fontSize: VITAL_NUMBER_SIZE, fontWeight: 700 }
export const tileChevronStyle: CSSProperties = {
  position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)',
  fontSize: 20, lineHeight: 1, fontWeight: 400, color: 'rgba(255,255,255,0.3)',
}
