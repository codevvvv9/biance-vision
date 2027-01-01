/**
 * 交易机会 DB 集成测试（pnpm opportunities:db-check，docs/trading-opportunities-plan.md §4 T7）：
 * 隔离库 + 真实路由 + 固定会话（仿 scripts/structure-alerts-db-check.ts）。
 * 断言：401 / 手册设置读写重置 / settings_key 变化重置基线 / 所有权隔离 /
 * 非法状态转移 409 / ladder 四档 / meta.discipline 计数 / feature 门禁 403 /
 * 幂等插入 / event_quotes.opportunity_id 可空列 / biance_user 五表 SELECT/INSERT/UPDATE 且无 DELETE。
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import type { QualifyReport, QualifyStep } from '../shared/src/contract/opportunities.js'
import type { StoredOpportunity } from '../server/src/opportunities/models.js'

const nodeRequire = createRequire(new URL('../server/package.json', import.meta.url))
const postgres = nodeRequire('postgres') as (url: string, options?: Record<string, unknown>) => {
  unsafe: (query: string) => Promise<Record<string, unknown>[]>
  end: (options: { timeout: number }) => Promise<unknown>
}

const baseUrl = process.env.DATABASE_URL ?? 'postgresql://biance_app:biance_app@127.0.0.1:5434/biance_vision'
const connection = new URL(baseUrl)
assert.ok(['127.0.0.1', 'localhost'].includes(connection.hostname), 'use an isolated local test database')
const testDatabase = 'bv_opportunity_check'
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

/** 能通过 MembershipPlanSchema.parse 的最小套餐配置；opportunities 缺省 true，B 的显式 false */
function planConfig(opportunities: boolean) {
  return {
    name: 'check', nameEn: 'check', description: '', descriptionEn: '',
    durationUnit: 'month', durationCount: 1, price: '10', introPrice: '10', currency: 'USDT' as const,
    dailyLimit: 1000, requestsPerMinute: 30, chatProfile: 'default', researchProfile: 'default',
    features: { chat: true, research: true, translate: true, opportunities },
    public: true, sortOrder: 1,
  }
}

function reportFixture(playbookId: 'event-contract' | 'perpetual', horizon: '10m' | '30m' | '1h' | '1d'): QualifyReport {
  const step = (gate: QualifyStep['gate']): QualifyStep =>
    ({ gate, status: 'pass', vetoes: [], evidence: {} })
  return {
    playbookId, kind: 'H2', interval: '5m', direction: 'bull',
    openTime: 0, closeTime: 0,
    legRatio: { method: 'none', available: false, recentLeg: null, prevLeg: null, ratio: null },
    steps: [step('vetoes'), step('alignment'), step('mapping'), step('threshold')],
    passed: true, canTake: true,
    outcome: { horizon, side: 'Higher' },
    plan: null, expiresAt: null,
  }
}

test('Opportunities: auth, settings, ownership, state machine, ladder, discipline and feature gate', async (context) => {
  context.after(async () => {
    process.env.DATABASE_URL = baseUrl
    if (!process.env.KEEP_DB) await asRoot((client) => client.unsafe(`drop database if exists ${testDatabase} with (force)`))
  })
  process.env.DATABASE_URL = testUrl.toString()
  // 动态 import 是刻意的：db/models 在模块加载时读 process.env.DATABASE_URL，必须先切到隔离库
  const { initDb, getDb } = await import('../server/src/db.js')
  const { users, membershipPlans, membershipAccounts, membershipGrants, membershipPlanVersions } = await import('../server/src/models.js')
  const { opportunityPeriods, opportunities } = await import('../server/src/opportunities/models.js')
  const { insertOpportunity, defaultSettings } = await import('../server/src/opportunities/store.js')
  const { registerOpportunityRoutes } = await import('../server/src/opportunities/routes.js')
  assert.equal(await initDb({ migrate: true }), true)
  const db = getDb()!
  const app = Fastify()

  const ids = { a: randomUUID(), b: randomUUID(), c: randomUUID() }
  const names = { a: 'opp_a', b: 'opp_b_gate', c: 'opp_c' }
  await db.insert(users).values(Object.entries(ids).map(([key, id]) => ({ id, username: names[key as keyof typeof ids], passwordHash: 'fixture' })))
  // 三份套餐：A/C 含 opportunities，B 显式不含（feature 门禁断言用）
  await db.insert(membershipPlans).values([
    { id: 'p_a', draft: planConfig(true), revision: 1, enabled: true, updatedBy: 'fixture' },
    { id: 'p_b', draft: planConfig(false), revision: 1, enabled: true, updatedBy: 'fixture' },
  ])
  const versions = await db.insert(membershipPlanVersions).values([
    { id: randomUUID(), planId: 'p_a', revision: 1, config: planConfig(true), createdBy: 'fixture' },
    { id: randomUUID(), planId: 'p_b', revision: 1, config: planConfig(false), createdBy: 'fixture' },
  ]).returning({ id: membershipPlanVersions.id, planId: membershipPlanVersions.planId })
  const versionFor = (planId: string) => versions.find((v) => v.planId === planId)!.id
  await db.insert(membershipAccounts).values(Object.values(names).map((username) => ({ username, updatedBy: 'fixture' })))
  await db.insert(membershipGrants).values([
    { id: randomUUID(), username: names.a, versionId: versionFor('p_a'), startsAt: new Date(0), note: '', createdBy: 'fixture' },
    { id: randomUUID(), username: names.b, versionId: versionFor('p_b'), startsAt: new Date(0), note: '', createdBy: 'fixture' },
    { id: randomUUID(), username: names.c, versionId: versionFor('p_a'), startsAt: new Date(0), note: '', createdBy: 'fixture' },
  ])

  const attach = '/api/opportunities'
  registerOpportunityRoutes(app, (req) => {
    const username = req.headers['x-fixture-user']
    if (typeof username !== 'string') throw Object.assign(new Error('missing fixture session'), { statusCode: 401 })
    return { token: 'fixture', role: 'user', purpose: 'user', username, expiresAt: Date.now() + 60_000 }
  })
  await app.ready()

  const send = (method: 'GET' | 'POST' | 'PUT', path = '', payload?: object, user: keyof typeof names = 'a') =>
    app.inject({ method, url: attach + path, headers: { 'x-fixture-user': names[user] }, payload })
  const codeOf = (res: { json: () => { code?: string } }) => res.json().code

  // 1. 未登录 401
  assert.equal((await app.inject(attach)).statusCode, 401)

  // 2. 手册设置读（默认）/ 写 / 重置
  const initial = (await send('GET', '/playbooks/event-contract/settings')).json().settings
  assert.deepEqual(initial.params, (await defaultSettings('event-contract')).params, 'GET without a stored row returns rule-card defaults')
  const custom = { ...(await defaultSettings('event-contract')), params: { ...(await defaultSettings('event-contract')).params, legMaxPct: 150, funds: 5000 } }
  delete (custom as { playbookId?: string }).playbookId
  const put = await send('PUT', '/playbooks/event-contract/settings', custom)
  assert.equal(put.statusCode, 200, put.body)
  const saved = put.json().settings
  assert.equal(saved.params.legMaxPct, 150)
  assert.notEqual(saved.effectiveAt, 0)
  const reset = await send('POST', '/playbooks/event-contract/reset')
  assert.deepEqual(reset.json().settings.params, (await defaultSettings('event-contract')).params, 'reset restores rule-card defaults')

  // 3. 改参数 → settings_key 变化 → effective_at 更新、periods 清空
  const put1 = (await send('PUT', '/playbooks/event-contract/settings', custom)).json().settings
  await db.insert(opportunityPeriods).values({
    ownerId: ids.a, playbookId: 'event-contract', marketType: 'usdm_perp', symbol: 'BTCUSDT', interval: '5m',
  })
  const custom2 = { ...custom, params: { ...custom.params, funds: 7000 } }
  const put2 = (await send('PUT', '/playbooks/event-contract/settings', custom2)).json().settings
  assert.notEqual(put1.settingsKey, '')
  assert.notEqual(put2.settingsKey, put1.settingsKey, 'different params produce a different settings_key')
  assert.ok(put2.effectiveAt >= put1.effectiveAt, 'settings_key change moves effective_at forward')
  const sameKeyReordered = { ...custom2, symbols: [...custom2.symbols].reverse() }
  const put3 = (await send('PUT', '/playbooks/event-contract/settings', sameKeyReordered)).json().settings
  assert.equal(put3.settingsKey, put2.settingsKey, 'symbol order does not change the key')
  assert.equal((await db.select().from(opportunityPeriods).where(eq(opportunityPeriods.ownerId, ids.a))).length, 0,
    'settings_key change clears opportunity_periods')

  // 幂等插入：同一 (owner, playbook, market, symbol, interval, open_time, kind) 只落一条
  const row = {
    id: randomUUID(), ownerId: ids.a, playbookId: 'event-contract' as const, marketType: 'usdm_perp' as const,
    symbol: 'BTCUSDT', interval: '5m' as const, openTime: 1000, closeTime: 1300, knownAt: 1300,
    kind: 'H2' as const, grade: 'main' as const, direction: 'bull' as const,
    outcome: { horizon: '10m' as const, side: 'Higher' as const },
    status: 'active' as const, expiresAt: null, notified: false, muteReason: null,
    report: reportFixture('event-contract', '10m'), createdAt: Date.now(),
  }
  const first = await insertOpportunity(row)
  const second = await insertOpportunity({ ...row, id: randomUUID(), createdAt: Date.now() })
  assert.equal(first?.id, row.id)
  assert.equal(second?.id, row.id, 'ON CONFLICT keeps the first insert (idempotent)')
  assert.equal((await db.select().from(opportunities).where(eq(opportunities.ownerId, ids.a))).length, 1)

  // 4. 所有权隔离：C 看不到 A 的机会与设置
  const cList = (await send('GET', '', undefined, 'c')).json()
  assert.deepEqual(cList.opportunities, [], 'user C sees none of A’s opportunities')
  assert.equal((await send('GET', '/' + row.id, undefined, 'c')).statusCode, 404)
  const cSettings = (await send('GET', '/playbooks/event-contract/settings', undefined, 'c')).json().settings
  assert.deepEqual(cSettings.params, (await defaultSettings('event-contract')).params, 'A’s custom params do not leak to C')

  // 5. 非法状态转移 409（rejected → taken）
  const rejectedRow = { ...row, id: randomUUID(), kind: 'L2' as const, status: 'rejected' as const,
    outcome: null, report: { ...reportFixture('event-contract', '10m'), passed: false } }
  await insertOpportunity(rejectedRow)
  const invalid = await send('POST', '/' + rejectedRow.id + '/actions', { action: 'taken', stake: 100, totalPayout: 180 })
  assert.equal(invalid.statusCode, 409, invalid.body)
  assert.equal(codeOf(invalid), 'opportunity_invalid_transition')

  // 7. meta.discipline 计数随 taken 动作变化（先取 before 再动作）
  const before = (await send('GET', '')).json().meta.discipline['event-contract']
  assert.equal(before.takenToday, 0)
  const taken = await send('POST', '/' + row.id + '/actions', { action: 'taken', stake: 100, totalPayout: 180 })
  assert.equal(taken.statusCode, 200, taken.body)
  assert.equal(taken.json().opportunity.status, 'taken')
  const after = (await send('GET', '')).json().meta.discipline['event-contract']
  assert.equal(after.takenToday, 1, 'discipline takenToday increments after the taken action')
  assert.equal(after.tiers['10m'], 1)

  // 6. ladder 四档结构
  const ladderRes = (await send('GET', '/ladder?symbol=BTCUSDT')).json().tiers
  assert.deepEqual(ladderRes.map((tier: { horizon: string }) => tier.horizon), ['10m', '30m', '1h', '1d'])
  assert.ok(ladderRes.every((tier: { status: string; opportunity: unknown }) =>
    (tier.status === 'candidate') === (tier.opportunity !== null)), 'candidate tiers carry the active opportunity')
  assert.equal(ladderRes.find((tier: { horizon: string }) => tier.horizon === '10m').takenToday, 1)

  // 8. 无 'opportunities' 特性的套餐 → 403 feature_unavailable
  const gated = await send('GET', '', undefined, 'b')
  assert.equal(gated.statusCode, 403, gated.body)
  assert.equal(codeOf(gated), 'membership_feature_unavailable')

  // 10. 迁移：event_quotes.opportunity_id 可空列存在
  const [column] = await db.$client.unsafe(
    `SELECT is_nullable FROM information_schema.columns
     WHERE table_name = 'event_quotes' AND column_name = 'opportunity_id'`) as { is_nullable: string }[]
  assert.equal(column.is_nullable, 'YES')

  // 9. biance_user 对五张表 SELECT/INSERT/UPDATE 且无 DELETE（角色同步后直连断言）
  const previousRole = await asRoot(async (client) =>
    (await client.unsafe("SELECT rolpassword FROM pg_authid WHERE rolname='biance_user'"))[0])
  process.env.BV_DB_USER_PASSWORD = 'opportunity-check-pw'
  const { syncDbUserRole } = await import('../server/src/dbGrants.js')
  // GRANT 不带库名限定：必须连到测试库重放（同 db-grants-check 的 dclUrl）
  const dclUrl = new URL(testUrl.toString())
  dclUrl.username = 'postgres'
  dclUrl.password = process.env.PG_SUPER_PASSWORD ?? 'postgres'
  const dcl = postgres(dclUrl.toString(), { max: 1, onnotice: () => {} })
  try { await syncDbUserRole({ unsafe: dcl.unsafe }) } finally { await dcl.end({ timeout: 1 }) }
  const userUrl = new URL(testUrl.toString())
  userUrl.username = 'biance_user'
  userUrl.password = 'opportunity-check-pw'
  const userClient = postgres(userUrl.toString(), { max: 1, onnotice: () => {} })
  try {
    for (const table of ['opportunity_settings', 'opportunity_periods', 'opportunities', 'opportunity_actions', 'opportunity_deliveries']) {
      const [rights] = await userClient.unsafe(
        `SELECT has_table_privilege(current_user,'${table}','SELECT,INSERT,UPDATE') AS rw,
                has_table_privilege(current_user,'${table}','DELETE') AS del`)
      assert.equal(rights.rw, true, `${table} SELECT/INSERT/UPDATE`)
      assert.equal(rights.del, false, `${table} DELETE denied for biance_user`)
    }
  } finally {
    await userClient.end({ timeout: 1 })
    await asRoot(async (client) => {
      if (previousRole) {
        await client.unsafe(`ALTER ROLE biance_user PASSWORD ${previousRole.rolpassword === null ? 'NULL' : `'${String(previousRole.rolpassword).replace(/'/g, "''")}'`}`)
      }
    })
  }

  // ===========================================================================
  // T8/T9/T10 扩展：机会 worker 评估落库 / 生命周期 / 推送链路（fake clock 驱动）。
  // 复用同一隔离库与已按隔离库加载的服务端模块（db.js 在模块加载时读 DATABASE_URL）。
  // ===========================================================================
  await runWorkerAcceptance({ ownerId: ids.a })
  await app.close()
  // 隔离库在 context.after 里 force drop，无需逐表清理
  await db.$client.end({ timeout: 1 })
})

// ---- worker 验收的实现（fixture 种子与 scripts/opportunities-check.ts 同源） ----

function trendingWalkFor(seed: number, count = 160) {
  let state = seed >>> 0 || 1
  const rnd = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
  let price = 100
  let drift = 0
  let left = 0
  return Array.from({ length: count }, () => {
    if (left === 0) {
      drift = (rnd() - 0.5) * 1.2
      left = 10 + Math.floor(rnd() * 22)
    }
    left--
    const open = price
    const close = price + drift + (rnd() - 0.5) * 1.1
    const bar = {
      time: 0, closeTime: 0, open, close,
      high: Math.max(open, close) + rnd() * 0.35, low: Math.min(open, close) - rnd() * 0.35,
      volume: 100, closed: true as const,
    }
    price = close
    return bar
  })
}

function mirrorBars(bars: ReturnType<typeof trendingWalkFor>) {
  return bars.map((bar) => ({ ...bar, open: 200 - bar.open, close: 200 - bar.close, high: 200 - bar.low, low: 200 - bar.high }))
}

/** 把 walk 的第 0..last 根重排到目标周期网格（末根开盘 = anchor） */
function gridBars(bars: ReturnType<typeof trendingWalkFor>, lastIndex: number, anchor: number, spacingMs: number) {
  const chosen = bars.slice(0, lastIndex + 1)
  return chosen.map((bar, index) => ({
    ...bar,
    time: anchor - (chosen.length - 1 - index) * spacingMs,
    closeTime: anchor - (chosen.length - 1 - index) * spacingMs + spacingMs - 1,
  }))
}

/** 锚定任意下标：第 anchorIdx 根开盘 = anchor（向两边展开，用于追加新收盘） */
function gridAt(bars: ReturnType<typeof trendingWalkFor>, anchorIdx: number, anchor: number, spacingMs: number, from: number, through: number) {
  return bars.slice(from, through + 1).map((bar, index) => ({
    ...bar,
    time: anchor + (from + index - anchorIdx) * spacingMs,
    closeTime: anchor + (from + index - anchorIdx) * spacingMs + spacingMs - 1,
  }))
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))


// ---- T8/T9/T10 worker 链路验收主体（在隔离库上、fake clock 驱动真实评估） ----
async function runWorkerAcceptance(args: { ownerId: string }): Promise<void> {
  const { analyzeBrooks } = await import('../shared/src/index.js')
  const { toFrameFacts } = await import('../shared/src/opportunity/facts.js')
  type BrooksCandle = Awaited<ReturnType<typeof trendingWalkFor>>[number]
  const { getDb } = await import('../server/src/db.js')
  const { marketCandles } = await import('../server/src/models.js')
  const { opportunityActions, opportunityDeliveries, opportunityPeriods, opportunities, opportunitySettings } =
    await import('../server/src/opportunities/models.js')
  const { dayStartMs, defaultSettings, insertOpportunity, saveSettings, transition } =
    await import('../server/src/opportunities/store.js')
  const { sweepOpportunities } = await import('../server/src/opportunities/evaluate.js')
  const { createFrameCache } = await import('../server/src/opportunities/frames.js')
  const { runLifecycleChecks } = await import('../server/src/opportunities/lifecycle.js')
  const { getOpportunityEvent, processOpportunityDeliveries, routeOpportunityTo } =
    await import('../server/src/opportunities/notify.js')
  const { startOpportunityWorker } = await import('../server/src/opportunities/worker.js')
  const { encryptWebhook } = await import('../server/src/structureAlerts/webhook.js')
  const { settings: alertSettings } = await import('../server/src/structureAlerts/models.js')
  const { eq, and } = await import('drizzle-orm')
  const postgres = nodeRequire('postgres') as (url: string, options?: Record<string, unknown>) => {
    listen: (channel: string, onNotify: (payload: string) => void) => Promise<void>
    end: (options: { timeout: number }) => Promise<unknown>
  }

  const db = getDb()!
  const A = args.ownerId
  // T7 阶段留下的纪律计数行会污染 worker 断言，先清空本 owner 的机会数据
  await db.delete(opportunities).where(eq(opportunities.ownerId, A))
  await db.delete(opportunityPeriods).where(eq(opportunityPeriods.ownerId, A))
  const C = 'worker-owner-c'
  const D = 'worker-owner-d'
  const E = 'worker-owner-e'
  // opportunity_settings/opportunities 对 users(id) 有外键：补齐 worker 专属 owner 用户
  const { users } = await import('../server/src/models.js')
  await db.insert(users).values([C, D, E].map((ownerId) => ({
    id: ownerId, username: ownerId, passwordHash: 'fixture',
  }))).onConflictDoNothing()
  const M5 = 300_000
  const H1 = 3_600_000
  const H4 = 14_400_000
  const D1 = 86_400_000
  const base = Math.floor(Date.UTC(2026, 11, 28, 2) / M5) * M5
  const base4 = Math.floor(Date.UTC(2026, 11, 28, 4) / H4) * H4
  const PASS_SEED = 115
  const PASS_IDX = 83
  const ingestNoop = async (): Promise<void> => {}

  const walk = (seed: number): BrooksCandle[] => trendingWalkFor(seed)
  const factsOf = (bars: BrooksCandle[], last: number, interval: '5m' | '15m' | '4h' | '1d') => {
    const analysis = analyzeBrooks(bars.slice(0, last + 1), { swingK: 3 })
    assert.ok(analysis, `fixture analysis at ${last}`)
    return toFrameFacts(analysis, interval)
  }
  const insertCandles = async (symbol: string, interval: string, bars: BrooksCandle[]): Promise<void> => {
    if (bars.length === 0) return
    await db.insert(marketCandles).values(bars.map((bar) => ({
      marketType: 'usdm_perp', priceType: 'trade', symbol, interval,
      openTime: bar.time, closeTime: bar.closeTime,
      open: String(bar.open), high: String(bar.high), low: String(bar.low), close: String(bar.close),
      volume: String(bar.volume), isClosed: true, source: 'backfill',
    })))
  }

  /** 事件合约 5m 信号牛市 fixture（种子核定见 scripts/opportunities-check.ts） */
  const bullWalk = walk(PASS_SEED)
  assert.ok(factsOf(bullWalk, PASS_IDX, '5m').candidates.some((c) => c.kind === 'H2'), 'seed 115 idx 83 has H2')

  // 高一档 15m / 方向 1d fixture：AI/结构多头（运行期扫描确定性种子）
  const findAlignedSeed = (interval: '15m' | '1d'): number => {
    for (let seed = 1; seed < 900; seed++) {
      const facts = factsOf(walk(seed), 100, interval)
      if (facts.alwaysIn === 'bull' && facts.structure === 'bull') return seed
    }
    throw new Error(`no aligned fixture seed for ${interval}`)
  }
  const higherSeed = findAlignedSeed('15m')
  const dailySeed = findAlignedSeed('1d')

  /** 永续 4h H2 多头 fixture 种子（腿比 ≤120%、AI/结构多头、止损可用） */
  const bullTracked = ['H2', 'II_BREAKOUT_UP', 'OB_REVERSAL_UP']
  function perpSeeds(): Array<{ seed: number; idx: number; mirrored: boolean }> {
    const found: Array<{ seed: number; idx: number; mirrored: boolean }> = []
    const fits = (bars: BrooksCandle[], idx: number): boolean => {
      const facts = factsOf(bars, idx, '4h')
      const candidate = facts.candidates.find((c) => c.kind === 'H2' && c.direction === 'bull')
      if (!candidate) return false
      if (facts.alwaysIn !== 'bull' || facts.structure !== 'bull') return false
      if (['barbwire', 'trading_range', 'tight_range'].includes(facts.regime)) return false
      if (!candidate.legRatio.available || candidate.legRatio.ratio === null || candidate.legRatio.ratio > 1.19) return false
      return candidate.ref.entry !== undefined && candidate.ref.stop !== undefined && candidate.ref.entry !== candidate.ref.stop
    }
    for (let seed = 1; seed < 900 && found.length < 4; seed++) {
      for (const mirrored of [false, true]) {
        const bars = mirrored ? mirrorBars(walk(seed)) : walk(seed)
        for (let idx = 40; idx <= 110; idx++) {
          if (!fits(bars, idx)) continue
          found.push({ seed, idx, mirrored })
          break
        }
        if (found.at(-1)?.seed === seed) break
      }
    }
    assert.ok(found.length >= 4, `perp fixtures found ${found.length}`)
    return found
  }

  /**
   * 追加一个「末根收盘即牛市被跟踪信号」的事件 fixture 交易对（运行期扫描确定性种子，
   * 门槛 ≤100%）：加进 A 的事件手册 symbols（settings_key 变化 → periods 清空 → 新
   * 序列从最新收盘开始评估，不会重放 BTCUSDT 的旧根）。
   */
  async function addEventSymbol(symbol: string, saveAt: number): Promise<{ open: number; closeTime: number; now: number }> {
    let found: { bars: BrooksCandle[] } | null = null
    for (let seed = 1; seed < 6000 && found === null; seed++) {
      for (const bars of [walk(seed), mirrorBars(walk(seed))]) {
        const facts = factsOf(bars, 84, '5m')
        const candidate = facts.candidates.find((c) => bullTracked.includes(c.kind) && c.direction === 'bull')
        if (!candidate) continue
        if (facts.alwaysIn !== 'bull' || facts.structure !== 'bull') continue
        if (['barbwire', 'trading_range', 'tight_range'].includes(facts.regime)) continue
        if (candidate.legRatio.available && candidate.legRatio.ratio !== null && candidate.legRatio.ratio > 1) continue
        found = { bars }
        break
      }
    }
    assert.ok(found, `bull-candidate fixture for ${symbol}`)
    // 5m 网格对齐（+8 根整），baseline 判定才不会把末根当成「停机恢复的旧根」跳过
    await insertCandles(symbol, '5m', gridBars(found.bars, 84, base + 8 * M5, M5))
    await insertCandles(symbol, '15m', gridBars(walk(higherSeed), 100, base - 2 * M5, 15 * 60_000))
    const previous = (await db.select({ symbols: opportunitySettings.symbols }).from(opportunitySettings)
      .where(and(eq(opportunitySettings.ownerId, A), eq(opportunitySettings.playbookId, 'event-contract'))))[0]
    await saveSettings(A, 'event-contract', {
      enabled: true, marketType: 'usdm_perp', symbols: [...new Set([...(previous?.symbols ?? []), symbol])],
      params: eventDefaults.params,
    }, saveAt)
    const open = base + 8 * M5
    return { open, closeTime: open + M5 - 1, now: open + M5 - 1 + 30_000 }
  }

  const list5m = () => db.select().from(opportunities)
    .where(and(eq(opportunities.ownerId, A), eq(opportunities.interval, '5m')))

  // Webhook 配置先建（三 owner 三 provider）：机会插入时才会同事务写投递行
  process.env.BV_STRUCTURE_ALERT_KEY = 'ab'.repeat(32)
  process.env.BV_STRUCTURE_ALERT_ORIGIN = 'https://duckstrat.example'
  type AlertProvider = 'ftqq' | 'wecom' | 'feishu'
  const providerUrls: Record<AlertProvider, string> = {
    ftqq: 'https://sctapi.ftqq.com/SCTabc.send',
    wecom: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=k',
    feishu: 'https://open.feishu.cn/open-apis/bot/v2/hook/x',
  }
  const ownerProvider: Array<[string, AlertProvider]> = [[A, 'ftqq'], [C, 'wecom'], [D, 'feishu']]
  for (const [owner, provider] of ownerProvider) {
    await db.insert(alertSettings).values({
      ownerId: owner, provider, version: 'v1', encryptedUrl: encryptWebhook(providerUrls[provider], owner),
    })
  }

  // ---- 1. 同一收盘重复 sweep 只落一条（幂等） ----
  const eventDefaults = await defaultSettings('event-contract')
  await saveSettings(A, 'event-contract', {
    enabled: true, marketType: 'usdm_perp', symbols: ['BTCUSDT'], params: eventDefaults.params,
  }, 1)
  await insertCandles('BTCUSDT', '5m', gridBars(bullWalk, PASS_IDX, base, M5))
  await insertCandles('BTCUSDT', '15m', gridBars(walk(higherSeed), 100, base - 2 * M5, 15 * 60_000))
  const now0 = base + M5 - 1 + 30_000
  await sweepOpportunities({ ingest: ingestNoop }, now0)
  const first5m = await list5m()
  const activeH2 = first5m.filter((row) => row.status === 'active' && row.kind === 'H2')
  assert.equal(activeH2.length, 1, `one active H2 on the close (got ${first5m.length} 5m rows)`)
  const e1 = activeH2[0]
  console.log('DBG', JSON.stringify({ notified: e1.notified, mute: e1.muteReason, status: e1.status, outcome: e1.outcome }))
  assert.equal(e1.notified, true, 'unmuted opportunity is notified')
  assert.equal(e1.expiresAt, e1.closeTime + 120_000, 'event opportunity expires at close + 120s')
  await sweepOpportunities({ ingest: ingestNoop }, now0)
  assert.equal((await list5m()).length, first5m.length, 'repeated sweep of the same close inserts nothing (idempotent)')
  console.log('worker-check 1/10 idempotent insert: ok')

  // ---- 2. 两个 owner 同一 (symbol, interval) 的帧缓存命中：引擎计算次数不翻倍 ----
  await db.update(opportunityPeriods).set({ openTime: null, status: 'waiting_close' })
  const cacheA = createFrameCache()
  await sweepOpportunities({ ingest: ingestNoop, cache: cacheA }, now0)
  const computationsOneOwner = cacheA.stats.computations
  await saveSettings(C, 'event-contract', {
    enabled: true, marketType: 'usdm_perp', symbols: ['BTCUSDT'], params: eventDefaults.params,
  }, 2)
  await db.update(opportunityPeriods).set({ openTime: null, status: 'waiting_close' })
  const cacheAC = createFrameCache()
  await sweepOpportunities({ ingest: ingestNoop, cache: cacheAC }, now0)
  assert.equal(cacheAC.stats.computations, computationsOneOwner,
    `engine computations do not double with a second owner (${computationsOneOwner} -> ${cacheAC.stats.computations})`)
  console.log(`worker-check 2/10 frame cache shared across owners: ok (${computationsOneOwner} computations)`)

  // ---- 3. 缺口 → repair 钩子 → 补回后恢复且不补发旧机会 ----
  const gapOpen = base - 2 * M5
  await db.delete(marketCandles).where(and(
    eq(marketCandles.symbol, 'BTCUSDT'), eq(marketCandles.interval, '5m'), eq(marketCandles.openTime, gapOpen)))
  for (const owner of [A, C]) {
    await db.update(opportunityPeriods).set({ openTime: base - 3 * M5, status: 'monitoring' })
      .where(and(eq(opportunityPeriods.ownerId, owner), eq(opportunityPeriods.interval, '5m')))
  }
  const repairs: string[] = []
  await sweepOpportunities({ ingest: ingestNoop, repair: async (series, from, through) => {
    repairs.push(`${series.symbol}:${from}-${through}`)
  } }, now0)
  assert.ok(repairs.length >= 1, `gap repair hook fired (${repairs.join(', ')})`)
  const rowsInGap = await db.select().from(opportunities).where(eq(opportunities.openTime, gapOpen))
  assert.equal(rowsInGap.length, 0, 'gap bar produced no opportunity')
  await insertCandles('BTCUSDT', '5m', gridAt(bullWalk, PASS_IDX, base, M5, 81, 81))
  for (const owner of [A, C]) {
    await db.update(opportunityPeriods).set({ openTime: base - 3 * M5, status: 'monitoring' })
      .where(and(eq(opportunityPeriods.ownerId, owner), eq(opportunityPeriods.interval, '5m')))
  }
  await sweepOpportunities({ ingest: ingestNoop }, now0)
  assert.equal((await db.select().from(opportunities).where(eq(opportunities.openTime, gapOpen))).length, 0,
    'backfilled old close only restores state, no late opportunity')
  const cursorRows = await db.select().from(opportunityPeriods)
    .where(and(eq(opportunityPeriods.ownerId, A), eq(opportunityPeriods.interval, '5m')))
  assert.ok(cursorRows.every((row) => row.status === 'monitoring'), 'evaluation resumed after backfill')
  console.log('worker-check 3/10 gap repair + no stale replay: ok')

  // ---- 停机恢复：游标远落后时只推进游标，不补发超窗机会 ----
  const firstOpen = base - PASS_IDX * M5
  for (const owner of [A, C]) {
    await db.update(opportunityPeriods).set({ openTime: firstOpen, status: 'monitoring' })
      .where(and(eq(opportunityPeriods.ownerId, owner), eq(opportunityPeriods.interval, '5m')))
  }
  const beforeStale = (await list5m()).length
  await sweepOpportunities({ ingest: ingestNoop }, now0 + 3_600_000)
  assert.equal((await list5m()).length, beforeStale, 'stale closes past the live window produce no opportunities')
  console.log('worker-check 3b/10 downtime recovery without replay: ok')

  // ---- 4. 纪律满额（3 单/日）→ 新机会只记录不提醒 ----
  const step = (gate: QualifyStep['gate']): QualifyStep => ({ gate, status: 'pass', vetoes: [], evidence: {} })
  const takenReport: QualifyReport = {
    playbookId: 'event-contract', kind: 'H2', interval: '5m', direction: 'bull',
    openTime: 0, closeTime: 0, legRatio: { method: 'none', available: false, recentLeg: null, prevLeg: null, ratio: null },
    steps: [step('vetoes'), step('alignment'), step('mapping'), step('threshold')],
    passed: true, canTake: true, outcome: { horizon: '30m', side: 'Higher' }, plan: null, expiresAt: null,
  }
  for (const [horizonIndex, horizon] of (['30m', '1h', '1d'] as const).entries()) {
    await insertOpportunity({
      id: randomUUID(), ownerId: A, playbookId: 'event-contract', marketType: 'usdm_perp',
      symbol: 'BTCUSDT', interval: '15m', openTime: now0 + horizonIndex * 1000, closeTime: 0, knownAt: 0,
      kind: 'H2', grade: 'main', direction: 'bull', outcome: { horizon, side: 'Higher' },
      status: 'taken', expiresAt: null, notified: true, muteReason: null,
      report: { ...takenReport, outcome: { horizon, side: 'Higher' } }, createdAt: now0,
    })
  }
  const mute = await addEventSymbol('MUTEUSDT', 3)
  const nextOpen = mute.open
  const now1 = mute.now
  await sweepOpportunities({ ingest: ingestNoop }, now1)
  const mutedRows = await db.select().from(opportunities).where(and(
    eq(opportunities.ownerId, A), eq(opportunities.symbol, 'MUTEUSDT'), eq(opportunities.openTime, nextOpen)))
    assert.ok(mutedRows.length >= 1, 'candidate close produced rows under the daily limit')
  assert.ok(mutedRows.some((row) => row.status === 'active' && row.notified === false && row.muteReason === 'daily_limit'),
    `daily-limit opportunity is recorded silently (${JSON.stringify(mutedRows.map((row) => ({ status: row.status, notified: row.notified, mute: row.muteReason })))})`)
  console.log('worker-check 4/10 daily limit mute: ok')

  // ---- 5. 过期扫描：expiresAt 过后 active → expired；状态型不设窗口 ----
  const cacheLife = createFrameCache()
  await runLifecycleChecks(cacheLife, now1 + 130_000)
  const expiredE1 = await db.select().from(opportunities).where(eq(opportunities.id, e1.id))
  assert.equal(expiredE1[0]?.status, 'expired', 'active event opportunity expired after the window')
  const stateReport: QualifyReport = { ...takenReport, kind: 'always_in_hold', outcome: { horizon: '1d', side: 'Higher' }, expiresAt: null }
  await insertOpportunity({
    id: randomUUID(), ownerId: A, playbookId: 'event-contract', marketType: 'usdm_perp',
    symbol: 'BTCUSDT', interval: '4h', openTime: base4, closeTime: base4 + H4 - 1, knownAt: now1,
    kind: 'always_in_hold', grade: 'state', direction: 'bull', outcome: { horizon: '1d', side: 'Higher' },
    status: 'active', expiresAt: null, notified: true, muteReason: null, report: stateReport, createdAt: now1,
  })
  await runLifecycleChecks(createFrameCache(), now1 + 130_000)
  const stateRow = await db.select().from(opportunities).where(and(
    eq(opportunities.ownerId, A), eq(opportunities.kind, 'always_in_hold')))
  assert.equal(stateRow[0]?.status, 'active', 'state-type (1d) opportunity has no expiry window')
  console.log('worker-check 5/10 expiry scan: ok')

  // ---- 6. 永续 managing：R 跟踪 + 离场 + 已实现 R + 当日停手 ----
  await saveSettings(A, 'perpetual', {
    enabled: true, marketType: 'usdm_perp', symbols: ['ETHUSDT', 'SOLUSDT', 'XRPUSDT'],
    params: (await defaultSettings('perpetual')).params,
  }, 3)
  const seeds = perpSeeds()
  const perpSymbols = ['ETHUSDT', 'SOLUSDT', 'XRPUSDT']
  for (const [index, symbol] of perpSymbols.entries()) {
    const { seed, idx, mirrored } = seeds[index]
    await insertCandles(symbol, '4h', gridBars(mirrored ? mirrorBars(walk(seed)) : walk(seed), idx, base4, H4))
    await insertCandles(symbol, '1d', gridBars(walk(dailySeed), 100, base4 - 2 * D1, D1))
  }
  const nowP0 = base4 + H4 - 1 + 30_000
  await sweepOpportunities({ ingest: ingestNoop }, nowP0)
  const perpRows = await db.select().from(opportunities).where(and(
    eq(opportunities.ownerId, A), eq(opportunities.playbookId, 'perpetual'), eq(opportunities.status, 'active')))
  assert.equal(perpRows.length, 3, `three perp opportunities from fixtures (got ${perpRows.length})`)
  assert.ok(perpRows.every((row) => row.report.plan !== null && row.notified), 'perp opportunities carry plans and notify')
  const sortedPerp = [...perpRows].sort((x, y) => x.symbol.localeCompare(y.symbol))
  const [op1, op2] = sortedPerp
  const planOf = (row: typeof op1) => row.report.plan!
  await transition(op1.id, A, { action: 'entry', entryPrice: planOf(op1).entry, qty: planOf(op1).qty })
  await transition(op1.id, A, { action: 'exit', price: planOf(op1).entry - 3 * planOf(op1).oneR })
  await runLifecycleChecks(createFrameCache(), nowP0)
  const [exitAction] = await db.select().from(opportunityActions).where(and(
    eq(opportunityActions.opportunityId, op1.id), eq(opportunityActions.action, 'exit')))
  assert.ok(Math.abs((exitAction.payload?.realizedR as number) + 3) < 1e-6, 'realized R written to the exit action (-3R)')
  console.log('worker-check 6a/10 realized R written: ok')

  // entry op2 → managing；1h 收盘驱动 R 提醒
  await transition(op2.id, A, { action: 'entry', entryPrice: planOf(op2).entry, qty: planOf(op2).qty })
  const plan2 = planOf(op2)
  const priceAtR = (r: number): number => plan2.entry + r * plan2.oneR
  const h1Anchor = base4 + 4 * H4
  await insertCandles(op2.symbol, '1h', gridBars(walk(999), 39, h1Anchor - H1, H1))
  const reminders = () => db.select().from(opportunityActions).where(and(
    eq(opportunityActions.opportunityId, op2.id), eq(opportunityActions.action, 'reminder')))
  const runR = async (r: number): Promise<void> => {
    const open = h1Anchor + reminderCount * H1
    await insertCandles(op2.symbol, '1h', [{
      ...walk(7)[0], time: open, closeTime: open + H1 - 1,
      open: priceAtR(r), close: priceAtR(r), high: priceAtR(r) + 1, low: priceAtR(r) - 1,
    }])
    await runLifecycleChecks(createFrameCache(), open + H1 - 1 + 10_000)
  }
  let reminderCount = 0
  await runR(1.2); reminderCount++
  let rows = await reminders()
  assert.equal(rows.length, 1, `+1R reminder fired once (got ${rows.length})`)
  await runLifecycleChecks(createFrameCache(), h1Anchor + H1 - 1 + 10_000)
  assert.equal((await reminders()).length, 1, 'repeated lifecycle does not re-remind +1R')
  await runR(1.7); reminderCount++
  assert.equal((await reminders()).length, 2, '+1.5R reminder fired')
  await runR(2.1); reminderCount++
  assert.equal((await reminders()).length, 3, '+2R reminder fired')
  await runLifecycleChecks(createFrameCache(), h1Anchor + reminderCount * H1 - 1 + 10_000)
  assert.equal((await reminders()).length, 3, 'repeat closes do not repeat reminders')
  console.log('worker-check 6b/10 R ladder reminders exactly once each: ok')

  // 4h 收盘跌破止损 → 离场提醒 + invalidated（重复收盘不重复提醒）
  await insertCandles(op2.symbol, '4h', [{
    ...walk(8)[0], time: base4 + H4, closeTime: base4 + 2 * H4 - 1,
    open: priceAtR(-1), close: priceAtR(-1.2), high: priceAtR(-0.8), low: priceAtR(-1.4),
  }])
  await runLifecycleChecks(createFrameCache(), base4 + 2 * H4 - 1 + 10_000)
  const [afterExit] = await db.select().from(opportunities).where(eq(opportunities.id, op2.id))
  assert.equal(afterExit.status, 'invalidated', 'stop-through close invalidates the managing position')
  assert.equal((await reminders()).length, 4, 'exit reminder fired once')
  await runLifecycleChecks(createFrameCache(), base4 + 2 * H4 - 1 + 10_000)
  assert.equal((await reminders()).length, 4, 'repeated lifecycle does not repeat the exit reminder')
  console.log('worker-check 6c/10 stop-through exit reminder: ok')

  // 当日已实现亏损 ≥2% → 新机会静默
  await saveSettings(A, 'perpetual', {
    enabled: true, marketType: 'usdm_perp', symbols: ['ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'BNBUSDT'],
    params: (await defaultSettings('perpetual')).params,
  }, nowP0)
  // BNB fixture：末根收盘即多头被跟踪候选（种子 2667 镜像 idx87，运行期核定）
  const bnbBars = mirrorBars(walk(2667))
  // settings_key 变化 → periods 清空 → 当前收盘只恢复状态；再追加一根新收盘触发新机会评估
  // 末根（idx87）落在 base4+H4：settings 变化后的 baseline = base4，新收盘刚好是第一个 target
  await insertCandles('BNBUSDT', '4h', gridBars(bnbBars, 87, base4 + H4, H4))
  await insertCandles('BNBUSDT', '1d', gridBars(walk(dailySeed), 100, base4 - 2 * D1, D1))
  const nowP1 = base4 + 2 * H4 - 1 + 30_000
  await sweepOpportunities({ ingest: ingestNoop }, nowP1)
  const bnbRows = await db.select().from(opportunities).where(and(
    eq(opportunities.ownerId, A), eq(opportunities.symbol, 'BNBUSDT'), eq(opportunities.playbookId, 'perpetual')))
  assert.ok(bnbRows.length >= 1, `BNB fixture produced a candidate (${bnbRows.length} rows)`)
  assert.equal(bnbRows[0].muteReason, 'daily_loss_stop', 'daily loss ≥2% silences new opportunities')
  assert.equal(bnbRows[0].notified, false, 'silenced opportunity is not notified')
  console.log('worker-check 6d/10 daily-loss stop mute: ok')

  // ---- 7. LISTEN 收到 opportunity_event 且 payload 可取回；owner 过滤纯函数 ----
  await db.delete(opportunities).where(and(
    eq(opportunities.ownerId, A), eq(opportunities.interval, '15m'), eq(opportunities.status, 'taken')))
  const listenClient = postgres(testUrl.toString(), { max: 1, onnotice: () => {} })
  let notifiedId: string | null = null
  await listenClient.listen('opportunity_event', (payload) => { notifiedId = payload })
  const notif = await addEventSymbol('NOTIFUSDT', 3)
  const now3 = notif.now
  await sweepOpportunities({ ingest: ingestNoop }, now3)
  for (let waited = 0; waited < 50 && notifiedId === null; waited++) await sleep(100)
  assert.ok(notifiedId !== null, 'LISTEN received opportunity_event within 5s')
  const event = await getOpportunityEvent(notifiedId)
  assert.ok(event && event.opportunity.id === notifiedId && event.ownerId === A, 'payload resolves to the opportunity')
  assert.equal(routeOpportunityTo(A, A), true, 'owner receives own opportunity')
  assert.equal(routeOpportunityTo(C, A), false, 'other users are filtered out')
  assert.equal(routeOpportunityTo(undefined, A), false, 'unauthenticated sockets receive nothing')
  await listenClient.end({ timeout: 1 })
  console.log('worker-check 7/10 LISTEN payload + owner filter: ok')

  // ---- 8. Webhook 三家 provider 同形状；退避/失败/版本取消 ----
  // 三家 provider 的 URL 用真实域名形态（sendWebhookMessage 校验 providerFor），fetch 打桩捕获载荷
  const bodies: Array<{ url: string; body: Record<string, unknown> }> = []
  const previousFetch = globalThis.fetch
  globalThis.fetch = (async (url: unknown, init?: { body?: string }) => {
    let body: Record<string, unknown> = {}
    try { body = JSON.parse(init?.body ?? '{}') as Record<string, unknown> } catch { /* ignore */ }
    bodies.push({ url: String(url), body })
    return new Response(JSON.stringify({ code: 0, errcode: 0 }), { status: 200 })
  }) as typeof fetch
  // BV_STRUCTURE_ALERT_KEY/ORIGIN 已在 Webhook 配置创建前设置
  await saveSettings(D, 'event-contract', {
    enabled: true, marketType: 'usdm_perp', symbols: ['BTCUSDT'], params: eventDefaults.params,
  }, 4)
  const dReport: QualifyReport = { ...takenReport, outcome: { horizon: '10m', side: 'Higher' } }
  await insertOpportunity({
    id: randomUUID(), ownerId: D, playbookId: 'event-contract', marketType: 'usdm_perp',
    symbol: 'BTCUSDT', interval: '5m', openTime: base, closeTime: base + M5 - 1, knownAt: now0,
    kind: 'L2', grade: 'main', direction: 'bear', outcome: { horizon: '10m', side: 'Lower' },
    status: 'active', expiresAt: null, notified: true, muteReason: null, report: dReport, createdAt: now0,
  })
  const dSettings = await import('../server/src/opportunities/store.js').then((store) => store.getSettings(D, 'event-contract'))
  await db.insert(opportunityDeliveries).values({ opportunityId: (await db.select().from(opportunities).where(eq(opportunities.ownerId, D)))[0].id, settingsKey: dSettings.settingsKey, dueAt: 0 })
  // nowP1 ≥ 全部队列行的 dueAt（各机会入队时刻不同）
  await processOpportunityDeliveries(nowP1)
  const byProvider = (marker: string) => bodies.filter((entry) => entry.url.includes(marker)).map((entry) => entry.body)
  const ftqq = byProvider('/SCT')
  const wecom = byProvider('cgi-bin/webhook')
  const feishu = byProvider('feishu')
  assert.ok(ftqq.length >= 1 && wecom.length >= 1 && feishu.length >= 1, `three providers called (${bodies.length} bodies)`)
  const linkOf = (text: unknown): boolean => typeof text === 'string' && text.includes('/opportunities?event=')
  assert.ok(ftqq.every((body) => linkOf(body.desp)), 'ftqq payload: title/desp with deep link')
  assert.ok(ftqq.every((body) => typeof body.title === 'string'), 'ftqq payload carries a title')
  assert.ok(wecom.every((body) => body.msgtype === 'text' && linkOf((body.text as Record<string, unknown>)?.content)),
    'wecom payload: text content with deep link')
  assert.ok(feishu.every((body) => body.msg_type === 'text' && linkOf((body.content as Record<string, unknown>)?.text)),
    'feishu payload: text with deep link')
  const sentRows = await db.select().from(opportunityDeliveries)
  assert.ok(sentRows.every((row) => row.status !== 'pending'), `all deliveries settled (${JSON.stringify(sentRows.map((row) => row.status))})`)
  console.log('worker-check 8a/10 webhook provider payloads share the structure-alert shape: ok')

  // 退避与失败（确定性，不依赖外网）：dueAt 未到不认领；3 次后 failed；退避常量钉住 60s/180s
  const { deliveryBackoffMs } = await import('../server/src/delivery/queue.js')
  assert.equal(deliveryBackoffMs(0), 60_000, 'first retry backs off 60s')
  assert.equal(deliveryBackoffMs(1), 180_000, 'second retry backs off 180s')
  const eDefaults = await defaultSettings('event-contract')
  await saveSettings(E, 'event-contract', { enabled: true, marketType: 'usdm_perp', symbols: ['BTCUSDT'], params: eDefaults.params }, 5)
  await db.insert(alertSettings).values({
    ownerId: E, provider: 'ftqq', version: 'v1',
    encryptedUrl: encryptWebhook(`http://127.0.0.1:1/SCTnever.send`, E),
  })
  const eReport: QualifyReport = { ...takenReport, outcome: { horizon: '10m', side: 'Higher' } }
  const eOpp = await insertOpportunity({
    id: randomUUID(), ownerId: E, playbookId: 'event-contract', marketType: 'usdm_perp',
    symbol: 'BTCUSDT', interval: '5m', openTime: base + 99 * M5, closeTime: base + 99 * M5 + M5 - 1, knownAt: now0,
    kind: 'H2', grade: 'main', direction: 'bull', outcome: { horizon: '10m', side: 'Higher' },
    status: 'active', expiresAt: null, notified: true, muteReason: null, report: eReport, createdAt: now0,
  })
  const eSettings = await import('../server/src/opportunities/store.js').then((store) => store.getSettings(E, 'event-contract'))
  const eId = eOpp!.id
  await db.insert(opportunityDeliveries).values({ opportunityId: eId, settingsKey: eSettings.settingsKey, dueAt: now0 + 600_000 })
  await processOpportunityDeliveries(now0) // dueAt 未到：不认领
  const [notClaimed] = await db.select().from(opportunityDeliveries).where(eq(opportunityDeliveries.opportunityId, eId))
  assert.equal(notClaimed.attempts, 0, 'future-due delivery is not claimed')
  await db.update(opportunityDeliveries).set({ attempts: 3, status: 'pending', dueAt: 0 }).where(eq(opportunityDeliveries.opportunityId, eId))
  await processOpportunityDeliveries(now0)
  const [exhausted] = await db.select().from(opportunityDeliveries).where(eq(opportunityDeliveries.opportunityId, eId))
  assert.equal(exhausted.status, 'failed', '3 attempts exhaust to failed')
  // 版本取消：settings_key 变化后旧队列行不再发送
  await db.update(opportunityDeliveries).set({ status: 'pending', attempts: 0, dueAt: 0 })
    .where(eq(opportunityDeliveries.opportunityId, eId))
  const staleKey = eSettings.settingsKey
  await saveSettings(E, 'event-contract', { enabled: true, marketType: 'usdm_perp', symbols: ['BTCUSDT', 'ETHUSDT'], params: eDefaults.params }, 6)
  await db.update(opportunityDeliveries).set({ settingsKey: staleKey }).where(eq(opportunityDeliveries.opportunityId, eId))
  await processOpportunityDeliveries(now0)
  const [cancelled] = await db.select().from(opportunityDeliveries).where(eq(opportunityDeliveries.opportunityId, eId))
  assert.equal(cancelled.status, 'cancelled', 'settings_key change cancels the queued delivery')
  
  
  globalThis.fetch = previousFetch
  console.log('worker-check 8b/10 delivery backoff / failure / cancellation: ok')

  // ---- 9. worker stop() 后（fake clock 推进）不再有任何写入 ----
  const fake = { t: now3 }
  let ingests = 0
  const stop = startOpportunityWorker({
    ingest: async () => {
      ingests++
      fake.t += M5
    },
    tickMs: 40,
    now: () => fake.t,
  })
  await sleep(700)
  const ingestsBefore = ingests
  const [periodBefore] = await db.select().from(opportunityPeriods)
    .where(and(eq(opportunityPeriods.ownerId, A), eq(opportunityPeriods.interval, '5m')))
  await stop()
  assert.ok(ingestsBefore >= 1, `worker ran while started (${ingestsBefore} ingests)`)
  fake.t += 20 * M5
  await sleep(400)
  assert.equal(ingests, ingestsBefore, 'no ingest rounds after stop()')
  const [periodAfter] = await db.select().from(opportunityPeriods)
    .where(and(eq(opportunityPeriods.ownerId, A), eq(opportunityPeriods.interval, '5m')))
  assert.equal(periodAfter.evaluatedAt, periodBefore.evaluatedAt, 'no writes after stop() even with the fake clock advanced')
  console.log('worker-check 9/10 stop() quiesces all writes: ok')

  console.log('worker-check 10/10 typecheck/i18n/structure checks run separately via pnpm scripts')
}
