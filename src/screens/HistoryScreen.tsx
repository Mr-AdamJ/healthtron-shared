import { journalStore } from '../store/journalStore'
import type { SleepRating } from '../types/journal'
import { DAYS, MONTHS, toDateStr } from '../lib/dates'

interface Props {
  today: Date
  onBack: () => void
  onPickDate: (date: Date) => void
}

function pillClass(r?: SleepRating) {
  if (!r) return ''
  return { Terrible: 'terrible', Poor: 'poor', Okay: 'okay', Good: 'good', Great: 'great' }[r]
}

function groupByWeek(dates: string[]): { label: string; dates: string[] }[] {
  if (!dates.length) return []
  const groups: { label: string; dates: string[] }[] = []
  let cur: string[] = []
  let curWeekStart = ''

  for (const d of dates) {
    const dt = new Date(d + 'T12:00:00')
    const day = dt.getDay()
    const weekStart = new Date(dt)
    weekStart.setDate(dt.getDate() - day)
    const wk = toDateStr(weekStart)
    if (wk !== curWeekStart) {
      if (cur.length) groups.push({ label: curWeekStart, dates: cur })
      cur = [d]
      curWeekStart = wk
    } else {
      cur.push(d)
    }
  }
  if (cur.length) groups.push({ label: curWeekStart, dates: cur })
  return groups
}

function weekLabel(isoMonday: string, today: Date): string {
  const d = new Date(isoMonday + 'T12:00:00')
  const todayWeekStart = new Date(today)
  todayWeekStart.setDate(today.getDate() - today.getDay())
  if (d.toDateString() === todayWeekStart.toDateString()) return 'This Week'
  const prev = new Date(todayWeekStart)
  prev.setDate(prev.getDate() - 7)
  if (d.toDateString() === prev.toDateString()) return 'Last Week'
  return MONTHS[d.getMonth()] + ' ' + d.getDate()
}

export function HistoryScreen({ today, onBack, onPickDate }: Props) {
  const todayKey = toDateStr(today)
  const streak = journalStore.streak(todayKey)
  const completion = journalStore.completion(todayKey)
  const allDates = journalStore.allDates()
  const groups = groupByWeek(allDates)

  return (
    <div className="screen active" id="screen-history">
      <div className="back-top">
        <div className="back-btn" onClick={onBack}>
          <svg width="7" height="12" viewBox="0 0 7 12" fill="none">
            <path d="M6 1L1 6L6 11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/>
          </svg>
        </div>
        <div className="back-lbl">History</div>
      </div>

      <div className="streak-row">
        <div className="streak-card">
          <div className="streak-num" style={{ color: 'var(--orange)' }}>{streak}</div>
          <div className="streak-meta">
            <span>Day Streak</span>
            <span>Current run</span>
          </div>
        </div>
        <div className="streak-card">
          <div className="streak-num" style={{ color: 'var(--hi)' }}>{completion}%</div>
          <div className="streak-meta">
            <span>Completion</span>
            <span>Last 30 days</span>
          </div>
        </div>
      </div>

      {allDates.length === 0 && (
        <div style={{ padding: '40px 20px', textAlign: 'center', color: 'var(--t3)', fontSize: 13 }}>
          No entries yet. Save your first journal entry to see history.
        </div>
      )}

      {groups.map(group => (
        <div className="hist-week" key={group.label}>
          <div className="hist-wk-lbl">{weekLabel(group.label, today)}</div>
          {group.dates.map(dateKey => {
            const entry = journalStore.get(dateKey)
            const dt = new Date(dateKey + 'T12:00:00')
            const isToday = dateKey === todayKey
            return (
              <div
                className="hist-entry"
                key={dateKey}
                onClick={() => onPickDate(dt)}
              >
                <div>
                  <div className="he-date" style={isToday ? { color: 'var(--hi)' } : {}}>
                    {dt.getDate()}
                  </div>
                  <div className="he-dow">{DAYS[dt.getDay()].slice(0, 3)}</div>
                </div>
                <div className="he-div" />
                <div className="he-body">
                  {entry ? (
                    <>
                      <div className="he-top">
                        {entry.sleepRating && (
                          <div className={`he-pill ${pillClass(entry.sleepRating)}`}>
                            {entry.sleepRating}
                          </div>
                        )}
                        {entry.alcohol !== undefined && (
                          <div className={`he-alc${entry.alcohol !== '0' ? ' warn' : ''}`}>
                            {entry.alcohol} {entry.alcohol === '1' ? 'drink' : 'drinks'}
                          </div>
                        )}
                      </div>
                      <div className="he-tags">
                        {entry.bedActivities.slice(0, 3).map(a => (
                          <span className="he-tag" key={a}>{a}</span>
                        ))}
                        {entry.supplements.slice(0, 2).map(s => (
                          <span className="he-tag" key={s}>{s}</span>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="he-top">
                      <span style={{ fontSize: 11, color: 'var(--t3)' }}>Tap to load</span>
                    </div>
                  )}
                </div>
                <div className="he-chev">›</div>
              </div>
            )
          })}
        </div>
      ))}
      <div style={{ height: 16 }} />
    </div>
  )
}
