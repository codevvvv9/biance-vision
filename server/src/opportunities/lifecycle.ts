/**
 * 机会生命周期（docs/trading-opportunities-plan.md §3.6）：
 * - 事件机会过期扫描：expiresAt < now → expired（状态型 1d 不设窗口，不受影响）。
 * - 永续 active 失效：信号周期（4h）收盘价穿过 ref.stop 或方向周期（1d）AI 反向
 *   → invalidated + 离场提醒。
 * - managing 的 R 跟踪：每根 1h 收盘算一次 rMultiple；首次跨越 +1R / +1.5R / +2R
 *   各提醒一次（游标记在 opportunity_periods.state）；4h 收盘跌破止损或日线 AI
 *   反向 → 离场提醒且 invalidated（用户仍可手动 closed）。
 * - 已实现 R：closed 的 exit 动作带离场价，补写 realizedR 进动作流水（当日纪律读它）。
 * - 日切纪律清零：纪律计数按手册时区 dayStart 计算，跨日自然归零，无需额外状态。
 * 全部只基于已收盘 K 线，不盘中刷。
 */
import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm'
import { rMultiple } from 'biance-vision-brooks'
import type { FrameCache, OpportunitySeries } from './frames.js'
import { kv, log } from '../logger.js'
import { requireDb } from '../market/common.js'
import { getPublishedDefinition } from './playbookStore.js'
import { opportunities, opportunityActions, opportunityPeriods } from './models.js'
import { toOpportunity } from './store.js'
import { OPPORTUNITY_CHANNEL } from './notify.js'

type OpportunityRow = typeof opportunities.$inferSelect

/** 过期扫描：active 且 expiresAt 已过 → expired；返回迁移条数 */
export async function expireOpportunities(now: number): Promise<number> {
  const rows = await requireDb().update(opportunities)
    .set({ status: 'expired' })
    .where(and(eq(opportunities.status, 'active'), isNotNull(opportunities.expiresAt), lt(opportunities.expiresAt, now)))
    .returning({ id: opportunities.id })
  return rows.length
}

function seriesOf(row: OpportunityRow): OpportunitySeries {
  return { marketType: row.marketType, priceType: 'trade', symbol: row.symbol }
}

async function remind(row: OpportunityRow, label: string, now: number, extra: Record<string, unknown> = {}): Promise<void> {
  await requireDb().insert(opportunityActions).values({
    id: randomUUID(), opportunityId: row.id, action: 'reminder', payload: { label, ...extra }, createdAt: now,
  })
  // 站内实时：机会行有状态/提醒变化时同样发 LISTEN，/ws 按 owner 转发最新机会
  await requireDb().execute(sql`select pg_notify(${OPPORTUNITY_CHANNEL}, ${row.id})`)
}

async function invalidate(row: OpportunityRow, now: number): Promise<void> {
  await requireDb().update(opportunities).set({ status: 'invalidated' }).where(eq(opportunities.id, row.id))
}

/** 提醒游标：periods.state.reminders[opportunityId] = 已提醒的最高档（1 / 1.5 / 2） */
async function reminderCursor(row: OpportunityRow): Promise<number> {
  const [period] = await requireDb().select({ state: opportunityPeriods.state }).from(opportunityPeriods)
    .where(and(
      eq(opportunityPeriods.ownerId, row.ownerId), eq(opportunityPeriods.playbookId, row.playbookId),
      eq(opportunityPeriods.marketType, row.marketType), eq(opportunityPeriods.symbol, row.symbol),
      eq(opportunityPeriods.interval, row.interval),
    ))
  const reminders = period?.state?.reminders
  const value = reminders !== undefined && reminders !== null && typeof reminders === 'object' && row.id in reminders
    ? (reminders as Record<string, unknown>)[row.id]
    : undefined
  return typeof value === 'number' ? value : 0
}

async function advanceReminderCursor(row: OpportunityRow, level: number): Promise<void> {
  const key = { ownerId: row.ownerId, playbookId: row.playbookId, marketType: row.marketType, symbol: row.symbol, interval: row.interval }
  const [period] = await requireDb().select({ state: opportunityPeriods.state }).from(opportunityPeriods)
    .where(and(
      eq(opportunityPeriods.ownerId, key.ownerId), eq(opportunityPeriods.playbookId, key.playbookId),
      eq(opportunityPeriods.marketType, key.marketType), eq(opportunityPeriods.symbol, key.symbol),
      eq(opportunityPeriods.interval, key.interval),
    ))
  const reminders = (period?.state?.reminders ?? {}) as Record<string, unknown>
  reminders[row.id] = level
  await requireDb().update(opportunityPeriods).set({ state: { ...(period?.state ?? {}), reminders } })
    .where(and(
      eq(opportunityPeriods.ownerId, key.ownerId), eq(opportunityPeriods.playbookId, key.playbookId),
      eq(opportunityPeriods.marketType, key.marketType), eq(opportunityPeriods.symbol, key.symbol),
      eq(opportunityPeriods.interval, key.interval),
    ))
}

/** 已实现 R 补写：closed 且 exit 动作带离场价但缺 realizedR → 按 report.plan 计算 */
export async function stampRealizedR(): Promise<number> {
  const db = requireDb()
  const rows = await db.select({ action: opportunityActions, opportunity: opportunities })
    .from(opportunityActions)
    .innerJoin(opportunities, eq(opportunities.id, opportunityActions.opportunityId))
    .where(and(eq(opportunities.status, 'closed'), eq(opportunityActions.action, 'exit')))
    .orderBy(asc(opportunityActions.createdAt))
  let stamped = 0
  for (const { action, opportunity } of rows) {
    const payload = action.payload ?? {}
    if (typeof payload.realizedR === 'number') continue
    const price = payload.price
    const plan = opportunity.report.plan
    if (typeof price !== 'number' || plan === null) continue
    const realizedR = rMultiple(plan.entry, plan.stop, price)
    await db.update(opportunityActions).set({ payload: { ...payload, realizedR } })
      .where(eq(opportunityActions.id, action.id))
    stamped++
    log.info('opportunities', '已实现 R', kv({ 机会: opportunity.id, R: Number(realizedR.toFixed(4)) }))
  }
  return stamped
}

const EXIT_LABEL = '收盘触发离场条件，按规则全部离场'

/** active/managing 的失效与 R 跟踪（只看已收盘 K 线）；cache 复用本轮 sweep 的帧缓存 */
export async function runLifecycleChecks(cache: FrameCache, now: number): Promise<void> {
  await expireOpportunities(now)
  await stampRealizedR()
  const db = requireDb()
  // 窗口型机会的过期统一走 expiresAt（expireOpportunities）；此处按手册 validity 分支处理条件失效
  const rows = await db.select().from(opportunities)
    .where(inArray(opportunities.status, ['active', 'managing']))
  for (const row of rows) {
    const playbook = await getPublishedDefinition(row.playbookId)
    if (playbook === undefined) continue // 手册已归档/不存在：存量机会保持原状
    if (playbook.validity.kind === 'window') {
      // 窗口型（事件合约）：状态型规则不设 expiry，条件失效即撤下（按最新已收盘帧复核）
      if (row.kind !== 'always_in_hold' || row.status !== 'active') continue
      const outcome = await cache.latestAt(seriesOf(row), row.interval, now, now)
      if (outcome.status !== 'monitoring') continue
      const reversed = outcome.facts.alwaysIn !== row.direction || outcome.facts.alwaysInHoldBars < playbook.holdBars
      if (reversed) {
        await invalidate(row, now)
        await remind(row, 'Always In 连续保持条件失效，撤下 1 天档', now)
      }
      continue
    }
    // until_invalidated 型（永续）：信号周期收盘价穿过 ref.stop；方向周期（规则的高一档）Always In 反向
    const stop = row.report.ref?.stop
    const directionIntervals = [...new Set(playbook.rules.map((rule) => rule.higher))]
    const [signalFrame, ...directionFrames] = await Promise.all([
      cache.latestAt(seriesOf(row), row.interval, now, now),
      ...directionIntervals.map((interval) => cache.latestAt(seriesOf(row), interval, now, now)),
    ])
    const stopBroken = stop !== undefined && signalFrame.status === 'monitoring' &&
      (row.direction === 'bull' ? signalFrame.close < stop : signalFrame.close > stop)
    const directionReversed = directionFrames.some((frame) => frame.status === 'monitoring' &&
      frame.facts.alwaysIn !== 'neutral' && frame.facts.alwaysIn !== row.direction)
    if (row.status === 'active') {
      if (stopBroken || directionReversed) {
        await invalidate(row, now)
        await remind(row, EXIT_LABEL, now, { stopBroken, directionReversed })
      }
      continue
    }
    // managing：R 跟踪（每根 1h 收盘算一次）+ 离场
    const plan = row.report.plan
    if (plan === null) continue
    const oneHourFrame = await cache.latestAt(seriesOf(row), '1h', now, now)
    if (stopBroken || directionReversed) {
      await invalidate(row, now)
      await remind(row, EXIT_LABEL, now, { stopBroken, directionReversed })
      continue
    }
    if (oneHourFrame.status !== 'monitoring') continue
    const r = rMultiple(plan.entry, plan.stop, oneHourFrame.close)
    if (!Number.isFinite(r)) continue
    const reminded = await reminderCursor(row)
    // 跨越判定：已提醒档 = 比当前 r 低的最高档；重复收盘不重复提醒
    const crossed = [1, 1.5, 2].filter((l) => r >= l && reminded < l).sort((a, b) => a - b)
    for (const l of crossed) {
      const label = l === 1 ? '+1R：止损移到入场价并平 45%' : l === 1.5 ? '+1.5R：再平 30%' : '+2R：再平 30%，余仓跟随 4h 结构'
      await remind(row, label, now, { r: Number(r.toFixed(4)) })
      await advanceReminderCursor(row, l)
    }
  }
}
