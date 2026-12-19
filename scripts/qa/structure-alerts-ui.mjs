import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { chromium, launchOptions } from './workbench-harness.mjs'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const baseUrl = (process.env.WORKBENCH_URL || 'http://127.0.0.1:17835').replace(/\/$/, '')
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

const now = Date.now()
const firstOpen = Math.floor(now / 60000) * 60000 - 60000
const conditions = {
  name: '确认双顶', symbol: 'BTCUSDT', marketType: 'usdm_perp',
  intervals: ['1m'], alwaysIn: ['bull'], structure: [], signals: ['double_top', 'h2'], swingK: 1,
}
const makeEvent = (id) => ({
  id, ruleId: 'test-rule', rule: conditions, interval: '1m', openTime: firstOpen, knownAt: firstOpen + 59999,
  triggeredAt: now, close: '64000.10000000', alwaysIn: 'bull', structure: 'neutral',
  matchedSignals: ['DOUBLE_TOP'], swingK: 1, engineVersion: 'test-engine', delivery: 'sent',
})
const summary = '币安 USDT 永续 · 1 分钟 · 微观尺度 · 双顶'
const advancedSummary = '币安 USDT 永续 · 1 分钟 · 微观尺度 · H2 多头二次进场 · 上破空头趋势线'
const initial = { ...makeEvent('old-hit'), triggeredAt: now - 600_000 }
const live = { ...makeEvent('live-hit'), triggeredAt: now - 500_000 }
const missed = { ...makeEvent('missed-hit'), triggeredAt: now - 400_000, matchedSignals: ['H2', 'TLB_BULL'] }
let browser

try {
  await ensureServer()
  browser = await chromium.launch(launchOptions)
  const context = await browser.newContext({ viewport: { width: 390, height: 820 }, locale: 'zh-CN', reducedMotion: 'reduce' })
  await context.addInitScript(() => {
    sessionStorage.setItem('bv.research.autorun.session.v1', '1')
    window.testNotifications = []
    window.Notification = class {
      static permission = 'granted'
      constructor(title, options) { window.testNotifications.push({ title, ...options }) }
    }
  })
  let socket
  await context.routeWebSocket('**/ws', (connection) => { socket = connection })

  let rule
  let history = [initial]
  let chartQuery
  let provider = { provider: null, status: 'unconfigured' }
  await context.route('**/api/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const p = url.pathname
    const base = '/api/alerts/structure'
    const respond = (json, status = 200) => route.fulfill({ json, status })
    if (p === '/api/auth/me') return respond({ user: { username: 'structure-fixture', role: 'user' } })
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
    if (p === base + '/options') return respond({ series: [
      { marketType: 'spot', symbol: 'BTCUSDT', interval: '1m' },
      { marketType: 'usdm_perp', symbol: 'BTCUSDT', interval: '1m' },
    ] })
    if (p === base + '/settings' && request.method() === 'PUT') {
      assert.match(request.postDataJSON().webhookUrl, /^https:\/\/sctapi\.ftqq\.com/)
      provider = { provider: 'ftqq', status: 'untested' }
      return respond({ settings: provider })
    }
    if (p === base + '/settings/test') {
      provider = { ...provider, status: 'connected' }
      return respond({ settings: provider })
    }
    if (p === base + '/settings') return respond({ settings: provider })
    if (p === base + '/history') {
      const since = url.searchParams.get('since')
      const filtered = since === null ? history : history.filter((event) => event.triggeredAt >= Number(since))
      return respond({ history: filtered, next: null })
    }
    if (p.startsWith(base + '/history/')) return respond({ event: history.find((item) => p.endsWith(item.id)) })
    if (p === base && request.method() === 'POST') {
      const payload = request.postDataJSON()
      assert.deepEqual(payload, conditions)
      rule = { ...payload, id: 'test-rule', enabled: true, updatedAt: now, periods: [
        { interval: '1m', status: 'waiting_close', evaluatedAt: null },
      ] }
      return respond({ rule }, 201)
    }
    if (p === base + '/test-rule' && request.method() === 'PATCH') {
      const { enabled, conditions } = request.postDataJSON()
      rule = { ...rule, ...conditions, enabled: enabled ?? rule.enabled }
      return respond({ rule })
    }
    if (p === base) return respond({ rules: rule ? [rule] : [] })
    if (p === '/api/market/candles') {
      chartQuery = url.searchParams
      return respond({ candles: Array.from({ length: 34 }, (_, i) => {
        const openTime = firstOpen - (33 - i) * 60000
        return { openTime, closeTime: openTime + 59999, open: '63990', close: '64000', low: '63960',
          high: '64010', volume: '120', quoteVolume: '1200', isClosed: true }
      }) })
    }
    return respond({})
  })

  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(baseUrl + '/alerts?tab=structure&marketType=usdm_perp&symbol=BTCUSDT&lang=zh-CN')
  await page.getByRole('heading', { name: '新建结构规则' }).waitFor()
  assert.equal(await page.getByLabel('市场', { exact: true }).inputValue(), 'usdm_perp')
  await page.getByLabel('规则名称（选填）').fill(conditions.name)
  await page.getByRole('checkbox', { name: '1 分钟', exact: true }).check()
  await page.getByRole('group', { name: 'Always In', exact: true }).getByRole('checkbox', { name: '多头' }).check()
  await page.getByRole('checkbox', { name: '双顶' }).check()
  const signalGroup = page.getByRole('group', { name: '研究信号', exact: true })
  const advanced = page.locator('#structure-alert-advanced')
  const more = signalGroup.getByRole('button', { name: /更多信号/ })
  assert.equal(await signalGroup.getByRole('checkbox').count(), 6, 'only the common signals are visible by default')
  assert.equal(await advanced.isVisible(), false, 'advanced signals stay collapsed by default')
  assert.equal(await more.getAttribute('aria-expanded'), 'false')
  await more.click()
  assert.equal(await advanced.isVisible(), true)
  assert.equal(await more.getAttribute('aria-expanded'), 'true')
  assert.deepEqual(await advanced.locator('span').allInnerTexts(), ['二次进场', '突破', '反转跟随', '趋势线'])
  assert.equal(await advanced.getByRole('checkbox').count(), 10)
  await advanced.getByRole('checkbox', { name: 'H2 多头二次进场' }).check()
  await page.getByText('已选 1', { exact: true }).waitFor()
  await more.click()
  assert.equal(await advanced.isVisible(), false, 'the block can be collapsed again')
  await page.getByText('已选 1', { exact: true }).waitFor()
  await more.click()
  const scale = page.getByRole('group', { name: '摆动尺度', exact: true })
  assert.equal(await scale.getByRole('button', { name: '标准·3' }).getAttribute('aria-pressed'), 'true', 'standard is the default scale')
  await scale.getByRole('button', { name: '微观·1' }).click()
  assert.equal(await scale.getByRole('button', { name: '微观·1' }).getAttribute('aria-pressed'), 'true')
  assert.equal(await scale.getByRole('button', { name: '标准·3' }).getAttribute('aria-pressed'), 'false')
  await page.getByRole('button', { name: '保存规则' }).click()
  await page.getByText('规则已保存。').waitFor()
  await page.getByText('微观尺度 · Always In 多头 · 双顶 / H2 多头二次进场', { exact: true }).waitFor()
  await page.getByRole('button', { name: '暂停', exact: true }).click()
  await page.getByText('1 分钟 · 已暂停').waitFor()
  await page.getByRole('button', { name: '启用', exact: true }).click()
  await page.getByText('1 分钟 · 待收盘数据').waitFor()
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  assert.equal(await scale.getByRole('button', { name: '微观·1' }).getAttribute('aria-pressed'), 'true', 'editing restores the saved scale')
  assert.equal(await advanced.isVisible(), true, 'editing a rule with advanced signals expands the block')
  assert.equal(await advanced.getByRole('checkbox', { name: 'H2 多头二次进场' }).isChecked(), true, 'advanced selection is restored')
  await page.getByLabel('规则名称（选填）').fill('修改后的规则')
  await page.getByRole('button', { name: '保存规则' }).click()
  await page.getByText('修改后的规则', { exact: true }).waitFor()

  await page.getByLabel('Webhook', { exact: true }).fill('https://sctapi.ftqq.com/SCTfixture.send')
  await page.getByRole('button', { name: '保存 Webhook' }).click()
  await page.getByText(/等待测试/).waitFor()
  await page.getByRole('button', { name: '发送测试', exact: true }).click()
  await page.getByText(/测试已接收/).waitFor()
  assert.equal(await page.evaluate(() => window.testNotifications.length), 0, 'initial history stays silent')

  history = [live, initial]
  socket.send(JSON.stringify({ type: 'structure_alert', event: live }))
  socket.send(JSON.stringify({ type: 'structure_alert', event: live }))
  const toast = page.locator('.toast').filter({ hasText: 'BTCUSDT · 结构预警' })
  await toast.waitFor()
  assert.deepEqual(await page.evaluate(() => window.testNotifications.map((n) => n.tag)), ['live-hit'])
  assert.equal(await page.evaluate(() => window.testNotifications[0].body), summary, 'notifications name the swing scale')
  await page.getByText(summary, { exact: true }).first().waitFor()
  await toast.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)))
  await toast.getByRole('link', { name: '查看 K 线' }).click()
  await page.locator('.structure-alert-detail canvas').first().waitFor()
  assert.equal(chartQuery.get('marketType'), 'usdm_perp')
  assert.equal(chartQuery.get('interval'), '1m')
  assert.equal(chartQuery.get('asOf'), String(live.knownAt))
  await page.getByText(live.close, { exact: true }).waitFor()
  await page.locator('.structure-alert-evidence').getByText('微观 · k=1', { exact: true }).waitFor()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'mobile fits the viewport')

  history = [missed, live, initial]
  await socket.close()
  await page.locator('.toast').filter({ hasText: 'BTCUSDT · 结构预警' }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.testNotifications.map((n) => n.tag)), ['live-hit', 'missed-hit'])
  assert.equal(await page.evaluate(() => window.testNotifications[1].body), advancedSummary, 'advanced signals are named in notifications')
  await page.getByText(advancedSummary, { exact: true }).first().waitFor()

  await page.setViewportSize({ width: 1440, height: 950 })
  await page.goto(baseUrl + '/research?ui=dev&lang=zh-CN')
  await page.getByRole('link', { name: '结构预警', exact: true }).click().catch(async (error) => {
    throw new Error(`${error.message}\nBody: ${(await page.locator('body').innerText()).slice(0, 800)}\nErrors: ${errors.join(' | ')}`)
  })
  assert.match(page.url(), /tab=structure.*interval=1m|tab=structure.*interval=5m|tab=structure.*interval=15m|tab=structure.*interval=1h/)
  assert.deepEqual(errors, [])
  console.log('Structure alert browser checks passed')
} finally {
  await browser?.close()
  if (server) server.kill('SIGTERM')
}
