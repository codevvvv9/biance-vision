import { INTERVAL_MS, STRUCTURE_ALERT_MIN_BARS, STRUCTURE_ALERT_WINDOW } from 'biance-vision-brooks'
import type { CandleRow, StructureAlertInterval } from 'biance-vision-brooks'

/** 目标帧暂不可评估的原因：未收盘 / 序列有缺口 / 已收盘历史不足 */
export type ClosedFrameStatus = 'waiting_close' | 'waiting_gap' | 'insufficient_data'

export type ClosedFrame =
  | { status: 'monitoring'; window: CandleRow[]; closeTime: number }
  | { status: ClosedFrameStatus }

/** 最近一根已收盘 K 线的开盘时间（at 恰好落在某根收盘时刻时就是那一根） */
export function latestClosedOpen(at: number, intervalMs: number): number {
  return Math.floor((at + 1) / intervalMs) * intervalMs - intervalMs
}

/** 已收盘帧的截取：目标根的已收盘判定、向前找连续窗口、缺口与历史不足分类 */
export function closedFrameAt(
  candles: CandleRow[], interval: StructureAlertInterval, openTime: number, now: number,
): ClosedFrame {
  const intervalMs = INTERVAL_MS[interval]
  const closeTime = openTime + intervalMs - 1
  if (closeTime > now) return { status: 'waiting_close' }
  const lastIndex = candles.findIndex((bar) => bar.openTime === openTime && bar.isClosed && bar.closeTime === closeTime)
  if (lastIndex < 0) {
    const pastDue = candles.some((bar) => bar.isClosed && bar.openTime > openTime) || now - closeTime >= 45_000
    return { status: pastDue ? 'waiting_gap' : 'waiting_close' }
  }

  let firstIndex = lastIndex
  while (firstIndex > 0 && lastIndex - firstIndex + 1 < STRUCTURE_ALERT_WINDOW) {
    const current = candles[firstIndex]
    const previous = candles[firstIndex - 1]
    if (previous.openTime + intervalMs !== current.openTime || !previous.isClosed ||
        previous.closeTime !== current.openTime - 1) break
    firstIndex--
  }
  const window = candles.slice(firstIndex, lastIndex + 1)
  if (window.length < STRUCTURE_ALERT_MIN_BARS) {
    return { status: firstIndex > 0 ? 'waiting_gap' : 'insufficient_data' }
  }
  return { status: 'monitoring', window, closeTime }
}
