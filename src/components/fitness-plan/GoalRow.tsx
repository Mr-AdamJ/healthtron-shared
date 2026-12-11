import { TEAL } from '../../theme'

export function GoalRow({ id, name, value, expanded, onToggle, children }: {
  id: string; name: string; value: string; expanded: string | null; onToggle: (id: string) => void; children: React.ReactNode
}) {
  const isOpen = expanded === id
  return (
    <div style={{
      borderRadius: 10,
      overflow: "hidden",
      marginBottom: 6,
      background: "rgba(255,255,255,0.03)",
      border: `0.5px solid ${isOpen ? "rgba(93,202,165,0.3)" : "rgba(93,202,165,0.2)"}`
    }}>
      <div
        onClick={() => onToggle(id)}
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: "12px 14px",
          cursor: "pointer"
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <div style={{ width: 6, height: 6, borderRadius: "50%", background: TEAL, flexShrink: 0 }} />
          <span style={{ fontSize: 12, color: "#fff", fontWeight: 500, textTransform: "uppercase", letterSpacing: 0.3 }}>{name}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <span style={{ fontSize: 12, color: TEAL, fontWeight: 500 }}>{value}</span>
          <span style={{
            fontSize: 12,
            color: TEAL,
            transition: "transform 0.2s",
            display: "inline-block",
            transform: isOpen ? "rotate(180deg)" : "rotate(0deg)"
          }}>
            ⌃
          </span>
        </div>
      </div>
      {isOpen && (
        <div style={{ padding: "0 14px 12px", borderTop: "0.5px solid rgba(255,255,255,0.06)" }}>
          {children}
        </div>
      )}
    </div>
  )
}
