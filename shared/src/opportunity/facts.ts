/**
 * 事实提取：BrooksAnalysis → FrameFacts（一个周期一帧，纯函数、零 I/O）。
 * 只从已收盘数据派生；腿比量法见 docs/trading-opportunities-plan.md §3.3.1：
 * - H2/L2：最近一腿 = ref.target − ref.entry；前腿 = |extreme − prevSwing.price|，
 *   extreme = ref.target − ref.entry + ref.stop；prevSwing = 信号棒当时已确认的最近反向摆动点。
 * - 其他信号：analysis.legs.at(-1).retracementOfPrev。
 * - 无值不排除，证据标「腿比不可用」。不得用 summary.lastLeg 作 H/L 判定值
 *   （H2 信号棒上 lastLeg 往往还是趋势腿）。
 */

import type { BrooksAnalysis, Direction, RegimeType, SignalKind } from '../types.js'
import type { LegRatioEvidence, OpportunityInterval, OpportunityKind } from '../contract/opportunities.js'

/** 引擎信号种类 → 机会种类（TLB / SPIKE / TR_BREAKOUT 属背景信号，不进候选） */
const KIND_MAP: Partial<Record<SignalKind, OpportunityKind>> = {
  H1: 'H1', H2: 'H2', H3: 'H3', H4: 'H4',
  L1: 'L1', L2: 'L2', L3: 'L3', L4: 'L4',
  WEDGE_TOP: 'WEDGE_TOP', WEDGE_BOTTOM: 'WEDGE_BOTTOM',
  DOUBLE_TOP: 'DOUBLE_TOP', DOUBLE_BOTTOM: 'DOUBLE_BOTTOM',
  II_BREAKOUT_UP: 'II_BREAKOUT_UP', II_BREAKOUT_DOWN: 'II_BREAKOUT_DOWN',
  OB_REVERSAL_UP: 'OB_REVERSAL_UP', OB_REVERSAL_DOWN: 'OB_REVERSAL_DOWN',
  MTR_BULL: 'MTR_BULL', MTR_BEAR: 'MTR_BEAR',
}

export interface SignalCandidate {
  kind: OpportunityKind
  interval: OpportunityInterval
  direction: 'bull' | 'bear'
  /** 信号棒索引（信号棒当时已确认：knownAtIndex === 本帧最后一根） */
  index: number
  /** 信号棒收盘时间（毫秒） */
  closeTime: number
  ref: { entry?: number; stop?: number; target?: number }
  legRatio: LegRatioEvidence
}

export interface FrameFacts {
  interval: OpportunityInterval
  openTime: number
  closeTime: number
  alwaysIn: Direction
  /** Always In 当前方向已连续保持的根数（自 sinceIndex 起） */
  alwaysInHoldBars: number
  structure: Direction
  regime: RegimeType
  /** 相邻腿比（legs.at(-1).retracementOfPrev，允许 provisional 腿） */
  adjacentLegRatio: number | undefined
  /** 本根收盘才确认的候选信号 */
  candidates: SignalCandidate[]
}

const LEG_UNAVAILABLE = '腿比不可用'

export function hlLegRatio(analysis: BrooksAnalysis, signal: { index: number; direction: Direction; ref?: { entry?: number; stop?: number; target?: number } }): LegRatioEvidence {
  const { entry, stop, target } = signal.ref ?? {}
  if (entry === undefined || stop === undefined || target === undefined) {
    return { method: 'none', available: false, recentLeg: null, prevLeg: null, ratio: null, note: LEG_UNAVAILABLE }
  }
  const recentLeg = Math.abs(target - entry)
  const extreme = target - entry + stop
  const oppositeKind = signal.direction === 'bull' ? 'low' : 'high'
  const prevSwing = [...analysis.swings]
    .reverse()
    .find((s) => s.kind === oppositeKind && s.confirmIndex <= signal.index)
  if (!prevSwing) {
    return { method: 'hl_ref', available: false, recentLeg, prevLeg: null, ratio: null, note: LEG_UNAVAILABLE }
  }
  const prevLeg = Math.abs(extreme - prevSwing.price)
  const ratio = prevLeg > 0 ? recentLeg / prevLeg : null
  return {
    method: 'hl_ref',
    available: ratio !== null,
    recentLeg,
    prevLeg,
    ratio,
    note: ratio === null ? LEG_UNAVAILABLE : undefined,
  }
}

export function adjacentLegRatio(analysis: BrooksAnalysis): LegRatioEvidence {
  const ratio = analysis.legs.at(-1)?.retracementOfPrev
  return ratio === undefined
    ? { method: 'adjacent', available: false, recentLeg: null, prevLeg: null, ratio: null, note: LEG_UNAVAILABLE }
    : { method: 'adjacent', available: true, recentLeg: null, prevLeg: null, ratio, note: undefined }
}

export function toFrameFacts(analysis: BrooksAnalysis, interval: OpportunityInterval): FrameFacts {
  const last = analysis.bars.length - 1
  const lastBar = analysis.bars[last]
  const closeTime = lastBar.closeTime ?? lastBar.time + 1
  const candidates: SignalCandidate[] = []
  for (const signal of analysis.signals) {
    const kind = KIND_MAP[signal.kind]
    if (kind === undefined) continue
    if (signal.knownAtIndex !== last) continue
    if (signal.direction !== 'bull' && signal.direction !== 'bear') continue
    const legRatio = kind === 'H2' || kind === 'L2'
      ? hlLegRatio(analysis, signal)
      : adjacentLegRatio(analysis)
    candidates.push({
      kind,
      interval,
      direction: signal.direction,
      index: signal.index,
      closeTime,
      ref: signal.ref ?? {},
      legRatio,
    })
  }
  return {
    interval,
    openTime: lastBar.time,
    closeTime,
    alwaysIn: analysis.summary.alwaysIn,
    alwaysInHoldBars: last - analysis.summary.alwaysInSince + 1,
    structure: analysis.summary.trendStructureDirection,
    regime: analysis.summary.regime,
    adjacentLegRatio: analysis.legs.at(-1)?.retracementOfPrev,
    candidates,
  }
}
