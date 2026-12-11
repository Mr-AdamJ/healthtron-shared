import { lazy, Suspense, useEffect, useState } from 'react'
import { PageHeader } from '../components/PageHeader'
import { ProgressionTile } from '../components/insights/ProgressionTile'
import { TrainingLoadTile } from '../components/insights/TrainingLoadTile'
import { HRZoneTile } from '../components/insights/HRZoneTile'
import { MuscleTile } from '../components/insights/MuscleTile'
import { useTrainingData } from '../hooks/useTrainingData'
import { CARD_BG, CARD_BORDER, DIM, MUTED } from '../theme'

const MusclesScreen = lazy(() => import('./MusclesScreen').then(m => ({ default: m.MusclesScreen })))
const ExerciseLibraryScreen = lazy(() => import('./ExerciseLibraryScreen').then(m => ({ default: m.ExerciseLibraryScreen })))
const ExerciseDetailScreen = lazy(() => import('./ExerciseDetailScreen').then(m => ({ default: m.ExerciseDetailScreen })))

interface Props {
  onBack: () => void
}

// Insights' own screens, as a stack: Back pops one.
type View =
  | { name: 'main' }
  | { name: 'muscles' }
  | { name: 'library'; muscle?: string | null }
  | { name: 'exercise'; id: string }

export function InsightsScreen({ onBack }: Props) {
  const [stack, setStack] = useState<View[]>([{ name: 'main' }])
  const view = stack[stack.length - 1]
  const push = (v: View) => setStack(s => [...s, v])
  const pop = () => setStack(s => (s.length > 1 ? s.slice(0, -1) : s))
  const { sets, library, work, activitiesFailed, error } = useTrainingData()

  // Each pushed / popped screen starts at the top.
  useEffect(() => { window.scrollTo(0, 0) }, [stack.length])

  const fallback = <div style={{ padding: 24, color: MUTED, fontSize: 13, textAlign: 'center' }}>Loading…</div>

  if (view.name === 'muscles') {
    return (
      <Suspense fallback={fallback}>
        <MusclesScreen work={work} error={error} activitiesFailed={activitiesFailed} onBack={pop} onBrowse={m => push({ name: 'library', muscle: m })} />
      </Suspense>
    )
  }
  if (view.name === 'library') {
    return (
      <Suspense fallback={fallback}>
        <ExerciseLibraryScreen library={library} sets={sets} initialMuscle={view.muscle} onBack={pop} onExercise={id => push({ name: 'exercise', id })} />
      </Suspense>
    )
  }
  if (view.name === 'exercise') {
    return (
      <Suspense fallback={fallback}>
        <ExerciseDetailScreen
          key={view.id}
          exercise={library ? library.find(e => e.id === view.id) ?? null : null}
          onBack={pop}
        />
      </Suspense>
    )
  }

  return (
    <div className="screen active" id="screen-insights">
      <PageHeader title="Insights" onBack={onBack} />
      <div style={{ padding: '8px 16px 20px' }}>
        <MuscleTile work={work} error={error} onOpen={() => push({ name: 'muscles' })} />
        <button type="button" onClick={() => push({ name: 'library' })} style={{
          display: 'flex', alignItems: 'center', width: '100%', textAlign: 'left', font: 'inherit', cursor: 'pointer',
          background: CARD_BG, borderRadius: 16, border: CARD_BORDER, padding: '14px 16px', marginBottom: 12, gap: 10,
        }}>
          <span style={{ flex: 1 }}>
            <span style={{ display: 'block', fontSize: 15, color: '#fff', fontWeight: 500 }}>Exercise Library</span>
            <span style={{ display: 'block', fontSize: 12, color: DIM, marginTop: 2 }}>
              {library ? `${library.length} exercises · muscles, records, history` : 'Muscles, records, history'}
            </span>
          </span>
          <span style={{ fontSize: 16, color: 'rgba(255,255,255,0.25)' }}>›</span>
        </button>
        <ProgressionTile onExercise={id => push({ name: 'exercise', id })} />
        <HRZoneTile />
        <TrainingLoadTile />
      </div>
    </div>
  )
}
