import { TEAL, DIM } from '../../theme'

export function SelectRow({ name, selected, available, onToggle }: {
  name: string; selected: boolean; available: boolean; onToggle: () => void
}) {
  return (
    <div
      onClick={available ? onToggle : undefined}
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        padding: 14,
        borderRadius: 10,
        marginBottom: 6,
        background: selected ? "rgba(255,255,255,0.03)" : "rgba(255,255,255,0.02)",
        border: `0.5px solid ${selected ? "rgba(93,202,165,0.3)" : "rgba(255,255,255,0.06)"}`,
        cursor: available ? "pointer" : "default",
        opacity: available ? 1 : 0.7
      }}
    >
      <span style={{ fontSize: 12, color: "#fff", fontWeight: 500, textTransform: "uppercase", letterSpacing: 0.3 }}>{name}</span>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        {!available && (
          <span style={{
            fontSize: 10,
            color: DIM,
            background: "rgba(255,255,255,0.06)",
            padding: "2px 8px",
            borderRadius: 10
          }}>
            Coming soon
          </span>
        )}
        {selected ? (
          <div style={{
            width: 24,
            height: 24,
            borderRadius: "50%",
            background: TEAL,
            display: "flex",
            alignItems: "center",
            justifyContent: "center"
          }}>
            <svg width="12" height="12" viewBox="0 0 12 12">
              <path d="M2.5 6 L5 8.5 L9.5 3.5" fill="none" stroke="#04342C" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </div>
        ) : (
          <div style={{
            width: 24,
            height: 24,
            borderRadius: "50%",
            border: `1.5px solid ${available ? "rgba(255,255,255,0.15)" : "rgba(255,255,255,0.08)"}`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center"
          }}>
            <svg width="10" height="10" viewBox="0 0 10 10">
              <path d="M5 2V8M2 5H8" stroke={available ? "rgba(255,255,255,0.3)" : "rgba(255,255,255,0.12)"} strokeWidth="1.2" strokeLinecap="round" />
            </svg>
          </div>
        )}
      </div>
    </div>
  )
}
