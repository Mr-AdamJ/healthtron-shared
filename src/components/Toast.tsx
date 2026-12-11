import { useEffect, useState } from 'react'

interface Props {
  message?: string
}

export function Toast({ message = 'Saved ✓' }: Props) {
  const [show, setShow] = useState(false)
  useEffect(() => {
    const t1 = setTimeout(() => setShow(true), 10)
    const t2 = setTimeout(() => setShow(false), 1800)
    return () => { clearTimeout(t1); clearTimeout(t2) }
  }, [])
  return <div className={`toast${show ? ' show' : ''}`}>{message}</div>
}
