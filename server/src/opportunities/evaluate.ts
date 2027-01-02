/**
 * 评估管线（docs/trading-opportunities-plan.md §3.5）：
 * sweep 目标序列（启用手册 × 交易对 × 涉及周期去重）→ 帧缓存 → 候选信号
 * （knownAtIndex = 最后一根）→ qualify（纯函数）→ 通过落 active（幂等插入 +
 * 投递行 + pg_notify，同一事务）或纪律静默（notified=false + muteReason）/
 * 未过落 rejected。停机恢复只推进游标（baseline 之前的历史根），不补发超过
 * LIVE_WINDOW（120s）的旧机会；缺口走既有 Q_BACKFILL 修复钩子。
 */
import { randomUUID } from 'node:crypto'
import { and, eq, gte, inArray, lte } from 'drizzle-orm'
import { INTERVAL_MS, qualify, rMultiple } from 'biance-vision-brooks'
import type {
  FrameFacts, OpportunityInterval, OpportunityMarketType, PlaybookId, PlaybookParams,
  PlaybookDefinition, PlaybookRule, QualifyReport, SignalCandidate,
} from 'biance-vision-brooks'
import { kv, log } from '../logger.js'
import { requireDb } from '../market/common.js'
import { latestClosedOpen } from '../market/closedFrame.js'
import { gapRepairRange, runSeriesSweep, seriesNeedsEvaluation } from '../market/sweep.js'
import type { SweepIngest, SweepRepair } from '../market/sweep.js'
import { seriesKeyText } from '../market/watchlist.js'
import { LIVE_WINDOW_MS } from '../structureAlerts/evaluate.js'
import { createFrameCache, qualifyFramesFor } from './frames.js'
import type { FrameCache, OpportunitySeries } from './frames.js'
import { enqueueOpportunityDelivery } from './notify.js'
import type { OpportunityTx } from './notify.js'
import { getPublishedDefinition } from './playbookStore.js'
import { opportunityActions, opportunityPeriods, opportunities, opportunitySettings } from './models.js'
import { dayStartMs, discipline, getSettings } from './store.js'

type Series = OpportunitySeries & { interval: OpportunityInterval }

export interface EvaluateDeps {
  ingest: SweepIngest
  repair?: SweepRepair
  /** 跨序列复用的帧缓存；不传则本次 sweep 新建 */
  cache?: FrameCache
}

interface EnabledSetting {
  ownerId: string
  playbookId: PlaybookId
  marketType: OpportunityMarketType
  symbols: string[]
  params: PlaybookParams
  settingsKey: string
  effectiveAt: number
}

/** 手册的信号周期（状态型规则的观察周期也在内：4h 收盘复核）；手册未发布返回空 */
export async function signalIntervals(playbookId: PlaybookId): Promise<OpportunityInterval[]> {
  const playbook = await getPublishedDefinition(playbookId)
  if (playbook === undefined) return []
  return [...new Set(playbook.rules.map((rule) => rule.interval))]
}

async function loadEnabledSettings(now: number): Promise<EnabledSetting[]> {
  const rows = await requireDb().select().from(opportunitySettings)
    .where(and(eq(opportunitySettings.enabled, true), lte(opportunitySettings.effectiveAt, now)))
  return rows.map((row) => ({
    ownerId: row.ownerId, playbookId: row.playbookId, marketType: row.marketType,
    symbols: row.symbols, params: row.params, settingsKey: row.settingsKey, effectiveAt: row.effectiveAt,
  }))
}

/** sweep 目标 = 启用手册设置 × 交易对 × 该手册信号周期（去重）；同时补齐 periods 游标行 */
export async function ensureSweepTargets(settings: readonly EnabledSetting[]): Promise<Series[]> {
  const db = requireDb()
  const bySeries = new Map<string, Series>()
  const intervalsByPlaybook = new Map<string, OpportunityInterval[]>()
  for (const setting of settings) {
    if (!intervalsByPlaybook.has(setting.playbookId)) {
      intervalsByPlaybook.set(setting.playbookId, await signalIntervals(setting.playbookId))
    }
  }
  for (const setting of settings) {
    const intervals = intervalsByPlaybook.get(setting.playbookId) ?? []
    if (intervals.length === 0) continue // 手册未发布/已归档：本轮不扫
    for (const symbol of setting.symbols) {
      for (const interval of intervals) {
        const series: Series = { marketType: setting.marketType, priceType: 'trade', symbol, interval }
        bySeries.set(seriesKeyText(series), series)
        await db.insert(opportunityPeriods).values({
          ownerId: setting.ownerId, playbookId: setting.playbookId, marketType: setting.marketType,
          symbol, interval,
        }).onConflictDoNothing()
      }
    }
  }
  return [...bySeries.values()]
}

/** 候选信号：本帧收盘确认的引擎信号（跟踪清单与低质量清单都进，后者固定被闸门①排除）+ 状态型合成候选 */
async function collectCandidates(
  cache: FrameCache, series: Series, playbook: PlaybookDefinition, facts: FrameFacts, closeTime: number, now: number,
): Promise<Array<{ candidate: SignalCandidate; rule: PlaybookRule | null }>> {
  const candidates: Array<{ candidate: SignalCandidate; rule: PlaybookRule | null }> = facts.candidates.map((candidate) => ({
    candidate,
    rule: playbook.rules.find((r) => r.interval === series.interval && r.kinds.includes(candidate.kind)) ?? null,
  }))
  // 状态型规则（事件合约 4h AI 连续保持 ≥n 根且方向周期不相反）：引擎不产信号，由评估层合成
  const stateRule = playbook.rules.find((r) => r.grade === 'state' && r.interval === series.interval)
  if (stateRule && facts.alwaysIn !== 'neutral' && facts.alwaysInHoldBars >= playbook.holdBars) {
    const frames = await qualifyFramesFor(cache, series, stateRule, facts, closeTime, now)
    if (frames.direction === null || frames.direction.alwaysIn === facts.alwaysIn) {
      candidates.push({
        candidate: {
          kind: 'always_in_hold', interval: series.interval,
          direction: facts.alwaysIn === 'bull' ? 'bull' : 'bear',
          index: 0, closeTime, ref: {},
          legRatio: { method: 'none', available: false, recentLeg: null, prevLeg: null, ratio: null },
        },
        rule: stateRule,
      })
    }
  }
  return candidates
}

/**
 * 当日停手：今日（手册时区）已实现亏损 ≥2% → 新机会只记录不提醒。
 * 已实现 R 读 exit 动作流水（lifecycle.stampRealizedR 补写 realizedR；缺了就从
 * 离场价现算，两者结果一致）。
 */
async function dailyLossStopReached(ownerId: string, playbookId: PlaybookId, now: number): Promise<boolean> {
  const settings = await getSettings(ownerId, playbookId)
  const start = dayStartMs(now, settings.params.timezone || 'Asia/Shanghai')
  const rows = await requireDb().select({ action: opportunityActions, opportunity: opportunities })
    .from(opportunityActions)
    .innerJoin(opportunities, eq(opportunities.id, opportunityActions.opportunityId))
    .where(and(
      eq(opportunities.ownerId, ownerId), eq(opportunities.playbookId, playbookId),
      eq(opportunityActions.action, 'exit'), gte(opportunityActions.createdAt, start),
    ))
  let lossPct = 0
  for (const { action, opportunity } of rows) {
    const price = action.payload?.price
    if (typeof price !== 'number') continue
    const realizedR = typeof action.payload?.realizedR === 'number'
      ? action.payload.realizedR
      : opportunity.report.plan === null ? 0 : rMultiple(opportunity.report.plan.entry, opportunity.report.plan.stop, price)
    lossPct += Math.min(0, realizedR) * settings.params.riskPct
  }
  return lossPct <= -0.02
}

/** 纪律静默判定：每日上限 / 该档已下单 / 当日停手；命中 → 机会只记录不提醒 */
async function muteReasonFor(
  ownerId: string, playbookId: PlaybookId, outcome: QualifyReport['outcome'], now: number,
): Promise<string | null> {
  const count = await discipline(ownerId, playbookId, now)
  if (count.takenToday >= count.maxPerDay) return 'daily_limit'
  if (outcome !== null && (count.tiers[outcome.horizon] ?? 0) >= 1) return 'tier_taken'
  // 当日停手是手册配置（dailyLossStop），不再绑死内置 id
  const playbook = await getPublishedDefinition(playbookId)
  if (playbook?.dailyLossStop === true && await dailyLossStopReached(ownerId, playbookId, now)) return 'daily_loss_stop'
  return null
}

/** 单个候选：qualify → 落 rejected / active（静默或提醒），同事务写投递行 + pg_notify */
async function recordCandidate(args: {
  tx: OpportunityTx
  setting: EnabledSetting
  series: Series
  playbook: PlaybookDefinition
  candidate: SignalCandidate
  rule: PlaybookRule | null
  facts: FrameFacts
  openTime: number
  closeTime: number
  cache: FrameCache
  now: number
}): Promise<void> {
  const { tx, setting, series, playbook, candidate, rule, facts, openTime, closeTime, cache, now } = args
  const frames = rule === null
    // 不在手册清单内的候选（低质量信号）固定被闸门①排除，高/方向周期帧不参与
    ? { signal: facts, higher: null, direction: null }
    : await qualifyFramesFor(cache, series, rule, facts, closeTime, now)
  const report = qualify(playbook, candidate, frames,
    { funds: setting.params.funds, riskPct: setting.params.riskPct, stepSize: setting.params.stepSize })
  const muteReason = report.passed ? await muteReasonFor(setting.ownerId, setting.playbookId, report.outcome, now) : null
  const row = {
    id: randomUUID(), ownerId: setting.ownerId, playbookId: setting.playbookId, marketType: series.marketType,
    symbol: series.symbol, interval: series.interval, openTime, closeTime, knownAt: now,
    kind: candidate.kind, grade: rule?.grade ?? 'main', direction: candidate.direction,
    outcome: report.passed ? report.outcome : null,
    status: report.passed ? ('active' as const) : ('rejected' as const),
    expiresAt: report.passed ? report.expiresAt : null,
    notified: muteReason === null, muteReason,
    report, createdAt: now,
  }
  const inserted = await tx.insert(opportunities).values(row)
    .onConflictDoNothing({
      target: [opportunities.ownerId, opportunities.playbookId, opportunities.marketType,
        opportunities.symbol, opportunities.interval, opportunities.openTime, opportunities.kind],
    })
    .returning({ id: opportunities.id })
  if (inserted.length === 0) return // 同一收盘重复 sweep：幂等（ON CONFLICT 保持首条）
  if (muteReason === null) {
    await enqueueOpportunityDelivery(tx, row.id, setting.ownerId, setting.settingsKey, now)
  }
}

/** 单序列评估：一个收盘推进一格游标；baseline 之前的历史根只恢复状态不产生机会 */
export async function evaluateSeries(series: Series, now: number, deps: EvaluateDeps, cache: FrameCache): Promise<void> {
  const intervalMs = INTERVAL_MS[series.interval]
  const latest = latestClosedOpen(now, intervalMs)
  let candles = await cache.candles(series, series.interval, now)
  if (candles.at(-1)?.openTime !== latest || !candles.at(-1)?.isClosed) {
    await deps.ingest(series).catch(() => {})
    cache.invalidate(series, series.interval)
    candles = await cache.candles(series, series.interval, now)
  }
  const settings = (await loadEnabledSettings(now)).filter((setting) => setting.marketType === series.marketType)
  // 手册的信号周期从加载层取（异步）；未发布/已归档手册本轮不参与
  const applicable: Array<{ setting: EnabledSetting; playbook: PlaybookDefinition }> = []
  for (const setting of settings) {
    if (!setting.symbols.includes(series.symbol)) continue
    const intervals = await signalIntervals(setting.playbookId)
    if (!intervals.includes(series.interval)) continue
    const playbook = await getPublishedDefinition(setting.playbookId)
    if (playbook === undefined) continue
    applicable.push({ setting, playbook })
  }
  if (applicable.length === 0) return

  const evaluatedFrames: Array<{ openTime: number; status: string }> = []
  await requireDb().transaction(async (tx) => {
    const periods = await tx.select().from(opportunityPeriods).where(and(
      eq(opportunityPeriods.marketType, series.marketType), eq(opportunityPeriods.symbol, series.symbol),
      eq(opportunityPeriods.interval, series.interval),
      inArray(opportunityPeriods.playbookId, settings.map((setting) => setting.playbookId)),
      inArray(opportunityPeriods.ownerId, settings.map((setting) => setting.ownerId)),
    )).for('update')
    for (const { setting, playbook } of applicable) {
      const period = periods.find((row) => row.ownerId === setting.ownerId && row.playbookId === setting.playbookId)
      if (period === undefined || (period.openTime !== null && period.openTime >= latest && period.status === 'monitoring')) continue
      // 基线：设置生效与实时窗（120s）两者中更晚的一根已收盘根；更早的根只推进游标（停机恢复不补发）
      const baseline = Math.max(
        latestClosedOpen(setting.effectiveAt, intervalMs),
        latestClosedOpen(now - LIVE_WINDOW_MS - 1, intervalMs),
      )
      let openTime = period.openTime ?? baseline
      let status = period.status
      let advanced = false
      if (period.openTime === null || period.openTime < baseline) {
        openTime = baseline
        advanced = openTime !== period.openTime
      }
      for (let target = openTime + intervalMs; target <= latest; target += intervalMs) {
        const outcome = await cache.frameAt(series, series.interval, target, now)
        status = outcome.status
        evaluatedFrames.push({ openTime: target, status: outcome.status })
        if (outcome.status !== 'monitoring') break
        openTime = target
        advanced = true
        // 超过下单窗口的旧收盘（停机恢复 / 补洞回填）只推进游标，不产生机会也不提醒
        if (target >= baseline && now - outcome.closeTime <= LIVE_WINDOW_MS) {
          for (const { candidate, rule } of await collectCandidates(cache, series, playbook, outcome.facts, outcome.closeTime, now)) {
            await recordCandidate({
              tx, setting, series, playbook, candidate, rule, facts: outcome.facts,
              openTime: target, closeTime: outcome.closeTime, cache, now,
            })
          }
        }
      }
      if (advanced || period.status !== status) {
        await tx.update(opportunityPeriods).set({ openTime, status, evaluatedAt: now })
          .where(and(
            eq(opportunityPeriods.ownerId, setting.ownerId), eq(opportunityPeriods.playbookId, setting.playbookId),
            eq(opportunityPeriods.marketType, series.marketType), eq(opportunityPeriods.symbol, series.symbol),
            eq(opportunityPeriods.interval, series.interval),
          ))
      }
    }
  })
  if (deps.repair) {
    const range = gapRepairRange(evaluatedFrames, candles, latest, intervalMs)
    if (range) await deps.repair(series, range.from, range.through)
  }
}

/** 一轮机会 sweep：目标序列扫描（并发 4，单序列失败上报后继续）；返回本轮帧缓存（lifecycle 复用） */
export async function sweepOpportunities(deps: EvaluateDeps, now = Date.now()): Promise<FrameCache> {
  const cache = deps.cache ?? createFrameCache()
  const settings = await loadEnabledSettings(now)
  const targets = await ensureSweepTargets(settings)
  const targetKeys = new Set(targets.map(seriesKeyText))
  const periods = await requireDb().select({
    marketType: opportunityPeriods.marketType, symbol: opportunityPeriods.symbol,
    interval: opportunityPeriods.interval, openTime: opportunityPeriods.openTime, status: opportunityPeriods.status,
  }).from(opportunityPeriods)
  const pending = new Map<string, Series>()
  for (const { marketType, symbol, interval, openTime, status } of periods) {
    const series: Series = { marketType, priceType: 'trade', symbol, interval }
    if (!targetKeys.has(seriesKeyText(series))) continue
    if (seriesNeedsEvaluation(series, openTime, status, now)) pending.set(seriesKeyText(series), series)
  }
  await runSeriesSweep([...pending.values()], (series) => evaluateSeries(series, now, deps, cache),
    (series, error) => log.warn('opportunities', '序列评估失败', kv({ 序列: seriesKeyText(series), 错误: (error as Error).message })))
  return cache
}
