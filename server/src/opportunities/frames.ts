/**
 * 多周期取数与帧计算（docs/trading-opportunities-plan.md §3.5）：
 * 各周期只取 closeTime ≤ asOf 的已收盘 K 线（因果红线），每帧只跑一次
 * analyzeBrooks（asOf 入口），缓存键 = (interval, openTime, swingK)——同一收盘
 * 被多本手册 / 多条规则用到时共用一次引擎计算。
 */
import { analyzeBrooks, INTERVAL_MS, STRUCTURE_ALERT_WINDOW } from 'biance-vision-brooks'
import type { CandleRow, OpportunityHorizon, OpportunityInterval, PlaybookHigherInterval } from 'biance-vision-brooks'
import { closedFrameAt } from '../market/closedFrame.js'
import type { ClosedFrameStatus } from '../market/closedFrame.js'
import { toFrameFacts } from 'biance-vision-brooks'
import type { FrameFacts } from 'biance-vision-brooks'
import { readCandles } from '../market/read.js'

/** 机会手册摆动尺度固定标准·3（只读，不可调） */
export const OPPORTUNITY_SWING_K = 3

export type OpportunitySeries = { marketType: 'spot' | 'usdm_perp'; symbol: string; priceType: 'trade' }

export type FrameOutcome =
  | { status: 'monitoring'; facts: FrameFacts; closeTime: number; close: number }
  | { status: ClosedFrameStatus }

const readLimit = STRUCTURE_ALERT_WINDOW + 5

function toEngineBars(candles: CandleRow[]): Parameters<typeof analyzeBrooks>[0] {
  return candles.map((row) => ({
    time: row.openTime,
    closeTime: row.closeTime,
    closed: row.isClosed,
    open: Number(row.open),
    high: Number(row.high),
    low: Number(row.low),
    close: Number(row.close),
    volume: row.volume === null ? undefined : Number(row.volume),
  }))
}

export interface FrameCacheStats {
  /** analyzeBrooks 实跑次数（同一收盘多手册共用时 < 访问次数） */
  computations: number
  /** 缓存命中次数 */
  hits: number
}

export interface FrameCache {
  /** 指定根的已收盘帧（sweep 主循环用：带 waiting_close/waiting_gap/insufficient_data 分类） */
  frameAt(series: OpportunitySeries, interval: OpportunityInterval, openTime: number, now: number): Promise<FrameOutcome>
  /** ≤ asOf 的最后一根已收盘帧（高一档 / 方向周期用；now = 本轮扫描时间，读库游标取它） */
  latestAt(series: OpportunitySeries, interval: OpportunityInterval, asOf: number, now?: number): Promise<FrameOutcome>
  /** 序列的已收盘 K 线（本轮扫描内缓存一次读取；缺口检测复用，避免双读） */
  candles(series: OpportunitySeries, interval: OpportunityInterval, now: number): Promise<CandleRow[]>
  /** ingest/补洞后作废该序列的 K 线缓存（帧缓存不删：已算过的收盘帧不会变） */
  invalidate(series: OpportunitySeries, interval: OpportunityInterval): void
  stats: FrameCacheStats
}

export function createFrameCache(): FrameCache {
  const stats: FrameCacheStats = { computations: 0, hits: 0 }
  const candlesBySeries = new Map<string, Promise<CandleRow[]>>()
  const frames = new Map<string, FrameOutcome>()

  const seriesKey = (series: OpportunitySeries, interval: OpportunityInterval) =>
    `${series.marketType}/${series.priceType}/${series.symbol}/${interval}`
  // 缓存键：序列（symbol/marketType）+ (openTime, swingK)——同键跨交易对会互相污染
  const frameKey = (series: OpportunitySeries, interval: OpportunityInterval, openTime: number) =>
    `${seriesKey(series, interval)}:${openTime}:${OPPORTUNITY_SWING_K}`

  async function candlesOf(series: OpportunitySeries, interval: OpportunityInterval, now: number): Promise<CandleRow[]> {
    const key = seriesKey(series, interval)
    // 每轮扫描同一序列只读一次库；now 只增不减，取到的一定覆盖本轮所有 asOf ≤ now 的帧
    let cached = candlesBySeries.get(key)
    if (cached === undefined) {
      cached = readCandles({ ...series, interval, asOf: now, limit: readLimit })
      candlesBySeries.set(key, cached)
    }
    return cached
  }

  async function compute(series: OpportunitySeries, interval: OpportunityInterval, openTime: number, now: number): Promise<FrameOutcome> {
    const key = frameKey(series, interval, openTime)
    const cached = frames.get(key)
    if (cached) {
      stats.hits++
      return cached
    }
    const candles = await candlesOf(series, interval, now)
    const closed = closedFrameAt(candles, interval, openTime, now)
    let outcome: FrameOutcome
    if (closed.status !== 'monitoring') {
      outcome = { status: closed.status }
    } else {
      const analysis = analyzeBrooks(toEngineBars(closed.window), { swingK: OPPORTUNITY_SWING_K, asOf: closed.closeTime })
      if (!analysis) {
        outcome = { status: 'insufficient_data' }
      } else {
        outcome = {
          status: 'monitoring',
          facts: toFrameFacts(analysis, interval),
          closeTime: closed.closeTime,
          close: Number(closed.window.at(-1)!.close),
        }
      }
    }
    stats.computations++
    frames.set(key, outcome)
    return outcome
  }

  return {
    async frameAt(series, interval, openTime, now) {
      return compute(series, interval, openTime, now)
    },
    candles(series, interval, now) {
      return candlesOf(series, interval, now)
    },
    invalidate(series, interval) {
      candlesBySeries.delete(seriesKey(series, interval))
    },
    async latestAt(series, interval, asOf, now) {
      const candles = await candlesOf(series, interval, now ?? asOf)
      const bar = [...candles].reverse().find((row) => row.isClosed && row.closeTime <= asOf)
      if (bar === undefined) return { status: 'insufficient_data' }
      return compute(series, interval, bar.openTime, asOf)
    },
    stats,
  }
}

/** 信号收盘时刻，高一档 / 方向周期最新已收盘根的开盘时间 */
export function higherOpenAt(asOf: number, interval: OpportunityInterval): number {
  const ms = INTERVAL_MS[interval]
  return Math.floor((asOf + 1) / ms) * ms - ms
}

/** 一次 qualify 的完整帧集合：信号帧 + 高一档帧 + 方向周期帧（事件 = 高一档；永续 = 1d） */
export async function qualifyFramesFor(
  cache: FrameCache, series: OpportunitySeries, rule: { higher: PlaybookHigherInterval; horizon: OpportunityHorizon },
  facts: FrameFacts, closeTime: number, now: number,
): Promise<{ signal: FrameFacts; higher: FrameFacts | null; direction: FrameFacts | null }> {
  const higher = await cache.latestAt(series, rule.higher, closeTime, now)
  const direction = rule.horizon === 'perp'
    ? await cache.latestAt(series, '1d', closeTime, now)
    : higher
  return {
    signal: facts,
    higher: higher.status === 'monitoring' ? higher.facts : null,
    direction: direction.status === 'monitoring' ? direction.facts : null,
  }
}
