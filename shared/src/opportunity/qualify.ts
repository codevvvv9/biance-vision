/**
 * 评估管线（纯函数）：候选信号 × 四道闸门 → QualifyReport。
 * ①排雷 → ②方向一致 → ③周期匹配 → ④门槛；任一失败即 passed=false，
 * 后续闸门标「未评估」（skipped），排除原因写进失败步骤的 vetoes/evidence。
 */

import type { GateId, QualifyReport, QualifyStep, VetoId } from '../contract/opportunities.js'
import type { FrameFacts, SignalCandidate } from './facts.js'
import type { PlaybookDefinition, PlaybookRule } from './playbooks.js'
import { evaluateVetoes } from './vetoes.js'
import { evaluateAlignment } from './alignment.js'
import { mapCandidate } from './mapping.js'
import { judgeBreakeven } from './gate.js'
import { buildPlan } from './plan.js'

export interface QualifyFrames {
  signal: FrameFacts
  higher: FrameFacts | null
  /** 方向周期事实（事件 = 高一档；永续 = 1d）；null 不以此排除 */
  direction: FrameFacts | null
}

export interface QualifyOptions {
  /** 闸门④输入：用户从 App 确认页抄录的付出/到账；未录入 → 待输入 */
  stake?: number | null
  totalPayout?: number | null
  /** 永续计划参数（默认取规则卡数值） */
  funds?: number
  riskPct?: number
  stepSize?: number
}

function step(gate: GateId, status: QualifyStep['status'], vetoes: VetoId[], evidence: Record<string, unknown>): QualifyStep {
  return { gate, status, vetoes, evidence }
}

const notEvaluated = (gate: GateId): QualifyStep => step(gate, 'skipped', [], { note: '未评估' })

const DEFAULT_FUNDS = 10000
const DEFAULT_RISK_PCT = 0.01
const DEFAULT_STEP_SIZE = 0.001

export function qualify(
  playbook: PlaybookDefinition,
  candidate: SignalCandidate,
  frames: QualifyFrames,
  options: QualifyOptions = {},
): QualifyReport {
  const mapped = mapCandidate(playbook, candidate, frames.signal)
  const rule: PlaybookRule | null = mapped.rule

  // ①排雷
  const vetoStep = evaluateVetoes(playbook, candidate, frames.signal)
  const steps: [QualifyStep, QualifyStep, QualifyStep, QualifyStep] = [
    step('vetoes', vetoStep.vetoes.length > 0 ? 'fail' : 'pass', vetoStep.vetoes, vetoStep.evidence),
    notEvaluated('alignment'),
    notEvaluated('mapping'),
    notEvaluated('threshold'),
  ]

  if (steps[0].status === 'fail') return report(playbook, candidate, frames, steps, mapped.side)

  // ②方向一致：信号周期 AI + 结构 + 高一档 AI（状态型另查方向周期不相反）
  const alignment = evaluateAlignment(candidate, frames.signal, rule ? frames.higher : null,
    rule?.higher ?? '15m', rule?.requiresTrend ?? false)
  const directionFacts = frames.direction ?? frames.higher
  const directionOk = directionFacts === null || directionFacts.alwaysIn !== 'neutral'
    ? (directionFacts === null ? null : directionFacts.alwaysIn === candidate.direction)
    : false
  const alignmentEvidence: Record<string, unknown> = { ...alignment.evidence, directionCheck: directionOk }
  // 状态型规则：日线 Always In 相反 → 不成立
  if (rule?.grade === 'state' && directionOk === false) {
    alignmentEvidence.note = '方向周期 Always In 相反'
    steps[1] = step('alignment', 'fail', [], alignmentEvidence)
  } else if (!alignment.pass) {
    steps[1] = step('alignment', 'fail', [], alignmentEvidence)
  } else {
    steps[1] = step('alignment', 'pass', [], alignmentEvidence)
  }
  if (steps[1].status === 'fail') return report(playbook, candidate, frames, steps, mapped.side)

  // ③周期匹配：映射表命中 + 状态型 AI 连续保持 + 顺势规则
  if (rule === null) {
    steps[2] = step('mapping', 'fail', [], { ...mapped.evidence, note: '信号不在手册映射表内' })
    return report(playbook, candidate, frames, steps, null)
  }
  if (!mapped.holdOk) {
    steps[2] = step('mapping', 'fail', [], { ...mapped.evidence, note: 'AI 连续保持根数不足' })
    return report(playbook, candidate, frames, steps, mapped.side)
  }
  if (!mapped.trendOk) {
    steps[2] = step('mapping', 'fail', [], { ...mapped.evidence, note: '非顺势信号' })
    return report(playbook, candidate, frames, steps, mapped.side)
  }
  steps[2] = step('mapping', 'pass', [], mapped.evidence)

  // ④门槛：事件合约保本胜率 ≤ 上限；永续风险 ≤ riskPct 由计划构造保证
  if (rule.horizon === 'perp') {
    const entry = candidate.ref.entry
    const stopRef = candidate.ref.stop
    if (entry === undefined || stopRef === undefined || entry === stopRef) {
      steps[3] = step('threshold', 'fail', [], { note: '止损不可用，无法定义 1R' })
      return report(playbook, candidate, frames, steps, mapped.side)
    }
    const plan = buildPlan({
      side: candidate.direction === 'bull' ? 'long' : 'short',
      entry, stop: stopRef,
      funds: options.funds ?? DEFAULT_FUNDS,
      riskPct: options.riskPct ?? DEFAULT_RISK_PCT,
      stepSize: options.stepSize ?? DEFAULT_STEP_SIZE,
      grade: rule.grade,
    })
    steps[3] = step('threshold', plan.qty > 0 ? 'pass' : 'fail', [], {
      note: plan.qty > 0 ? `风险 ${(options.riskPct ?? DEFAULT_RISK_PCT) * 100}% → ${plan.qty}` : '步进取整后数量为零',
      qty: plan.qty,
    })
    return report(playbook, candidate, frames, steps, mapped.side, plan)
  }

  const gate = playbook.breakevenMaxRate === null
    ? { status: 'pass' as const, rate: null, note: '无门槛（风险比例由计划构造保证）' }
    : judgeBreakeven(options.stake ?? null, options.totalPayout ?? null, playbook.breakevenMaxRate)
  steps[3] = step('threshold', gate.status === 'pending_input' ? 'pending_input' : gate.status, [], { ...gate })
  return report(playbook, candidate, frames, steps, mapped.side)
}

function report(
  playbook: PlaybookDefinition,
  candidate: SignalCandidate,
  frames: QualifyFrames,
  steps: [QualifyStep, QualifyStep, QualifyStep, QualifyStep],
  side: 'Higher' | 'Lower' | null,
  plan: QualifyReport['plan'] = null,
): QualifyReport {
  const failed = steps.find((s) => s.status === 'fail')
  const rule = playbook.rules.find((r) => r.interval === candidate.interval && r.kinds.includes(candidate.kind)) ?? null
  const passed = failed === undefined
  const horizon = passed && rule ? rule.horizon : null
  const windowed = passed && rule !== null && rule.window
    ? playbook.validity.kind === 'window' ? playbook.validity.seconds * 1000 : null
    : null
  return {
    playbookId: playbook.id,
    kind: candidate.kind,
    interval: frames.signal.interval,
    direction: candidate.direction,
    openTime: frames.signal.openTime,
    closeTime: frames.signal.closeTime,
    ref: candidate.ref,
    legRatio: candidate.legRatio,
    steps,
    passed,
    canTake: passed && steps[3].status === 'pass',
    outcome: horizon !== null && side !== null ? { horizon, side } : null,
    plan,
    expiresAt: windowed !== null ? frames.signal.closeTime + windowed : null,
  }
}
