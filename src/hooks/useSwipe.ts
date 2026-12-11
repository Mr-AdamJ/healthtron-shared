import { useRef, useCallback } from 'react'

/** Swipe-to-reveal hook with threshold to avoid flash on tap */
export function useSwipe() {
  const ref = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  const startX = useRef(0)
  const currentX = useRef(0)
  const didSwipe = useRef(false)
  const isOpen = useRef(false)
  const THRESHOLD = 10

  const onTouchStart = useCallback((e: React.TouchEvent) => {
    startX.current = e.touches[0].clientX
    currentX.current = isOpen.current ? -130 : 0
    didSwipe.current = false
  }, [])

  const onTouchMove = useCallback((e: React.TouchEvent) => {
    if (!ref.current) return
    const dx = e.touches[0].clientX - startX.current
    if (!didSwipe.current && Math.abs(dx) < THRESHOLD) return
    didSwipe.current = true
    const base = isOpen.current ? -130 : 0
    const clamped = Math.max(-130, Math.min(0, base + dx))
    currentX.current = clamped
    ref.current.style.transform = `translateX(${clamped}px)`
    ref.current.style.transition = 'none'
    if (actionsRef.current) actionsRef.current.style.visibility = 'visible'
  }, [])

  const onTouchEnd = useCallback(() => {
    if (!ref.current) return
    ref.current.style.transition = 'transform 0.25s ease'
    if (didSwipe.current) {
      if (currentX.current < -60) {
        ref.current.style.transform = 'translateX(-130px)'
        isOpen.current = true
      } else {
        ref.current.style.transform = 'translateX(0)'
        isOpen.current = false
        if (actionsRef.current) {
          const el = actionsRef.current
          setTimeout(() => { if (!isOpen.current) el.style.visibility = 'hidden' }, 250)
        }
      }
    }
  }, [])

  const resetSwipe = useCallback(() => {
    if (!ref.current) return
    ref.current.style.transition = 'transform 0.25s ease'
    ref.current.style.transform = 'translateX(0)'
    isOpen.current = false
    if (actionsRef.current) {
      const el = actionsRef.current
      setTimeout(() => { el.style.visibility = 'hidden' }, 250)
    }
  }, [])

  const isTap = useCallback(() => !didSwipe.current && !isOpen.current, [])

  return { ref, actionsRef, onTouchStart, onTouchMove, onTouchEnd, resetSwipe, isTap }
}
