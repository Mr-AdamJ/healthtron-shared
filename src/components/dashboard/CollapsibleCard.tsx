import type { CSSProperties, ReactNode } from 'react'
import { CARD_BG, CARD_BORDER, CARD_TITLE } from '../../theme'

// The Dashboard's fold-open pieces, sharing one ⌃ chevron (pointing up when
// closed, flipped when open): the On Deck card's section rows, and whole
// cards that fold down to their header (Recovery, Nutrition).

const chevronStyle: CSSProperties = {
  fontSize: 12, color: 'rgba(255,255,255,0.2)',
  transition: 'transform 0.2s', display: 'inline-block',
}

export const Chevron = ({ open }: { open: boolean }) => (
  <span aria-hidden="true" style={{ ...chevronStyle, transform: open ? 'rotate(180deg)' : 'rotate(0deg)' }}>⌃</span>
)

// ── Section row: a titled row inside a card that opens what's below it ────

const sectionRowStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between',
  padding: '14px 18px', cursor: 'pointer', userSelect: 'none',
  borderTop: '0.5px solid rgba(255,255,255,0.08)', marginTop: 4,
}
const sectionRowLeftStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 10,
  fontSize: 16, fontWeight: 600, color: '#fff',
}
const sectionRowRightStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 10 }

export function SectionRow({ icon, title, right, open, onClick }: {
  icon?: ReactNode
  title: string
  right?: ReactNode
  open: boolean
  onClick: () => void
}) {
  return (
    <div onClick={onClick} style={sectionRowStyle}>
      <span style={sectionRowLeftStyle}>
        {icon}
        <span>{title}</span>
      </span>
      <span style={sectionRowRightStyle}>
        {right}
        <Chevron open={open} />
      </span>
    </div>
  )
}

// ── Collapsible card: tap the header to fold the card down to it ─────────

const cardOuterStyle: CSSProperties = { margin: '8px 16px' }
const cardInnerStyle: CSSProperties = { background: CARD_BG, borderRadius: 16, border: CARD_BORDER, overflow: 'hidden' }
const headerStyle: CSSProperties = {
  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
  width: '100%', padding: '16px 18px', boxSizing: 'border-box',
  background: 'none', border: 'none', appearance: 'none',
  color: 'inherit', font: 'inherit', textAlign: 'left',
  cursor: 'pointer', userSelect: 'none',
}
// Open, the header sits 14px above the card's content, as the Nutrition
// card's label always did. Shorthand in both styles: on a switch React
// clears a longhand the new style drops (paddingBottom) after setting the
// shorthand, which left the closed header with no bottom padding.
const headerOpenStyle: CSSProperties = { ...headerStyle, padding: '16px 18px 14px' }
const headerRightStyle: CSSProperties = { display: 'flex', alignItems: 'center', gap: 10 }
const summaryStyle: CSSProperties = { fontSize: 12, color: 'rgba(255,255,255,0.5)' }

/** A Dashboard card whose header folds it open and closed. Closed, the
 *  header shows `summary` beside the chevron in place of the content. */
export function CollapsibleCard({ label, summary, open, onToggle, children }: {
  label: string
  summary?: string
  open: boolean
  onToggle: () => void
  children: ReactNode
}) {
  return (
    <div style={cardOuterStyle}>
      <div style={cardInnerStyle}>
        <button type="button" onClick={onToggle} aria-expanded={open} style={open ? headerOpenStyle : headerStyle}>
          <span style={CARD_TITLE}>{label}</span>
          <span style={headerRightStyle}>
            {!open && summary && <span style={summaryStyle}>{summary}</span>}
            <Chevron open={open} />
          </span>
        </button>
        {open && children}
      </div>
    </div>
  )
}

const loadingHeaderStyle: CSSProperties = { ...headerStyle, cursor: 'default' }

/** A collapsible card's place, held while its data loads: the header, with
 *  `text` where a closed card shows its summary. */
export function LoadingCard({ label, text }: { label: string; text: string }) {
  return (
    <div style={cardOuterStyle}>
      <div style={cardInnerStyle}>
        <div role="status" style={loadingHeaderStyle}>
          <span style={CARD_TITLE}>{label}</span>
          <span style={summaryStyle}>{text}</span>
        </div>
      </div>
    </div>
  )
}
