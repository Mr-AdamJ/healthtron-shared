import { TEAL, LABEL } from '../../theme'

export function SliderControl({ label, value, onChange, min, max }: {
  label: string; value: number; onChange: (v: number) => void; min: number; max: number
}) {
  return (
    <div style={{ padding: "12px 0 4px" }}>
      <div style={{ fontSize: 11, letterSpacing: 0.5, color: LABEL, textTransform: "uppercase", marginBottom: 8 }}>{label}</div>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <span style={{ fontSize: 22, fontWeight: 500, color: "#fff", minWidth: 28 }}>{value}</span>
        <input
          type="range"
          min={min}
          max={max}
          value={value}
          onChange={(e) => onChange(parseInt(e.target.value))}
          style={{
            flex: 1,
            height: 4,
            appearance: "none",
            background: "rgba(255,255,255,0.1)",
            borderRadius: 2,
            outline: "none",
            accentColor: TEAL
          }}
        />
      </div>
      <style>{`input[type="range"]::-webkit-slider-thumb { appearance: none; width: 22px; height: 22px; border-radius: 50%; background: ${TEAL}; cursor: pointer; border: none; }`}</style>
    </div>
  )
}
