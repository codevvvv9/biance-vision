/**
 * K 线外壳（ChartFrame）浏览器回归：全站六处 K 线共用一个外壳，右上角放大进专注浮层。
 * 断言：
 *  - 六处内嵌渲染：图例行读数、放大按钮（桌面 28px / 触屏 44px）、图区高度
 *  - 放大：浮层盖满视口、图表挂载节点是同一个 DOM（不重挂载）、焦点进入浮层、图例行出现 Esc 提示
 *  - 退出：Esc（或收起按钮）后浮层隐藏、节点回到原位、焦点归还放大按钮
 *  - 从机会详情弹层里放大：Esc 只退放大，弹层仍打开（层叠焦点钩子）
 *  - 放大 / 收起后坐标轴画布背衬尺寸与 CSS 一致（klinecharts 9.8 在 Chrome 下的 y 轴画布尺寸回归）
 * 运行：pnpm chart:ui-check（CHART_UI_URL 可指向已有 vite）
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { chromium, launchOptions } from './workbench-harness.mjs'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const baseUrl = (process.env.CHART_UI_URL || 'http://127.0.0.1:17939').replace(/\/$/, '')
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
    detached: true,
  })
  for (let attempt = 0; attempt < 160; attempt++) {
    if (await reachable()) return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Vite did not start at ${baseUrl}`)
}

// ---- 受控接口夹具（演示数据，形状与各页契约一致） ----
const now = Date.now()
const TF = 300_000
const INTERVAL_MS = { '1m': 60_000, '5m': TF, '10m': 600_000, '15m': 900_000, '1h': 3_600_000, '4h': 14_400_000, '1d': 86_400_000 }
/** 确定性随机游走：先跌后涨，末根收在 97,912.4 */
const gen = (tf, n, endAt, seed = 20261228) => {
  let s = seed
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296)
  const out = []
  let c = 95400
  for (let i = 0; i < n; i++) {
    const ph = Math.sin(i / 9) * 22 + Math.sin(i / 3.1) * 8
    const o = c
    const cl = o + ph + (rnd() - 0.5) * 70
    const hi = Math.max(o, cl) + rnd() * 22
    const lo = Math.min(o, cl) - rnd() * 22
    const ot = endAt - (n - i) * tf
    out.push({ openTime: ot, closeTime: ot + tf - 1, open: o, close: cl, low: lo, high: hi, volume: 80 + Math.round(rnd() * 90) })
    c = cl
  }
  const k = 97912.4 / out[n - 1].close
  for (const b of out) for (const f of ['open', 'close', 'low', 'high']) b[f] = Math.round(b[f] * k * 10) / 10
  return out
}
const endAt5 = Math.floor(now / TF) * TF
const openTime = endAt5 - TF
const closeTime = openTime + TF - 1
const serveKlines = (url) => {
  const tf = INTERVAL_MS[url.searchParams.get('interval')] ?? TF
  const n = Math.min(Number(url.searchParams.get('limit')) || 300, 600)
  return gen(tf, n, Math.floor(now / tf) * tf).map((b) => ({ time: b.openTime, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume, closed: true }))
}
const serveRows = (url) => {
  const tf = INTERVAL_MS[url.searchParams.get('interval')] ?? TF
  return gen(tf, 300, Math.floor(now / tf) * tf).map((b) => ({ openTime: b.openTime, closeTime: b.closeTime, open: String(b.open), high: String(b.high), low: String(b.low), close: String(b.close), volume: String(b.volume), quoteVolume: '7680000', isClosed: true }))
}
const step = (gate, status) => ({ gate, status, vetoes: [], evidence: {} })
const report = { playbookId: 'event-contract', kind: 'H2', interval: '5m', direction: 'bull', openTime, closeTime, ref: { entry: 97920.5, stop: 97400 }, legRatio: { method: 'hl_ref', available: true, recentLeg: 412, prevLeg: 572, ratio: 0.72 }, steps: [step('vetoes', 'pass'), step('alignment', 'pass'), step('mapping', 'pass'), step('threshold', 'pending_input')], passed: true, canTake: false, outcome: { horizon: '10m', side: 'Higher' }, plan: null, expiresAt: null }
const opportunity = { id: 'chart-1', playbookId: 'event-contract', marketType: 'usdm_perp', symbol: 'BTCUSDT', interval: '5m', openTime, closeTime, knownAt: closeTime + 9000, kind: 'H2', grade: 'main', direction: 'bull', status: 'active', expiresAt: null, notified: true, muteReason: null, createdAt: closeTime + 41000, report }
const membership = { managed: true, status: 'active', current: null, upcoming: [], usedToday: 0, remainingToday: 100, nextResetAt: now + 86400000, serverTime: now, refresh: { userSeconds: 60, revision: 1 }, contacts: { telegram: '', email: '' }, access: { research: { allowed: true, source: 'membership', reason: null }, opportunities: { allowed: true, source: 'membership', reason: null } } }
const firstOpen = Math.floor(now / 900_000) * 900_000 - 900_000
const conditions = { name: '确认双顶', symbol: 'BTCUSDT', marketType: 'usdm_perp', intervals: ['15m'], alwaysIn: ['bull'], structure: [], signals: ['double_top', 'h2'], swingK: 3 }
const structureEvent = { id: 'chart-hit', ruleId: 'test-rule', rule: conditions, interval: '15m', openTime: firstOpen, knownAt: firstOpen + 900_000, triggeredAt: now - 500_000, close: '97912.4', alwaysIn: 'bull', structure: 'neutral', matchedSignals: ['H2', 'TLB_BULL'], swingK: 3, engineVersion: 'test-engine', delivery: 'sent' }
const run = (id) => ({ id, status: 'published', product: 'perp', symbol: 'BTCUSDT', marketType: 'usdm_perp', horizon: '1h', asOf: now - TF, createdAt: now - TF, snapshotId: 'snapshot-' + id, ruleVersion: 'rules-1', configVersion: 'cfg-1' })

const checks = []
const record = (group, name) => {
  checks.push({ group, name })
  console.log(`  ✔ [${group}] ${name}`)
}
const errors = []

async function makePage(browser, { viewport, mobile = false }) {
  const context = await browser.newContext({ viewport, locale: 'zh-CN', reducedMotion: 'reduce', isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 2 })
  await context.addInitScript(() => {
    localStorage.setItem('app-lang', 'zh-CN')
    sessionStorage.setItem('bv.research.autorun.session.v1', '1')
    window.Notification = class { static permission = 'denied' }
    class FakeWebSocket { static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3; constructor() { this.readyState = 1 } send() {} close() { this.readyState = 3 } }
    window.WebSocket = FakeWebSocket
  })
  await context.route('**/api/**', async (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const p = url.pathname
    const m = req.method()
    const json = (body, status = 200) => route.fulfill({ json: body, status })
    if (p === '/api/auth/me') return json({ user: { username: 'chart-fixture', role: 'user' } })
    if (p === '/api/auth/csrf') return json({ token: 'fixture' })
    if (p === '/api/users/me/membership') return json(membership)
    if (p === '/api/alerts/history' || p === '/api/alerts/structure/history') return json({ history: p.includes('structure') ? [structureEvent] : [] })
    if (p === '/api/alerts/structure/options') return json({ series: [{ marketType: 'usdm_perp', symbol: 'BTCUSDT', interval: '15m' }] })
    if (p === '/api/alerts/structure/settings') return json({ settings: { provider: null, status: 'unconfigured' } })
    if (p === '/api/alerts/structure') return json({ rules: [] })
    if (p.startsWith('/api/alerts/structure/history/')) return json({ event: structureEvent })
    if (p === '/api/alerts' && m === 'GET') return json({ rules: [] })
    if (p === '/api/settings') return json({ settings: { webhookUrl: '' } })
    if (p === '/api/klines') return json({ klines: serveKlines(url) })
    if (p.endsWith('/candles') || p === '/api/market/candles') return json({ snapshot: true, candles: serveRows(url), klines: serveKlines(url) })
    if (p === '/api/market/symbols') return json({ symbols: ['BTCUSDT', 'ETHUSDT'] })
    if (p === '/api/portfolio') return json({ positions: [] })
    if (p === '/api/event-quotes') return json({ quotes: [], evaluations: [] })
    if (p === '/api/research/runs' && m === 'GET') return json({ runs: [run('run-chart')] })
    if (p.startsWith('/api/research/runs/') && m === 'GET' && !/\/(result|candles|evidence|events)$/.test(p)) return json({ run: run(p.split('/')[4]), steps: [{ step: 'retrieve', status: 'completed' }] })
    if (p === '/api/conversations' && m === 'GET') return json({ conversations: [{ id: 'conv-chart', title: 'BTC 当前结构', updatedAt: now, context: { product: 'perp', marketType: 'usdm_perp', symbol: 'BTCUSDT', horizon: '1h', positionId: '', quoteId: '' } }] })
    if (p.endsWith('/messages')) return json({ messages: [{ id: 'm1', role: 'user', content: 'BTC 当前是什么结构？', runId: null, card: null }, { id: 'm2', role: 'assistant', content: '研究结果如下。', runId: 'run-chart', card: null }] })
    if (p.endsWith('/result')) return json({ result: { schemaVersion: 2, decision: 'wait', side: null, probability: null, unavailableCode: 'model_not_published', reasons: ['等待结构确认'], evidenceQuality: 'partial', missingInputs: [], claims: [], scenarios: [], payload: { kind: 'perp' } } })
    if (p.endsWith('/evidence')) return json({ evidence: [], structures: [] })
    if (p.endsWith('/events')) return route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' })
    if (p === '/api/ai/status' || p === '/api/ai/settings') return json({ configured: false, enabled: false, model: 'fixture-model' })
    if (p === '/api/ai/memories') return json({ memories: [] })
    if (p === '/api/config/research-ui') return json({ chatInput: { scenes: {} } })
    if (p === '/api/opportunities/playbooks') return json({ playbooks: [], settings: [] })
    if (p === '/api/opportunities' && m === 'GET') {
      if (url.searchParams.has('status') || url.searchParams.has('since')) return json({ opportunities: [] })
      return json({ opportunities: [{ ...opportunity, expiresAt: Date.now() + 84_000, report: { ...report, expiresAt: Date.now() + 84_000 } }], next: null, meta: { discipline: {}, monitor: { checkedAt: Date.now(), series: [] } } })
    }
    const detail = p.match(/^\/api\/opportunities\/([^/]+)$/)
    if (detail) return json({ opportunity })
    return json({})
  })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error' && !message.text().includes('websocket')) errors.push(message.text()) })
  return page
}

/** 画布背衬与 CSS 尺寸是否一致（DPR 整数倍）：放大 / 收起后坐标轴发糊的回归 */
const canvasSync = (page, scope) => page.evaluate((sel) => {
  const host = document.querySelector(sel)
  if (!host) return 'missing host'
  const dpr = window.devicePixelRatio
  const bad = [...host.querySelectorAll('canvas')].filter((c) => {
    const w = parseFloat(c.style.width)
    const h = parseFloat(c.style.height)
    if (!(w > 0) || !(h > 0)) return true
    return Math.abs(c.width - w * dpr) > 1 || Math.abs(c.height - h * dpr) > 1
  })
  return bad.length === 0 ? 'ok' : `${bad.length} canvas(es) out of sync, e.g. ${bad[0].width}x${bad[0].height}@${bad[0].style.width}x${bad[0].style.height} dpr ${dpr}`
}, scope)

/**
 * CI 慢机上 klinecharts 搬入浮层后的 ResizeObserver 重绘可能晚于固定等待
 * （结构预警详情页组件最多，只有它在 GitHub runner 上偶发「y-axis sizing」；
 * 本地 dev 从不复现）。把固定等待 + 单次快照改成轮询等待同步（5 秒上限），
 * 超时才让断言拿到真实偏差——时序竞态变确定性（PR#96 同一手法）。
 */
const waitCanvasSync = async (page, scope, timeoutMs = 5000) => {
  const deadline = Date.now() + timeoutMs
  let last = 'not run'
  while (Date.now() < deadline) {
    last = await canvasSync(page, scope)
    if (last === 'ok') return last
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  return last
}

/** 放大 → 断言 → 退出 → 断言 */
async function exercise(browser, { path, ready, frame, name, viewport, mobile = false, closeWithButton = false, prepare }) {
  const page = await makePage(browser, { viewport, mobile })
  await page.goto(baseUrl + path)
  // 有的页面要先打开抽屉 / 切到图表页签才挂载 K 线
  if (prepare) await prepare(page)
  await page.locator(frame).locator('canvas').first().waitFor()
  await page.waitForTimeout(600)
  // CI 慢机首屏 resize 同样可能滞后：内嵌断言前先把同步等稳（同 expanded/exit 的轮询策略）
  await waitCanvasSync(page, `${frame} .chart-host`)
  const frameEl = page.locator(frame).first()
  const expand = frameEl.locator('[data-testid=chart-expand]')
  assert.equal(await expand.getAttribute('aria-label'), '放大 K 线', `${name}: expand button has an accessible label`)
  const btn = await expand.evaluate((el) => { const b = el.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) } })
  const min = mobile ? 44 : 28
  assert.ok(btn.w >= min && btn.h >= min, `${name}: expand button is ${min}px+ (got ${JSON.stringify(btn)})`)
  const readout = (await frameEl.locator('[data-testid=chart-readout]').first().innerText()).replace(/\s+/g, ' ')
  assert.match(readout, /C\s*97,912\.40/, `${name}: legend readout shows the latest close`)
  assert.equal(await canvasSync(page, '.chart-frame:not([data-expanded=true]) .chart-host'), 'ok', `${name}: inline canvases match their CSS size`)
  record('内嵌', `${name}：读数 ${readout.slice(0, 48)}… · 放大按钮 ${btn.w}px`)

  const hostHandle = await page.locator('.chart-host').elementHandle()
  await expand.click()
  const focus = page.locator('[data-testid=chart-focus]')
  await focus.waitFor({ state: 'visible' })
  await page.waitForTimeout(600)
  assert.equal(await page.evaluate((h) => document.querySelector('[data-testid=chart-focus-body] .chart-host') === h, hostHandle), true, `${name}: expanded chart is the same DOM node (moved, not remounted)`)
  const box = await focus.evaluate((el) => { const b = el.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) } })
  assert.equal(box.w, viewport.width, `${name}: overlay spans the viewport width`)
  assert.equal(box.h, viewport.height, `${name}: overlay spans the viewport height`)
  assert.ok(await page.evaluate(() => document.activeElement?.getAttribute('data-testid') === 'chart-focus'), `${name}: focus moves into the overlay`)
  assert.match((await focus.locator('.chart-frame-hint').innerText()).replace(/\s+/g, ''), /Esc/, `${name}: overlay shows the Esc hint`)
  assert.equal(await waitCanvasSync(page, '[data-testid=chart-focus-body] .chart-host'), 'ok', `${name}: expanded canvases match their CSS size (y-axis sizing regression)`)
  const focusBody = await focus.locator('.chart-focus-body').evaluate((el) => Math.round(el.getBoundingClientRect().height))
  record('放大', `${name}：浮层 ${box.w}×${box.h}，图区高 ${focusBody}px，同一节点搬入`)

  if (closeWithButton) await focus.locator('[data-testid=chart-collapse]').click()
  else await page.keyboard.press('Escape')
  await page.waitForTimeout(600)
  assert.equal(await focus.evaluate((el) => getComputedStyle(el).visibility), 'hidden', `${name}: overlay hidden after exit`)
  assert.equal(await page.evaluate((h) => h.isConnected && h.closest('[data-testid=chart-focus]') === null, hostHandle), true, `${name}: chart node returned to its inline slot`)
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'chart-expand', `${name}: focus returns to the expand button`)
  assert.equal(await waitCanvasSync(page, '.chart-frame:not([data-expanded=true]) .chart-host'), 'ok', `${name}: canvases back in sync after exit`)
  record('退出', `${name}：${closeWithButton ? '收起按钮' : 'Esc'} 退出，节点回原位，焦点归还`)
  return page
}

let browser
try {
  await ensureServer()
  browser = await chromium.launch(launchOptions)
  const desktop = { width: 1440, height: 900 }
  const phone = { width: 390, height: 844 }

  // 六处：大盘 / 价格行为 / 研究旧版 / 工作台抽屉 / 结构预警详情（机会详情单独一组）
  await exercise(browser, { path: '/dashboard?lang=zh-CN', frame: '.dash-kline-frame', name: '大盘总览', viewport: desktop })
  await exercise(browser, { path: '/brooks?lang=zh-CN', frame: '.brooks-chart-frame', name: '价格行为', viewport: desktop })
  await exercise(browser, { path: '/research?ui=legacy&lang=zh-CN', frame: '.research-chart-frame', name: '研究 · 旧版', viewport: desktop })
  await exercise(browser, { path: '/alerts?tab=structure&marketType=usdm_perp&symbol=BTCUSDT&event=chart-hit&lang=zh-CN', frame: '.structure-alert-chart', name: '结构预警详情', viewport: desktop })
  await exercise(browser, {
    path: '/research?ui=dev&conversation=conv-chart&run=run-chart&lang=zh-CN',
    frame: '.wb-chart-frame',
    name: '研究 · 工作台抽屉',
    viewport: desktop,
    closeWithButton: true,
    prepare: async (page) => {
      await page.waitForTimeout(800)
      await page.evaluate(() => { const b = document.querySelector('.wb-mobile-views button'); if (b) b.click() })
      await page.waitForTimeout(400)
      await page.locator('.wb-detail-tabs button').nth(1).evaluate((el) => el.click()).catch(() => {})
    },
  })

  // 机会详情弹层：Esc 先退放大、弹层保留；再按一次才关弹层
  {
    const page = await exercise(browser, { path: '/opportunities?event=chart-1&lang=zh-CN', frame: '.opp-chart', name: '机会详情弹层', viewport: desktop })
    assert.equal(await page.getByTestId('opportunity-detail').count(), 1, 'opportunity modal stays open after Esc exits the enlarged chart')
    record('层叠', '机会详情弹层：Esc 只退放大，弹层保留')
    await page.keyboard.press('Escape')
    await page.waitForTimeout(300)
    assert.equal(await page.getByTestId('opportunity-detail').count(), 0, 'second Esc closes the modal')
    record('层叠', '机会详情弹层：再按 Esc 才关弹层')
    await page.context().close()
  }
  // 手机：触屏放大按钮 44px；放大态头与图例行不换行成三行
  await exercise(browser, { path: '/opportunities?event=chart-1&lang=zh-CN', frame: '.opp-chart', name: '手机 · 机会详情弹层', viewport: phone, mobile: true })
  await exercise(browser, { path: '/brooks?lang=zh-CN', frame: '.brooks-chart-frame', name: '手机 · 价格行为', viewport: phone, mobile: true })

  assert.deepEqual(errors, [], `no page errors: ${errors.join(' | ')}`)
  record('稳定', '全程无页面错误')
} finally {
  await browser?.close()
  if (server) { try { process.kill(-server.pid) } catch { /* noop */ } }
}
console.log(`\n==== chart:ui-check 通过：${checks.length} 项 ====`)
