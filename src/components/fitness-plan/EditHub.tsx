import { useState } from 'react'
import type { PlanSelections, MetricItem, ActivityItem } from '../../types/fitnessPlan'
import { PageHeader } from '../PageHeader'
import { CARD_BG, CARD_BORDER, MUTED } from '../../theme'
import { AddButton } from './AddButton'
import { GoalRow } from './GoalRow'
import { SaveButton } from './SaveButton'
import { SliderControl } from './SliderControl'
import { InputControl } from './InputControl'

export function EditHub({ selected, targets, onSetTarget, onNavigate, onBack, onStartPlan }: {
  selected: PlanSelections
  targets: Record<string, number>
  onSetTarget: (id: string, value: number) => void
  onNavigate: (sub: 'metrics' | 'behaviors' | 'activities') => void
  onBack: () => void
  onStartPlan: () => void
}) {
  const [expandedItem, setExpandedItem] = useState<string | null>(null)
  const total = selected.metrics.length + selected.behaviors.length + selected.activities.length

  function renderMetricGoal(item: MetricItem) {
    void expandedItem // used for future expand/collapse
    const isTimeMetric = item.id === 'm4' || item.id === 'm5'
    const defaultVal = isTimeMetric ? (item.id === 'm4' ? 30 : 120) : 80
    const targetVal = targets[item.id] || defaultVal
    const targetLabel = isTimeMetric
      ? (item.id === 'm4' ? `${targetVal}m` : `${Math.floor(targetVal / 60)}:${String(targetVal % 60).padStart(2, '0')}`)
      : `Score ${targetVal}`

    return (
      <GoalRow
        key={item.id}
        id={item.id}
        name={item.name}
        value={targetLabel}
        expanded={expandedItem}
        onToggle={setExpandedItem}
      >
        {isTimeMetric ? (
          <InputControl
            label="Weekly target"
            value={targetVal}
            onChange={v => onSetTarget(item.id, v)}
            unit="m"
          />
        ) : (
          <SliderControl
            label="Score target"
            value={targetVal}
            onChange={v => onSetTarget(item.id, v)}
            min={60}
            max={100}
          />
        )}
      </GoalRow>
    )
  }

  function renderActivityGoal(item: ActivityItem) {
    void expandedItem // used for future expand/collapse
    const targetVal = targets[item.id] || 3
    const targetLabel = `${targetVal}d`

    return (
      <GoalRow
        key={item.id}
        id={item.id}
        name={item.name}
        value={targetLabel}
        expanded={expandedItem}
        onToggle={setExpandedItem}
      >
        <SliderControl
          label="Days per week"
          value={targetVal}
          onChange={v => onSetTarget(item.id, v)}
          min={1}
          max={7}
        />
      </GoalRow>
    )
  }

  return (
    <>
      <PageHeader title="Edit Plan" onBack={onBack} />
      <div style={{ padding: "12px 16px 0" }}>
        <div style={{ fontSize: 12, color: MUTED, marginBottom: 20, lineHeight: 1.5 }}>
          Build your weekly plan by selecting metric, behavior and activity goals.
        </div>

        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 14, fontWeight: 500, color: "#fff", marginBottom: 12 }}>Metrics</div>
          <div style={{ background: CARD_BG, borderRadius: 16, padding: 12, border: CARD_BORDER }}>
            {selected.metrics.filter(m => m.hasTarget).map(renderMetricGoal)}
            <AddButton label="metrics" onClick={() => onNavigate('metrics')} />
          </div>
        </div>

        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 14, fontWeight: 500, color: "#fff", marginBottom: 12 }}>Behaviors</div>
          <div style={{ background: CARD_BG, borderRadius: 16, padding: 12, border: CARD_BORDER }}>
            <AddButton label="behaviors" onClick={() => onNavigate('behaviors')} />
          </div>
        </div>

        <div style={{ marginBottom: 24 }}>
          <div style={{ fontSize: 14, fontWeight: 500, color: "#fff", marginBottom: 12 }}>Activities</div>
          <div style={{ background: CARD_BG, borderRadius: 16, padding: 12, border: CARD_BORDER }}>
            {selected.activities.filter(a => a.trackDays).map(renderActivityGoal)}
            <AddButton label="activities" onClick={() => onNavigate('activities')} />
          </div>
        </div>

        <SaveButton label="Start weekly plan" onClick={onStartPlan} disabled={total === 0} />
      </div>
    </>
  )
}
