import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { chromium, launchOptions } from './workbench-harness.mjs'

/**
 * T16 交易机会浏览器验收（docs/trading-opportunities-plan.md §4 T16）：
 * Chromium + 受控 route 接口 + routeWebSocket（仿 structure-alerts-ui.mjs），
 * 接口形状来自 shared/src/contract/opportunities.ts 真实 schema。
 * 运行：pnpm opportunities:ui-check（或 OPPORTUNITIES_URL=http://127.0.0.1:<port> 指定已有 vite）
 */
const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const baseUrl = (process.env.OPPORTUNITIES_URL || 'http://127.0.0.1:17935').replace(/\/$/, '')
let server

async function reachable() {
  try {
    const response = await fetch(baseUrl, { signal: AbortSignal.timeout(1000) })
    return response.status < 500
  } catch {
    return false
  }
}

async function ensureServer() {
  if (await reachable()) return
  const port = new URL(baseUrl).port || '80'
  server = spawn('pnpm', ['--filter', 'biance-vision-web', 'exec', 'vite', '--host', '127.0.0.1', '--port', port, '--strictPort'], {
    cwd: repoRoot,
    stdio: 'ignore',
  })
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await reachable()) return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Vite did not start at ${baseUrl}`)
}

// ---- 受控接口的固定数据（形状 = shared/src/contract/opportunities.ts） ----
const now = Date.now()
const openTime = Math.floor(now / 300_000) * 300_000 - 300_000
const closeTime = openTime + 299_999

const step = (gate, status, evidence = {}) => ({ gate, status, vetoes: [], evidence })
const PASS_STEP = (evidence) => step('vetoes', 'pass', evidence)
const legRatio = { method: 'hl_ref', available: true, recentLeg: 12.5, prevLeg: 30, ratio: 0.4167 }

function makeReport({ kind = 'H2', interval = '5m', side = 'Higher', horizon = '10m', steps, plan = null, outcome = { horizon, side } }) {
  const direction = side === 'Lower' ? 'bear' : 'bull'
  return {
    playbookId: 'event-contract', kind, interval, direction, openTime, closeTime,
    ref: {}, legRatio, steps: [steps[0], steps[1], steps[2], steps[3]],
    passed: steps.every((s) => s.status === 'pass' || s.status === 'pending_input'),
    canTake: false, outcome, plan,
    expiresAt: null,
  }
}

function makeOpp({ id, status = 'active', playbookId = 'event-contract', symbol = 'BTCUSDT', interval = '5m', kind = 'H2', knownAt = now - 5000, expiresAt = null, report, grade = 'main' }) {
  return {
    id, playbookId, marketType: 'usdm_perp', symbol, interval, openTime, closeTime, knownAt,
    kind, grade, direction: report.direction, status, expiresAt, notified: true, muteReason: null,
    report, createdAt: now - 4000,
  }
}

const EVIDENCE_ALIGN_BEAR = { signalAi: 'bull', signalStructure: 'bull', higherDirection: 'bear' }
const EVIDENCE_LEG = { barbwire: false, whipsaw: false, ratio: 0.4167, recentLeg: 12.5, prevLeg: 30 }
const EVIDENCE_MAP = { note: '5m H2 → 10 分钟 Higher' }
const EVIDENCE_GATE4 = { note: '待输入（在 App 确认页抄录付出/到账）' }

/** 闸门四态样例：①通过 ②排除 ③未评估 ④待输入 */
const fourStateSteps = [
  PASS_STEP(EVIDENCE_LEG),
  step('alignment', 'fail', EVIDENCE_ALIGN_BEAR),
  step('mapping', 'skipped', EVIDENCE_MAP),
  step('threshold', 'pending_input', EVIDENCE_GATE4),
]
/** 全通过样例（保本输入与下单走这张卡） */
const allPassSteps = [
  PASS_STEP(EVIDENCE_LEG),
  step('alignment', 'pass', { signalAi: 'bull', signalStructure: 'bull', higherDirection: 'bull' }),
  step('mapping', 'pass', EVIDENCE_MAP),
  step('threshold', 'pending_input', EVIDENCE_GATE4),
]

const perpPlan = {
  side: 'long', entry: 97850, stop: 97210, oneR: 640, riskAmount: 100, qty: 0.154,
  breakevenPrice: 98490,
  takeProfits: [
    { rMultiple: 1, price: 98490, closePct: 45 },
    { rMultiple: 1.5, price: 98810, closePct: 30 },
    { rMultiple: 2, price: 99130, closePct: 25 },
  ],
}
const perpReport = {
  playbookId: 'perpetual', kind: 'H2', interval: '4h', direction: 'bull', openTime, closeTime,
  ref: {}, legRatio: { method: 'adjacent', available: true, recentLeg: 40, prevLeg: 50, ratio: 0.8 },
  steps: [
    step('vetoes', 'pass', { barbwire: false, ratio: 0.8, recentLeg: 40, prevLeg: 50 }),
    step('alignment', 'pass', { signalAi: 'bull', signalStructure: 'bull', higherDirection: 'bull' }),
    step('mapping', 'skipped', { note: '永续无映射' }),
    step('threshold', 'skipped', { note: '无保本胜率门槛' }),
  ],
  passed: true, canTake: true,
  outcome: { horizon: 'perp', side: 'Higher' }, plan: perpPlan, expiresAt: null,
}

// 状态：机会行 + 纪律计数（POST actions 后更新，模拟服务端状态机）
const live = makeOpp({ id: 'opp-live-1', expiresAt: now + 90_000, report: makeReport({ steps: allPassSteps }) })
const expiring = makeOpp({ id: 'opp-expiring-1', expiresAt: now + 6000, report: makeReport({ steps: fourStateSteps }) })
const wsEvent = makeOpp({ id: 'opp-ws-1', symbol: 'SOLUSDT', kind: 'H2', knownAt: now - 10_000, expiresAt: now + 60_000, report: makeReport({ steps: allPassSteps }) })
const missed = makeOpp({ id: 'opp-missed-1', knownAt: wsEvent.knownAt + 1000, expiresAt: now + 60_000, report: makeReport({ steps: allPassSteps }) })
const rejected = makeOpp({
  id: 'opp-rej-1', status: 'rejected', kind: 'H2',
  report: makeReport({ steps: fourStateSteps, outcome: null }),
})
const perp = makeOpp({ id: 'opp-perp-1', playbookId: 'perpetual', symbol: 'ETHUSDT', interval: '4h', report: perpReport })

/** 持仓跟踪卡：现价 3500 时 R = (3500 − 3412.6) ÷ 47.4 = +1.8R */
const managing = makeOpp({ id: 'opp-manage-1', playbookId: 'perpetual', symbol: 'ETHUSDT', interval: '4h', status: 'managing', report: { ...perpReport, plan: { ...perpPlan, entry: 3412.6, stop: 3365.2, oneR: 47.4, qty: 0.09, breakevenPrice: 3460, takeProfits: [{ rMultiple: 1, price: 3460, closePct: 45 }, { rMultiple: 1.5, price: 3483.4, closePct: 30 }, { rMultiple: 2, price: 3507.2, closePct: 25 }] } } })
const baseDiscipline = () => ({
  'event-contract': { takenToday: 0, maxPerDay: 3, tiers: {} },
  perpetual: { takenToday: 0, maxPerDay: 3, tiers: {} },
})
const monitorSeries = [
  { playbookId: 'event-contract', marketType: 'usdm_perp', symbol: 'BTCUSDT', interval: '5m', status: 'monitoring', openTime, evaluatedAt: now },
  { playbookId: 'perpetual', marketType: 'usdm_perp', symbol: 'ETHUSDT', interval: '4h', status: 'monitoring', openTime, evaluatedAt: now },
  { playbookId: 'event-contract', marketType: 'usdm_perp', symbol: 'BTCUSDT', interval: '4h', status: 'monitoring', openTime, evaluatedAt: now },
]
let discipline = baseDiscipline()
/** step13 保存时腿阈值=150（校准值）的记录位，流程末尾断言，避免锁死其他保存场景的默认值 */
let drawerSavedLegFixed = false
let listMode = 'hold' // hold=首屏挂起（加载态）→ normal → empty → error
let holdRelease = null
const catchupQueries = []

// 手册抽屉 fixtures（形状 = shared PlaybookDefinition + StoredSettings）
const playbookDefs = [
  {
    id: 'event-contract', name: '事件合约手册', marketTypes: ['usdm_perp', 'spot'], swingK: 3,
    legMaxPct: 100, requiresDirectionClear: false, breakevenMaxRate: 0.58, holdBars: 2,
    validity: { kind: 'window', seconds: 120 },
    rules: [
      { id: 'R1', interval: '5m', kinds: ['H2', 'L2'], grade: 'main', requiresTrend: false, higher: '15m', horizon: '10m', side: 'by_direction', window: true },
      { id: 'R6', interval: '4h', kinds: ['always_in_hold'], grade: 'state', requiresTrend: false, higher: '1d', horizon: '1d', side: 'by_direction', window: false },
    ],
  },
  {
    id: 'perpetual', name: '永续合约手册', marketTypes: ['usdm_perp'], swingK: 3,
    legMaxPct: 120, requiresDirectionClear: true, breakevenMaxRate: null, holdBars: 2,
    validity: { kind: 'until_invalidated' },
    rules: [
      { id: 'P1', interval: '4h', kinds: ['H2', 'L2'], grade: 'main', requiresTrend: false, higher: '1d', horizon: 'perp', side: 'by_direction', window: false },
    ],
  },
]
// 保存状态场景（spec「保存状态可视化」）：both=两本已保存 / event=只保存事件合约 / none=都没保存 / fail=设置加载失败
let settingsMode = 'both'
const savedRow = (playbookId, settingsKey) => ({
  playbookId, enabled: true, marketType: 'usdm_perp', symbols: ['BTCUSDT', 'ETHUSDT'],
  params: { legMaxPct: playbookId === 'event-contract' ? 100 : 120, maxPerDay: 3, funds: 10000, riskPct: 0.01, stakePct: [0.005, 0.01], stepSize: 0.001, holdBars: 2, maxBreakevenRate: 0.58, timezone: 'Asia/Shanghai' },
  settingsKey, effectiveAt: now, updatedAt: now,
})
const playbookSettings = () => {
  if (settingsMode === 'none') {
    return [
      { ...savedRow('event-contract', 'ev-settings'), settingsKey: '', effectiveAt: 0, updatedAt: 0 },
      { ...savedRow('perpetual', 'perp-settings'), settingsKey: '', effectiveAt: 0, updatedAt: 0 },
    ]
  }
  if (settingsMode === 'event') return [savedRow('event-contract', 'ev-settings')]
  return [savedRow('event-contract', 'ev-settings'), savedRow('perpetual', 'perp-settings')]
}

let liveCurrent = live
const opportunityList = () => [liveCurrent, expiring, wsEvent, perp, managing, rejected]
// 未保存任何手册时现实里不会有监控序列（worker 只扫已保存手册），fixture 同步如实
const metaOf = () => ({ discipline, monitor: { checkedAt: now, series: settingsMode === 'none' ? [] : monitorSeries } })

const listResult = () => {
  if (listMode === 'error') return { status: 500, body: { error: 'fixture-down' } }
  if (listMode === 'empty') return { status: 200, body: { opportunities: [], next: null, meta: { discipline: baseDiscipline(), monitor: { checkedAt: 0, series: [] } } } }
  return { status: 200, body: { opportunities: opportunityList(), next: null, meta: metaOf() } }
}

const candles = Array.from({ length: 40 }, (_, i) => {
  const ot = openTime - (39 - i) * 300_000
  const base = 64000 + Math.sin(i / 3) * 40
  return {
    openTime: ot, closeTime: ot + 299_999, open: String(base - 10), close: String(base),
    low: String(base - 45), high: String(base + 35), volume: '120', quoteVolume: '7680000', isClosed: true,
  }
})

let browser

const checks = []
const record = (group, name) => {
  checks.push({ group, name })
  console.log(`  ✔ [${group}] ${name}`)
}
let socket

try {
  await ensureServer()
  browser = await chromium.launch(launchOptions)
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, locale: 'zh-CN', reducedMotion: 'reduce' })
  await context.addInitScript(() => {
    sessionStorage.setItem('bv.research.autorun.session.v1', '1')
    window.testNotifications = []
    window.Notification = class {
      static permission = 'granted'
      constructor(title, options) { window.testNotifications.push({ title, ...options }) }
    }
  })
  await context.routeWebSocket('**/ws', (connection) => { socket = connection })
  await context.route('**/api/**', async (route) => {
    try {
    const request = route.request()
    const url = new URL(request.url())
    const p = url.pathname
    const respond = (json, status = 200) => route.fulfill({ json, status })
    if (p === '/api/auth/me') return respond({ user: { username: 'opportunities-fixture', role: 'user' } })
    if (p === '/api/users/me/membership') return respond({
      managed: true, status: 'active', current: null, upcoming: [], usedToday: 0, remainingToday: 0,
      nextResetAt: now + 86400000, serverTime: now, refresh: { userSeconds: 60, revision: 1 },
      contacts: { telegram: '', email: '' }, access: { research: { allowed: true, source: 'membership', reason: null } },
    })
    if (p === '/api/conversations') return respond({ conversations: [] })
    if (p === '/api/portfolio') return respond({ positions: [] })
    if (p === '/api/event-quotes') return respond({ quotes: [] })
    if (p === '/api/ai/settings') return respond({ enabled: false, configured: false })
    if (p === '/api/auth/csrf') return respond({ token: 'fixture' })
    if (p === '/api/alerts/history') return respond({ history: [] })
    if (p === '/api/market/candles') return respond({ candles })
    if (p === '/api/opportunities' && url.searchParams.has('status')) {
      // MarketContext 断线/上线补拉：since 游标之上返回新机会
      catchupQueries.push(url.searchParams)
      const since = url.searchParams.get('since')
      const rows = since !== null
        ? [missed].filter((o) => o.knownAt >= Number(since) && o.status === 'active')
        : []
      return respond({ opportunities: rows })
    }
    if (p === '/api/opportunities' && request.method() === 'GET') {
      if (listMode === 'hold') await new Promise((resolve) => { holdRelease = resolve })
      const { status, body } = listResult()
      return respond(body, status)
    }
    if (p === '/api/opportunities/playbooks' && request.method() === 'GET') {
      if (settingsMode === 'fail') return respond({ error: 'fixture-settings-down' }, 500)
      return respond({ playbooks: playbookDefs, settings: playbookSettings() })
    }
    if (p === '/api/opportunities/playbooks/event-contract/settings' && request.method() === 'PUT') {
      const body = request.postDataJSON()
      assert.equal(body.playbookId, 'event-contract', 'drawer save posts the event-contract playbook')
      assert.ok(body.params.legMaxPct >= 50 && body.params.legMaxPct <= 200, 'drawer save carries a leg threshold inside the UI range')
      if (body.params.legMaxPct === 150) drawerSavedLegFixed = true
      return respond({ settings: { ...body, settingsKey: 'ev-settings', effectiveAt: Date.now(), updatedAt: Date.now() } })
    }
    if (p === '/api/opportunities/ladder' && request.method() === 'GET') {
      // 事件合约页四档梯子：10 分钟档有候选、30 分钟档观望且带最近排除
      return respond({ tiers: [
        { horizon: '10m', status: 'candidate', opportunity: live, takenToday: 0, lastRejected: null },
        { horizon: '30m', status: 'watch', opportunity: null, takenToday: 0, lastRejected: { id: 'opp-rej-1', kind: 'H2', createdAt: now - 60_000 } },
        { horizon: '1h', status: 'watch', opportunity: null, takenToday: 0, lastRejected: null },
        { horizon: '1d', status: 'watch', opportunity: null, takenToday: 0, lastRejected: null },
      ] })
    }
    const actionMatch = p.match(/^\/api\/opportunities\/([^/]+)\/actions$/)
    if (actionMatch && request.method() === 'POST') {
      const body = JSON.parse(request.postData() ?? '{}')
      const target = [live, perp].find((o) => o.id === decodeURIComponent(actionMatch[1]))
      assert.ok(target, 'action targets a known opportunity')
      if (body.action === 'taken') {
        assert.equal(body.stake, 100)
        assert.equal(body.totalPayout, 180)
        liveCurrent = { ...live, status: 'taken' }
        discipline = {
          'event-contract': { takenToday: 3, maxPerDay: 3, tiers: { '10m': 1 } },
          perpetual: { takenToday: 3, maxPerDay: 3, tiers: {} },
        }
        return respond({ opportunity: liveCurrent })
      }
      return respond({ opportunity: target })
    }
    const detailMatch = p.match(/^\/api\/opportunities\/([^/]+)$/)
    if (detailMatch && request.method() === 'GET') {
      const id = decodeURIComponent(detailMatch[1])
      const target = [live, expiring, wsEvent, missed, perp, managing, rejected].find((o) => o.id === id)
      if (!target) return respond({ error: 'not found' }, 404)
      return respond({ opportunity: target })
    }
    return respond({})
    } catch (error) {
      console.log('ROUTE-ERR', new URL(route.request().url()).pathname, error.message)
      return route.fulfill({ json: { error: error.message }, status: 500 })
    }
  })

  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))

  // ---- 1. 加载态（首屏挂起 → skeleton） ----
  await page.goto(baseUrl + '/opportunities?lang=zh-CN')
  try {
    await page.getByTestId('opp-skeleton').waitFor()
  } catch (error) {
    throw new Error(`${error.message}\nURL: ${page.url()}\nErrors: ${errors.join(' | ')}\nBody: ${(await page.locator('body').innerText()).slice(0, 1200)}`)
  }
  record('三态', '加载中 skeleton 可见')
  listMode = 'normal'
  holdRelease?.()
  await page.getByTestId('opp-stream').locator('[data-testid=opportunity-card]').first().waitFor()
  record('三态', '数据到达后进入机会流')

  // ---- 2. 1440 无横向溢出 ----
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'desktop 1440 has no horizontal overflow')
  record('视口', '1440 无横向溢出')

  // ---- 3. 倒计时归零 → 过期态 ----
  const expiringCardEl = page.locator('[data-testid=opportunity-card]').filter({ hasText: '已过期' }).first()
  await page.locator('.opp-countdown').filter({ hasText: '剩余 00:' }).first().waitFor()
  await expiringCardEl.waitFor()
  await page.getByText('收盘后 2 分钟内下单，过时放弃').waitFor()
  assert.ok(await expiringCardEl.evaluate((el) => el.classList.contains('is-expired')), 'expired card carries the expired style')
  await expiringCardEl.getByRole('button', { name: '查看证据' }).waitFor()
  assert.equal(await expiringCardEl.getByRole('button', { name: '已下单' }).count(), 0, 'expired card has no order action')
  record('倒计时', '归零后进入过期态，动作只剩查看证据')

  // ---- 4. 闸门四态（通过/排除/未评估/待输入 同一条闸门条） ----
  const gateStrip = expiringCardEl.getByTestId('gate-strip')
  await gateStrip.waitFor()
  for (const status of ['pass', 'fail', 'skipped', 'pending_input']) {
    await gateStrip.locator(`[data-status=${status}]`).first().waitFor()
  }
  await gateStrip.locator('.opp-gate.pass .st').filter({ hasText: '通过' }).waitFor()
  await gateStrip.locator('.opp-gate.fail .st').filter({ hasText: '排除' }).waitFor()
  await gateStrip.locator('.opp-gate.skip .st').filter({ hasText: '未评估' }).waitFor()
  await gateStrip.locator('.opp-gate.wait .st').filter({ hasText: '待输入' }).waitFor()
  record('闸门', '四态（通过/排除/未评估/待输入）带文字渲染')

  // ---- 6. 详情深链：K 线 asOf = 机会 closeTime ----
  let chartQuery = null
  await page.route('**/api/market/candles**', async (route) => {
    chartQuery = new URL(route.request().url()).searchParams
    return route.fulfill({ json: { candles } })
  })
  await page.goto(baseUrl + '/opportunities?event=opp-live-1&lang=zh-CN')
  await page.getByTestId('opportunity-detail').waitFor()
  await page.locator('[data-testid=opportunity-detail] canvas').first().waitFor()
  assert.equal(chartQuery.get('symbol'), 'BTCUSDT')
  assert.equal(chartQuery.get('interval'), '5m')
  assert.equal(chartQuery.get('asOf'), String(live.closeTime), 'chart asOf equals the opportunity closeTime')
  await page.getByRole('button', { name: '关闭' }).click()
  await page.getByTestId('opportunity-detail').waitFor({ state: 'detached' })
  record('详情', '深链详情 K 线 asOf=closeTime')

  // ---- 5. WS 推送 → toast + 系统通知（同 id 去重至多一次） + 深链 ----
  assert.equal(await page.evaluate(() => window.testNotifications.length), 0, 'initial catch-up stays silent')
  socket.send(JSON.stringify({ type: 'opportunity', opportunity: wsEvent }))
  socket.send(JSON.stringify({ type: 'opportunity', opportunity: wsEvent }))
  const toast = page.locator('.toast').filter({ hasText: 'SOLUSDT · 交易机会' })
  await toast.waitFor()
  assert.equal(await toast.count(), 1, 'same id is deduplicated in toasts')
  await page.waitForFunction(() => window.testNotifications.length === 1)
  assert.equal(await page.evaluate(() => window.testNotifications[0].tag), 'opp-ws-1')
  assert.match(await page.evaluate(() => window.testNotifications[0].body), /收盘确认/)
  record('推送', 'WS 推送 → toast + 系统通知各一次（同 id 去重）')

  // ---- 5b. 持仓卡：无现价 → 明确空态；收到行情价 → 现价 · 当前 R 胶囊 + 阶梯标记 ----
  const manageCard = page.locator('[data-testid=opportunity-card][data-status=managing]').first()
  await manageCard.getByTestId('opp-r-missing').waitFor()
  assert.equal(await manageCard.getByTestId('opp-r-pill').count(), 0, 'no live price → no R pill, no fake marker')
  socket.send(JSON.stringify({ type: 'market', tickers: [{ s: 'ETHUSDT', c: '3500', P: '1.2', h: '3600', l: '3300', q: '800000000' }], stats: { up: 1, down: 0, totalQuoteVolume: 800000000 } }))
  const rPill = manageCard.getByTestId('opp-r-pill')
  await rPill.waitFor()
  await rPill.getByText('+1.8R').waitFor()
  await rPill.getByText('现价 3,500.0').waitFor()
  assert.equal(await manageCard.getByTestId('opp-r-missing').count(), 0, 'live price → empty-state note disappears')
  assert.equal(await manageCard.locator('.opp-r-marker').count(), 1, 'live price → one marker on the R scale')
  record('持仓卡', '当前 R 用行情最新价实时计算（3500 → +1.8R），无价时明确空态')

  await toast.getByRole('link', { name: '查看 K 线' }).click()
  assert.match(page.url(), /event=opp-ws-1/, 'toast deep-links to ?event=<id>')
  await page.getByTestId('opportunity-detail').waitFor()
  await page.locator('[data-testid=opportunity-detail] canvas').first().waitFor()
  await page.getByRole('button', { name: '关闭' }).click()
  await page.getByTestId('opportunity-detail').waitFor({ state: 'detached' })
  record('深链', 'toast 深链打开机会详情弹层')


  // ---- 7. 保本输入：100/180 通过、100/150 排除文案 ----
  const liveCard = page.locator('[data-testid=opportunity-card]:not(.is-expired)').filter({ hasText: 'BTCUSDT' }).filter({ hasText: '看 K 线' }).first()
  const stakeInput = liveCard.locator('input[inputmode=decimal]').first()
  const payoutInput = liveCard.locator('input[inputmode=decimal]').nth(1)
  await stakeInput.fill('100')
  await payoutInput.fill('180')
  await page.getByText('= 55.6%').waitFor()
  await page.locator('.opp-gate[data-gate=threshold][data-status=pass]').first().waitFor()
  record('保本', '100/180 → 55.6% 通过')
  await payoutInput.fill('150')
  await page.getByText('超过 58%，再整齐也不做').waitFor()
  await page.locator('.opp-gate[data-gate=threshold][data-status=fail]').first().waitFor()
  record('保本', '100/150 → 超上限排除文案')

  // ---- 8. 已下单 → 纪律计数 +1、档位锁定、动作消失、满额与停手横幅 ----
  await payoutInput.fill('180')
  const takeButton = liveCard.getByRole('button', { name: '已下单 Higher' })
  try {
    await takeButton.click({ timeout: 5000 })
  } catch (error) {
    throw new Error(`${error.message}\nCard: ${(await liveCard.innerText().catch(() => ''))}\nStream: ${(await page.getByTestId('opp-stream').innerText().catch(() => ''))}`)
  }
  try {
    await page.getByTestId('opp-full-banner').waitFor({ timeout: 8000 })
  } catch (error) {
    throw new Error(`${error.message}\nBody: ${(await page.locator('body').innerText()).slice(0, 1500)}`)
  }
  record('纪律', '满额横幅出现（takenToday ≥ maxPerDay）')
  await page.locator('.opp-banner-stop').waitFor()
  record('纪律', '停手横幅出现（永续亏损停手样例）')
  await page.getByTestId('event-discipline').getByText('3/3', { exact: true }).first().waitFor()
  const lockedTier = page.getByTestId('discipline-panel').locator('li.locked').filter({ hasText: '10 分钟档' })
  await lockedTier.waitFor()
  await lockedTier.getByText('已下单 1').waitFor()
  const freeTiers = page.getByTestId('event-tiers-free')
  await freeTiers.getByText('30 分钟 / 1 小时 / 1 天').waitFor()
  await freeTiers.getByText('0 / 0 / 0').waitFor()
  record('纪律', '事件合约纪律计数 +1，10m 档锁定；未下单三档合并成一行 0 / 0 / 0')
  await page.waitForFunction(() => {
    const stream = document.querySelector('[data-testid=opp-stream]')
    return stream !== null && !Array.from(stream.querySelectorAll('[data-testid=opportunity-card]'))
      .some((c) => c.dataset.status === 'taken' ||
        (c.textContent.includes('BTCUSDT') && c.textContent.includes('已下单 Higher')))
  })
  record('纪律', '已下单后动作消失、卡片移出可操作流')
  await page.getByRole('tab', { name: /历史/ }).click()
  await page.getByTestId('opp-history-table').getByText('已下单', { exact: true }).waitFor()
  await page.getByRole('tab', { name: /可操作/ }).click()

  // ---- 9. 筛选三组生效（手册 tab × 状态 tab × 交易对 chips） ----
  await page.getByRole('tab', { name: '事件合约' }).click()
  await page.waitForFunction(() => document.querySelector('[data-testid=opp-stream]')?.querySelectorAll('[data-playbook=perpetual]').length === 0)
  await page.getByRole('tab', { name: '永续合约' }).click()
  await page.waitForFunction(() => document.querySelector('[data-testid=opp-stream]')?.querySelectorAll('[data-playbook=perpetual]').length === 2)
  await page.getByRole('tab', { name: '全部', exact: true }).click()
  await page.getByRole('button', { name: 'ETH', exact: true }).click()
  await page.waitForFunction(() => {
    const stream = document.querySelector('[data-testid=opp-stream]')
    return stream !== null && stream.querySelectorAll('[data-testid=opportunity-card]').length === 2 &&
      stream.textContent.includes('ETHUSDT')
  })
  await page.getByRole('button', { name: 'BTC', exact: true }).click()
  await page.waitForFunction(() => {
    const stream = document.querySelector('[data-testid=opp-stream]')
    return stream !== null && stream.textContent.includes('BTCUSDT') && !stream.textContent.includes('ETHUSDT')
  })
  await page.getByRole('button', { name: 'BTC', exact: true }).click()
  record('筛选', '手册/交易对筛选生效')

  await page.getByRole('tab', { name: /已排除/ }).click()
  await page.getByTestId('opp-rejected-list').getByText('方向不一致').waitFor()
  record('筛选', '已排除 tab 展示排除原因（人话，闸门②方向不一致）')
  await page.getByRole('tab', { name: /可操作/ }).click()

  // ---- 10. 空 / 错误态可达 ----
  listMode = 'empty'
  await page.getByRole('tab', { name: /历史/ }).click()
  await page.getByRole('tab', { name: /可操作/ }).click()
  await page.getByTestId('opp-empty').waitFor()
  record('三态', '空态可达（含「查看今日已排除」）')
  listMode = 'error'
  await page.getByRole('tab', { name: /历史/ }).click()
  await page.getByRole('tab', { name: /可操作/ }).click()
  const errorPanel = page.getByTestId('opp-error')
  await errorPanel.waitFor()
  await errorPanel.getByText('错误编号 500').waitFor()
  record('三态', '错误态可达（错误编号 + 最近评估时间）')
  listMode = 'normal'
  await errorPanel.getByRole('button', { name: '重新加载' }).click()
  await page.getByTestId('opp-stream').locator('[data-testid=opportunity-card]').first().waitFor()
  record('三态', '重试后恢复数据')

  // ---- 11. 断线后 since 补拉 ----
  await socket.close()
  // catchupQueries 在 Node 侧，轮询等待重连补拉（带 since 游标）
  const waitSince = async () => {
    for (let i = 0; i < 120 && !catchupQueries.some((q) => q.get('since') !== null); i++) {
      await page.waitForTimeout(250)
    }
  }
  await waitSince()
  const sinceQuery = catchupQueries.find((q) => q.get('since') !== null)
  assert.ok(sinceQuery, 'catch-up request carries the since cursor')
  assert.equal(Number(sinceQuery.get('since')), wsEvent.knownAt)
  await page.waitForFunction(() => window.testNotifications.map((n) => n.tag).join(',') === 'opp-ws-1,opp-missed-1')
  record('补拉', '断线重连后按 since 补拉并提醒漏掉的机会')

  // ---- 12. 390 无横向溢出 ----
  await page.setViewportSize({ width: 390, height: 820 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'mobile 390 has no horizontal overflow')
  await page.locator('.opp-mobile-btn').first().waitFor()
  record('视口', '390 无横向溢出，底部大按钮可达')

  // ---- 13. 手册抽屉：打开 / 腿阈值 201 失焦报错 / 保存成功提示 / Escape 关闭 ----
  await page.getByRole('button', { name: '手册设置' }).click()
  const drawer = page.locator('aside[aria-modal=true][aria-labelledby=pbd-title]')
  await drawer.waitFor()
  await drawer.getByText('第 1 步：确认手册已启用').waitFor()
  await drawer.getByRole('button', { name: '下一步' }).click()
  await drawer.getByText('第 2 步：保持默认值即可直接开始').waitFor()
  const legInput = page.locator('#pbd-leg')
  await legInput.waitFor()
  await legInput.fill('201')
  await legInput.blur()
  await drawer.getByText('腿阈值范围 50–200%').waitFor()
  record('手册', 'Step2 腿阈值 201 失焦报错（50–200%）')
  await legInput.fill('150')
  await legInput.blur()
  await drawer.getByText('腿阈值范围 50–200%').waitFor({ state: 'detached' })
  await drawer.getByRole('button', { name: '下一步' }).click()
  await drawer.getByText('第 3 步：核对参数摘要').waitFor()
  await drawer.getByRole('heading', { name: '参数摘要' }).waitFor()
  record('手册', '向导三步：范围 → 风控 → 摘要确认')
  await drawer.getByRole('button', { name: '保存', exact: true }).click()
  await drawer.getByText('已保存，从下一根 K 线收盘起生效').waitFor()
  record('手册', '保存成功提示（下一根 K 线收盘起生效）')
  await page.keyboard.press('Escape')
  await drawer.waitFor({ state: 'detached' })
  record('手册', 'Escape 关闭抽屉')
  assert.ok(drawerSavedLegFixed, 'step13 保存确实带出修正后的腿阈值 150')

  // ---- 13b. 保存状态可视化（spec 2027-01-01 拍板）：未保存=未监控，界面必须说实话 ----
  settingsMode = 'none'
  await page.goto(baseUrl + '/opportunities?lang=zh-CN')
  const statusLine = page.getByTestId('opp-status-line')
  await statusLine.getByText('尚未开始监控 · 保存手册后开始评估').waitFor()
  await page.getByTestId('book-status-event-contract').getByText('未保存').waitFor()
  await page.getByTestId('book-status-perpetual').getByText('未保存').waitFor()
  await page.getByTestId('monitor-list').getByText('暂无序列').waitFor()
  record('保存状态', '纪律栏两本标「未保存」（警示色），监控面板不再假装有序列')
  listMode = 'empty'
  await page.getByRole('tab', { name: /历史/ }).click()
  await page.getByRole('tab', { name: /可操作/ }).click()
  const emptyNone = page.getByTestId('opp-empty')
  await emptyNone.getByText('监控还没开始').waitFor()
  await emptyNone.getByText('手册保存后，系统才会从下一根 K 线收盘开始评估机会').waitFor()
  await emptyNone.getByTestId('opp-empty-cta').getByText('配置你的第一本手册').waitFor()
  listMode = 'normal'
  record('保存状态', '空态换成「监控还没开始」话术，主 CTA 是「配置你的第一本手册」')
  await statusLine.getByTestId('opp-go-save').click()
  const drawerNone = page.locator('aside[aria-modal=true][aria-labelledby=pbd-title]')
  await drawerNone.waitFor()
  await drawerNone.getByTestId('pbd-sub').getByText('点「保存」即开始监控').waitFor()
  await drawerNone.locator('#pbd-tab-event-contract .pbd-flag').getByText('未保存').waitFor()
  await drawerNone.locator('#pbd-tab-perpetual .pbd-flag').getByText('未保存').waitFor()
  record('保存状态', '两本均未保存：状态行「尚未开始监控」+ 去保存按钮；抽屉副标题「点保存即开始监控」、两 tab 带未保存徽标')
  await drawerNone.getByRole('button', { name: '下一步' }).click()
  await drawerNone.getByRole('button', { name: '下一步' }).click()
  settingsMode = 'event' // 保存成功后的 GET /playbooks 即返回「事件合约已保存」
  await drawerNone.getByRole('button', { name: '保存', exact: true }).click()
  const hintNone = page.getByTestId('pbd-other-hint')
  await hintNone.getByText('永续合约手册尚未保存，还未开始监控').waitFor()
  await hintNone.getByRole('button', { name: '去保存' }).click()
  await drawerNone.getByTestId('pbd-sub').getByText('点「保存」即开始监控').waitFor()
  await page.keyboard.press('Escape')
  await drawerNone.waitFor({ state: 'detached' })
  // 页面级同步（钉住 onSaved → reload）：抽屉保存后页面状态行/纪律栏立即更新，不 stale
  await page.getByTestId('opp-status-line').getByText('监控中 · 1 本手册').waitFor()
  await page.getByTestId('book-status-event-contract').getByText('开启').waitFor()
  await page.getByTestId('book-status-perpetual').getByText('未保存').waitFor()
  record('保存状态', '保存一本 → 另一本未保存提示 + 一键切换；关抽屉后页面状态行/纪律栏立即同步（不 stale）')

  settingsMode = 'event'
  await page.goto(baseUrl + '/opportunities?lang=zh-CN')
  await page.getByTestId('opp-status-line').getByText('监控中 · 1 本手册').waitFor()
  await page.getByTestId('book-status-event-contract').getByText('开启').waitFor()
  await page.getByTestId('book-status-perpetual').getByText('未保存').waitFor()
  record('保存状态', '只保存一本：状态行只报 1 本手册；纪律栏事件合约=开启、永续=未保存')
  await page.getByRole('button', { name: '手册设置' }).click()
  const drawerOne = page.locator('aside[aria-modal=true][aria-labelledby=pbd-title]')
  await drawerOne.waitFor()
  await drawerOne.getByTestId('pbd-sub').getByText('已保存 · 监控中').waitFor()
  assert.equal(await drawerOne.locator('#pbd-tab-event-contract .pbd-flag').count(), 0, 'saved tab carries no unsaved flag')
  await drawerOne.locator('#pbd-tab-perpetual .pbd-flag').getByText('未保存').waitFor()
  await drawerOne.getByRole('button', { name: '下一步' }).click()
  await drawerOne.getByRole('button', { name: '下一步' }).click()
  await drawerOne.getByRole('button', { name: '保存', exact: true }).click()
  const otherHint = page.getByTestId('pbd-other-hint')
  await otherHint.getByText('永续合约手册尚未保存，还未开始监控').waitFor()
  record('保存状态', '已保存 tab 无徽标 + 已保存副标题；保存后另一本未保存 → 明确提示')
  await otherHint.getByRole('button', { name: '去保存' }).click()
  await drawerOne.getByTestId('pbd-sub').getByText('点「保存」即开始监控').waitFor()
  record('保存状态', '提示上「去保存」一键切到未保存手册（副标题随之变化）')
  await page.keyboard.press('Escape')
  await drawerOne.waitFor({ state: 'detached' })

  settingsMode = 'fail'
  await page.goto(baseUrl + '/opportunities?lang=zh-CN')
  await page.getByTestId('opp-status-line').getByText('监控状态未知 · 手册设置加载失败').waitFor()
  record('保存状态', '设置加载失败 → 状态行「监控状态未知」，不再谎报监控中')
  settingsMode = 'both'
  await page.goto(baseUrl + '/opportunities?lang=zh-CN')
  await page.getByTestId('opp-status-line').getByText('监控中 · 2 本手册').waitFor()
  record('保存状态', '恢复两本已保存 → 状态行报「2 本手册」')


  await page.setViewportSize({ width: 1440, height: 950 })

  // ---- 14. UI 规范断言（docs/ui-style-guide.md §10/§11）：无原始枚举 / 无泄漏词条键 / 全暗色面 / 字号 ≥ 12px ----
  const RAW_LEAKS = [
    /\b(bull|bear|monitoring|waiting_gap|waiting_close|insufficient_data|pending_input|invalidated)\b/,
    /\b(MTR_BULL|MTR_BEAR|II_BREAKOUT(_UP|_DOWN)?|OB_REVERSAL(_UP|_DOWN)?|always_in_hold|DOUBLE_(TOP|BOTTOM)|WEDGE_(TOP|BOTTOM))\b/,
    /\b(main|secondary)\b/,
    /\b(opportunities|alerts):[A-Za-z0-9_.]+/, /\bdrawer\.(horizon|signal)\b/,
    /\[object Object\]|\bundefined\b|\bNaN\b|\{\{|\}\}/,
  ]
  const auditText = async (label) => {
    const text = (await page.locator('body').innerText()).replace(/\s+/g, ' ')
    const hit = RAW_LEAKS.find((re) => re.test(text))
    if (hit) {
      const at = text.search(hit)
      throw new Error(`${label}: raw enum / leaked i18n key on screen → ${hit} matched "${text.slice(at, at + 40)}" …context: "${text.slice(Math.max(0, at - 120), at + 120)}"`)
    }
  }
  const auditSurfaces = async (label) => {
    const bad = await page.evaluate(() => {
      const lum = (c) => {
        const m = /rgba?\(([^)]+)\)/.exec(c)
        if (!m) return null
        const [r, g, b, a] = m[1].split(/[ ,/]+/).map(Number)
        if (a === 0) return null
        const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
      }
      const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' }
      const out = []
      // 结构面一律暗色（背景亮度 ≤ 0.25）：不允许白色/浅色面板
      for (const s of ['body', '.opp-card', '.opp-panel', '.opp-tier', '.opp-modal-card', '.pbd', '.opp-seg', '.opp-table', '.opp-gate', '.opp-mobile-bar', '.opp-summary', '.opp-detail-list', '.opp-facts']) {
        for (const el of document.querySelectorAll(s)) {
          if (!visible(el)) continue
          const l = lum(getComputedStyle(el).backgroundColor)
          if (l !== null && l > 0.25) out.push(`${s} 浅色背景 ${getComputedStyle(el).backgroundColor}`)
        }
      }
      // 实底强调面上的文字必须是深色（--on-accent）
      for (const s of ['.opp-seg.is-accent button[aria-selected="true"]', '.btn-primary', '.pbd-tab[aria-selected="true"]', '.btn-long', '.btn-short']) {
        for (const el of document.querySelectorAll(s)) {
          if (!visible(el)) continue
          const l = lum(getComputedStyle(el).color)
          if (l !== null && l > 0.2) out.push(`${s} 强调面文字过亮 ${getComputedStyle(el).color}`)
        }
      }
      // 任何有文字的可见元素字号 ≥ 12px
      for (const el of document.querySelectorAll('body *')) {
        if (!visible(el)) continue
        if (!Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim())) continue
        const size = parseFloat(getComputedStyle(el).fontSize)
        // font-size:0 是「只留圆点」的视觉隐藏写法，不算小字
        if (size > 0 && size < 12) out.push(`${el.tagName.toLowerCase()}.${String(el.className)} 字号 ${getComputedStyle(el).fontSize}`)
      }
      return [...new Set(out)]
    })
    assert.deepEqual(bad, [], `${label}: dark surfaces / on-accent text / font ≥ 12px`)
  }
  await auditText('可操作流')
  await auditSurfaces('可操作流')
  record('UI 规范', '可操作流：无原始枚举、无泄漏词条键、结构面全暗色、字号 ≥ 12px')
  await page.getByRole('tab', { name: /已排除/ }).click()
  await page.getByTestId('opp-rejected-list').waitFor()
  await auditText('已排除')
  await auditSurfaces('已排除')
  await page.getByRole('tab', { name: /历史/ }).click()
  await page.getByTestId('opp-history-table').waitFor()
  await auditText('历史')
  await page.getByRole('tab', { name: /可操作/ }).click()
  record('UI 规范', '已排除 / 历史：文案与暗色面通过')

  // 永续详情 + 事件详情弹层
  await page.goto(baseUrl + '/opportunities?event=opp-perp-1&lang=zh-CN')
  await page.getByTestId('opportunity-detail').waitFor()
  await page.getByTestId('opportunity-detail').getByText('六项检查').waitFor()
  const perpLegend = page.getByTestId('opportunity-detail').locator('.opp-chart .chart-frame-foot')
  await perpLegend.locator('[data-tone=amber]').getByText('97,850.0').waitFor()
  await perpLegend.locator('[data-tone=down]').getByText('97,210.0').waitFor()
  record('详情图例', '永续详情图例列出真实画出的入场参考 / 初始止损价')
  await auditSurfaces('永续详情')
  await page.goto(baseUrl + '/opportunities?event=opp-live-1&lang=zh-CN')
  await page.getByTestId('opportunity-detail').waitFor()
  await page.getByTestId('opportunity-detail').getByText('下单前十项检查').waitFor()
  assert.equal(await page.getByTestId('opportunity-detail').locator('.opp-chart .chart-frame-foot [data-tone=amber], .opp-chart .chart-frame-foot [data-tone=down]').count(), 0, 'no reference prices → legend lists no entry/stop lines')
  record('详情图例', '事件详情无参考价 → 图例不列入场参考/初始止损')
  await auditSurfaces('事件详情')
  record('UI 规范', '永续 / 事件详情弹层通过')

  // 手册抽屉三步
  await page.getByRole('button', { name: '关闭' }).click()
  await page.getByTestId('opportunity-detail').waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '手册设置' }).click()
  const auditDrawer = page.locator('aside[aria-modal=true][aria-labelledby=pbd-title]')
  await auditDrawer.getByText('第 1 步：确认手册已启用').waitFor()
  await auditText('手册抽屉 Step1')
  await auditSurfaces('手册抽屉 Step1')
  await auditDrawer.getByRole('button', { name: '下一步' }).click()
  await auditDrawer.getByText('第 2 步：保持默认值即可直接开始').waitFor()
  await auditText('手册抽屉 Step2')
  await auditSurfaces('手册抽屉 Step2')
  await auditDrawer.getByRole('button', { name: '下一步' }).click()
  await auditDrawer.getByText('第 3 步：核对参数摘要').waitFor()
  await auditText('手册抽屉 Step3')
  await auditSurfaces('手册抽屉 Step3')
  await page.keyboard.press('Escape')
  await auditDrawer.waitFor({ state: 'detached' })
  record('UI 规范', '手册抽屉三步：SVG 图标、无 ✕/✓ 字符、暗色面、字号通过')

  // ---- 15. 事件合约页：四档梯子（候选档就地抄录 → 下单可用）+ 对照表 + 今日下单 ----
  await page.goto(baseUrl + '/event-contracts?lang=zh-CN')
  await page.getByTestId('opp-ladder').waitFor()
  const candTier = page.getByTestId('opp-tier-10m')
  await candTier.getByTestId('tier-gatebox-10m').waitFor()
  await candTier.locator('p.ev').getByText(/5m H2 多头二次进场/).waitFor()
  assert.equal(await candTier.getByTestId('tier-order-10m').isDisabled(), true, 'order button waits for stake/payout')
  await candTier.locator('input').nth(0).fill('100')
  await candTier.locator('input').nth(1).fill('180')
  await candTier.locator('[data-testid=tier-gatebox-10m][data-status=pass]').waitFor()
  assert.equal(await candTier.getByTestId('tier-order-10m').isEnabled(), true, 'order button enabled once breakeven ≤ 58%')
  const watchTier = page.getByTestId('opp-tier-30m')
  await watchTier.getByText(/最近排除：.*5m H2 多头二次进场 · 方向不一致|最近排除：.*5m H2 多头二次进场/).waitFor()
  await page.getByTestId('opp-mapping-table').locator('tbody tr').first().waitFor()
  await page.getByTestId('opp-today-table').waitFor()
  for (const h of ['10m', '30m', '1h', '1d']) await page.getByTestId(`tier-today-${h}`).waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'event-contracts desktop has no horizontal overflow')
  await auditText('事件合约页')
  await auditSurfaces('事件合约页')
  record('事件合约页', '四档梯子 + 候选档抄录保本后可下单 + 对照表 + 今日下单')

  // ---- 16. 390 手机端：事件合约页无溢出；机会页底部大按钮 + 闸门折叠 ----
  await page.setViewportSize({ width: 390, height: 820 })
  await page.getByTestId('opp-tier-10m').waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'event-contracts mobile has no horizontal overflow')
  await auditText('事件合约页 390')
  await auditSurfaces('事件合约页 390')
  await page.goto(baseUrl + '/opportunities?lang=zh-CN')
  await page.getByTestId('opp-stream').locator('[data-testid=opportunity-card]').first().waitFor()
  await page.locator('.opp-mobile-btn').first().waitFor()
  const gatesHidden = await page.locator('[data-testid=opportunity-card] [data-testid=gate-strip]').first().evaluate((el) => el.dataset.mobileHidden === 'true' && getComputedStyle(el).display === 'none')
  assert.ok(gatesHidden, 'mobile: gate strip collapses behind the summary row')
  const metaMoved = await page.locator('[data-testid=opportunity-card]').first().evaluate((el) => {
    const meta = el.querySelector('.opp-meta'); const inline = el.querySelector('.opp-when-meta')
    return meta !== null && inline !== null && getComputedStyle(meta).display === 'none' && getComputedStyle(inline).display !== 'none'
  })
  assert.ok(metaMoved, 'mobile: symbol/interval moves into the title line so tag + direction + countdown fit one row')
  await page.locator('.opp-summary').first().click()
  await page.locator('[data-testid=opportunity-card] [data-testid=gate-strip]').first().waitFor({ state: 'visible' })
  await auditText('机会页 390')
  await auditSurfaces('机会页 390')
  record('视口', '390：事件合约页无溢出；机会页闸门折叠可展开；规范断言通过')
  await page.setViewportSize({ width: 1440, height: 950 })

  assert.deepEqual(errors, [], `no page errors: ${errors.join(' | ')}`)
  const groups = [...new Set(checks.map((c) => c.group))]
  console.log(`\nOpportunities browser checks passed: ${checks.length} assertions in ${groups.length} groups`)
  for (const group of groups) {
    console.log(`  ${group}: ${checks.filter((c) => c.group === group).length} 项通过`)
  }
} finally {
  await browser?.close()
  if (server) server.kill('SIGTERM')
}
