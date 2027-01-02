import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'

/**
 * 已打开的层（弹层 / 抽屉 / 浮层）栈：只有栈顶那一层响应 Escape 与 Tab 焦点圈。
 * 层与层叠加时（例如从机会详情弹层里把 K 线放大），按 Esc 先退最上面一层，
 * 再按一次才轮到下面那层——否则两个监听器会同时触发、一次关两层。
 */
const layerStack: symbol[] = []

export function useLayerFocus(ref: RefObject<HTMLElement>, open: boolean, modal: boolean, close: () => void): void {
  const closeRef = useRef(close)
  closeRef.current = close
  useEffect(() => {
    if (!open) return undefined
    const previous = document.activeElement as HTMLElement | null
    const root = ref.current
    const layer = Symbol('layer')
    layerStack.push(layer)
    if (modal) root?.focus()
    const isTop = (): boolean => layerStack[layerStack.length - 1] === layer
    const keydown = (e: KeyboardEvent): void => {
      if (!isTop()) return
      if (e.key === 'Escape') {
        e.preventDefault()
        closeRef.current()
        return
      }
      if (!modal || e.key !== 'Tab' || !root) return
      const nodes = [...root.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]')].filter(n => n.getClientRects().length > 0)
      const first = nodes[0], last = nodes[nodes.length - 1]
      if (!first) {
        e.preventDefault()
        return
      }
      if (e.shiftKey && (document.activeElement === first || document.activeElement === root)) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && (document.activeElement === last || document.activeElement === root)) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', keydown)
    return () => {
      document.removeEventListener('keydown', keydown)
      const i = layerStack.indexOf(layer)
      if (i >= 0) layerStack.splice(i, 1)
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [ref, open, modal])
}
