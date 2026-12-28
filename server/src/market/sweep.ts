import { INTERVAL_MS, STRUCTURE_ALERT_MIN_BARS } from 'biance-vision-brooks'
import type { CandleRow, StructureAlertInterval } from 'biance-vision-brooks'
import { latestClosedOpen } from './closedFrame.js'
import { seriesKeyText } from './watchlist.js'
import type { SeriesKey } from './watchlist.js'

export type SweepSeries = SeriesKey & { interval: StructureAlertInterval }
export type SweepIngest = (series: SeriesKey) => Promise<void>
export type SweepRepair = (series: SeriesKey, from: number, through: number) => Promise<void>

/** 评估与缺口修复只关心最新几根（读取窗 = 结构窗口 + 这个余量） */
export const RECENT_BARS = 5

/** 目标序列是否需要评估：不在 monitoring、还没有游标，或游标落后于最新已收盘帧 */
export function seriesNeedsEvaluation(
  series: SweepSeries, openTime: number | null, status: string | null, now: number,
): boolean {
  return status !== 'monitoring' || openTime === null || openTime < latestClosedOpen(now, INTERVAL_MS[series.interval])
}

/**
 * 目标序列扫描：并发 4 保持行情请求有界；单个序列失败经 onSeriesError 上报后继续整批。
 */
export async function runSeriesSweep<T extends SeriesKey>(
  batch: readonly T[], evaluate: (series: T) => Promise<void>,
  onSeriesError: (series: T, error: unknown) => void,
): Promise<void> {
  for (let i = 0; i < batch.length; i += 4) {
    await Promise.all(batch.slice(i, i + 4).map(async (series) => {
      try {
        await evaluate(series)
      } catch (error) {
        onSeriesError(series, error)
      }
    }))
  }
}

/**
 * 缺口修复钩子：waiting_gap 帧在最近窗口内缺失的已收盘根归并成一次修复区间；
 * 没有可修复缺口返回 undefined。
 */
export function gapRepairRange(
  frames: Iterable<{ openTime: number; status: string }>,
  candles: readonly CandleRow[], latest: number, intervalMs: number,
): { from: number; through: number } | undefined {
  const closed = new Set(candles.filter((row) => row.isClosed).map((row) => row.openTime))
  const missing = new Set<number>()
  for (const { openTime, status } of frames) {
    if (status !== 'waiting_gap' || openTime < latest - RECENT_BARS * intervalMs) continue
    const from = Math.max(candles[0]?.openTime ?? openTime, openTime - (STRUCTURE_ALERT_MIN_BARS - 1) * intervalMs)
    for (let time = from; time <= openTime; time += intervalMs) {
      if (!closed.has(time)) missing.add(time)
    }
  }
  if (missing.size === 0) return undefined
  return { from: Math.min(...missing), through: Math.max(...missing) }
}
