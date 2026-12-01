import { useEffect } from 'react'

function tableLabel(table: HTMLElement): string {
  const text = (element: Element | null | undefined) => element?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
  const heading = text(table.closest('.ant-card')?.querySelector('.ant-card-head-title'))
    || text(table.closest('[role="dialog"]')?.querySelector('.ant-modal-title, .ant-drawer-title'))
    || text(document.querySelector('main h2'))
    || document.title
  const firstColumn = text(table.querySelector('thead th'))
  return firstColumn && !heading.includes(firstColumn) ? `${heading} · ${firstColumn}` : heading
}

export function useAccessibleTables(): void {
  useEffect(() => {
    const clear = (table: HTMLElement) => {
      table.removeAttribute('tabindex')
      table.removeAttribute('role')
      table.removeAttribute('aria-label')
      delete table.dataset.accessibleTableRegion
    }
    const observedTables = new Set<HTMLElement>()
    const sync = () => {
      const currentTables = new Set(document.querySelectorAll<HTMLElement>('.ant-table-content'))
      for (const table of observedTables) {
        if (currentTables.has(table)) continue
        resizeObserver.unobserve(table)
        observedTables.delete(table)
      }
      for (const table of currentTables) {
        if (!observedTables.has(table)) {
          resizeObserver.observe(table)
          observedTables.add(table)
        }
        if (table.scrollWidth > table.clientWidth + 1) {
          table.tabIndex = 0
          table.setAttribute('role', 'region')
          table.setAttribute('aria-label', tableLabel(table))
          table.dataset.accessibleTableRegion = 'true'
        } else if (table.dataset.accessibleTableRegion === 'true') {
          clear(table)
        }
      }
    }
    const resizeObserver = new ResizeObserver(sync)
    const mutationObserver = new MutationObserver(sync)
    for (const id of ['root', 'admin-overlays']) {
      const root = document.getElementById(id)
      if (root) mutationObserver.observe(root, { childList: true, subtree: true })
    }
    sync()
    return () => {
      resizeObserver.disconnect()
      mutationObserver.disconnect()
      for (const table of document.querySelectorAll<HTMLElement>('[data-accessible-table-region]')) clear(table)
    }
  }, [])
}
