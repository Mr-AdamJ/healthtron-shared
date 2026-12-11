const BLUE = "#85B7EB"

interface Props {
  title: string
  onBack: () => void
  rightAction?: React.ReactNode
}

export function PageHeader({ title, onBack, rightAction }: Props) {
  return (
    <>
      <div style={{ padding: "6px 20px 0", display: "flex", alignItems: "center", gap: 10, justifyContent: "space-between" }}>
        {/* Chevron + title are one back button, iOS-style. The negative
            margins grow the hit area to 44pt tall and out to the screen's
            left edge without moving anything visually. */}
        <button type="button" onClick={onBack} style={{
          display: "flex", alignItems: "center", gap: 10, minHeight: 44,
          margin: "-7px 0 -7px -20px", padding: "0 12px 0 20px",
          background: "none", border: "none", font: "inherit", cursor: "pointer",
        }}>
          <span style={{ fontSize: 24, color: BLUE }}>‹</span>
          <span style={{ fontSize: 20, fontWeight: 500, color: "#fff" }}>{title}</span>
        </button>
        {rightAction && <div>{rightAction}</div>}
      </div>
      <div style={{ margin: "12px 20px 0", borderBottom: "0.5px solid rgba(255,255,255,0.1)" }} />
    </>
  )
}
