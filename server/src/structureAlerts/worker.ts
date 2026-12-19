import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, lte, sql } from 'drizzle-orm'
import { INTERVAL_MS, STRUCTURE_ALERT_MIN_BARS, STRUCTURE_ALERT_WINDOW, toStructureAlertInput } from 'biance-vision-brooks'
import type { StructureAlertInterval, StructureAlertSwingK } from 'biance-vision-brooks'
import { kv, log } from '../logger.js'
import { requireDb } from '../market/common.js'
import { readCandles } from '../market/read.js'
import { seriesKeyText } from '../market/watchlist.js'
import type { SeriesKey } from '../market/watchlist.js'
import { evaluateAlertFrame, latestClosedOpen, LIVE_WINDOW_MS, matchAlertFrame } from './evaluate.js'
import { deliveries, events, periods, rules, settings } from './models.js'
import { ALERT_CHANNEL } from './store.js'
import { processAlertDeliveries } from './webhook.js'

export type AlertSeries = SeriesKey & { interval: StructureAlertInterval }
type Ingest = (series: SeriesKey) => Promise<void>
type Repair = (series: SeriesKey, from: number, through: number) => Promise<void>
type FrameEvaluator = typeof evaluateAlertFrame
const RECENT_BARS = 5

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
    const closed = new Set(candles.filter((row) => row.isClosed).map((row) => row.openTime))
    const missing = new Set<number>()
    for (const { openTime, result } of frames.values()) {
      if (result.status !== 'waiting_gap' || openTime < latest - RECENT_BARS * intervalMs) continue
      const from = Math.max(candles[0]?.openTime ?? openTime, openTime - (STRUCTURE_ALERT_MIN_BARS - 1) * intervalMs)
      for (let time = from; time <= openTime; time += intervalMs) {
        if (!closed.has(time)) missing.add(time)
      }
    }
    if (missing.size > 0) await repair(series, Math.min(...missing), Math.max(...missing))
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
    if (status !== 'monitoring' || openTime === null || openTime < latestClosedOpen(now, INTERVAL_MS[interval])) {
      pending.set(seriesKeyText(series), series)
    }
  }
  // Keep Binance requests bounded when several intervals close at the same time.
  const batch = [...pending.values()]
  for (let i = 0; i < batch.length; i += 4) {
    await Promise.all(batch.slice(i, i + 4).map(async (series) => {
      try {
        await evaluateSeries(series, now, ingest, repair)
      } catch (error) {
        log.warn('structure-alerts', '序列评估失败', kv({ 序列: seriesKeyText(series), 错误: (error as Error).message }))
      }
    }))
  }
}

export function startStructureAlertWorker(ingest: Ingest, repair: Repair): () => void {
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
  const timer = setInterval(ticks, 10_000)
  ticks()
  return () => clearInterval(timer)
}
