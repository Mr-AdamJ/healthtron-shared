import { TEAL } from '../../theme'

export function SaveButton({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <div
      onClick={disabled ? undefined : onClick}
      style={{
        textAlign: "center",
        padding: 13,
        borderRadius: 12,
        fontSize: 14,
        fontWeight: 500,
        color: "#04342C",
        background: disabled ? "rgba(93,202,165,0.3)" : TEAL,
        cursor: disabled ? "default" : "pointer",
        opacity: disabled ? 0.5 : 1
      }}
    >
      {label}
    </div>
  )
}
