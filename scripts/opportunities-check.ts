/**
 * 交易机会纯函数层回放断言（T4，docs/specs/trading-opportunities.md 验收用例）。
 * 全部跑真实 analyzeBrooks / toFrameFacts / qualify 代码路径，不 mock 引擎；
 * fixture 用确定性随机游走（trendingWalk，种子含义由该函数固定）。
 * 运行：pnpm opportunities:check
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyzeBrooks } from '../shared/src/index.js'
import type { BrooksAnalysis, BrooksCandle } from '../shared/src/index.js'
import { toFrameFacts } from '../shared/src/opportunity/facts.js'
import type { FrameFacts, SignalCandidate } from '../shared/src/opportunity/facts.js'
import { EVENT_CONTRACT_PLAYBOOK, PERPETUAL_PLAYBOOK } from '../shared/src/opportunity/playbooks.js'
import { evaluateVetoes } from '../shared/src/opportunity/vetoes.js'
import { mapCandidate } from '../shared/src/opportunity/mapping.js'
import { qualify } from '../shared/src/opportunity/qualify.js'
import { buildPlan, nextReminder, rMultiple } from '../shared/src/opportunity/plan.js'
import { breakevenWinRate, judgeBreakeven } from '../shared/src/opportunity/gate.js'
import {
  OPPORTUNITY_GATE_IDS, OpportunityActionInputSchema, OpportunitySchema, OPPORTUNITY_PATH,
  opportunityEventPath,
} from '../shared/src/contract/opportunities.js'

// ---------------------------------------------------------------------------
// 确定性 fixture：trendingWalk 种子已用真实引擎扫描核定（种子含义由本函数固定）
// ---------------------------------------------------------------------------

function trendingWalk(seed: number, count = 160): BrooksCandle[] {
  let state = seed >>> 0 || 1
  const rnd = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
  let price = 100
  let drift = 0
  let left = 0
  return Array.from({ length: count }, (_, index) => {
    if (left === 0) {
      drift = (rnd() - 0.5) * 1.2
      left = 10 + Math.floor(rnd() * 22)
    }
    left--
    const open = price
    const close = price + drift + (rnd() - 0.5) * 1.1
    const bar: BrooksCandle = {
      time: index * 60_000, closeTime: index * 60_000 + 59_999, open, close,
      high: Math.max(open, close) + rnd() * 0.35, low: Math.min(open, close) - rnd() * 0.35,
      volume: 100, closed: true,
    }
    price = close
    return bar
  })
}

function mirror(bars: BrooksCandle[]): BrooksCandle[] {
  return bars.map((bar) => ({ ...bar, open: 200 - bar.open, close: 200 - bar.close, high: 200 - bar.low, low: 200 - bar.high }))
}

function factsAt(bars: BrooksCandle[], lastIndex: number, interval: FrameFacts['interval']): FrameFacts {
  const analysis = analyzeBrooks(bars.slice(0, lastIndex + 1), { swingK: 3 })
  assert.ok(analysis, `factsAt(${lastIndex}): analysis exists`)
  return toFrameFacts(analysis, interval)
}

function candidateOf(facts: FrameFacts, kind: SignalCandidate['kind']): SignalCandidate {
  const candidate = facts.candidates.find((c) => c.kind === kind)
  assert.ok(candidate, `frame has a ${kind} candidate; got ${facts.candidates.map((c) => c.kind).join(', ')}`)
  return candidate
}

/**
 * 全通过场景（真实引擎核定）：seed 115 在 idx 83 的 H2 收盘帧，
 * regime=channel_bull、AI/结构多头、腿比 76.3%，四道闸门全过。
 */
const PASS_SEED = 115
const PASS_IDX = 83
const bullBars = trendingWalk(PASS_SEED)
const bullFacts = factsAt(bullBars, PASS_IDX, '5m')
const bullH2 = candidateOf(bullFacts, 'H2')
const higherFacts = { ...bullFacts, interval: '15m' as const }
const breakevenInput = { stake: 100, totalPayout: 180 }

/** 反向镜像：同一种子的镜像行情在 L2 收盘帧同样全过（结构/AI 空头、腿比同值） */
const bearFacts = factsAt(mirror(bullBars), PASS_IDX, '15m')
const bearL2 = candidateOf(bearFacts, 'L2')
const higherBear = { ...bearFacts, interval: '1h' as const }

// ---------------------------------------------------------------------------
// 1. 四道闸门各自单独失败 → passed=false、后续闸门「未评估」
// ---------------------------------------------------------------------------

test('gate ① alone fails: low-quality candidate is vetoed and later gates are not evaluated', () => {
  const lowQuality: SignalCandidate = { ...bullH2, kind: 'H1' }
  const report = qualify(EVENT_CONTRACT_PLAYBOOK, lowQuality,
    { signal: bullFacts, higher: higherFacts, direction: higherFacts }, breakevenInput)
  assert.equal(report.passed, false)
  assert.equal(report.steps[0].gate, 'vetoes')
  assert.equal(report.steps[0].status, 'fail')
  assert.equal(report.steps[0].vetoes[0], 'low_quality')
  for (const step of report.steps.slice(1)) assert.equal(step.status, 'skipped')
})

test('gate ② alone fails: higher-timeframe Always In opposite to the signal', () => {
  const opposite = { ...higherFacts, alwaysIn: 'bear' as const }
  const report = qualify(EVENT_CONTRACT_PLAYBOOK, bullH2,
    { signal: bullFacts, higher: opposite, direction: opposite }, breakevenInput)
  assert.equal(report.steps[0].status, 'pass')
  assert.equal(report.steps[1].status, 'fail')
  assert.equal(report.steps[1].evidence.higherAlwaysIn, 'bear')
  assert.equal(report.steps[2].status, 'skipped')
  assert.equal(report.steps[3].status, 'skipped')
  assert.equal(report.passed, false)
})

test('gate ③ alone fails: signal kind outside the mapping table', () => {
  const unmapped: SignalCandidate = { ...bullH2, kind: 'always_in_hold', interval: '5m' }
  const report = qualify(EVENT_CONTRACT_PLAYBOOK, unmapped,
    { signal: bullFacts, higher: higherFacts, direction: higherFacts }, breakevenInput)
  assert.equal(report.steps[0].status, 'pass')
  assert.equal(report.steps[1].status, 'pass')
  assert.equal(report.steps[2].status, 'fail')
  assert.ok(String(report.steps[2].evidence.note).includes('映射表'))
  assert.equal(report.steps[3].status, 'skipped')
  assert.equal(report.passed, false)
})

test('gate ④ alone fails: breakeven win rate above the 0.58 ceiling', () => {
  const report = qualify(EVENT_CONTRACT_PLAYBOOK, bullH2,
    { signal: bullFacts, higher: higherFacts, direction: higherFacts }, { stake: 100, totalPayout: 150 })
  assert.equal(report.steps[0].status, 'pass')
  assert.equal(report.steps[1].status, 'pass')
  assert.equal(report.steps[2].status, 'pass')
  assert.equal(report.steps[3].status, 'fail')
  assert.ok((report.steps[3].evidence.rate as number) > 0.58)
  assert.equal(report.passed, false)
  assert.equal(report.canTake, false)
})

// ---------------------------------------------------------------------------
// 2. 全通过 + 映射表 R1–R6
// ---------------------------------------------------------------------------

test('all gates pass: 5m H2 → 10m Higher, 15m L2 → 30m Lower, window = closeTime + 120s', () => {
  const up = qualify(EVENT_CONTRACT_PLAYBOOK, bullH2,
    { signal: bullFacts, higher: higherFacts, direction: higherFacts }, breakevenInput)
  assert.equal(up.passed, true)
  assert.equal(up.canTake, true)
  assert.deepEqual(up.outcome, { horizon: '10m', side: 'Higher' })
  assert.equal(up.expiresAt, bullFacts.closeTime + 120_000)
  assert.equal(up.steps[3].status, 'pass')
  assert.ok(Math.abs((up.steps[3].evidence.rate as number) - breakevenWinRate(100, 180)) < 1e-12)

  const down = qualify(EVENT_CONTRACT_PLAYBOOK, bearL2,
    { signal: bearFacts, higher: higherBear, direction: higherBear }, breakevenInput)
  assert.equal(down.passed, true)
  assert.deepEqual(down.outcome, { horizon: '30m', side: 'Lower' })
  assert.equal(down.expiresAt, bearFacts.closeTime + 120_000)
})

test('mapping table R1–R6 hits rule by rule', () => {
  const mk = (kind: SignalCandidate['kind'], interval: SignalCandidate['interval']): SignalCandidate => ({
    kind, interval, direction: 'bull', index: 0, closeTime: 0, ref: {}, legRatio: {
      method: 'hl_ref', available: true, recentLeg: 1, prevLeg: 2, ratio: 0.5,
    },
  })
  const facts = { ...bullFacts, alwaysInHoldBars: 3 }
  const cases: readonly { kind: SignalCandidate['kind']; interval: SignalCandidate['interval']; ruleId: string; higher: string; horizon: string; requiresTrend: boolean; grade: string }[] = [
    { kind: 'H2', interval: '5m', ruleId: 'R1', higher: '15m', horizon: '10m', requiresTrend: false, grade: 'main' },
    { kind: 'II_BREAKOUT_UP', interval: '5m', ruleId: 'R2', higher: '15m', horizon: '10m', requiresTrend: true, grade: 'main' },
    { kind: 'MTR_BEAR', interval: '15m', ruleId: 'R3', higher: '1h', horizon: '30m', requiresTrend: false, grade: 'main' },
    { kind: 'MTR_BULL', interval: '1h', ruleId: 'R4', higher: '1h', horizon: '1h', requiresTrend: false, grade: 'main' },
    { kind: 'L2', interval: '1h', ruleId: 'R5', higher: '1h', horizon: '1h', requiresTrend: true, grade: 'main' },
    { kind: 'always_in_hold', interval: '4h', ruleId: 'R6', higher: '1d', horizon: '1d', requiresTrend: false, grade: 'state' },
  ]
  for (const item of cases) {
    const mapped = mapCandidate(EVENT_CONTRACT_PLAYBOOK, mk(item.kind, item.interval), facts)
    assert.ok(mapped.rule, `${item.ruleId}: rule matched`)
    assert.equal(mapped.rule.id, item.ruleId)
    assert.equal(mapped.rule.higher, item.higher)
    assert.equal(mapped.rule.horizon, item.horizon)
    assert.equal(mapped.rule.requiresTrend, item.requiresTrend)
    assert.equal(mapped.rule.grade, item.grade)
    assert.equal(mapped.side, 'Higher')
    assert.equal(mapped.holdOk, true)
  }
  const bearMtr = mapCandidate(EVENT_CONTRACT_PLAYBOOK, { ...mk('MTR_BEAR', '15m'), direction: 'bear' }, facts)
  assert.equal(bearMtr.side, 'Lower')
})

// ---------------------------------------------------------------------------
// 3. 顺势过滤：AI 空头时 II_BREAKOUT_UP 被排除，AI 多头时通过
// ---------------------------------------------------------------------------

test('trend filter: II_BREAKOUT_UP is rejected against a bearish Always In and passes a bullish one', () => {
  // 真实引擎核定：mirror(seed 505) 在 idx 65 收盘帧 AI 空头、通道状态、确认 II_BREAKOUT_UP（闸门①全过）
  const bearWalk = factsAt(mirror(trendingWalk(505)), 65, '5m')
  const iiBear = candidateOf(bearWalk, 'II_BREAKOUT_UP')
  assert.equal(bearWalk.alwaysIn, 'bear')
  const bearFrames = { signal: bearWalk, higher: { ...bearWalk, interval: '15m' as const }, direction: bearWalk }
  const rejected = qualify(EVENT_CONTRACT_PLAYBOOK, iiBear, bearFrames, breakevenInput)
  assert.equal(rejected.passed, false)
  assert.equal(rejected.steps[0].status, 'pass')
  assert.equal(rejected.steps[1].status, 'fail')
  assert.equal(rejected.steps[1].evidence.signalAlwaysIn, 'bear')

  // 真实引擎核定：seed 1568 在 idx 93 收盘帧 AI 多头且确认 II_BREAKOUT_UP，四道闸门全过（R2 顺势）
  const bullWalk = factsAt(trendingWalk(1568), 93, '5m')
  const iiBull = candidateOf(bullWalk, 'II_BREAKOUT_UP')
  assert.equal(bullWalk.alwaysIn, 'bull')
  const bullFrames = { signal: bullWalk, higher: { ...bullWalk, interval: '15m' as const }, direction: bullWalk }
  const passed = qualify(EVENT_CONTRACT_PLAYBOOK, iiBull, bullFrames, breakevenInput)
  assert.equal(passed.passed, true)
  assert.equal(passed.steps[2].evidence.ruleId, 'R2')
  assert.equal(passed.steps[2].evidence.trendOk, true)
  assert.deepEqual(passed.outcome, { horizon: '10m', side: 'Higher' })
})

// ---------------------------------------------------------------------------
// 4. 腿比边界与「不得用 summary.lastLeg」陷阱
// ---------------------------------------------------------------------------

test('leg ratio boundaries: event 100% vs perpetual 120%, unavailable ratio never vetoes', () => {
  const base: SignalCandidate = { ...bullH2 }
  const noVeto = (candidate: SignalCandidate, playbook = EVENT_CONTRACT_PLAYBOOK): boolean =>
    evaluateVetoes(playbook, candidate, bullFacts).vetoes.includes('leg_overshoot')
  assert.equal(noVeto({ ...base, legRatio: { ...base.legRatio, ratio: 0.999 } }), false, 'event 99.9% passes')
  assert.equal(noVeto({ ...base, legRatio: { ...base.legRatio, ratio: 1.001 } }), true, 'event 100.1% excluded')
  assert.equal(noVeto({ ...base, legRatio: { ...base.legRatio, ratio: 1.199 } }, PERPETUAL_PLAYBOOK), false, 'perp 119.9% passes')
  assert.equal(noVeto({ ...base, legRatio: { ...base.legRatio, ratio: 1.201 } }, PERPETUAL_PLAYBOOK), true, 'perp 120.1% excluded')
  const unavailable = { method: 'adjacent' as const, available: false, recentLeg: null, prevLeg: null, ratio: null, note: '腿比不可用' }
  const step = evaluateVetoes(PERPETUAL_PLAYBOOK, { ...base, legRatio: unavailable }, bullFacts)
  assert.equal(step.vetoes.includes('leg_overshoot'), false, 'no value → not excluded')
  assert.deepEqual(step.evidence.legRatio, { ...unavailable, maxPct: PERPETUAL_PLAYBOOK.legMaxPct })
})

test('trap pinned: H2 judgment value comes from ref, never from summary.lastLeg', () => {
  // 真实引擎核定：seed 79 在 idx 90 的 H2 收盘帧上，最后一腿（provisional 趋势腿）
  // retracementOfPrev ≈ 1.73（超过 100%），而 ref 量法的回调腿比 0.66 < 1
  const bars = trendingWalk(79)
  const analysis = analyzeBrooks(bars.slice(0, 91), { swingK: 3 })
  assert.ok(analysis)
  const facts = toFrameFacts(analysis, '5m')
  const h2 = candidateOf(facts, 'H2')
  const lastLeg = analysis.summary.lastLeg?.retracementOfPrev
  assert.ok(lastLeg !== undefined && lastLeg > 1, `lastLeg is the big trend leg (${lastLeg})`)
  assert.equal(h2.legRatio.method, 'hl_ref')
  assert.ok(h2.legRatio.ratio !== null && h2.legRatio.ratio < 1, `ref ratio ${h2.legRatio.ratio} < 1`)
  assert.notEqual(h2.legRatio.ratio, lastLeg)
  // 管线判定值 = ref 比值：用 lastLeg 会被排除，用 ref 值不触发 leg_overshoot
  const vetoes = evaluateVetoes(EVENT_CONTRACT_PLAYBOOK, h2, facts).vetoes
  assert.equal(vetoes.includes('leg_overshoot'), false)
})

// ---------------------------------------------------------------------------
// 5. 状态型规则（R6）
// ---------------------------------------------------------------------------

function stateFrames(holdBars: number, directionAi: 'bull' | 'bear'): { candidate: SignalCandidate; frames: Parameters<typeof qualify>[2] } {
  const signal: FrameFacts = { ...bullFacts, interval: '4h', alwaysIn: 'bull', alwaysInHoldBars: holdBars, structure: 'bull' }
  const direction: FrameFacts = { ...bullFacts, interval: '1d', alwaysIn: directionAi, structure: directionAi }
  const candidate: SignalCandidate = {
    kind: 'always_in_hold', interval: '4h', direction: 'bull',
    index: 0, closeTime: bullFacts.closeTime, ref: {}, legRatio: bullH2.legRatio,
  }
  return { candidate, frames: { signal, higher: direction, direction } }
}

test('state rule: 4h AI held 2 bars with a non-opposite daily AI → 1d candidate, no window', () => {
  const { candidate, frames } = stateFrames(2, 'bull')
  const report = qualify(EVENT_CONTRACT_PLAYBOOK, candidate, frames, breakevenInput)
  assert.equal(report.passed, true)
  assert.deepEqual(report.outcome, { horizon: '1d', side: 'Higher' })
  assert.equal(report.expiresAt, null, '状态型不设下单窗口')
})

test('state rule: only 1 holding bar fails at mapping; opposite daily AI fails at alignment', () => {
  const one = qualify(EVENT_CONTRACT_PLAYBOOK, stateFrames(1, 'bull').candidate, stateFrames(1, 'bull').frames, breakevenInput)
  assert.equal(one.passed, false)
  assert.equal(one.steps[2].status, 'fail')
  assert.ok(String(one.steps[2].evidence.note).includes('连续保持'))
  const opposite = qualify(EVENT_CONTRACT_PLAYBOOK, stateFrames(2, 'bear').candidate, stateFrames(2, 'bear').frames, breakevenInput)
  assert.equal(opposite.passed, false)
  assert.equal(opposite.steps[1].status, 'fail')
  assert.equal(opposite.steps[2].status, 'skipped')
})

// ---------------------------------------------------------------------------
// 6. 永续计划（公式锚点 + 真实管线）
// ---------------------------------------------------------------------------

test('perp plan anchor: qty floors to step, 1R 640, take profits 98490 / 98810–99130; secondary halves risk', () => {
  const plan = buildPlan({ side: 'long', entry: 97850, stop: 97210, funds: 10000, riskPct: 0.01, stepSize: 0.001, grade: 'main' })
  assert.equal(plan.oneR, 640)
  // 公式（spec 文本）：数量 =（资金 × 风险比例）÷ 止损距离，按步长向下取整 → floor(100/640, 0.001) = 0.156。
  // 2026-12-28 裁决：spec 原锚点 0.154 为笔误，以公式为准 floor(100/640, 0.001)=0.156（币安 stepSize 向下取整）。
  assert.equal(plan.qty, 0.156)
  assert.equal(plan.riskAmount, 100)
  assert.deepEqual(plan.takeProfits.map((tp) => tp.price), [98490, 98810, 99130])
  assert.deepEqual(plan.takeProfits.map((tp) => tp.closePct), [45, 30, 30])
  assert.equal(plan.breakevenPrice, 97850)
  const secondary = buildPlan({ side: 'long', entry: 97850, stop: 97210, funds: 10000, riskPct: 0.01, stepSize: 0.001, grade: 'secondary' })
  assert.equal(secondary.riskAmount, 50, '次做信号风险减半')
  assert.equal(secondary.qty, 0.078)
})

test('perp pipeline: real H2 ref builds a plan through qualify', () => {
  // 信号帧 = 真实 H2 收盘帧（engine ref），周期口径按永续手册标为 4h / 1d
  const signal: FrameFacts = { ...bullFacts, interval: '4h' }
  const direction: FrameFacts = { ...bullFacts, interval: '1d' }
  const report = qualify(PERPETUAL_PLAYBOOK, { ...bullH2, interval: '4h' },
    { signal, higher: direction, direction }, { funds: 10000, riskPct: 0.01, stepSize: 0.001 })
  assert.equal(report.passed, true)
  assert.deepEqual(report.outcome, { horizon: 'perp', side: 'Higher' })
  assert.equal(report.expiresAt, null)
  assert.ok(report.plan)
  assert.equal(report.plan.side, 'long')
  assert.equal(report.plan.entry, bullH2.ref.entry)
  assert.equal(report.plan.stop, bullH2.ref.stop)
  assert.equal(report.plan.oneR, Math.abs(bullH2.ref.entry! - bullH2.ref.stop!))
  const secondary = qualify(PERPETUAL_PLAYBOOK, { ...bullH2, kind: 'II_BREAKOUT_UP', interval: '4h' as const },
    { signal, higher: direction, direction }, { funds: 10000, riskPct: 0.01, stepSize: 0.001 })
  if (secondary.plan) {
    assert.equal(secondary.plan.riskAmount, 50, '次做（ii 突破）风险减半')
    assert.equal(secondary.plan.qty, Number((Math.floor(50 / secondary.plan.oneR / 0.001 + 1e-9) * 0.001).toFixed(3)))
  }
})

// ---------------------------------------------------------------------------
// 7/8. R 跟踪
// ---------------------------------------------------------------------------

test('R tracking: +0.60R → next reminder is the +1R breakeven step', () => {
  const r = rMultiple(3412.6, 3365.2, 3441.0)
  assert.ok(Math.abs(r - 0.5992) < 0.001, `r = ${r}`)
  assert.ok(Math.abs(r - 0.6) < 0.01)
  const reminder = nextReminder(r)
  assert.ok(reminder && reminder.level === 1 && reminder.label.includes('+1R'))
  assert.ok(nextReminder(1.2)?.level === 1.5)
  assert.ok(nextReminder(1.8)?.level === 2)
  assert.equal(nextReminder(2.5), null)
  assert.ok(Math.abs(rMultiple(97850, 97210, 98490) - 1) < 1e-12, '空头同式给符号')
  assert.ok(Math.abs(rMultiple(97850, 97210, 97210) + 1) < 1e-12)
})

// ---------------------------------------------------------------------------
// 9. 因果：asOf 入口
// ---------------------------------------------------------------------------

test('causality: asOf entry rejects unfinished bars and bars closing after asOf', () => {
  const bars = trendingWalk(PASS_SEED)
  const asOf = bars[100].closeTime!
  // 含未收盘根 → 拒绝
  const unfinished = bars.slice(0, 101)
  unfinished[100] = { ...bars[100], closed: false }
  assert.throws(() => analyzeBrooks(unfinished, { swingK: 3 }), /未收盘/)
  // 含 closeTime > asOf 的根 → 拒绝（高一档帧不得混入截止后才收盘的数据）
  assert.throws(() => analyzeBrooks(bars.slice(0, 102), { asOf: bars[101].closeTime! - 1, swingK: 3 }), /统一截止时间/)
  const strict = analyzeBrooks(bars.slice(0, 101), { asOf, swingK: 3 })
  assert.ok(strict)
  const facts = toFrameFacts(strict, '15m')
  assert.ok(facts.closeTime <= asOf, 'facts 的收盘时间不晚于 asOf')
  assert.equal(facts.closeTime, asOf)
  // 早期帧事实不含未来：idx 83 帧重算与截断帧一致（确定性）
  const replay = factsAt(bars, PASS_IDX, '5m')
  assert.equal(replay.closeTime, bullFacts.closeTime)
  assert.deepEqual(replay.candidates.map((c) => [c.kind, c.legRatio.ratio]), bullFacts.candidates.map((c) => [c.kind, c.legRatio.ratio]))
})

// ---------------------------------------------------------------------------
// 契约自检：schema 与路径
// ---------------------------------------------------------------------------

test('contract: opportunity schema round-trips and action inputs stay strict', () => {
  assert.equal(OPPORTUNITY_PATH, '/opportunities')
  assert.equal(opportunityEventPath('abc'), '/opportunities?event=abc')
  assert.deepEqual([...OPPORTUNITY_GATE_IDS], ['vetoes', 'alignment', 'mapping', 'threshold'])
  const up = qualify(EVENT_CONTRACT_PLAYBOOK, bullH2, { signal: bullFacts, higher: higherFacts, direction: higherFacts }, breakevenInput)
  const opportunity = {
    id: 'op_1', playbookId: 'event-contract', marketType: 'usdm_perp', symbol: 'BTCUSDT',
    interval: '5m', openTime: bullFacts.openTime, closeTime: bullFacts.closeTime, knownAt: bullFacts.closeTime,
    kind: 'H2', grade: 'main', direction: 'bull', status: 'active', expiresAt: up.expiresAt,
    notified: true, muteReason: null, report: up, createdAt: 0,
  }
  const parsed = OpportunitySchema.parse(opportunity)
  assert.equal(parsed.kind, 'H2')
  assert.throws(() => OpportunitySchema.parse({ ...opportunity, extra: 1 }), 'strict 拒绝未知字段')
  assert.throws(() => OpportunityActionInputSchema.parse({ action: 'taken', stake: -1 }), '非法付出被拒')
  assert.equal(OpportunityActionInputSchema.parse({ action: 'exit', price: 97000 }).action, 'exit')
  assert.equal(judgeBreakeven(100, 0, 0.58).status, 'pending_input', '到账为 0 → 待输入分支')
})
