import { useEffect, useRef } from 'react'
import { createTicker } from 'biance-vision-brooks'

/**
 * 定时轮询 hook（交易机会方案 T2，docs/trading-opportunities-plan.md §3.7）：
 * 全项目禁 setInterval，周期任务一律 createTicker（setTimeout 自调度，跑完
 * 一轮再排下一次，不会重入/堆积）。卸载或 enabled 变为 false 时 stop() 清理。
 *
 * 首次执行时机与旧 setInterval 等价：start() 后先等 ms 再跑（不 immediate），
 * 需要「先跑一次再轮询」的调用方自行在 effect 里先调一次 fn。
 */
export function useTicker(fn: () => Promise<void> | void, ms: number, opts: { enabled?: boolean } = {}): void {
  const { enabled = true } = opts
  const fnRef = useRef(fn)
  fnRef.current = fn
  useEffect(() => {
    if (!enabled) return
    const ticker = createTicker(() => fnRef.current(), ms)
    ticker.start()
    return () => ticker.stop()
  }, [enabled, ms])
}
