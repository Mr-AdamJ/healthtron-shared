import { useEffect, useState } from 'react'
import { readLast, writeLast } from '../../lib/lastValue'
import { getHomeDateStr } from '../../lib/dates'
import { fetchHRZoneTime, type ZoneTotal } from '../../lib/insights'
import { formatZoneTime, getMaxHR, getZoneBoundaries } from '../../lib/hrZones'
import { AMBER, BLUE, CARD_BG, CARD_BORDER, DIM, GREEN, LABEL, MUTED, RED, TEAL } from '../../theme'

const ZONE_COLORS = [BLUE, TEAL, GREEN, AMBER, RED]
const DAYS = 7

export function HRZoneTile() {
  // Last stored result for today shows at once; the fetch replaces it.
  const [data, setData] = useState<ZoneTotal[] | null>(() => readLast<ZoneTotal[]>('insights_hr_zones', getHomeDateStr()) ?? null)

  useEffect(() => {
    let cancelled = false
    fetchHRZoneTime(DAYS)
      .then(d => {
        writeLast('insights_hr_zones', getHomeDateStr(), d)
        if (!cancelled) setData(d)
      })
      .catch(err => { if (!cancelled) { console.error(err); setData(prev => prev ?? []) } })
    return () => { cancelled = true }
  }, [])

  const totalSec = (data ?? []).reduce((s, z) => s + z.seconds, 0)
  const maxBar = Math.max(1, ...(data ?? []).map(z => z.seconds))
  const maxHR = getMaxHR()
  const boundaries = getZoneBoundaries(maxHR)

  return (
    <div style={{
      background: CARD_BG, borderRadius: 16, border: CARD_BORDER,
      padding: 16, marginBottom: 12,
    }}>
      <div style={{ marginBottom: 14 }}>
        <div style={{ fontSize: 11, fontWeight: 600, letterSpacing: 0.5, color: LABEL }}>HR ZONE TIME · LAST 7 DAYS</div>
      </div>

      {data === null && (
        <div style={{ fontSize: 12, color: MUTED, padding: '8px 0' }}>Loading…</div>
      )}

      {data !== null && totalSec === 0 && (
        <div style={{ fontSize: 12, color: MUTED, padding: '8px 0' }}>
          No workouts with heart-rate data in the last {DAYS} days.
        </div>
      )}

      {data !== null && totalSec > 0 && (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {data.map((z, i) => {
              const pct = maxBar > 0 ? z.seconds / maxBar : 0
              const b = boundaries[i]
              return (
                <div key={z.zone} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div style={{
                    width: 4, height: 20, borderRadius: 2,
                    background: z.seconds > 0 ? ZONE_COLORS[i] : 'rgba(255,255,255,0.1)',
                    flexShrink: 0,
                  }} />
                  <div style={{ width: 110, flexShrink: 0 }}>
                    <span style={{ fontSize: 13, fontWeight: 500, color: '#fff' }}>Zone {z.zone}</span>
                    <span style={{ fontSize: 10, color: DIM, marginLeft: 6 }}>
                      {b?.max === -1 ? `${b.min}+` : `${b?.min}–${b?.max}`}
                    </span>
                  </div>
                  <div style={{ flex: 1, height: 14, borderRadius: 3, background: 'rgba(255,255,255,0.06)', overflow: 'hidden' }}>
                    <div style={{
                      width: `${Math.max(pct * 100, z.seconds > 0 ? 2 : 0)}%`,
                      height: '100%',
                      borderRadius: 3,
                      background: ZONE_COLORS[i],
                      transition: 'width 0.5s ease',
                    }} />
                  </div>
                  <span style={{
                    fontSize: 12, fontWeight: 500, minWidth: 40, textAlign: 'right',
                    color: z.seconds > 0 ? '#fff' : 'rgba(255,255,255,0.2)',
                  }}>
                    {formatZoneTime(z.seconds)}
                  </span>
                </div>
              )
            })}
          </div>
          <div style={{ marginTop: 14, paddingTop: 10, borderTop: '0.5px solid rgba(255,255,255,0.06)' }}>
            <div style={{ fontSize: 10, color: DIM }}>
              Zones based on max HR of {maxHR} bpm. Totals across all recorded workouts.
            </div>
          </div>
        </>
      )}
    </div>
  )
}
