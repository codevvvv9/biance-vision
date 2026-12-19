import {
  analyzeBrooks, DEFAULT_STRUCTURE_ALERT_SWING_K, INTERVAL_MS, STRUCTURE_ALERT_MIN_BARS, STRUCTURE_ALERT_WINDOW,
  STRUCTURE_SIGNAL_KINDS,
} from 'biance-vision-brooks'
import type {
  CandleRow, Direction, SignalKind, StructureAlertInput, StructureAlertInterval, StructureAlertStatus, StructureAlertSwingK,
} from 'biance-vision-brooks'

export const LIVE_WINDOW_MS = 120_000

export interface AlertFrame {
  openTime: number
  closeTime: number
  close: string
  /** 本帧结构事实所用的摆动尺度：同一根 K 线在不同尺度下的结构判定与信号可以不同 */
  swingK: StructureAlertSwingK
  alwaysIn: Direction
  structure: Direction
  signals: SignalKind[]
  engineVersion: string
}

type FrameResult =
  | { status: 'monitoring'; frame: AlertFrame }
  | { status: Exclude<StructureAlertStatus, 'monitoring'> }

export function latestClosedOpen(at: number, intervalMs: number): number {
  return Math.floor((at + 1) / intervalMs) * intervalMs - intervalMs
}

export function evaluateAlertFrame(
  candles: CandleRow[], interval: StructureAlertInterval, openTime: number, now: number,
  swingK: StructureAlertSwingK = DEFAULT_STRUCTURE_ALERT_SWING_K,
): FrameResult {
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
  const analysis = analyzeBrooks(window.map((row) => ({
    time: row.openTime,
    closeTime: row.closeTime,
    closed: row.isClosed,
    open: Number(row.open),
    high: Number(row.high),
    low: Number(row.low),
    close: Number(row.close),
    volume: row.volume === null ? undefined : Number(row.volume),
  })), { swingK, asOf: closeTime })
  if (!analysis) return { status: 'insufficient_data' }

  return {
    status: 'monitoring',
    frame: {
      openTime,
      closeTime,
      close: candles[lastIndex].close,
      swingK,
      alwaysIn: analysis.alwaysIn.direction,
      structure: analysis.summary.trendStructureDirection,
      signals: analysis.signals
        .filter((signal) => signal.status === 'triggered' && signal.knownAtIndex === window.length - 1)
        .map((signal) => signal.kind),
      engineVersion: analysis.engineVersion,
    },
  }
}

export function matchAlertFrame(rule: StructureAlertInput, frame: AlertFrame, previous: boolean | null) {
  const matchesDirection = (selected: Direction[], actual: Direction) => selected.length === 0 || selected.includes(actual)
  const matched = matchesDirection(rule.alwaysIn, frame.alwaysIn) && matchesDirection(rule.structure, frame.structure)
  const selectedSignals = new Set<SignalKind>(rule.signals.flatMap((signal) => [...STRUCTURE_SIGNAL_KINDS[signal]]))
  const matchedSignals = frame.signals.filter((signal) => selectedSignals.has(signal))
  const fire = matched && (rule.signals.length > 0 ? matchedSignals.length > 0 : previous === false)
  return { matched, matchedSignals, fire }
}
