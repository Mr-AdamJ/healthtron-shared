import type { MetricItem } from '../../types/fitnessPlan'
import { AVAILABLE_METRICS } from '../../types/fitnessPlan'
import { PageHeader } from '../PageHeader'
import { SelectRow } from './SelectRow'
import { SaveButton } from './SaveButton'

export function MetricsSelect({ selected, onToggle, onBack }: {
  selected: MetricItem[]; onToggle: (m: MetricItem) => void; onBack: () => void
}) {
  return (
    <>
      <PageHeader title="Metrics" onBack={onBack} />
      <div style={{ padding: "12px 16px" }}>
        {AVAILABLE_METRICS.map(m => (
          <SelectRow
            key={m.id}
            name={m.name}
            selected={selected.some(s => s.id === m.id)}
            available={m.hasTarget ?? false}
            onToggle={() => onToggle(m)}
          />
        ))}
        <div style={{ marginTop: 20 }}>
          <SaveButton label="Save metrics" onClick={onBack} />
        </div>
      </div>
    </>
  )
}
