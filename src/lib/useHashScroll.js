import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'

// React renders after the browser has looked for the #hash, so do it here. Sections
// above the target load their content later and push it down: stay on the target
// until the page settles or the visitor moves.
export function useHashScroll() {
  const { hash } = useLocation()

  useEffect(() => {
    if (!/^#[\w-]+$/.test(hash)) return
    const jump = () => document.getElementById(hash.slice(1))?.scrollIntoView({ behavior: 'instant' })
    const observer = new ResizeObserver(jump)
    const inputs = ['wheel', 'touchstart', 'pointerdown', 'keydown']
    const stop = () => {
      observer.disconnect()
      clearTimeout(timer)
      inputs.forEach((type) => window.removeEventListener(type, stop))
    }
    const timer = setTimeout(stop, 4000)
    inputs.forEach((type) => window.addEventListener(type, stop, { passive: true }))
    jump()
    observer.observe(document.body)
    return stop
  }, [hash])
}
