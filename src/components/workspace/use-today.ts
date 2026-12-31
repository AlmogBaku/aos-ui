import { useEffect, useState } from "react"

const MINUTE_MS = 60_000

/**
 * The current day for lists that stay on screen: a time today becomes a
 * weekday once the day turns, also in an app that slept through midnight.
 * It changes only with the day, so nothing is drawn again before that.
 */
export function useToday() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const check = () =>
      setNow((current) => {
        const next = new Date()
        return next.toDateString() === current.toDateString() ? current : next
      })
    const timer = window.setInterval(check, MINUTE_MS)
    document.addEventListener("visibilitychange", check)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", check)
    }
  }, [])
  return now
}
