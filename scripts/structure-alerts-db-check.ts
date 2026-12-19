import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import Fastify from 'fastify'
import { eq, inArray, sql } from 'drizzle-orm'
import { INTERVAL_MS, venueForMarketType } from '../shared/src/market.js'
import type { CandleRow } from '../shared/src/market.js'
import type { StructureAlertInput } from '../shared/src/contract/structure-alerts.js'
import type { StoredStructureAlertInput } from '../shared/src/contract/structure-alerts.js'
import { evaluateAlertFrame, latestClosedOpen } from '../server/src/structureAlerts/evaluate.js'

const RULE: StructureAlertInput = {
  name: '', symbol: 'TESTUSDT', marketType: 'spot', intervals: ['1m'],
  alwaysIn: ['bull'], structure: [], signals: ['double_top'], swingK: 3,
}
const CONFIRM = 32

function leg(count: number, first: number, last: number) {
  const step = (last - first) / count
  return Array.from({ length: count }, (_, i) => [first + step * i, first + step * (i + 1)])
}

function fixture(interval: '1m' | '5m' = '1m', firstTime = 0,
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

const nodeRequire = createRequire(new URL('../server/package.json', import.meta.url))
const postgres = nodeRequire('postgres') as (url: string, options: { max: number; onnotice: () => void }) => {
  unsafe: (query: string) => Promise<unknown>
  end: (options: { timeout: number }) => Promise<unknown>
}
const baseUrl = process.env.DATABASE_URL ?? 'postgresql://biance_app:biance_app@127.0.0.1:5434/biance_vision'
const connection = new URL(baseUrl)
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname), 'use an isolated local test database')
const testDatabase = 'bv_structure_alert_check'
const testUrl = new URL(baseUrl)
testUrl.pathname = '/' + testDatabase

async function asRoot<T>(operation: (client: ReturnType<typeof postgres>) => Promise<T>): Promise<T> {
  const rootUrl = new URL(baseUrl)
  rootUrl.username = 'postgres'
  rootUrl.password = process.env.PG_SUPER_PASSWORD ?? 'postgres'
  rootUrl.pathname = '/postgres'
  const client = postgres(rootUrl.toString(), { max: 1, onnotice: () => {} })
  try {
    return await operation(client)
  } finally {
    await client.end({ timeout: 1 })
  }
}

await asRoot(async (client) => {
  await client.unsafe(`drop database if exists ${testDatabase} with (force)`)
  await client.unsafe(`create database ${testDatabase} owner ${connection.username}`)
})

test('Postgres, rule ownership, two intervals, durable dedupe and Webhook recovery', async (context) => {
  context.after(async () => {
    process.env.DATABASE_URL = baseUrl
    await asRoot((client) => client.unsafe(`drop database if exists ${testDatabase} with (force)`))
  })
  process.env.DATABASE_URL = testUrl.toString()
  process.env.BV_STRUCTURE_ALERT_KEY = '39'.repeat(32)
  const { initDb, getDb } = await import('../server/src/db.js')
  const { ingestState, marketCandles, users } = await import('../server/src/models.js')
  const { deliveries, events, rules, settings } = await import('../server/src/structureAlerts/models.js')
  const { registerStructureAlertRoutes } = await import('../server/src/structureAlerts/routes.js')
  const { listenForStructureAlerts } = await import('../server/src/structureAlerts/live.js')
  const { evaluateSeries, sweepStructureAlerts } = await import('../server/src/structureAlerts/worker.js')
  const { processAlertDeliveries, providerFor, sendWebhook } = await import('../server/src/structureAlerts/webhook.js')
  const { persistBars } = await import('../server/src/market/ingest.js')
  assert.equal(await initDb({ migrate: true }), true)
  const db = getDb()!
  const app = Fastify()
  const adminApp = Fastify()
  const owners = [randomUUID(), randomUUID()]
  const usernames = owners.map((id) => 'alert_' + id.slice(0, 8))
  const symbol = 'TEST' + owners[0].replaceAll('-', '').slice(0, 8).toUpperCase() + 'USDT'
  const attach = '/api/alerts/structure'
  const fakeNow = Math.floor(Date.now() / 300_000) * 300_000 + 15_000
  const clock = Date.now
  const network = globalThis.fetch
  let stopListener: undefined | (() => Promise<void>)
  try {
    Date.now = () => fakeNow
    await db.insert(users).values(owners.map((id, i) => ({ id, username: usernames[i], passwordHash: 'fixture' })))
    registerStructureAlertRoutes(app, (req) => {
      const username = req.headers['x-fixture-user']
      if (typeof username !== 'string') throw Object.assign(new Error('missing fixture session'), { statusCode: 401 })
      return { token: 'fixture', role: 'user', purpose: 'user', username, expiresAt: Date.now() + 60_000 }
    })
    await app.ready()
    const { registerObservabilityAdminRoutes } = await import('../server/src/observability/adminRoutes.js')
    registerObservabilityAdminRoutes(adminApp, { requireSuperadmin: () => ({ username: 'fixture-admin' }) })
    await adminApp.ready()
    const send = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path = '', payload?: object, user = 0) =>
      app.inject({ method, url: attach + path, headers: { 'x-fixture-user': usernames[user] }, payload })

    assert.equal((await app.inject(attach)).statusCode, 401)
    const candles = (['1m', '5m'] as const).flatMap((interval) => {
      const last = latestClosedOpen(fakeNow, INTERVAL_MS[interval])
      return fixture(interval, last - CONFIRM * INTERVAL_MS[interval], 'usdm_perp', symbol).slice(0, CONFIRM + 1)
    })
    await persistBars(candles)
    await db.insert(ingestState).values(candles.filter((_, i) => i === CONFIRM || i === candles.length - 1).map((row) => ({
      venue: row.venue, marketType: row.marketType, priceType: row.priceType, symbol, interval: row.interval,
      lastClosedOpenTime: row.openTime, status: 'ok',
    })))
    const options = (await send('GET', '/options')).json()
    assert.equal(options.series.filter((row: { symbol: string }) => row.symbol === symbol).length, 2)
    const conditions = { ...RULE, symbol, marketType: 'usdm_perp', intervals: ['1m', '5m'], signals: ['wedge_top', 'double_top'] }
    assert.equal((await send('POST', '', { ...conditions, signals: [], alwaysIn: [] })).statusCode, 400)
    const created = await send('POST', '', conditions)
    assert.equal(created.statusCode, 201, created.body)
    const id = created.json().rule.id as string
    const history = async (user = 0) => (await send('GET', '/history', undefined, user)).json().history
    const noIngest = async () => {}
    const shared = await send('POST', '', conditions)
    assert.equal(shared.statusCode, 201, shared.body)
    const sharedId = shared.json().rule.id as string
    let sharedEvaluations = 0
    await evaluateSeries({ symbol, marketType: 'usdm_perp', interval: '1m', priceType: 'trade' }, fakeNow, noIngest, undefined,
      (rows, interval, openTime, now) => {
        sharedEvaluations++
        return evaluateAlertFrame(rows, interval, openTime, now)
      })
    assert.equal(sharedEvaluations, 1, 'two rules share one engine frame for the same series and close')
    assert.equal((await send('DELETE', '/' + sharedId)).statusCode, 200)

    // 进阶信号与常用信号同组：保存时去重并按契约顺序（常用在前）落库
    const advanced = await send('POST', '', { ...conditions, intervals: ['1m'], alwaysIn: [], signals: ['h2', 'double_top', 'h2'] })
    assert.equal(advanced.statusCode, 201, advanced.body)
    assert.deepEqual(advanced.json().rule.signals, ['double_top', 'h2'])
    await send('DELETE', '/' + advanced.json().rule.id)

    // 摆动尺度是评估参数：同一收盘时间不同尺度各算一帧；省略尺度即标准；创建当刻任何尺度都不补报历史命中
    const oneMinute = { symbol, marketType: 'usdm_perp', interval: '1m', priceType: 'trade' } as const
    const micro = await send('POST', '', { ...conditions, intervals: ['1m'], swingK: 1 })
    assert.equal(micro.statusCode, 201, micro.body)
    assert.equal(micro.json().rule.swingK, 1)
    const microId = micro.json().rule.id as string
    const twin = await send('POST', '', { ...conditions, intervals: ['1m'] })
    assert.equal(twin.json().rule.swingK, 3, 'an omitted scale is stored as standard')
    const twinId = twin.json().rule.id as string
    const frameKeys: string[] = []
    await evaluateSeries(oneMinute, fakeNow, noIngest, undefined, (rows, interval, openTime, now, swingK = 3) => {
      frameKeys.push(`${openTime}:${swingK}`)
      return evaluateAlertFrame(rows, interval, openTime, now, swingK)
    })
    assert.equal(new Set(frameKeys).size, frameKeys.length, 'one engine frame per close and swing scale')
    assert.deepEqual([...new Set(frameKeys.map((key) => key.split(':')[1]))].sort(), ['1', '3'])
    assert.equal((await db.select().from(events).where(inArray(events.ruleId, [microId, twinId]))).length, 0,
      'creation never reports a historical hit at any scale')

    // 尺度上线前保存的规则（conditions 里没有 swingK）：读出为标准；启停与等价编辑都不重置基线，改尺度才重置
    type ListedRule = { id: string; swingK: number; periods: { interval: string; status: string; evaluatedAt: number | null }[] }
    const listedTwin = async () => ((await send('GET', '')).json().rules as ListedRule[]).find((rule) => rule.id === twinId)!
    const storedTwin = async () => (await db.select().from(rules).where(eq(rules.id, twinId)))[0]
    assert.notEqual((await listedTwin()).periods[0].evaluatedAt, null)
    await db.update(rules).set({ conditions: sql<StoredStructureAlertInput>`conditions - 'swingK'` }).where(eq(rules.id, twinId))
    const legacy = await storedTwin()
    assert.equal(legacy.conditions.swingK, undefined)
    assert.equal((await listedTwin()).swingK, 3, 'legacy rules are delivered as standard scale')
    await send('PATCH', '/' + twinId, { enabled: false })
    assert.equal((await storedTwin()).effectiveAt, legacy.effectiveAt)
    assert.equal((await storedTwin()).conditions.swingK, undefined, 'toggling leaves stored conditions untouched')
    await send('PATCH', '/' + twinId, { conditions: { ...conditions, intervals: ['1m'] } })
    assert.equal((await storedTwin()).effectiveAt, legacy.effectiveAt, 'an equivalent scale keeps the evaluation baseline')
    assert.notEqual((await listedTwin()).periods[0].evaluatedAt, null)
    assert.equal((await storedTwin()).conditions.swingK, 3)
    const rescaled = await send('PATCH', '/' + twinId, { conditions: { ...conditions, intervals: ['1m'], swingK: 5 } })
    assert.equal(rescaled.json().rule.swingK, 5)
    assert.deepEqual(rescaled.json().rule.periods, [{ interval: '1m', status: 'waiting_close', evaluatedAt: null }])
    for (const scale of [0, 4, 7, '3']) {
      assert.equal((await send('PATCH', '/' + twinId, { conditions: { ...conditions, intervals: ['1m'], swingK: scale } })).statusCode, 400)
    }
    await send('DELETE', '/' + microId)
    await send('DELETE', '/' + twinId)
    const changed = await send('PATCH', '/' + id, { conditions: { ...conditions, signals: ['double_top'] } })
    assert.equal(changed.json().rule.periods.every((period: { status: string }) => period.status === 'waiting_close'), true)
    await sweepStructureAlerts(noIngest)
    assert.deepEqual(await history(), [], 'condition changes never report a pre-change hit')
    await send('PATCH', '/' + id, { conditions })
    await sweepStructureAlerts(noIngest)
    assert.deepEqual(await history(), [], 'creation never reports a historical hit')
    assert.deepEqual((await send('GET', '', undefined, 1)).json().rules, [])
    assert.equal((await send('PATCH', '/' + id, { enabled: false }, 1)).statusCode, 404)

    const url = 'https://sctapi.ftqq.com/SCTfixture.send'
    assert.equal(providerFor('https://sctapi.ftqq.com.invalid/SCTfixture.send'), undefined)
    assert.equal((await send('PUT', '/settings', { webhookUrl: url })).json().settings.status, 'untested')
    assert.deepEqual((await send('GET', '/settings', undefined, 1)).json().settings, { provider: null, status: 'unconfigured' })
    const [stored] = await db.select().from(settings).where(eq(settings.ownerId, owners[0]))
    assert.ok(stored.encryptedUrl && !stored.encryptedUrl.includes('fixture'))
    assert.ok(!(await send('GET', '/settings')).body.includes('fixture'))
    globalThis.fetch = async () => Response.json({ code: 0 })
    assert.equal((await send('POST', '/settings/test')).json().settings.status, 'connected')
    assert.equal((await send('POST', '/settings/test')).statusCode, 409)

    // Simulate enabling before the matching close and fresh worker processes reading the same data.
    Date.now = () => fakeNow - 30_000
    await send('PATCH', '/' + id, { enabled: false })
    await send('PATCH', '/' + id, { enabled: true })
    Date.now = () => fakeNow
    const live: string[] = []
    stopListener = listenForStructureAlerts(async ({ event, ownerId }) => {
      if (ownerId === owners[0]) live.push(event.id)
    })
    // Listen and evaluator run on independent DB connections.
    await new Promise((resolve) => setTimeout(resolve, 150))
    await Promise.all([sweepStructureAlerts(noIngest), sweepStructureAlerts(noIngest)])
    const triggered = await history()
    assert.equal(triggered.length, 2)
    assert.deepEqual(new Set(triggered.map((event: { interval: string }) => event.interval)), new Set(['1m', '5m']))
    assert.ok(triggered.every((event: { matchedSignals: string[] }) => event.matchedSignals.join() === 'DOUBLE_TOP'))
    assert.ok(triggered.every((event: { swingK: number }) => event.swingK === 3), 'hit evidence records the swing scale it was evaluated at')
    assert.deepEqual(await history(1), [])
    assert.equal((await send('GET', '/history/' + triggered[0].id, undefined, 1)).statusCode, 404)
    const firstPage = (await send('GET', '/history?limit=1')).json()
    const secondPage = (await send('GET', '/history?limit=1&before=' + firstPage.next)).json()
    assert.notEqual(firstPage.history[0].id, secondPage.history[0].id)
    for (let i = 0; i < 20 && live.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(new Set(live), new Set(triggered.map((event: { id: string }) => event.id)))
    await sweepStructureAlerts(noIngest)
    assert.equal((await history()).length, 2)

    const overview = await adminApp.inject('/api/admin/observability/overview')
    assert.equal(overview.statusCode, 200, overview.body)
    const metrics = overview.json().structureAlerts
    assert.equal(metrics.events24h, 2)
    assert.ok(metrics.avgLatencyMs >= 0 && metrics.maxLatencyMs >= metrics.avgLatencyMs)
    assert.deepEqual(metrics.periodStatus, { monitoring: 2, waitingClose: 0, waitingGap: 0, insufficientData: 0 })
    assert.equal(metrics.pendingDeliveries, 2)
    assert.equal(metrics.failedDeliveries, 0)
    assert.equal(metrics.maxDeliveryAttempts, 0)
    assert.equal(typeof metrics.oldestPendingAt, 'number')
    assert.equal((await app.inject('/api/admin/observability/overview')).statusCode, 404)

    const eventIds = triggered.map((event: { id: string }) => event.id) as string[]
    globalThis.fetch = async () => new Response(null, { status: 503 })
    await processAlertDeliveries(fakeNow)
    const tasks = await db.select().from(deliveries).where(inArray(deliveries.eventId, eventIds))
    assert.ok(tasks.every((task) => task.attempts === 1 && task.status === 'pending'))
    await processAlertDeliveries(fakeNow)
    assert.equal((await db.select().from(deliveries).where(inArray(deliveries.eventId, eventIds)))[0].attempts, 1)

    let sent = 0
    globalThis.fetch = async (_, init) => {
      sent++
      assert.equal(init?.redirect, 'error')
      assert.match(String(init?.body), /tab=structure&event=/)
      assert.match(decodeURIComponent(String(init?.body)), /摆动尺度 标准（k=3）/)
      return Response.json({ code: 0 })
    }
    await Promise.all([processAlertDeliveries(fakeNow + 60_001), processAlertDeliveries(fakeNow + 60_001)])
    assert.equal(sent, 2)
    assert.ok((await history()).every((event: { delivery: string }) => event.delivery === 'sent'))
    globalThis.fetch = async () => Response.json({ code: 9001 })
    assert.equal(await sendWebhook(stored), 'failed', 'HTTP success with provider rejection is not a delivery')

    const retryId = eventIds[0]
    await db.update(deliveries).set({ status: 'pending', attempts: 0, dueAt: fakeNow, leaseId: null }).where(eq(deliveries.eventId, retryId))
    let temporaryFailures = 0
    globalThis.fetch = async () => { temporaryFailures++; return new Response(null, { status: 503 }) }
    await processAlertDeliveries(fakeNow)
    await processAlertDeliveries(fakeNow + 60_001)
    await processAlertDeliveries(fakeNow + 180_001)
    const exhausted = await db.select().from(deliveries).where(eq(deliveries.eventId, retryId))
    assert.equal(temporaryFailures, 3)
    assert.equal(exhausted[0].attempts, 3)
    assert.equal(exhausted[0].status, 'failed')

    await db.update(deliveries).set({ status: 'pending', attempts: 1, dueAt: fakeNow + 90_000, leaseId: 'crashed-worker', settingsVersion: stored.version })
      .where(eq(deliveries.eventId, retryId))
    let recoveredSends = 0
    globalThis.fetch = async () => { recoveredSends++; return Response.json({ code: 0 }) }
    await processAlertDeliveries(fakeNow + 89_999)
    assert.equal(recoveredSends, 0, 'an active lease is not sent twice')
    await processAlertDeliveries(fakeNow + 90_000)
    assert.equal(recoveredSends, 1, 'an expired lease is recovered')
    const recovered = await db.select().from(deliveries).where(eq(deliveries.eventId, retryId))
    assert.equal(recovered[0].attempts, 2)
    assert.equal(recovered[0].status, 'sent')

    await db.update(deliveries).set({ status: 'pending', attempts: 0, dueAt: fakeNow, leaseId: null, settingsVersion: 'obsolete' })
      .where(eq(deliveries.eventId, retryId))
    let cancelledSends = 0
    globalThis.fetch = async () => { cancelledSends++; return Response.json({ code: 0 }) }
    await processAlertDeliveries(fakeNow)
    assert.equal(cancelledSends, 0)
    assert.equal((await db.select().from(deliveries).where(eq(deliveries.eventId, retryId)))[0].status, 'cancelled')

    await send('DELETE', '/' + id)
    assert.equal((await history()).length, 2, 'rule deletion preserves evidence')
    const restored = await send('POST', '', conditions)
    const restoredId = restored.json().rule.id as string
    await db.update(rules).set({ effectiveAt: fakeNow - 300_000 }).where(eq(rules.id, restoredId))
    Date.now = () => fakeNow + 121_000
    await sweepStructureAlerts(noIngest)
    assert.equal((await db.select().from(events).where(eq(events.ruleId, restoredId))).length, 0)
    await send('DELETE', '/' + restoredId)

    Date.now = () => fakeNow
    const gapSymbol = symbol + 'GAP'
    const gapInterval = '1m' as const
    const gapLast = latestClosedOpen(fakeNow, INTERVAL_MS[gapInterval])
    const gapBars = fixture(gapInterval, gapLast - CONFIRM * INTERVAL_MS[gapInterval], 'usdm_perp', gapSymbol)
      .slice(0, CONFIRM + 1)
    const missing = gapBars[CONFIRM - 8]
    await persistBars(gapBars.filter((bar) => bar.openTime !== missing.openTime))
    await db.insert(ingestState).values({
      venue: 'binance', marketType: 'usdm_perp', priceType: 'trade', symbol: gapSymbol, interval: gapInterval,
      lastClosedOpenTime: gapLast, status: 'ok',
    })
    const gapCreated = await send('POST', '', { ...conditions, symbol: gapSymbol, intervals: [gapInterval] })
    assert.equal(gapCreated.statusCode, 201, gapCreated.body)
    const gapRuleId = gapCreated.json().rule.id as string
    const repairs: { from: number; through: number }[] = []
    await evaluateSeries({ symbol: gapSymbol, marketType: 'usdm_perp', interval: gapInterval, priceType: 'trade' }, fakeNow, noIngest,
      async (_series, from, through) => { repairs.push({ from, through }) })
    assert.deepEqual(repairs, [{ from: missing.openTime, through: missing.openTime }])
    const waiting = await send('GET', '')
    assert.equal(waiting.json().rules.find((rule: { id: string }) => rule.id === gapRuleId).periods[0].status, 'waiting_gap')
    assert.equal((await db.select().from(events).where(eq(events.ruleId, gapRuleId))).length, 0)

    await persistBars([missing])
    await evaluateSeries({ symbol: gapSymbol, marketType: 'usdm_perp', interval: gapInterval, priceType: 'trade' }, fakeNow, noIngest,
      async () => { throw new Error('repair must stop after the gap is filled') })
    const recoveredGap = await send('GET', '')
    assert.equal(recoveredGap.json().rules.find((rule: { id: string }) => rule.id === gapRuleId).periods[0].status, 'monitoring')
    assert.equal((await db.select().from(events).where(eq(events.ruleId, gapRuleId))).length, 0, 'recovery never backfills a live alert')
  } finally {
    Date.now = clock
    globalThis.fetch = network
    await stopListener?.()
    await app.close()
    await adminApp.close()
    await db.delete(users).where(inArray(users.id, owners))
    await db.delete(ingestState).where(eq(ingestState.symbol, symbol))
    await db.delete(marketCandles).where(eq(marketCandles.symbol, symbol))
    await db.$client.end({ timeout: 1 })
  }
})
