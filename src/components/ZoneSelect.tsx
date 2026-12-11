import { useMemo } from 'react'
import { allZones, zoneCity } from '../lib/dates'

/** Every time zone by region, as a native picker. */
export function ZoneSelect({ value, onChange }: { value: string; onChange: (zone: string) => void }) {
  const regions = useMemo(() => {
    const byRegion = new Map<string, string[]>()
    // The saved zone can be one this device lists under another name.
    for (const zone of new Set([value, ...allZones()])) {
      const region = zone.includes('/') ? zone.split('/')[0] : 'Other'
      byRegion.set(region, [...(byRegion.get(region) ?? []), zone])
    }
    return [...byRegion]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([region, zones]) => ({ region, zones: zones.sort((a, b) => zoneCity(a).localeCompare(zoneCity(b))) }))
  }, [value])

  return (
    <div className="fi-select-wrap">
      <select className="fi-select" aria-label="Time zone" value={value} onChange={e => onChange(e.target.value)}>
        {regions.map(({ region, zones }) => (
          <optgroup key={region} label={region}>
            {zones.map(zone => <option key={zone} value={zone}>{zoneCity(zone)}</option>)}
          </optgroup>
        ))}
      </select>
      <span style={{ fontSize: 13, color: 'rgba(255,255,255,0.2)' }}>›</span>
    </div>
  )
}
