import type { BehaviorItem } from '../../types/fitnessPlan'
import { AVAILABLE_BEHAVIORS } from '../../types/fitnessPlan'
import { PageHeader } from '../PageHeader'
import { SelectRow } from './SelectRow'
import { SaveButton } from './SaveButton'

export function BehaviorsSelect({ selected, onToggle, onBack }: {
  selected: BehaviorItem[]; onToggle: (b: BehaviorItem) => void; onBack: () => void
}) {
  return (
    <>
      <PageHeader title="Behaviors" onBack={onBack} />
      <div style={{ padding: "12px 16px" }}>
        {AVAILABLE_BEHAVIORS.map(b => (
          <SelectRow
            key={b.id}
            name={b.name}
            selected={selected.some(s => s.id === b.id)}
            available={false}
            onToggle={() => onToggle(b)}
          />
        ))}
        <div style={{ marginTop: 20 }}>
          <SaveButton label="Save behaviors" onClick={onBack} />
        </div>
      </div>
    </>
  )
}
