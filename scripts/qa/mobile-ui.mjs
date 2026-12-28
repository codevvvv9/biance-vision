import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { chromium, launchOptions, outputDir } from './workbench-harness.mjs'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const baseUrl = (process.env.MOBILE_URL || 'http://127.0.0.1:17834').replace(/\/$/, '')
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
  server = spawn('pnpm', ['--filter', 'biance-vision-web', 'exec', 'vite', '--host', '127.0.0.1', '--port', '17834', '--strictPort'], {
    cwd: repoRoot,
    stdio: 'ignore',
  })
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await reachable()) return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`Vite did not start at ${baseUrl}`)
}

const now = Date.now()
const alertState = { history: [] }
const bars = Array.from({ length: 180 }, (_, index) => {
  const open = 60000 + index * 8 + (index % 12 < 8 ? (index % 12) * 30 : (12 - (index % 12)) * -50)
  return {
    time: now - (180 - index) * 900000,
    open,
    high: open + 25,
    low: open - 20,
    close: open + 8,
    volume: 100 + index,
    closed: true,
  }
})
const membership = {
  managed: true,
  status: 'active',
  current: {
    id: 'mobile-grant',
    planId: 'monthly',
    versionId: 'mobile-version',
    revision: 1,
    name: '月付会员',
    nameEn: 'Monthly',
    startsAt: now - 86400000,
    endsAt: now + 30 * 86400000,
    dailyLimit: 100,
    requestsPerMinute: 6,
    features: { chat: true, research: true, translate: true },
  },
  upcoming: [],
  usedToday: 0,
  remainingToday: 100,
  nextResetAt: now + 86400000,
  serverTime: now,
  refresh: { userSeconds: 60, revision: 1 },
  contacts: { telegram: '', email: '' },
  access: { research: { allowed: true, source: 'membership', reason: null } },
}
const rule = {
  id: 'mobile-rule',
  symbol: 'BTCUSDT',
  type: 'price_above',
  value: 65000,
  note: '手机预警规则',
  enabled: true,
  createdAt: now - 10000,
  lastTriggeredAt: null,
  armed: true,
}

async function createPage(browser, authed = true, native = true, { language = 'zh-CN', membershipData = membership, membershipStatus = 200 } = {}) {
  const context = await browser.newContext({
    viewport: { width: 360, height: 800 },
    isMobile: true,
    hasTouch: true,
    locale: 'zh-CN',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(({ native, language }) => {
    localStorage.setItem('app-lang', language)
    sessionStorage.setItem('bv.research.autorun.session.v1', '1')
    window.__wsInstances = []
    window.__nativeNotifications = []
    if (native) {
      window.JsBridge = {
        isApp: () => true,
        areNotificationsEnabled: () => true,
        showNotification: (id, title, body, symbol) => {
          window.__nativeNotifications.push({ id, title, body, symbol })
        },
      }
    }
    window.Notification = class { static permission = 'denied' }
    class FakeWebSocket {
      static CONNECTING = 0
      static OPEN = 1
      static CLOSING = 2
      static CLOSED = 3
      constructor(url) {
        this.url = url
        this.readyState = 0
        window.__wsInstances.push(this)
        setTimeout(() => {
          this.readyState = 1
          this.onopen?.({})
          this.onmessage?.({
            data: JSON.stringify({
              type: 'market',
              tickers: [
                { s: 'BTCUSDT', c: '65100', P: '2.50', h: '65500', l: '63000', q: '1200000000' },
                { s: 'ETHUSDT', c: '3500', P: '1.20', h: '3600', l: '3300', q: '800000000' },
              ],
              stats: { up: 1, down: 1, totalQuoteVolume: 2000000000 },
            }),
          })
        }, 10)
      }
      send() {}
      close() {
        this.readyState = 3
        this.onclose?.({})
      }
    }
    window.WebSocket = FakeWebSocket
  }, { native, language })
  await page.route('**/api/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const method = request.method()
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    if (path === '/api/auth/me') return authed ? json({ user: { username: 'mobile-user', role: 'user' } }) : json({ message: '未登录' }, 401)
    if (path === '/api/users/me/membership') return json(membershipData, membershipStatus)
    if (path === '/api/alerts/history') return json({ history: alertState.history })
    if (path === '/api/alerts' && method === 'GET') return json({ rules: [rule] })
    if (path === '/api/settings') return json({ settings: { webhookUrl: '' } })
    if (path === '/api/klines') return json({ klines: bars })
    if (path === '/api/market/candles') {
      return json({
        snapshot: true,
        candles: bars.map((bar) => ({
          openTime: bar.time,
          closeTime: bar.time + 899999,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
          volume: bar.volume,
          isClosed: true,
        })),
      })
    }
    if (path === '/api/market/symbols') return json({ symbols: ['BTCUSDT', 'ETHUSDT'] })
    if (path === '/api/portfolio') return json({ positions: [] })
    if (path === '/api/event-quotes') return json({ quotes: [], evaluations: [] })
    if (path === '/api/research/runs' && method === 'GET') return json({ runs: [] })
    if (path === '/api/conversations' && method === 'GET') return json({ conversations: [] })
    if (path.endsWith('/messages')) return json({ messages: [] })
    if (path === '/api/ai/status') return json({ configured: true, model: 'fixture-model' })
    if (path === '/api/ai/memories') return json({ memories: [] })
    if (path === '/api/config/research-ui') return json({ chatInput: { scenes: {} } })
    return json({})
  })
  return { context, page, errors }
}

async function assertFits(page, label) {
  await page.waitForTimeout(180)
  const dimensions = await page.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }))
  assert.ok(dimensions.content <= dimensions.viewport + 1, `${label}: horizontal overflow ${dimensions.content} > ${dimensions.viewport}`)
}

async function assertTouchTargets(page, selector, label) {
  const targets = page.locator(selector)
  const count = await targets.count()
  assert.ok(count > 0, `${label}: no targets matched ${selector}`)
  for (let index = 0; index < count; index++) {
    const target = targets.nth(index)
    if (!await target.isVisible()) continue
    const box = await target.boundingBox()
    assert.ok(box, `${label}: target ${index} has no box`)
    assert.ok(box.width >= 44 && box.height >= 44, `${label}: target ${index} is ${box.width}x${box.height}, expected at least 44x44`)
  }
}

async function assertEditableFont(page, label) {
  const undersized = await page.locator('textarea, input:not([type="hidden"], [type="checkbox"], [type="radio"], [type="file"], [type="button"], [type="submit"], [type="range"]), select').evaluateAll(elements => elements.flatMap(element => {
    if (element.getClientRects().length === 0 || getComputedStyle(element).visibility === 'hidden') return []
    const fontSize = Number.parseFloat(getComputedStyle(element).fontSize)
    return fontSize + 0.01 >= 16 ? [] : [`${element.tagName.toLowerCase()}.${element.className}: ${fontSize}px`]
  }))
  assert.deepEqual(undersized, [], `${label}: every editable control must be at least 16px`)
}

async function visit(page, path, readySelector) {
  await page.goto(`${baseUrl}${path}`)
  await page.locator(readySelector).first().waitFor()
}

await ensureServer()
const browser = await chromium.launch(launchOptions)
const errorGroups = []
try {
  {
    const { context, page, errors } = await createPage(browser, false)
    errorGroups.push(errors)
    await visit(page, '/login', '.auth-form-pane')
    const viewport = await page.locator('meta[name="viewport"]').getAttribute('content')
    assert.ok(viewport?.includes('viewport-fit=cover'), 'viewport must opt into safe-area insets')
    await assertFits(page, 'login')
    await page.screenshot({ path: `${outputDir}/mobile-login.png`, fullPage: true })
    await context.close()
  }

  const { context, page, errors } = await createPage(browser)
  errorGroups.push(errors)
  const sizes = [
    { width: 320, height: 740 },
    { width: 360, height: 800 },
    { width: 412, height: 915 },
    { width: 844, height: 390 },
  ]
  const routes = [
    ['/dashboard', '.market-panel'],
    ['/brooks', '.brooks-chart-wrap'],
    ['/alerts', '.alert-form'],
    ['/movers', '.mover-table'],
    ['/research?ui=legacy', '.research-mobile-tabs'],
    ['/research?ui=dev', '.workbench'],
  ]
  for (const [path, ready] of routes) {
    await visit(page, path, ready)
    await assertEditableFont(page, path)
    for (const size of sizes) {
      await page.setViewportSize(size)
      await assertFits(page, `${path} at ${size.width}x${size.height}`)
    }
    await page.setViewportSize({ width: 360, height: 800 })
    await page.screenshot({ path: `${outputDir}/mobile-${path.split('?')[0].slice(1)}.png`, animations: 'disabled', timeout: 20000 })
  }

  await visit(page, '/dashboard', '.market-panel')
  await page.setViewportSize({ width: 320, height: 740 })
  const headerLayout = await page.locator('.header').evaluate((header) => ({
    height: header.getBoundingClientRect().height,
    headerBottom: header.getBoundingClientRect().bottom,
    navBottom: header.querySelector('.nav').getBoundingClientRect().bottom,
  }))
  assert.ok(headerLayout.height <= 104 && headerLayout.navBottom <= headerLayout.headerBottom + 1, `mobile header must stay within its two explicit rows: ${JSON.stringify(headerLayout)}`)
  await assertTouchTargets(page, '.header .icon-btn', 'dashboard header')
  assert.equal(await page.locator('.dash-grid').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length), 1, 'dashboard must collapse to one column on phones')
  await page.setViewportSize({ width: 360, height: 800 })
  const tableRegion = page.locator('.table-wrap').first()
  assert.equal(await tableRegion.getAttribute('tabindex'), '0', 'scrollable market table must be keyboard focusable')
  assert.equal(await tableRegion.getAttribute('role'), 'region')

  await visit(page, '/alerts', '.alert-form')
  await page.locator('[data-testid="alert-rule-cards"]').waitFor()
  const switchBox = await page.locator('.alert-rule-card .switch').first().boundingBox()
  assert.ok(switchBox && switchBox.width >= 44 && switchBox.height >= 44, 'switch hit target must be its real 44px box, not overlapping pseudo-element hit area')
  await page.locator('.help-dot').click()
  assert.equal(await page.locator('.modal').evaluate((element) => element.contains(document.activeElement)), true, 'alert help must receive focus')
  await page.keyboard.press('Escape')
  assert.equal(await page.locator('.help-dot').evaluate((element) => element === document.activeElement), true, 'alert help must restore trigger focus')
  await visit(page, '/brooks', '.brooks-sig-chip')
  await page.locator('.brooks-sig-chip').first().click()
  await page.locator('.brooks-term-pop').first().waitFor()
  const tooltipPortal = await page.locator('.brooks-term-pop').first().evaluate((element) => ({
    portal: element.parentElement === document.body,
    box: element.getBoundingClientRect().toJSON(),
    viewport: { width: innerWidth, height: innerHeight },
  }))
  assert.ok(tooltipPortal.portal, 'Brooks tooltip must portal to body to escape scroll clipping')
  assert.ok(tooltipPortal.box.x >= 0 && tooltipPortal.box.y >= 0 && tooltipPortal.box.right <= tooltipPortal.viewport.width && tooltipPortal.box.bottom <= tooltipPortal.viewport.height, 'Brooks tooltip must stay inside the viewport')
  await page.locator('.brooks-sig-chip').first().click()
  assert.equal(await page.locator('.brooks-term-pop').count(), 0, 'second chip click must close its tooltip')
  await visit(page, '/movers', '.mover-table')
  assert.equal(await page.locator('.mover-table').getAttribute('tabindex'), '0')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForFunction(() => document.querySelector('.mover-table').getAttribute('tabindex') === null)
  assert.equal(await page.locator('.mover-table').getAttribute('tabindex'), null, 'non-overflowing movers table must not add a tab stop')
  assert.equal(await page.locator('.mover-table').getAttribute('role'), null)
  await page.setViewportSize({ width: 1100, height: 1000 })
  await visit(page, '/dashboard', '.market-panel')
  assert.equal(await page.locator('.table-wrap').first().evaluate(element => element.scrollWidth <= element.clientWidth + 1), true, 'wide market table fixture must have no horizontal overflow')
  await page.waitForFunction(() => document.querySelector('.table-wrap').getAttribute('tabindex') === null)
  assert.equal(await page.locator('.table-wrap').first().getAttribute('tabindex'), null, 'non-overflowing market table must not add a tab stop')
  assert.equal(await page.locator('.table-wrap').first().getAttribute('role'), null)
  await page.setViewportSize({ width: 360, height: 800 })

  await visit(page, '/research?ui=legacy', '.research-mobile-tabs')
  const chartTab = page.getByRole('tab', { name: '图表', exact: true })
  const evidenceTab = page.getByRole('tab', { name: '证据', exact: true })
  assert.equal(await evidenceTab.getAttribute('aria-controls'), 'research-evidence')
  assert.equal(await page.locator('#research-evidence').count(), 1, 'evidence tabpanel must exist before the first run')
  await chartTab.focus()
  await page.keyboard.press('End')
  assert.equal(await evidenceTab.getAttribute('aria-selected'), 'true')
  await page.locator('.evidence-empty').waitFor()
  await chartTab.click()
  await page.locator('.research-grid.t-chart .research-chart-body').waitFor({ state: 'visible' })
  const chartBox = await page.locator('.research-chart-body').boundingBox()
  const chartDebug = await page.locator('.research-chart-body').evaluate((element) => ({
    innerWidth,
    docWidth: document.documentElement.scrollWidth,
    gridDisplay: getComputedStyle(element.closest('.research-grid')).display,
    centerWidth: element.closest('.research-center').getBoundingClientRect().width,
    chartWidth: element.closest('.research-chart').getBoundingClientRect().width,
  }))
  assert.ok(chartBox && chartBox.width > 250, `legacy chart must recover its width after tab restoration: ${JSON.stringify(chartBox)} ${JSON.stringify(chartDebug)}`)
  await page.getByRole('tab', { name: '对话', exact: true }).click()
  await page.locator('.chat-head-row .btn').click()
  await page.locator('.research-tools-modal').waitFor()
  await assertEditableFont(page, 'legacy research tools')
  await page.keyboard.press('Escape')

  await visit(page, '/research?ui=dev', '.workbench')
  await assertTouchTargets(page, '.wb-mobile-views button', 'workbench mobile views')
  await assertTouchTargets(page, '.wb-send', 'workbench send')
  await page.getByRole('button', { name: '证据', exact: true }).click()
  await page.getByRole('dialog', { name: '研究资料' }).waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await page.getByRole('button', { name: '证据', exact: true }).evaluate((element) => element === document.activeElement), true)
  await page.setViewportSize({ width: 1280, height: 800 })
  await assertFits(page, 'workbench desktop before zoom')
  await page.setViewportSize({ width: 640, height: 800 })
  await assertFits(page, 'workbench at a 200% zoom-equivalent 640px CSS viewport')
  await page.setViewportSize({ width: 360, height: 800 })

  await visit(page, '/dashboard', '.market-panel')
  await page.locator('.ai-fab').click()
  await page.locator('.ai-chat').waitFor()
  await assertEditableFont(page, 'AI composer')
  await assertFits(page, 'AI chat')
  await page.locator('.ai-chat').evaluate(async (element) => { await Promise.all(element.getAnimations().map((animation) => animation.finished)) })
  const aiBox = await page.locator('.ai-chat').boundingBox()
  const aiViewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  assert.ok(aiBox && aiBox.x >= 0 && aiBox.y >= 0 && aiBox.x + aiBox.width <= aiViewport.width + 1 && aiBox.y + aiBox.height <= aiViewport.height + 1, `AI chat must stay inside the visual viewport: ${JSON.stringify(aiBox)} ${JSON.stringify(aiViewport)}`)
  await page.locator('.ai-chat-tool[title="关闭"]').click()
  assert.equal(await page.locator('.ai-fab-hide').evaluate((element) => getComputedStyle(element).opacity), '1', 'touch users need a visible assistant hide action')

  const liveEntry = { id: 'live-1', symbol: 'BTCUSDT', message: 'BTCUSDT 实时预警', price: 65100, changePct: 2.5, triggeredAt: now + 1000 }
  await page.evaluate((entry) => {
    const socket = window.__wsInstances.at(-1)
    socket.onmessage({ data: JSON.stringify({ type: 'alert', alert: entry }) })
  }, liveEntry)
  await page.waitForFunction(() => window.__nativeNotifications.length === 1)
  await page.evaluate((entry) => {
    const socket = window.__wsInstances.at(-1)
    socket.onmessage({ data: JSON.stringify({ type: 'alert', alert: entry }) })
  }, liveEntry)
  assert.equal(await page.evaluate(() => window.__nativeNotifications.length), 1, 'duplicate WS delivery must notify once')

  alertState.history = [
    liveEntry,
    { id: 'missed-2', symbol: 'ETHUSDT', message: 'ETHUSDT 断线预警 2', price: 3500, changePct: 1.2, triggeredAt: now + 2000 },
    { id: 'missed-3', symbol: 'BTCUSDT', message: 'BTCUSDT 断线预警 3', price: 65200, changePct: 2.6, triggeredAt: now + 3000 },
  ]
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.waitForFunction(() => window.__nativeNotifications.length === 3)
  assert.deepEqual(await page.evaluate(() => [...new Set(window.__nativeNotifications.map((item) => item.id))].sort()), ['live-1', 'missed-2', 'missed-3'])
  const toastTitles = await page.locator('.toast-title').allTextContents()
  assert.equal(toastTitles.filter((title) => title.includes('补发')).length, 1, 'reconnect history must use one aggregate toast')

  const browserCase = await createPage(browser, true, false)
  errorGroups.push(browserCase.errors)
  await visit(browserCase.page, '/dashboard', '.market-panel')
  await browserCase.page.locator('.header .icon-btn').first().click()
  await browserCase.page.locator('.notification-guide').waitFor()
  await browserCase.context.close()
  await context.close()

  {
    const register = await createPage(browser, false, true, { language: 'en-US' })
    errorGroups.push(register.errors)
    await visit(register.page, '/register', '.auth-card')
    await register.page.setViewportSize({ width: 320, height: 740 })
    await assertFits(register.page, 'English registration')
    assert.equal(await register.page.locator('.auth-foot.center').evaluate(element => getComputedStyle(element).flexWrap), 'wrap', 'registration links must wrap inside the card')
    await assertTouchTargets(register.page, '.auth-foot a, .auth-foot button', 'registration links')
    const clippedLinks = await register.page.locator('.auth-foot.center > *').evaluateAll(elements => elements.flatMap(element => {
      const card = element.closest('.auth-card').getBoundingClientRect()
      const box = element.getBoundingClientRect()
      return box.left >= card.left && box.right <= card.right ? [] : [element.textContent]
    }))
    assert.deepEqual(clippedLinks, [], 'registration links must not be clipped by the card')
    await register.context.close()
  }

  {
    const deniedMembership = {
      ...membership,
      managed: false,
      status: 'legacy',
      current: null,
      remainingToday: null,
      contacts: { telegram: 'mobile_contact', email: '' },
      access: { research: { allowed: false, source: null, reason: 'no_access' } },
    }
    const denied = await createPage(browser, true, true, { membershipData: deniedMembership })
    errorGroups.push(denied.errors)
    await visit(denied.page, '/research?ui=legacy', '.research-gate-card')
    await denied.page.setViewportSize({ width: 320, height: 740 })
    await assertFits(denied.page, 'research access denied')
    assert.equal(await denied.page.locator('.research-gate-card').evaluate(element => getComputedStyle(element).borderTopWidth), '1px', 'gate card needs its defined border')
    await assertTouchTargets(denied.page, '.research-gate-action', 'research gate actions')
    await denied.page.locator('button.research-gate-action').click()
    await denied.page.locator('.research-mobile-tabs').waitFor()
    assert.equal(await denied.page.locator('.research-gate-banner.readonly').evaluate(element => getComputedStyle(element).borderTopWidth), '1px', 'read-only banner needs its defined border')
    await denied.context.close()
  }

  {
    const failed = await createPage(browser, true, true, { membershipStatus: 503 })
    errorGroups.push(failed.errors)
    await visit(failed.page, '/research?ui=legacy', '.research-gate-card')
    await failed.page.setViewportSize({ width: 320, height: 740 })
    await assertFits(failed.page, 'research gate first-load failure')
    assert.equal(await failed.page.locator('.research-gate-card').evaluate(element => getComputedStyle(element).borderTopWidth), '1px', 'gate error card needs its defined border')
    await assertTouchTargets(failed.page, '.research-gate-action', 'research gate retry')
    await failed.page.route('**/api/users/me/membership', route => route.fulfill({ json: membership }))
    await failed.page.locator('.research-gate-action').click()
    await failed.page.locator('.research-mobile-tabs').waitFor()
    await failed.context.close()
  }

  {
    const fault = await createPage(browser)
    await fault.page.route('**/src/research/WorkbenchPage.tsx*', route => route.abort())
    await fault.page.goto(`${baseUrl}/research?ui=dev`)
    await fault.page.locator('.auth-wrap .btn').waitFor()
    await fault.page.setViewportSize({ width: 320, height: 740 })
    await assertFits(fault.page, 'chunk error boundary')
    await assertTouchTargets(fault.page, '.auth-wrap .btn', 'error boundary retry')
    await fault.page.unroute('**/src/research/WorkbenchPage.tsx*')
    await fault.page.locator('.auth-wrap .btn').click()
    await fault.page.locator('.workbench').waitFor()
    await fault.context.close()
  }

  assert.deepEqual(errorGroups.flat(), [], 'no browser page errors expected')
  console.log(JSON.stringify({ passed: ['viewport/safe-area', 'all user routes at four sizes', '44px touch targets', '16px editable controls', 'conditional table tab stops', 'alert cards', 'legacy keyboard tabs/chart restoration', 'workbench 200% zoom-equivalent viewport/focus', 'AI touch close', 'MarketProvider live/reconnect dedupe and aggregate toast', 'browser denied guidance', 'registration', 'research gate denial/failure/retry', 'chunk error boundary recovery'], screenshots: outputDir }))
} finally {
  await browser.close()
  if (server) server.kill('SIGTERM')
}
