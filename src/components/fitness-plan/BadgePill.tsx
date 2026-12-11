import { TEAL, AMBER } from '../../theme'

export function BadgePill({ value, complete }: { value: string; complete: boolean }) {
  return (
    <div style={{
      fontSize: 11,
      fontWeight: 500,
      padding: "3px 10px",
      borderRadius: 20,
      color: complete ? TEAL : AMBER,
      background: complete ? "rgba(93,202,165,0.12)" : "rgba(239,159,39,0.12)"
    }}>
      {value}
    </div>
  )
}
