import { CARD_BORDER, DIM } from '../../theme'

export function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <div
      onClick={onClick}
      style={{
        textAlign: "center",
        padding: 11,
        borderRadius: 10,
        fontSize: 12,
        color: DIM,
        background: "rgba(255,255,255,0.03)",
        border: CARD_BORDER,
        cursor: "pointer"
      }}
    >
      + Add {label}
    </div>
  )
}
