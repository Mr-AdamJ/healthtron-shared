// Front + back body figures with each muscle filled by a value — the muscle
// charts' heat map and the exercise screen's "muscles worked". Shapes in
// ./bodyShapes.

import { MUSCLE_LABELS } from '../../lib/muscles'
import { BACK, BODY_NEUTRAL, FRONT, HEAD, MIRROR, PART_NEUTRAL, type Part } from './bodyShapes'

interface Props {
  /** Fill per muscle; muscles not listed get BODY_NEUTRAL. */
  fills: Record<string, string>
  /** Width of each figure in px (height follows). */
  figureWidth?: number
  /** Tapping a muscle (both figures). */
  onMuscle?: (muscle: string) => void
  /** Outline this muscle (the one picked elsewhere on the screen). */
  selected?: string | null
  labels?: boolean
}

function Figure({ parts, fills, width, onMuscle, selected, title }: {
  parts: Part[]; fills: Record<string, string>; width: number
  onMuscle?: (m: string) => void; selected?: string | null; title: string
}) {
  const height = (width * 204) / 100
  const draw = (p: Part, i: number) => {
    const fill = p.muscle ? fills[p.muscle] ?? BODY_NEUTRAL : PART_NEUTRAL
    const isSel = !!p.muscle && p.muscle === selected
    return (
      <path
        key={i}
        d={p.d}
        fill={fill}
        stroke={isSel ? '#fff' : 'none'}
        strokeWidth={isSel ? 0.8 : 0}
        strokeLinejoin="round"
        onClick={p.muscle && onMuscle ? () => onMuscle(p.muscle!) : undefined}
        style={p.muscle && onMuscle ? { cursor: 'pointer' } : undefined}
      >
        {p.muscle && <title>{MUSCLE_LABELS[p.muscle] ?? p.muscle}</title>}
      </path>
    )
  }
  return (
    <svg width={width} height={height} viewBox="0 0 100 204" role="img" aria-label={title} style={{ display: 'block', overflow: 'visible' }}>
      <ellipse {...HEAD} fill={PART_NEUTRAL} />
      <g>{parts.map(draw)}</g>
      <g transform={MIRROR}>{parts.map(draw)}</g>
    </svg>
  )
}

export function BodyMap({ fills, figureWidth = 120, onMuscle, selected, labels = true }: Props) {
  return (
    <div style={{ display: 'flex', justifyContent: 'center', gap: 8 }}>
      {([['Front', FRONT], ['Back', BACK]] as const).map(([label, parts]) => (
        <div key={label} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
          <Figure parts={parts} fills={fills} width={figureWidth} onMuscle={onMuscle} selected={selected} title={`${label} of body`} />
          {labels && <div style={{ fontSize: 10, color: 'rgba(255,255,255,0.35)', marginTop: 4, letterSpacing: 0.4 }}>{label.toUpperCase()}</div>}
        </div>
      ))}
    </div>
  )
}
