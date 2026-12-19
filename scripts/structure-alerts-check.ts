import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyzeBrooks } from '../shared/src/index.js'
import type { BrooksCandle, SignalKind } from '../shared/src/index.js'
import { INTERVAL_MS, venueForMarketType } from '../shared/src/market.js'
import type { CandleRow } from '../shared/src/market.js'
import {
  STRUCTURE_ALERT_ADVANCED_SIGNALS, STRUCTURE_ALERT_INTERVALS, STRUCTURE_ALERT_MIN_BARS, STRUCTURE_ALERT_SIGNALS,
  STRUCTURE_SIGNAL_KINDS, StructureAlertInputSchema, structureAlertSwingK, toStructureAlertInput,
} from '../shared/src/contract/structure-alerts.js'
import type { StructureAlertInput, StructureAlertInterval, StructureAlertSignal, StructureAlertSwingK } from '../shared/src/contract/structure-alerts.js'
import { evaluateAlertFrame, latestClosedOpen, matchAlertFrame } from '../server/src/structureAlerts/evaluate.js'
import type { AlertFrame } from '../server/src/structureAlerts/evaluate.js'
import { encryptWebhook, providerFor, sendWebhook } from '../server/src/structureAlerts/webhook.js'
import type { StoredAlertEvent, StoredAlertSettings } from '../server/src/structureAlerts/models.js'

const RULE: StructureAlertInput = {
  name: '', symbol: 'TESTUSDT', marketType: 'spot', intervals: ['1m'],
  alwaysIn: ['bull'], structure: [], signals: ['double_top'], swingK: 3,
}
const PIVOT = 29
const CONFIRM = 32

function leg(count: number, first: number, last: number) {
  const step = (last - first) / count
  return Array.from({ length: count }, (_, i) => [first + step * i, first + step * (i + 1)])
}

function fixture(interval: StructureAlertInterval = '1m', firstTime = 0,
  marketType: 'spot' | 'usdm_perp' = 'spot', symbol = RULE.symbol): CandleRow[] {
  const step = INTERVAL_MS[interval]
  return [...leg(10, 80, 100), ...leg(10, 100, 88), ...leg(10, 88, 99.7), ...leg(8, 99.7, 92)]
    .map(([open, close], index) => {
      const openTime = firstTime + index * step
      const closeTime = openTime + step - 1
      const wick = Math.abs(close - open) / 10
      return {
        venue: venueForMarketType(marketType), marketType, priceType: 'trade', symbol, interval, openTime, closeTime,
        open: String(open), close: String(close), high: String(Math.max(open, close) + wick), low: String(Math.min(open, close) - wick),
        volume: null, quoteVolume: null, trades: null, isClosed: true, eventTime: null, receivedAt: closeTime, source: 'rest', revision: 0,
      }
    })
}

test('1m + Always In bull + double top fires on its confirmation close only', () => {
  const bars = fixture()
  for (const index of [PIVOT, PIVOT + 1, CONFIRM - 1, CONFIRM, CONFIRM + 1]) {
    const bar = bars[index]
    const result = evaluateAlertFrame(bars, '1m', bar.openTime, bar.closeTime)
    assert.equal(result.status, 'monitoring')
    if (result.status !== 'monitoring') throw new Error('expected a valid frame')
    assert.equal(result.frame.alwaysIn, 'bull')
    assert.equal(matchAlertFrame(RULE, result.frame, null).fire, index === CONFIRM)
    if (index === CONFIRM) {
      assert.equal(matchAlertFrame({ ...RULE, signals: ['wedge_top', 'double_top'] }, result.frame, null).fire, true)
      assert.equal(matchAlertFrame({ ...RULE, alwaysIn: ['bear'] }, result.frame, null).fire, false)
      assert.equal(matchAlertFrame({ ...RULE, structure: ['bear'] }, result.frame, null).fire, false)
      const multiple = { ...result.frame, signals: ['DOUBLE_TOP', 'WEDGE_TOP'] as const }
      assert.deepEqual(matchAlertFrame({ ...RULE, signals: ['wedge_top', 'double_top'] },
        { ...multiple, signals: [...multiple.signals] }, null).matchedSignals, ['DOUBLE_TOP', 'WEDGE_TOP'])
    }
  }
})

test('pure direction primes, fires on entry, and rearms after exit', () => {
  const rule = { ...RULE, signals: [] }
  const bars = fixture()
  const result = evaluateAlertFrame(bars, '1m', bars[CONFIRM].openTime, bars[CONFIRM].closeTime)
  if (result.status !== 'monitoring') throw new Error('expected a valid frame')
  const passes = [result.frame, result.frame, { ...result.frame, alwaysIn: 'bear' as const }, result.frame, result.frame]
  let previous: boolean | null = null
  const fired = passes.map((frame) => {
    const match = matchAlertFrame(rule, frame, previous)
    previous = match.matched
    return match.fire
  })
  assert.deepEqual(fired, [false, false, false, true, false])
})

test('the evaluator waits for close, rejects unfinished bars and requires a contiguous warm-up', () => {
  const bars = fixture()
  const last = bars[CONFIRM]
  assert.equal(evaluateAlertFrame(bars.slice(0, CONFIRM + 1), '1m', last.openTime, last.closeTime - 1).status, 'waiting_close')
  const unfinished = bars.slice(0, CONFIRM + 1)
  unfinished[CONFIRM] = { ...last, isClosed: false }
  assert.equal(evaluateAlertFrame(unfinished, '1m', last.openTime, last.closeTime).status, 'waiting_close')
  assert.equal(evaluateAlertFrame(bars.filter((_, i) => i !== CONFIRM - 8), '1m', last.openTime, last.closeTime).status, 'waiting_gap')
  assert.equal(evaluateAlertFrame(bars.slice(10), '1m', last.openTime, last.closeTime).status, 'insufficient_data')
  assert.equal(latestClosedOpen(last.closeTime, INTERVAL_MS['1m']), last.openTime)
  assert.equal(latestClosedOpen(last.closeTime - 1, INTERVAL_MS['1m']), last.openTime - INTERVAL_MS['1m'])
})

function mk(index: number, open: number, high: number, low: number, close: number): BrooksCandle {
  return { time: index * 60_000, closeTime: index * 60_000 + 59_999, open, high, low, close, volume: 100, closed: true }
}

function trendLeg(from: number, count: number, start: number, end: number): BrooksCandle[] {
  const step = (end - start) / count
  return Array.from({ length: count }, (_, offset) => {
    const open = start + step * offset
    const close = start + step * (offset + 1)
    const up = close > open
    return mk(from + offset, open,
      up ? close + Math.abs(step) * 0.1 : open + Math.abs(step) * 0.1,
      up ? open - Math.abs(step) * 0.1 : close - Math.abs(step) * 0.1, close)
  })
}

function mirror(bars: BrooksCandle[]): BrooksCandle[] {
  return bars.map((bar) => ({
    ...bar, open: 200 - bar.open, close: 200 - bar.close,
    high: 200 - bar.low, low: 200 - bar.high,
  }))
}

function asRows(bars: BrooksCandle[]): CandleRow[] {
  return bars.map((bar) => ({
    venue: 'binance', marketType: 'spot', priceType: 'trade', symbol: RULE.symbol, interval: '1m',
    openTime: bar.time, closeTime: bar.closeTime!, open: String(bar.open), high: String(bar.high),
    low: String(bar.low), close: String(bar.close), volume: String(bar.volume ?? 0), quoteVolume: null,
    trades: null, isClosed: true, eventTime: null, receivedAt: bar.closeTime!, source: 'rest', revision: 0,
  }))
}

function asBrooks(rows: CandleRow[]): BrooksCandle[] {
  return rows.map((row) => ({
    time: row.openTime, closeTime: row.closeTime, open: Number(row.open), high: Number(row.high),
    low: Number(row.low), close: Number(row.close), volume: row.volume === null ? undefined : Number(row.volume), closed: true,
  }))
}

const wedgeTop = () => [
  ...trendLeg(0, 10, 50, 100), ...trendLeg(10, 4, 100, 88),
  ...trendLeg(14, 10, 88, 102), ...trendLeg(24, 4, 102, 94),
  ...trendLeg(28, 8, 94, 103), ...trendLeg(36, 5, 103, 95),
]
const doubleBottom = () => [
  ...trendLeg(0, 10, 100, 80), ...trendLeg(10, 10, 80, 92),
  ...trendLeg(20, 10, 92, 80.3), ...trendLeg(30, 8, 80.3, 88),
]
const mtrBear = () => [
  ...trendLeg(0, 10, 50, 100), ...trendLeg(10, 5, 100, 80),
  ...trendLeg(15, 6, 80, 105), ...trendLeg(21, 5, 105, 85),
  ...trendLeg(26, 6, 85, 110), ...trendLeg(32, 5, 110, 70),
]
const spikeUp = () => [...trendLeg(0, 30, 50, 50), ...trendLeg(30, 40, 50, 130)]

const signalCases: readonly {
  name: string
  kind: SignalKind
  selected: StructureAlertSignal
  bars: () => BrooksCandle[]
}[] = [
  { name: 'wedge top', kind: 'WEDGE_TOP', selected: 'wedge_top', bars: wedgeTop },
  { name: 'wedge bottom', kind: 'WEDGE_BOTTOM', selected: 'wedge_bottom', bars: () => mirror(wedgeTop()) },
  { name: 'double top', kind: 'DOUBLE_TOP', selected: 'double_top', bars: () => asBrooks(fixture()) },
  { name: 'double bottom', kind: 'DOUBLE_BOTTOM', selected: 'double_bottom', bars: doubleBottom },
  { name: 'bearish MTR', kind: 'MTR_BEAR', selected: 'mtr', bars: mtrBear },
  { name: 'bullish MTR', kind: 'MTR_BULL', selected: 'mtr', bars: () => mirror(mtrBear()) },
  { name: 'up spike', kind: 'SPIKE_UP', selected: 'spike', bars: spikeUp },
  { name: 'down spike', kind: 'SPIKE_DOWN', selected: 'spike', bars: () => mirror(spikeUp()) },
]

for (const item of signalCases) {
  test(`engine-confirmed ${item.name} is accepted only at its confirmation close`, () => {
    const bars = item.bars()
    const analysis = analyzeBrooks(bars, { swingK: 3 })
    assert.ok(analysis, `${item.name}: analysis exists`)
    const signal = analysis.signals.find((candidate) => candidate.kind === item.kind)
    assert.ok(signal, `${item.name}: engine produces ${item.kind}; got ${analysis.signals.map((s) => s.kind).join(', ')}`)
    const rows = asRows(bars)
    const target = bars[signal.knownAtIndex]
    const rule: StructureAlertInput = { ...RULE, alwaysIn: [], structure: [], signals: [item.selected] }
    const result = evaluateAlertFrame(rows, '1m', target.time, target.closeTime!)
    assert.equal(result.status, 'monitoring')
    if (result.status !== 'monitoring') return
    assert.ok(result.frame.signals.includes(item.kind), `${item.name}: signal is present on confirmation frame`)
    assert.equal(matchAlertFrame(rule, result.frame, null).fire, true)

    if (signal.knownAtIndex > STRUCTURE_ALERT_MIN_BARS) {
      const previous = bars[signal.knownAtIndex - 1]
      const earlier = evaluateAlertFrame(rows, '1m', previous.time, previous.closeTime!)
      assert.equal(earlier.status, 'monitoring')
      if (earlier.status === 'monitoring') {
        assert.equal(earlier.frame.signals.includes(item.kind), false, `${item.name}: no early confirmation`)
        assert.equal(matchAlertFrame(rule, earlier.frame, null).fire, false)
      }
    }
  })
}

test('all six supported intervals independently confirm the same fixture', () => {
  for (const interval of STRUCTURE_ALERT_INTERVALS) {
    const bars = fixture(interval)
    const target = bars[CONFIRM]
    const result = evaluateAlertFrame(bars, interval, target.openTime, target.closeTime)
    assert.equal(result.status, 'monitoring', interval)
    if (result.status === 'monitoring') {
      assert.ok(result.frame.signals.includes('DOUBLE_TOP'), interval)
      assert.equal(matchAlertFrame({ ...RULE, intervals: [interval] }, result.frame, null).fire, true, interval)
    }
  }
})

test('group selections are OR within a group and AND across non-empty groups', () => {
  const frame: AlertFrame = {
    openTime: 0, closeTime: 59_999, close: '100', swingK: 3, alwaysIn: 'bull', structure: 'bull',
    signals: ['DOUBLE_TOP'], engineVersion: 'fixture',
  }
  assert.equal(matchAlertFrame({ ...RULE, alwaysIn: ['bull', 'bear'], structure: ['bull', 'bear'], signals: ['wedge_top', 'double_top'] }, frame, null).fire, true)
  assert.equal(matchAlertFrame({ ...RULE, alwaysIn: [], structure: [], signals: ['double_top'] }, frame, null).fire, true)
  assert.equal(matchAlertFrame({ ...RULE, alwaysIn: ['bear'], structure: [], signals: ['double_top'] }, frame, null).fire, false)
  assert.equal(matchAlertFrame({ ...RULE, alwaysIn: [], structure: ['bear'], signals: ['double_top'] }, frame, null).fire, false)
  assert.equal(matchAlertFrame({ ...RULE, alwaysIn: [], structure: [], signals: ['double_bottom'] }, frame, null).fire, false)
  const merged = matchAlertFrame({ ...RULE, alwaysIn: [], signals: ['wedge_top', 'double_top'] },
    { ...frame, signals: ['DOUBLE_TOP', 'WEDGE_TOP'] }, null)
  assert.equal(merged.fire, true)
  assert.deepEqual(merged.matchedSignals, ['DOUBLE_TOP', 'WEDGE_TOP'])
})

test('pure Always In and pure structure rules both rearm only after exiting the condition', () => {
  const bars = fixture()
  const result = evaluateAlertFrame(bars, '1m', bars[CONFIRM].openTime, bars[CONFIRM].closeTime)
  if (result.status !== 'monitoring') throw new Error('expected a valid frame')
  const directional = { ...result.frame, alwaysIn: 'bull' as const, structure: 'bull' as const }
  for (const group of ['alwaysIn', 'structure'] as const) {
    const rule = { ...RULE, alwaysIn: group === 'alwaysIn' ? ['bull' as const] : [], structure: group === 'structure' ? ['bull' as const] : [], signals: [] }
    let previous: boolean | null = null
    const fired = [directional, directional, { ...directional, [group]: 'bear' as const }, directional, directional].map((frame) => {
      const match = matchAlertFrame(rule, frame, previous)
      previous = match.matched
      return match.fire
    })
    assert.deepEqual(fired, [false, false, false, true, false], group)
  }
})

test('rule validation requires a period and at least one non-period condition', () => {
  assert.equal(StructureAlertInputSchema.safeParse({ ...RULE, intervals: [...STRUCTURE_ALERT_INTERVALS] }).success, true)
  assert.equal(StructureAlertInputSchema.safeParse({ ...RULE, intervals: [] }).success, false)
  assert.equal(StructureAlertInputSchema.safeParse({ ...RULE, alwaysIn: [], structure: [], signals: [] }).success, false)
})

test('swing scale defaults to standard, accepts only the four chart scales and normalizes pre-scale records', () => {
  const { swingK: omitted, ...legacy } = RULE
  assert.equal(omitted, 3)
  assert.deepEqual(StructureAlertInputSchema.parse(legacy), RULE, 'rules saved before the scale existed parse as standard')
  for (const swingK of [1, 2, 3, 5]) assert.equal(StructureAlertInputSchema.parse({ ...RULE, swingK }).swingK, swingK)
  for (const swingK of [0, 4, 6, 2.5, -1, '3', null]) {
    assert.equal(StructureAlertInputSchema.safeParse({ ...RULE, swingK }).success, false, `swingK ${String(swingK)} must be rejected`)
  }
  assert.deepEqual(toStructureAlertInput(legacy), RULE)
  assert.equal(toStructureAlertInput({ ...legacy, swingK: 1 }).swingK, 1)
  for (const value of [undefined, null, 0, 4, '1']) assert.equal(structureAlertSwingK(value), 3, `${String(value)} falls back to standard`)
})

test('a finer swing scale confirms the same pattern earlier while scale-independent facts stay identical', () => {
  const bars = fixture()
  const frame = (index: number, swingK?: StructureAlertSwingK) => {
    const bar = bars[index]
    const result = evaluateAlertFrame(bars, '1m', bar.openTime, bar.closeTime, swingK)
    assert.equal(result.status, 'monitoring')
    if (result.status !== 'monitoring') throw new Error('expected a valid frame')
    return result.frame
  }
  // 同一个双顶：第二顶在第 29 根，摆动点要等右侧 k 根收盘才确认（k=1 → 30，k=2 → 31，k=3 → 32，k=5 → 34）
  const firstConfirmation: readonly [StructureAlertSwingK, number][] = [[1, 30], [2, 31], [3, 32], [5, 34]]
  for (const [swingK, confirm] of firstConfirmation) {
    const rule: StructureAlertInput = { ...RULE, swingK }
    assert.equal(frame(confirm - 1, swingK).signals.includes('DOUBLE_TOP'), false, `k=${swingK}: no early confirmation`)
    assert.equal(matchAlertFrame(rule, frame(confirm - 1, swingK), null).fire, false)
    assert.ok(frame(confirm, swingK).signals.includes('DOUBLE_TOP'), `k=${swingK}: confirmed on the k-th bar after the second top`)
    assert.equal(matchAlertFrame(rule, frame(confirm, swingK), null).fire, true)
  }
  for (const swingK of [1, 2, 3, 5] as const) {
    assert.equal(frame(32, swingK).swingK, swingK, 'the frame echoes the scale it was evaluated at')
    assert.equal(frame(32, swingK).alwaysIn, frame(32, 3).alwaysIn, 'Always In comes from market state, not swing points')
    assert.equal(frame(32, swingK).close, frame(32, 3).close)
  }
  assert.deepEqual(frame(30, 1).signals.filter((kind) => kind.startsWith('SPIKE')), [], 'spikes are scale-independent')
  // 不传尺度 = 标准
  const target = bars[CONFIRM]
  assert.deepEqual(evaluateAlertFrame(bars, '1m', target.openTime, target.closeTime), evaluateAlertFrame(bars, '1m', target.openTime, target.closeTime, 3))
})

test('Webhook text names the swing scale and treats pre-scale evidence as standard', async () => {
  const originalFetch = globalThis.fetch
  const originalKey = process.env.BV_STRUCTURE_ALERT_KEY
  process.env.BV_STRUCTURE_ALERT_KEY = '39'.repeat(32)
  const setting: StoredAlertSettings = {
    ownerId: 'owner-fixture', version: 'v1', provider: 'ftqq',
    encryptedUrl: encryptWebhook('https://sctapi.ftqq.com/SCTfixture.send', 'owner-fixture'), status: 'untested', testedAt: null,
  }
  const { swingK: _omitted, ...legacyRule } = RULE
  const event: StoredAlertEvent = {
    id: 'event-fixture', ownerId: 'owner-fixture', ruleId: 'rule-fixture', interval: '15m', openTime: 0, triggeredAt: 0,
    evidence: { rule: legacyRule, knownAt: 0, close: '100', alwaysIn: 'bull', structure: 'bull', matchedSignals: ['DOUBLE_TOP'], engineVersion: 'fixture' },
  }
  const bodies: string[] = []
  globalThis.fetch = async (_, init) => {
    bodies.push(String(init?.body))
    return Response.json({ code: 0 })
  }
  try {
    assert.equal(await sendWebhook(setting, event), 'sent')
    assert.equal(await sendWebhook(setting, { ...event, evidence: { ...event.evidence, swingK: 1 } }), 'sent')
    assert.equal(await sendWebhook(setting, { ...event, evidence: { ...event.evidence, swingK: 5 } }), 'sent')
    assert.equal(await sendWebhook(setting, {
      ...event, evidence: { ...event.evidence, swingK: 1, matchedSignals: ['H2', 'TLB_BULL'] },
    }), 'sent')
  } finally {
    globalThis.fetch = originalFetch
    if (originalKey === undefined) delete process.env.BV_STRUCTURE_ALERT_KEY
    else process.env.BV_STRUCTURE_ALERT_KEY = originalKey
  }
  assert.match(bodies[0], /摆动尺度 标准（k=3）/, 'evidence saved before the scale existed reads as standard')
  assert.match(bodies[1], /摆动尺度 微观（k=1）/)
  assert.match(bodies[2], /摆动尺度 主要（k=5）/)
  assert.match(bodies[3], /H2 多头二次进场、上破空头趋势线/, 'advanced signals keep their option names in push text')
})

test('every signal option maps to engine kinds and all sixteen can be selected on one rule', () => {
  assert.equal(new Set(STRUCTURE_ALERT_SIGNALS).size, 16)
  assert.equal(new Set(STRUCTURE_ALERT_SIGNALS).size, STRUCTURE_ALERT_SIGNALS.length, 'options are unique')
  for (const signal of STRUCTURE_ALERT_SIGNALS) assert.ok(STRUCTURE_SIGNAL_KINDS[signal].length > 0, `${signal} maps to engine kinds`)
  const all = { ...RULE, alwaysIn: [], structure: [], signals: [...STRUCTURE_ALERT_SIGNALS] }
  assert.equal(StructureAlertInputSchema.safeParse(all).success, true)
  assert.equal(StructureAlertInputSchema.safeParse({ ...all, signals: [...STRUCTURE_ALERT_SIGNALS, 'h2'] }).success, false, 'no more entries than options')
  assert.equal(StructureAlertInputSchema.safeParse({ ...RULE, signals: ['h1'] }).success, false, 'only second entries are offered, not H1/H3/H4')
})

/** 带趋势段的确定性随机序列（LCG）：让真实引擎自己产出进阶信号，不手搓 K 线 */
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
      high: Math.max(open, close) + rnd() * 0.35, low: Math.min(open, close) - rnd() * 0.35, volume: 100, closed: true,
    }
    price = close
    return bar
  })
}

/** 每个进阶选项对应一个种子：该序列里引擎至少产出一次此信号（种子含义由 trendingWalk 固定） */
const ADVANCED_FIXTURES: readonly [StructureAlertSignal, number][] = [
  ['h2', 4], ['l2', 1],
  ['ii_breakout_up', 3], ['ii_breakout_down', 4],
  ['tr_breakout_up', 22], ['tr_breakout_down', 10],
  ['ob_reversal_up', 1], ['ob_reversal_down', 1],
  ['tlb_up', 2], ['tlb_down', 2],
]

test('every advanced signal option fires only at the close where the engine confirms it', () => {
  assert.deepEqual(ADVANCED_FIXTURES.map(([signal]) => signal), [...STRUCTURE_ALERT_ADVANCED_SIGNALS])
  const firstUsable = STRUCTURE_ALERT_MIN_BARS + 10
  for (const [signal, seed] of ADVANCED_FIXTURES) {
    const [kind] = STRUCTURE_SIGNAL_KINDS[signal]
    const bars = trendingWalk(seed)
    const analysis = analyzeBrooks(bars, { swingK: 3 })
    assert.ok(analysis, `${signal}: analysis exists`)
    if (!analysis) continue
    const produced = analysis.signals.find((item) => item.kind === kind && item.knownAtIndex >= firstUsable)
    assert.ok(produced, `${signal}: engine produces ${kind}; got ${analysis.signals.map((item) => item.kind).join(', ')}`)
    if (!produced) continue
    const rule: StructureAlertInput = { ...RULE, alwaysIn: [], structure: [], signals: [signal] }
    const rows = asRows(bars)
    const frameAt = (index: number) => {
      const bar = bars[index]
      const result = evaluateAlertFrame(rows, '1m', bar.time, bar.closeTime!)
      assert.equal(result.status, 'monitoring', `${signal}: frame ${index} is evaluable`)
      return result.status === 'monitoring' ? result.frame : null
    }
    const confirmed = frameAt(produced.knownAtIndex)
    assert.ok(confirmed?.signals.includes(kind), `${signal}: ${kind} is present on its confirmation frame`)
    assert.equal(matchAlertFrame(rule, confirmed!, null).fire, true)
    const earlier = frameAt(produced.knownAtIndex - 1)
    assert.equal(earlier?.signals.includes(kind) ?? false, false, `${signal}: no early confirmation`)
    assert.equal(matchAlertFrame(rule, earlier!, null).fire, false)
  }
})

test('Webhook provider payloads, success codes, retries and permanent failures follow their contracts', async () => {
  const originalFetch = globalThis.fetch
  const originalKey = process.env.BV_STRUCTURE_ALERT_KEY
  process.env.BV_STRUCTURE_ALERT_KEY = '39'.repeat(32)
  const providers = [
    { provider: 'ftqq', url: 'https://sctapi.ftqq.com/SCTfixture.send', retryCode: 429 },
    { provider: 'wecom', url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=fixture', retryCode: 45009 },
    { provider: 'feishu', url: 'https://open.feishu.cn/open-apis/bot/v2/hook/fixture', retryCode: 11232 },
  ] as const
  try {
    for (const item of providers) {
      assert.equal(providerFor(item.url), item.provider)
      const lookalike = new URL(item.url)
      lookalike.hostname += '.invalid'
      assert.equal(providerFor(lookalike.toString()), undefined)
      const setting: StoredAlertSettings = {
        ownerId: 'owner-fixture', version: 'v1', provider: item.provider,
        encryptedUrl: encryptWebhook(item.url, 'owner-fixture'), status: 'untested', testedAt: null,
      }
      let request: RequestInit | undefined
      globalThis.fetch = async (_, init) => {
        request = init
        return Response.json(item.provider === 'wecom' ? { errcode: 0 } : { code: 0 })
      }
      assert.equal(await sendWebhook(setting), 'sent', item.provider)
      assert.equal(request?.redirect, 'error', item.provider)
      const payload = JSON.parse(String(request?.body)) as Record<string, unknown>
      if (item.provider === 'ftqq') assert.ok(typeof payload.title === 'string' && typeof payload.desp === 'string')
      if (item.provider === 'wecom') assert.equal(payload.msgtype, 'text')
      if (item.provider === 'feishu') assert.equal(payload.msg_type, 'text')

      globalThis.fetch = async () => new Response(null, { status: 503 })
      assert.equal(await sendWebhook(setting), 'retry', item.provider)
      globalThis.fetch = async () => new Response(null, { status: 400 })
      assert.equal(await sendWebhook(setting), 'failed', item.provider)
      globalThis.fetch = async () => Response.json(item.provider === 'wecom' ? { errcode: item.retryCode } : { code: item.retryCode })
      assert.equal(await sendWebhook(setting), 'retry', item.provider)
      globalThis.fetch = async () => Response.json(item.provider === 'wecom' ? { errcode: 9001 } : { code: 9001 })
      assert.equal(await sendWebhook(setting), 'failed', item.provider)
      globalThis.fetch = async () => Response.json({ code: '0'.repeat(9_000) })
      assert.equal(await sendWebhook(setting), 'failed', `${item.provider}: oversized responses are not accepted`)
    }
  } finally {
    globalThis.fetch = originalFetch
    if (originalKey === undefined) delete process.env.BV_STRUCTURE_ALERT_KEY
    else process.env.BV_STRUCTURE_ALERT_KEY = originalKey
  }
})
