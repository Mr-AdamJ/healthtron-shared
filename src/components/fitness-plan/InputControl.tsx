import { MUTED, LABEL } from '../../theme'

export function InputControl({ label, value, onChange, unit }: {
  label: string; value: number; onChange: (v: number) => void; unit: string
}) {
  return (
    <div style={{ padding: "12px 0 4px" }}>
      <div style={{ fontSize: 11, letterSpacing: 0.5, color: LABEL, textTransform: "uppercase", marginBottom: 8 }}>{label}</div>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <div style={{
          background: "rgba(255,255,255,0.04)",
          border: "0.5px solid rgba(255,255,255,0.12)",
          borderRadius: 8,
          padding: "6px 12px",
          minWidth: 52
        }}>
          <input
            type="number"
            value={value}
            min={1}
            max={60}
            onChange={(e) => onChange(parseInt(e.target.value) || 0)}
            style={{
              background: "transparent",
              border: "none",
              outline: "none",
              color: "#fff",
              fontSize: 20,
              fontWeight: 500,
              width: 36,
              textAlign: "center",
              fontFamily: "inherit"
            }}
          />
        </div>
        <span style={{ fontSize: 14, color: MUTED }}>{unit}</span>
      </div>
    </div>
  )
}
