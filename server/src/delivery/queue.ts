import { randomUUID } from 'node:crypto'

/** 一次投递尝试的结果；'cancelled' = 设置版本已变更，不发送也不重试 */
export type DeliverySendResult = 'sent' | 'retry' | 'failed' | 'cancelled'
/** 落库状态：循环已把 retry 归并为 pending（未达上限）或 failed（达上限） */
export type DeliveryStatus = Exclude<DeliverySendResult, 'retry'> | 'pending'

/** 一次投递尝试的任务快照：id 为业务事件主键，attempts 为已尝试次数 */
export interface DeliveryTask {
  id: string
  attempts: number
  /** 入队时的设置版本；与当前设置不一致即取消投递 */
  settingsVersion: string
}

/**
 * 投递队列表访问适配器：认领 / 发送 / 落结果三步各自触库；
 * 循环本身只负责租约、并发、重试上限与退避策略。
 */
export interface DeliveryQueueAdapter<T extends DeliveryTask> {
  /** 认领到期任务：达到重试上限的直接落 failed，其余打上租约；返回有效任务 */
  claim(now: number, leaseId: string, limit: number): Promise<T[]>
  /** 发送一条：设置版本不匹配时返回 'cancelled' */
  deliver(task: T): Promise<DeliverySendResult>
  /** 落结果：status 已含重试判定，dueAt = now + deliveryBackoffMs(attempts)，并释放租约 */
  settle(task: T, leaseId: string, status: DeliveryStatus, now: number): Promise<void>
  /** 一批认领满额时的提示钩子 */
  onBatchFull?(size: number, limit: number): void
  /** 最终落为 failed 时的提示钩子 */
  onFailed?(task: T): void
}

export const DELIVERY_MAX_ATTEMPTS = 3
/** 租约时长：持租进程崩溃后，其他实例在租约过期后接手同一任务 */
export const DELIVERY_LEASE_MS = 90_000
export const DELIVERY_CLAIM_LIMIT = 12
export const DELIVERY_CONCURRENCY = 4

/** 失败重试退避：首败 60s，其后 180s */
export function deliveryBackoffMs(attempts: number): number {
  return attempts === 0 ? 60_000 : 180_000
}

/** 投递队列循环：认领 →（并发 4）发送 → 落结果；retry 未达上限回 pending，达到上限落 failed */
export async function runDeliveryQueue<T extends DeliveryTask>(adapter: DeliveryQueueAdapter<T>, now = Date.now()): Promise<void> {
  const leaseId = randomUUID()
  const claimed = await adapter.claim(now, leaseId, DELIVERY_CLAIM_LIMIT)
  if (claimed.length === DELIVERY_CLAIM_LIMIT) adapter.onBatchFull?.(claimed.length, DELIVERY_CLAIM_LIMIT)
  for (let i = 0; i < claimed.length; i += DELIVERY_CONCURRENCY) {
    await Promise.all(claimed.slice(i, i + DELIVERY_CONCURRENCY).map(async (task) => {
      const result = await adapter.deliver(task)
      const status: DeliveryStatus = result === 'retry'
        ? task.attempts + 1 < DELIVERY_MAX_ATTEMPTS ? 'pending' : 'failed'
        : result
      await adapter.settle(task, leaseId, status, Date.now())
      if (status === 'failed') adapter.onFailed?.(task)
    }))
  }
}
