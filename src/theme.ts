// Shared color palette and style constants
export const TEAL = "#5DCAA5"
export const BLUE = "#85B7EB"
export const GREEN = "#97C459"
export const AMBER = "#EF9F27"
export const RED = "#E24B4A"
export const BG = "#111"

export const CARD_BG = "rgba(255,255,255,0.06)"
export const CARD_BORDER = "0.5px solid rgba(255,255,255,0.08)"
export const SUBTLE_BG = "rgba(255,255,255,0.03)"

export const DIM = "rgba(255,255,255,0.35)"
export const MUTED = "rgba(255,255,255,0.5)"
export const LABEL = "rgba(255,255,255,0.4)"

// The small uppercase title at the top of the Dashboard's cards.
export const CARD_TITLE = {
  fontSize: 10, fontWeight: 700, letterSpacing: 1.2,
  color: "rgba(255,255,255,0.38)", textTransform: "uppercase",
} as const

// Sleep stages as Eight Sleep colors them (the Overnight Vitals screen's Sleep data
// card and stages card): interruptions palest, then REM, light, and deep brightest.
export const SLEEP_STAGE_COLORS = {
  awake: "#D5DEFA",
  rem: "#8DB0FF",
  light: "#2C4C93",
  deep: "#2E6BFF",
} as const

// Green / pink dots on a Sleep data target, as Eight Sleep marks them (DOT_GOOD
// also colors a good contributor on the Sleep report tile).
export const DOT_GOOD = "#4CD97B"
export const DOT_LOW = "#F2609E"
