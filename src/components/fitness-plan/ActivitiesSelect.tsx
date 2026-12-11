import type { ActivityItem } from '../../types/fitnessPlan'
import { GENERIC_ACTIVITIES, RECENT_ACTIVITIES } from '../../types/fitnessPlan'
import { PageHeader } from '../PageHeader'
import { LABEL } from '../../theme'
import { SelectRow } from './SelectRow'
import { SaveButton } from './SaveButton'

export function ActivitiesSelect({ selected, onToggle, onBack }: {
  selected: ActivityItem[]; onToggle: (a: ActivityItem) => void; onBack: () => void
}) {
  return (
    <>
      <PageHeader title="Activities" onBack={onBack} />
      <div style={{ padding: "12px 16px" }}>
        <div style={{ fontSize: 11, letterSpacing: 0.5, color: LABEL, textTransform: "uppercase", marginBottom: 8 }}>Generic activity</div>
        {GENERIC_ACTIVITIES.map(a => (
          <SelectRow
            key={a.id}
            name={a.name}
            selected={selected.some(s => s.id === a.id)}
            available={a.trackDays ?? false}
            onToggle={() => onToggle(a)}
          />
        ))}
        <div style={{ fontSize: 11, letterSpacing: 0.5, color: LABEL, textTransform: "uppercase", marginBottom: 8, marginTop: 16 }}>Recent activities</div>
        {RECENT_ACTIVITIES.map(a => (
          <SelectRow
            key={a.id}
            name={a.name}
            selected={selected.some(s => s.id === a.id)}
            available={false}
            onToggle={() => onToggle(a)}
          />
        ))}
        <div style={{ marginTop: 20 }}>
          <SaveButton label="Save activities" onClick={onBack} />
        </div>
      </div>
    </>
  )
}
