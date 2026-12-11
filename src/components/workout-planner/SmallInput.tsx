export const SmallInput = ({ value, onChange, width }: {
  value: string | number
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void
  width?: number
}) => (
  <div style={{
    background: "rgba(255,255,255,0.04)",
    border: "0.5px solid rgba(255,255,255,0.12)",
    borderRadius: 6,
    padding: "4px 8px",
    minWidth: width || 36
  }}>
    <input
      type="text"
      value={value}
      onChange={onChange}
      style={{
        background: "transparent",
        border: "none",
        outline: "none",
        color: "#fff",
        fontSize: 13,
        fontWeight: 500,
        width: "100%",
        textAlign: "center",
        fontFamily: "inherit"
      }}
    />
  </div>
)
