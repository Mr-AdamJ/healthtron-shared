const moveBtnStyle: React.CSSProperties = {
  fontSize: 16, lineHeight: 1, padding: '4px 6px', cursor: 'pointer',
  borderRadius: 4, background: 'rgba(255,255,255,0.06)',
}

export function MoveButtons({ index, count, onMove }: {
  index: number; count: number; onMove: (from: number, to: number) => void
}) {
  return (
    <div style={{ display: 'flex', gap: 6 }}>
      <div
        onClick={() => onMove(index, index - 1)}
        style={{ ...moveBtnStyle, color: index > 0 ? '#fff' : 'rgba(255,255,255,0.15)' }}
      >&#9650;</div>
      <div
        onClick={() => onMove(index, index + 1)}
        style={{ ...moveBtnStyle, color: index < count - 1 ? '#fff' : 'rgba(255,255,255,0.15)' }}
      >&#9660;</div>
    </div>
  )
}
