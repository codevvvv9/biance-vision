/**
 * 闸门②方向一致：信号周期的 Always In、结构判定，以及高一档周期的 Always In，
 * 三处方向都等于信号方向。高一档事实因数据不可得时不以此排除（证据标「不可用」）。
 */

import type { FrameFacts, SignalCandidate } from './facts.js'
import type { PlaybookHigherInterval } from './playbooks.js'

export interface AlignmentStep {
  pass: boolean
  evidence: Record<string, unknown>
}

export function isTrendAligned(candidate: SignalCandidate, facts: FrameFacts): boolean {
  return facts.alwaysIn === candidate.direction
}

export function evaluateAlignment(
  candidate: SignalCandidate,
  signalFacts: FrameFacts,
  higherFacts: FrameFacts | null,
  higherInterval: PlaybookHigherInterval,
  requiresTrend: boolean,
): AlignmentStep {
  const evidence: Record<string, unknown> = {
    signalAlwaysIn: signalFacts.alwaysIn,
    signalStructure: signalFacts.structure,
    higherInterval,
    requiresTrend,
  }
  const signalOk = signalFacts.alwaysIn === candidate.direction && signalFacts.structure === candidate.direction
  let higherOk: boolean | null = null
  if (higherFacts !== null) {
    higherOk = higherFacts.alwaysIn === candidate.direction
    evidence.higherAlwaysIn = higherFacts.alwaysIn
  } else {
    evidence.higherAlwaysIn = '不可用'
  }
  return { pass: signalOk && higherOk !== false, evidence }
}
