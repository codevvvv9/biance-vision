import { useEffect, useRef } from 'react'

export function useScrollableRegion<T extends HTMLElement>(label: string) {
  const ref = useRef<T | null>(null)
  useEffect(() => {
    const region = ref.current
    if (!region) return
    const sync = () => {
      if (region.scrollWidth > region.clientWidth + 1) {
        region.tabIndex = 0
        region.setAttribute('role', 'region')
        region.setAttribute('aria-label', label)
      } else {
        region.removeAttribute('tabindex')
        region.removeAttribute('role')
        region.removeAttribute('aria-label')
      }
    }
    const resizeObserver = new ResizeObserver(sync)
    const mutationObserver = new MutationObserver(sync)
    resizeObserver.observe(region)
    mutationObserver.observe(region, { childList: true, subtree: true })
    sync()
    return () => {
      resizeObserver.disconnect()
      mutationObserver.disconnect()
      region.removeAttribute('tabindex')
      region.removeAttribute('role')
      region.removeAttribute('aria-label')
    }
  }, [label])
  return ref
}
