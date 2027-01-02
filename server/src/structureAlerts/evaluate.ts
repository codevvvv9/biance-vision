import { analyzeBrooks, DEFAULT_STRUCTURE_ALERT_SWING_K, STRUCTURE_SIGNAL_KINDS } from 'biance-vision-brooks'
import type {
  CandleRow, Direction, SignalKind, StructureAlertInput, StructureAlertInterval, StructureAlertStatus, StructureAlertSwingK,
} from 'biance-vision-brooks'
import { closedFrameAt, latestClosedOpen } from '../market/closedFrame.js'

export { latestClosedOpen }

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

export function evaluateAlertFrame(
  candles: CandleRow[], interval: StructureAlertInterval, openTime: number, now: number,
  swingK: StructureAlertSwingK = DEFAULT_STRUCTURE_ALERT_SWING_K,
): FrameResult {
  const closed = closedFrameAt(candles, interval, openTime, now)
  if (closed.status !== 'monitoring') return { status: closed.status }
  const { window, closeTime } = closed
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
      close: window.at(-1)!.close,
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
