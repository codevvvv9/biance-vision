import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm'
import { createTicker, INTERVAL_MS, STRUCTURE_ALERT_WINDOW, toStructureAlertInput } from 'biance-vision-brooks'
import type { StructureAlertInterval, StructureAlertSwingK } from 'biance-vision-brooks'
import { kv, log } from '../logger.js'
import { requireDb } from '../market/common.js'
import { latestClosedOpen } from '../market/closedFrame.js'
import { readCandles } from '../market/read.js'
import { gapRepairRange, RECENT_BARS, runSeriesSweep, seriesNeedsEvaluation } from '../market/sweep.js'
import type { SweepIngest, SweepRepair } from '../market/sweep.js'
import { seriesKeyText } from '../market/watchlist.js'
import type { SeriesKey } from '../market/watchlist.js'
import { evaluateAlertFrame, matchAlertFrame, LIVE_WINDOW_MS } from './evaluate.js'
import { deliveries, events, periods, rules, settings } from './models.js'
import { ALERT_CHANNEL } from './store.js'
import { processAlertDeliveries } from './webhook.js'

export type AlertSeries = SeriesKey & { interval: StructureAlertInterval }
type Ingest = SweepIngest
type Repair = SweepRepair
type FrameEvaluator = typeof evaluateAlertFrame

export async function evaluateSeries(series: AlertSeries, now: number, ingest: Ingest, repair?: Repair, frameEvaluator: FrameEvaluator = evaluateAlertFrame) {
  const intervalMs = INTERVAL_MS[series.interval]
  const latest = latestClosedOpen(now, intervalMs)
  const read = () => readCandles({ ...series, asOf: now, limit: STRUCTURE_ALERT_WINDOW + RECENT_BARS })
  let candles = await read()
  if (candles.at(-1)?.openTime !== latest || !candles.at(-1)?.isClosed) {
    // Share the existing ingest and gap-repair pipeline, including for 4h/1d at their close.
    await ingest(series).catch(() => {})
    candles = await read()
  }

  // 同一根 K 线在不同摆动尺度下的结构事实不同：帧缓存按「开盘时间 + 尺度」分键，
  // 同尺度的规则共用一次引擎计算
  const frames = new Map<string, { openTime: number; result: ReturnType<typeof evaluateAlertFrame> }>()
  const frameAt = (openTime: number, swingK: StructureAlertSwingK) => {
    const key = `${openTime}:${swingK}`
    const cached = frames.get(key)
    if (cached) return cached.result
    const result = frameEvaluator(candles, series.interval, openTime, now, swingK)
    frames.set(key, { openTime, result })
    return result
  }
  const db = requireDb()
  await db.transaction(async (tx) => {
    const active = await tx.select().from(rules)
      .where(and(eq(rules.enabled, true), lte(rules.effectiveAt, now),
        eq(sql<string>`${rules.conditions}->>'symbol'`, series.symbol),
        eq(sql<string>`${rules.conditions}->>'marketType'`, series.marketType),
        sql`${rules.conditions}->'intervals' ? ${series.interval}`))
      .orderBy(asc(rules.id)).for('update')
    if (active.length === 0) return
    const states = await tx.select().from(periods)
      .where(and(eq(periods.interval, series.interval), inArray(periods.ruleId, active.map((rule) => rule.id))))
    const byRule = new Map(states.map((state) => [state.ruleId, state]))

    for (const rule of active) {
      const period = byRule.get(rule.id)
      if (!period || (period.openTime !== null && period.openTime >= latest && period.status === 'monitoring')) continue
      // 尺度上线前保存的规则没有 swingK，归一为标准后再评估与留证
      const conditions = toStructureAlertInput(rule.conditions)
      const swingK = conditions.swingK
      // Prime the direction immediately before the first live candle. After downtime,
      // old candles can restore state but never generate notices.
      const baseline = Math.max(
        latestClosedOpen(rule.effectiveAt, intervalMs),
        latestClosedOpen(now - LIVE_WINDOW_MS - 1, intervalMs),
      )
      let openTime = period.openTime ?? baseline
      let previous = period.matched
      let status = period.status
      let advanced = false
      if (period.openTime === null || period.openTime < baseline || (openTime === baseline && previous === null)) {
        openTime = baseline
        const frame = frameAt(baseline, swingK)
        status = frame.status
        previous = frame.status === 'monitoring' ? matchAlertFrame(conditions, frame.frame, null).matched : null
        advanced = openTime !== period.openTime || previous !== period.matched
      }
      for (let target = openTime + intervalMs; target <= latest; target += intervalMs) {
        const result = frameAt(target, swingK)
        status = result.status
        if (result.status !== 'monitoring') break
        const { frame } = result
        const match = matchAlertFrame(conditions, frame, previous)
        previous = match.matched
        openTime = target
        advanced = true
        if (!match.fire || frame.closeTime <= rule.effectiveAt || Date.now() - frame.closeTime > LIVE_WINDOW_MS) continue
        const id = randomUUID()
        const [inserted] = await tx.insert(events).values({
          id, ruleId: rule.id, ownerId: rule.ownerId, interval: series.interval, openTime,
          triggeredAt: Date.now(),
          evidence: {
            rule: conditions, knownAt: frame.closeTime, close: frame.close,
            alwaysIn: frame.alwaysIn, structure: frame.structure,
            matchedSignals: match.matchedSignals, swingK: frame.swingK, engineVersion: frame.engineVersion,
          },
        }).onConflictDoNothing().returning({ id: events.id })
        if (!inserted) continue
        log.info('structure-alerts', '收盘命中', kv({ 序列: seriesKeyText(series), 延迟毫秒: Date.now() - frame.closeTime }))
        const [configured] = await tx.select({ version: settings.version }).from(settings)
          .where(eq(settings.ownerId, rule.ownerId))
        if (configured) {
          await tx.insert(deliveries).values({ eventId: id, settingsVersion: configured.version, dueAt: Date.now() })
        }
        await tx.execute(sql`select pg_notify(${ALERT_CHANNEL}, ${id})`)
      }
      if (advanced || period.status !== status) {
        await tx.update(periods).set({ openTime, matched: previous, status, evaluatedAt: Date.now() })
          .where(and(eq(periods.ruleId, rule.id), eq(periods.interval, series.interval)))
      }
    }
  })
  if (repair) {
    const range = gapRepairRange(
      [...frames.values()].map(({ openTime, result }) => ({ openTime, status: result.status })),
      candles, latest, intervalMs,
    )
    if (range) await repair(series, range.from, range.through)
  }
}

export async function sweepStructureAlerts(ingest: Ingest, now = Date.now(), repair?: Repair) {
  const targets = await requireDb().select({
    symbol: sql<string>`${rules.conditions}->>'symbol'`,
    marketType: sql<AlertSeries['marketType']>`${rules.conditions}->>'marketType'`,
    interval: periods.interval,
    openTime: periods.openTime,
    status: periods.status,
  }).from(periods).innerJoin(rules, eq(rules.id, periods.ruleId))
    .where(and(eq(rules.enabled, true), lte(rules.effectiveAt, now)))

  const pending = new Map<string, AlertSeries>()
  for (const { symbol, marketType, interval, openTime, status } of targets) {
    const series: AlertSeries = { symbol, marketType, interval, priceType: 'trade' }
    if (seriesNeedsEvaluation(series, openTime, status, now)) pending.set(seriesKeyText(series), series)
  }
  await runSeriesSweep([...pending.values()], (series) => evaluateSeries(series, now, ingest, repair),
    (series, error) => log.warn('structure-alerts', '序列评估失败', kv({ 序列: seriesKeyText(series), 错误: (error as Error).message })))
}

export function startStructureAlertWorker(ingest: Ingest, repair: Repair): () => Promise<void> {
  let evaluating = false
  let delivering = false
  const ticks = () => {
    if (!evaluating) {
      evaluating = true
      void sweepStructureAlerts(ingest, Date.now(), repair)
        .catch(() => log.warn('structure-alerts', '扫描失败，下轮重试'))
        .finally(() => { evaluating = false })
    }
    if (!delivering) {
      delivering = true
      void processAlertDeliveries()
        .catch(() => log.warn('structure-alerts', '投递任务读取失败，下轮重试'))
        .finally(() => { delivering = false })
    }
  }
  // 全项目禁 setInterval（方案 §3.7）：跑完一轮再排下一轮；stop() 后不再有新的一轮
  const ticker = createTicker(ticks, 10_000, { immediate: true, onError: () => log.warn('structure-alerts', '扫描失败，下轮重试') })
  ticker.start()
  return async () => {
    ticker.stop()
    // 优雅退出：等在跑的一轮结束（调用方可 await 返回的 Promise）
    while (evaluating || delivering) await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
