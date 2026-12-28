/**
 * 机会 worker（docs/trading-opportunities-plan.md §3.5/§3.7）：单个 createTicker
 * ≤10s，跑完再排；每轮 = sweep 评估 → 过期/失效扫描 → 投递队列。
 * stop() 后不再有新的一轮，返回的 Promise 等在跑的一轮结束（优雅退出）。
 */
import { createTicker } from 'biance-vision-brooks'
import { kv, log } from '../logger.js'
import { sweepOpportunities } from './evaluate.js'
import type { EvaluateDeps } from './evaluate.js'
import { runLifecycleChecks } from './lifecycle.js'
import { processOpportunityDeliveries } from './notify.js'

export interface OpportunityWorkerOptions extends EvaluateDeps {
  /** tick 间隔毫秒（默认 10s；测试可调小） */
  tickMs?: number
  /** 可注入时钟（db-check 的 fake clock） */
  now?: () => number
}

export function startOpportunityWorker(options: OpportunityWorkerOptions): () => Promise<void> {
  let running = false
  const now = options.now ?? (() => Date.now())
  const tick = async () => {
    if (running) return
    running = true
    try {
      const cache = await sweepOpportunities({ ingest: options.ingest, repair: options.repair }, now())
      await runLifecycleChecks(cache, now())
      await processOpportunityDeliveries(now())
    } catch (error) {
      log.warn('opportunities', '机会轮次失败，下轮重试', kv({ 错误: (error as Error).message }))
    } finally {
      running = false
    }
  }
  const ticker = createTicker(tick, options.tickMs ?? 10_000, {
    immediate: true,
    onError: () => log.warn('opportunities', '机会轮次异常，下轮重试'),
  })
  ticker.start()
  return async () => {
    ticker.stop()
    while (running) await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
