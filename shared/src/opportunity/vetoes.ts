/**
 * 闸门①排雷：任一命中即排除（rejected，写明原因，不提醒）。
 * 事件合约：铁丝网 / 多空拉锯 / 腿比超上限（100%）/ 低质量信号。
 * 永续另加：Always In 方向不明；腿比上限 120%。
 */

import type { VetoId, OpportunityKind, OpportunityInterval } from '../contract/opportunities.js'
import type { PlaybookDefinition } from './playbooks.js'
import type { FrameFacts, SignalCandidate } from './facts.js'

/** 低质量清单：H1/L1/H3/H4/L3/L4、单独双顶/双底、5m 楔形、5m MTR */
export const LOW_QUALITY_KINDS: readonly OpportunityKind[] = [
  'H1', 'H3', 'H4', 'L1', 'L3', 'L4', 'WEDGE_TOP', 'WEDGE_BOTTOM', 'DOUBLE_TOP', 'DOUBLE_BOTTOM',
]

export function isLowQuality(kind: OpportunityKind, interval: OpportunityInterval): boolean {
  return LOW_QUALITY_KINDS.includes(kind) || (interval === '5m' && (kind === 'MTR_BULL' || kind === 'MTR_BEAR'))
}

const WHIPSAW_REGIMES: readonly string[] = ['trading_range', 'tight_range']

export interface VetoStep {
  vetoes: VetoId[]
  evidence: Record<string, unknown>
}

export function evaluateVetoes(playbook: PlaybookDefinition, candidate: SignalCandidate, facts: FrameFacts): VetoStep {
  const vetoes: VetoId[] = []
  const evidence: Record<string, unknown> = {
    regime: facts.regime,
    structure: facts.structure,
    alwaysIn: facts.alwaysIn,
  }

  if (facts.regime === 'barbwire') vetoes.push('barbwire')
  if (facts.structure === 'neutral' || WHIPSAW_REGIMES.includes(facts.regime)) vetoes.push('whipsaw')

  const ratio = candidate.legRatio.ratio
  if (candidate.legRatio.available && ratio !== null) {
    evidence.legRatio = { ...candidate.legRatio, maxPct: playbook.legMaxPct }
    if (ratio * 100 > playbook.legMaxPct) vetoes.push('leg_overshoot')
  } else {
    evidence.legRatio = { ...candidate.legRatio, maxPct: playbook.legMaxPct, note: candidate.legRatio.note ?? '腿比不可用' }
  }

  if (isLowQuality(candidate.kind, facts.interval)) vetoes.push('low_quality')
  if (playbook.requiresDirectionClear && facts.alwaysIn === 'neutral') vetoes.push('direction_unclear')

  return { vetoes, evidence }
}
