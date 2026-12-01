import { useEffect, useRef } from "react"

/*
 * Admin lists loaded once and went stale: a new order, restaurant or request
 * only showed after a manual reload. This re-runs a page's loader every 30 s
 * while the tab is visible, and as soon as the tab comes back into view. It
 * skips a tick while the admin is typing in a field, so a refresh never
 * fights an edit. Callers pass a loader that does not show the full-page
 * spinner (a "silent" reload).
 */
export function startAdminAutoRefresh(run, intervalMs = 30000) {
  const tick = () => {
    if (typeof document === "undefined" || document.hidden) return
    const el = document.activeElement
    if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return
    run()
  }
  const id = setInterval(tick, intervalMs)
  const onVisible = () => {
    if (!document.hidden) tick()
  }
  document.addEventListener("visibilitychange", onVisible)
  return () => {
    clearInterval(id)
    document.removeEventListener("visibilitychange", onVisible)
  }
}

export function useAdminAutoRefresh(run, intervalMs = 30000) {
  const latest = useRef(run)
  latest.current = run
  useEffect(() => startAdminAutoRefresh(() => latest.current?.(), intervalMs), [intervalMs])
}
