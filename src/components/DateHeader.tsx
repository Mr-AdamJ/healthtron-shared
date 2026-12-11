import { useState } from 'react'
import { DAYS, MONTHS, MONTHS_LONG } from '../lib/dates'

interface Props {
  current: Date
  today: Date
  onChange: (d: Date) => void
}

export function DateHeader({ current, today, onChange }: Props) {
  const [calOpen, setCalOpen] = useState(false)
  const [calY, setCalY] = useState(current.getFullYear())
  const [calM, setCalM] = useState(current.getMonth())

  const isToday = current.toDateString() === today.toDateString()
  const isFuture = current > today

  function label() {
    if (isToday) return 'Today'
    return `${DAYS[current.getDay()].slice(0, 3)}, ${MONTHS[current.getMonth()]} ${current.getDate()}`
  }

  function shift(d: number) {
    const n = new Date(current)
    n.setDate(n.getDate() + d)
    if (n > today) return
    onChange(n)
  }

  function toggleCal() {
    if (!calOpen) {
      setCalY(current.getFullYear())
      setCalM(current.getMonth())
    }
    setCalOpen(o => !o)
  }

  function calShift(d: number) {
    let m = calM + d, y = calY
    if (m < 0) { m = 11; y-- }
    if (m > 11) { m = 0; y++ }
    setCalM(m); setCalY(y)
  }

  function pickDate(y: number, m: number, day: number) {
    const dt = new Date(y, m, day)
    if (dt > today) return
    onChange(dt)
    setCalOpen(false)
  }

  function renderCalGrid() {
    const cells: React.ReactNode[] = []
    const dows = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
    cells.push(...dows.map((d, i) => <div key={`dow${i}`} className="cal-dow">{d}</div>))

    const firstDay = new Date(calY, calM, 1).getDay()
    const prevDays = new Date(calY, calM, 0).getDate()
    const daysInMonth = new Date(calY, calM + 1, 0).getDate()

    for (let i = firstDay - 1; i >= 0; i--) {
      cells.push(<div key={`p${i}`} className="cal-cell other-month">{prevDays - i}</div>)
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const dt = new Date(calY, calM, d)
      const fut = dt > today
      const isTod = dt.toDateString() === today.toDateString()
      const isSel = dt.toDateString() === current.toDateString()
      let cls = 'cal-cell'
      if (fut) cls += ' future'
      else if (isSel) cls += ' selected'
      else if (isTod) cls += ' today-cell'
      cells.push(
        <div key={d} className={cls} onClick={() => pickDate(calY, calM, d)}>{d}</div>
      )
    }
    return cells
  }

  return (
    <div className="date-header">
      <div className="date-row">
        <div className="d-arrow" onClick={() => shift(-1)}>‹</div>
        <div
          className={`d-label${isToday ? '' : ' past'}${calOpen ? ' cal-open' : ''}`}
          onClick={toggleCal}
        >
          {label()}
        </div>
        <div className={`d-arrow${isFuture || isToday ? ' dim' : ''}`} onClick={() => shift(1)}>›</div>
      </div>
      <div className={`cal-dropdown${calOpen ? ' open' : ''}`}>
        <div className="cal-inner">
          <div className="cal-nav">
            <div className="cal-arr" onClick={() => calShift(-1)}>‹</div>
            <div className="cal-month">{MONTHS_LONG[calM]} {calY}</div>
            <div className="cal-arr" onClick={() => calShift(1)}>›</div>
          </div>
          <div className="cal-grid">{renderCalGrid()}</div>
        </div>
      </div>
    </div>
  )
}
