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
    await asRoot((client) => client.unsafe(`drop database if exists ${testDatabase} with (force)`))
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
  assert.deepEqual(initial.params, defaultSettings('event-contract').params, 'GET without a stored row returns rule-card defaults')
  const custom = { ...defaultSettings('event-contract'), params: { ...defaultSettings('event-contract').params, legMaxPct: 150, funds: 5000 } }
  delete (custom as { playbookId?: string }).playbookId
  const put = await send('PUT', '/playbooks/event-contract/settings', custom)
  assert.equal(put.statusCode, 200, put.body)
  const saved = put.json().settings
  assert.equal(saved.params.legMaxPct, 150)
  assert.notEqual(saved.effectiveAt, 0)
  const reset = await send('POST', '/playbooks/event-contract/reset')
  assert.deepEqual(reset.json().settings.params, defaultSettings('event-contract').params, 'reset restores rule-card defaults')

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
  assert.deepEqual(cSettings.params, defaultSettings('event-contract').params, 'A’s custom params do not leak to C')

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

  await app.close()
  // 隔离库在 context.after 里 force drop，无需逐表清理
  await db.$client.end({ timeout: 1 })
})
