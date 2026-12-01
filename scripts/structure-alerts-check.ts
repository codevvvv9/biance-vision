import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyzeBrooks } from '../shared/src/index.js'
import type { BrooksCandle, SignalKind } from '../shared/src/index.js'
import { INTERVAL_MS, venueForMarketType } from '../shared/src/market.js'
import type { CandleRow } from '../shared/src/market.js'
import { STRUCTURE_ALERT_INTERVALS, STRUCTURE_ALERT_MIN_BARS, StructureAlertInputSchema } from '../shared/src/contract/structure-alerts.js'
import type { StructureAlertInput, StructureAlertInterval, StructureAlertSignal } from '../shared/src/contract/structure-alerts.js'
import { evaluateAlertFrame, latestClosedOpen, matchAlertFrame } from '../server/src/structureAlerts/evaluate.js'
import type { AlertFrame } from '../server/src/structureAlerts/evaluate.js'
import { encryptWebhook, providerFor, sendWebhook } from '../server/src/structureAlerts/webhook.js'
import type { StoredAlertSettings } from '../server/src/structureAlerts/models.js'

const RULE: StructureAlertInput = {
  name: '', symbol: 'TESTUSDT', marketType: 'spot', intervals: ['1m'],
  alwaysIn: ['bull'], structure: [], signals: ['double_top'],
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
    openTime: 0, closeTime: 59_999, close: '100', alwaysIn: 'bull', structure: 'bull',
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
