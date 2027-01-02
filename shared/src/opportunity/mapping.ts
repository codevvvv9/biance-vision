/**
 * 闸门③周期匹配：事件合约按固定映射表（R1–R6）；永续生成交易计划所需规则。
 * 「顺势」判定：信号方向与同周期 Always In 方向相同。
 */

import type { OpportunitySide } from '../contract/opportunities.js'
import type { FrameFacts, SignalCandidate } from './facts.js'
import type { PlaybookDefinition, PlaybookRule } from './playbooks.js'
import { isTrendAligned } from './alignment.js'

export interface MappingStep {
  rule: PlaybookRule | null
  /** 状态型规则的 AI 连续保持是否达标（非状态型恒 true） */
  holdOk: boolean
  trendOk: boolean
  side: OpportunitySide | null
  evidence: Record<string, unknown>
}

export function sideOf(direction: 'bull' | 'bear'): OpportunitySide {
  return direction === 'bull' ? 'Higher' : 'Lower'
}

export function mapCandidate(playbook: PlaybookDefinition, candidate: SignalCandidate, facts: FrameFacts): MappingStep {
  const rule = playbook.rules.find((r) => r.interval === candidate.interval && r.kinds.includes(candidate.kind)) ?? null
  const evidence: Record<string, unknown> = { kind: candidate.kind, interval: candidate.interval }
  if (rule === null) return { rule: null, holdOk: false, trendOk: false, side: null, evidence }
  const holdOk = rule.grade !== 'state' || facts.alwaysInHoldBars >= playbook.holdBars
  const trendOk = !rule.requiresTrend || isTrendAligned(candidate, facts)
  evidence.ruleId = rule.id
  evidence.holdBars = facts.alwaysInHoldBars
  evidence.requiredHoldBars = playbook.holdBars
  evidence.trendOk = trendOk
  return { rule, holdOk, trendOk, side: sideOf(candidate.direction), evidence }
}
