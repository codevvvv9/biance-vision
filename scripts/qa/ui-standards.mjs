/**
 * 全站 UI 规范审计（docs/ui-style-guide.md §10 禁止清单的浏览器侧检查）
 * 覆盖：用户端全部路由（桌面 1440 + 手机 390）+ 管理端全部路由（桌面 1440）
 * 检查项：浅色/白色面、<12px 可见文字、词条键/占位符泄漏、emoji / Unicode 字符当图标、横向溢出
 * 用户端路由违规即失败；管理端只报告不失败（夹具是通用空集合，深层状态需单独夹具，见 docs/ui-style-guide.md §11）
 * 运行：pnpm ui:standards-check（UI_STANDARDS_USER_URL / UI_STANDARDS_ADMIN_URL 可指向已有 vite）
 */
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, launchOptions } from './workbench-harness.mjs'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const OUT = process.env.UI_STANDARDS_OUTPUT || path.join(tmpdir(), 'bv-ui-standards')
mkdirSync(OUT, { recursive: true })
const USER = process.env.UI_STANDARDS_USER_URL || 'http://127.0.0.1:17937'
const ADMIN = process.env.UI_STANDARDS_ADMIN_URL || 'http://127.0.0.1:17938'
const only = process.argv[2] // 可选：user | admin

async function reachable(base) { try { const r = await fetch(base, { signal: AbortSignal.timeout(1000) }); return r.status < 500 } catch { return false } }
const servers = []
async function ensure(base, args, env = {}) {
  if (await reachable(base)) return
  const port = new URL(base).port
  const child = spawn('pnpm', ['--filter', 'biance-vision-web', 'exec', 'vite', '--host', '127.0.0.1', '--port', port, '--strictPort', ...args], { cwd: repoRoot, stdio: 'ignore', env: { ...process.env, ...env }, detached: true })
  servers.push(child)
  for (let i = 0; i < 160; i++) { if (await reachable(base)) return; await new Promise((r) => setTimeout(r, 250)) }
  throw new Error('vite not reachable ' + base)
}

// ---- fixtures（合并 mobile-ui.mjs 与 opportunities-ui.mjs 的受控接口） ----
const now = Date.now()
const openTime = Math.floor(now / 300_000) * 300_000 - 300_000
const closeTime = openTime + 299_999
const bars = Array.from({ length: 180 }, (_, i) => { const open = 60000 + i * 8 + (i % 12 < 8 ? (i % 12) * 30 : (12 - (i % 12)) * -50); return { time: now - (180 - i) * 900000, open, high: open + 25, low: open - 20, close: open + 8, volume: 100 + i, closed: true } })
const membership = { managed: true, status: 'active', current: { id: 'g', planId: 'monthly', versionId: 'v', revision: 1, name: '月付会员', nameEn: 'Monthly', startsAt: now - 86400000, endsAt: now + 30 * 86400000, dailyLimit: 100, requestsPerMinute: 6, features: { chat: true, research: true, translate: true } }, upcoming: [], usedToday: 0, remainingToday: 100, nextResetAt: now + 86400000, serverTime: now, refresh: { userSeconds: 60, revision: 1 }, contacts: { telegram: '', email: '' }, access: { research: { allowed: true, source: 'membership', reason: null }, opportunities: { allowed: true, source: 'membership', reason: null } } }
const rule = { id: 'r1', symbol: 'BTCUSDT', type: 'price_above', value: 65000, note: 'n', enabled: true, createdAt: now - 10000, lastTriggeredAt: null, armed: true }
const step = (gate, status, evidence = {}) => ({ gate, status, vetoes: [], evidence })
const evReport = { playbookId: 'event-contract', kind: 'H2', interval: '5m', direction: 'bull', openTime, closeTime, ref: {}, legRatio: { method: 'hl_ref', available: true, recentLeg: 412, prevLeg: 572, ratio: 0.72 }, steps: [step('vetoes', 'pass', { barbwire: false, whipsaw: false, ratio: 0.72 }), step('alignment', 'pass', { signalAi: 'bull', signalStructure: 'bull', higherDirection: 'bull' }), step('mapping', 'pass', {}), step('threshold', 'pending_input', {})], passed: true, canTake: false, outcome: { horizon: '10m', side: 'Higher' }, plan: null, expiresAt: null }
const mk = (id, extra) => ({ id, playbookId: 'event-contract', marketType: 'usdm_perp', symbol: 'BTCUSDT', interval: '5m', openTime, closeTime, knownAt: closeTime + 9000, kind: 'H2', grade: 'main', direction: 'bull', status: 'active', expiresAt: null, notified: true, muteReason: null, createdAt: closeTime + 41000, report: evReport, ...extra })
const list = [
  mk('a', { expiresAt: now + 84_000, report: { ...evReport, expiresAt: now + 84_000 } }),
  mk('b', { playbookId: 'perpetual', symbol: 'BTCUSDT', interval: '4h', report: { ...evReport, playbookId: 'perpetual', interval: '4h', steps: [step('vetoes', 'pass', {}), step('alignment', 'pass', { signalAi: 'bull', signalStructure: 'bull', higherDirection: 'bull' }), step('mapping', 'skipped', {}), step('threshold', 'skipped', {})], outcome: { horizon: 'perp', side: 'Higher' }, plan: { side: 'long', entry: 97850, stop: 97210, oneR: 640, riskAmount: 100, qty: 0.156, breakevenPrice: 98490, takeProfits: [{ rMultiple: 1, price: 98490, closePct: 45 }, { rMultiple: 1.5, price: 98810, closePct: 30 }, { rMultiple: 2, price: 99130, closePct: 25 }] } } }),
]
const discipline = { 'event-contract': { takenToday: 1, maxPerDay: 3, tiers: { '10m': 1 } }, perpetual: { takenToday: 1, maxPerDay: 3, tiers: {} } }
const series = [
  { playbookId: 'event-contract', marketType: 'usdm_perp', symbol: 'BTCUSDT', interval: '5m', status: 'monitoring', openTime, evaluatedAt: closeTime + 2000 },
  { playbookId: 'perpetual', marketType: 'usdm_perp', symbol: 'ETHUSDT', interval: '4h', status: 'waiting_gap', openTime: null, evaluatedAt: now },
]
const playbooks = [
  { id: 'event-contract', name: '事件合约手册', marketTypes: ['usdm_perp'], swingK: 3, legMaxPct: 100, requiresDirectionClear: false, breakevenMaxRate: 0.58, holdBars: 2, validity: { kind: 'window', seconds: 120 }, rules: [
    { id: 'R1', interval: '5m', kinds: ['H2', 'L2'], grade: 'main', requiresTrend: false, higher: '15m', horizon: '10m', window: true },
    { id: 'R2', interval: '5m', kinds: ['II_BREAKOUT_UP', 'II_BREAKOUT_DOWN', 'OB_REVERSAL_UP', 'OB_REVERSAL_DOWN'], grade: 'main', requiresTrend: true, higher: '15m', horizon: '10m', window: true },
    { id: 'R3', interval: '15m', kinds: ['H2', 'L2', 'MTR_BULL', 'MTR_BEAR'], grade: 'main', requiresTrend: false, higher: '1h', horizon: '30m', window: true },
    { id: 'R4', interval: '1h', kinds: ['MTR_BULL', 'MTR_BEAR'], grade: 'main', requiresTrend: false, higher: '1h', horizon: '1h', window: true },
    { id: 'R5', interval: '1h', kinds: ['H2', 'L2'], grade: 'main', requiresTrend: true, higher: '1h', horizon: '1h', window: true },
    { id: 'R6', interval: '4h', kinds: ['always_in_hold'], grade: 'state', requiresTrend: false, higher: '1d', horizon: '1d', window: false }] },
  { id: 'perpetual', name: '永续合约手册', marketTypes: ['usdm_perp'], swingK: 3, legMaxPct: 120, requiresDirectionClear: true, breakevenMaxRate: null, holdBars: 2, validity: { kind: 'until_invalidated' }, rules: [{ id: 'P1', interval: '4h', kinds: ['H2', 'L2'], grade: 'main', requiresTrend: false, higher: '1d', horizon: 'perp', window: false }] },
]
const params = (leg) => ({ legMaxPct: leg, maxPerDay: 3, funds: 10000, riskPct: 0.01, stakePct: [0.005, 0.01], stepSize: 0.001, holdBars: 2, maxBreakevenRate: 0.58, timezone: 'Asia/Shanghai' })
const settings = [
  { playbookId: 'event-contract', enabled: true, marketType: 'usdm_perp', symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'], params: params(100), settingsKey: 'ev', effectiveAt: now, updatedAt: now },
  { playbookId: 'perpetual', enabled: true, marketType: 'usdm_perp', symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'], params: params(120), settingsKey: 'pe', effectiveAt: now, updatedAt: now },
]
const ladder = { tiers: [
  { horizon: '10m', status: 'candidate', opportunity: list[0], takenToday: 0, lastRejected: null },
  { horizon: '30m', status: 'watch', opportunity: null, takenToday: 0, lastRejected: null },
  { horizon: '1h', status: 'watch', opportunity: null, takenToday: 1, lastRejected: null },
  { horizon: '1d', status: 'watch', opportunity: null, takenToday: 0, lastRejected: null },
] }
const candles = bars.map((b) => ({ openTime: b.time, closeTime: b.time + 899999, open: String(b.open), high: String(b.high), low: String(b.low), close: String(b.close), volume: String(b.volume), quoteVolume: '7680000', isClosed: true }))

async function makePage(browser, { authed = true, viewport, admin = false, mobile = false }) {
  const context = await browser.newContext({ viewport, locale: 'zh-CN', reducedMotion: 'reduce', isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 })
  await context.addInitScript(() => {
    localStorage.setItem('app-lang', 'zh-CN')
    sessionStorage.setItem('bv.research.autorun.session.v1', '1')
    window.Notification = class { static permission = 'denied' }
    class FakeWebSocket { static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3; constructor() { this.readyState = 1 } send() {} close() { this.readyState = 3 } }
    window.WebSocket = FakeWebSocket
  })
  await context.route('**/api/**', async (route) => {
    const request = route.request(); const url = new URL(request.url()); const p = url.pathname; const m = request.method()
    const json = (body, status = 200) => route.fulfill({ json: body, status })
    if (p === '/api/auth/me') return authed ? json({ user: { username: admin ? 'admin-fixture' : 'ui-audit', role: admin ? 'superadmin' : 'user' } }) : json({ message: '未登录' }, 401)
    if (p === '/api/auth/csrf') return json({ token: 'fixture' })
    if (p === '/api/users/me/membership') return json(membership)
    if (p === '/api/alerts/history' || p === '/api/alerts/structure/history') return json({ history: [] })
    if (p === '/api/alerts' && m === 'GET') return json({ rules: [rule] })
    if (p === '/api/settings') return json({ settings: { webhookUrl: '' } })
    if (p === '/api/klines' || p === '/api/market/candles') return json({ snapshot: true, klines: bars, candles })
    if (p === '/api/market/symbols') return json({ symbols: ['BTCUSDT', 'ETHUSDT'] })
    if (p === '/api/portfolio') return json({ positions: [] })
    if (p === '/api/event-quotes') return json({ quotes: [], evaluations: [] })
    if (p === '/api/research/runs' && m === 'GET') return json({ runs: [] })
    if (p === '/api/conversations' && m === 'GET') return json({ conversations: [] })
    if (p.endsWith('/messages')) return json({ messages: [] })
    if (p === '/api/ai/status' || p === '/api/ai/settings') return json({ configured: true, enabled: false, model: 'fixture-model' })
    if (p === '/api/ai/memories') return json({ memories: [] })
    if (p === '/api/config/research-ui') return json({ chatInput: { scenes: {} } })
    if (p === '/api/opportunities/ladder') return json(ladder)
    if (p === '/api/opportunities' && m === 'GET') {
      if (url.searchParams.has('status') || url.searchParams.has('since')) return json({ opportunities: [] })
      return json({ opportunities: list, next: null, meta: { discipline, monitor: { checkedAt: now, series } } })
    }
    if (p === '/api/opportunities/playbooks') return json({ playbooks, settings })
    if (p.startsWith('/api/opportunities/playbooks/')) return json({ settings: settings[0] })
    const dm = p.match(/^\/api\/opportunities\/([^/]+)$/); if (dm) return json({ opportunity: list.find((o) => o.id === dm[1]) ?? list[0] })
    // 管理端：通用空集合，页面按空态渲染
    if (p.startsWith('/api/admin')) return json({ items: [], total: 0, page: 1, pageSize: 20, list: [], rows: [], data: [], stats: {}, summary: {} })
    return json({})
  })
  const page = await context.newPage(); page.setDefaultTimeout(15000); return page
}

// ---- 浏览器内审计 ----
const AUDIT = () => {
  const lum = (c) => { const m = /rgba?\(([^)]+)\)/.exec(c); if (!m) return null; const [r, g, b, a] = m[1].split(/[ ,/]+/).map(Number); if (a === 0) return null; const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }; return { l: 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b), rgb: [r, g, b] } }
  // 语义色实色：用探针元素把 var(--x) 解析成 rgb（tokens 里是 hex，直接读属性拿到的是字面量）
  const probe = document.createElement('span'); probe.style.position = 'fixed'; probe.style.opacity = '0'; probe.style.pointerEvents = 'none'; document.body.appendChild(probe)
  const accents = ['--cyan', '--up', '--down', '--amber', '--purple', '--blue'].map((v) => { probe.style.color = `var(${v})`; const m = /rgba?\(([^)]+)\)/.exec(getComputedStyle(probe).color); return m ? m[1].split(/[ ,/]+/).map(Number).slice(0, 3) : null }).filter(Boolean)
  probe.remove()
  const near = (rgb) => accents.some((a) => Math.abs(a[0] - rgb[0]) + Math.abs(a[1] - rgb[1]) + Math.abs(a[2] - rgb[2]) < 24)
  const visible = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05 }
  const label = (el) => `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''}`
  const light = new Map(); const small = new Map(); const emoji = new Map(); const unicodeIcon = new Map(); const leaks = []
  const SYMBOL_ICONS = /[\u2190-\u21FF\u25A0-\u25FF\u2600-\u27BF\u2B00-\u2BFF\u{1F300}-\u{1FAFF}\u{FE0F}]/u
  const KEY_RE = /\b[a-z][a-z-]*:[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z0-9_-]+)+\b/
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el)) continue
    const s = getComputedStyle(el)
    const bg = lum(s.backgroundColor)
    const bgAlpha = /rgba?\(([^)]+)\)/.exec(s.backgroundColor)?.[1].split(/[ ,/]+/).map(Number)[3] ?? 1
    // 「浅色面」= 发白/发灰/粉彩底：亮度 > 0.25 且饱和度低（< 0.5）或很亮（HSL L > 0.72）。
    // 实色语义底（青/涨/跌/黄/紫/蓝按钮，含 antd 暗色算法压过的主色）饱和度高、明度中等，规范允许；半透明软底/光晕不算。
    const [hr, hg, hb] = bg?.rgb ?? [0, 0, 0]
    const mx = Math.max(hr, hg, hb) / 255; const mn = Math.min(hr, hg, hb) / 255
    const hslL = (mx + mn) / 2
    const hslS = mx === mn ? 0 : (mx - mn) / (1 - Math.abs(2 * hslL - 1))
    if (bg && bgAlpha >= 0.5 && bg.l > 0.25 && (hslS < 0.5 || hslL > 0.72) && !near(bg.rgb)) {
      const k = `${label(el)} | ${s.backgroundColor}`
      light.set(k, (light.get(k) ?? 0) + 1)
    }
    const hasText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim())
    const size = parseFloat(s.fontSize)
    if (hasText && size > 0 && size < 12) { const k = `${label(el)} | ${size}px`; small.set(k, (small.get(k) ?? 0) + 1) }
    if (hasText || el.tagName === 'BUTTON' || el.getAttribute('aria-label')) {
      const text = (el.innerText ?? '').slice(0, 60)
      const em = /\p{Extended_Pictographic}/u.exec(text)
      if (em && !el.querySelector('svg, img')) { const k = `${label(el)} | ${em[0]} (${text.replace(/\s+/g, ' ').slice(0, 24)})`; emoji.set(k, (emoji.get(k) ?? 0) + 1) }
    }
    for (const n of el.childNodes) {
      if (n.nodeType !== 3) continue
      const t = n.textContent
      if (!t.trim()) continue
      const sym = SYMBOL_ICONS.exec(t)
      // 只报「符号独占一个文本节点」（当图标用）的情况；正文里夹带的箭头不报
      if (sym && t.trim().length <= 2 && !el.querySelector('svg')) { const k = `${label(el)} | ${t.trim()}`; unicodeIcon.set(k, (unicodeIcon.get(k) ?? 0) + 1) }
      const key = KEY_RE.exec(t)
      if (key || /\{\{|\}\}|\[object Object\]|undefined|NaN/.test(t)) leaks.push(`${label(el)} | ${t.trim().slice(0, 60)}`)
    }
  }
  const sort = (m, n = 12) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, c]) => `${c}× ${k}`)
  return {
    overflow: document.documentElement.scrollWidth > innerWidth + 1 ? `${document.documentElement.scrollWidth}>${innerWidth}` : null,
    light: sort(light), lightTotal: [...light.values()].reduce((a, b) => a + b, 0),
    small: sort(small), smallTotal: [...small.values()].reduce((a, b) => a + b, 0),
    emoji: sort(emoji), emojiTotal: [...emoji.values()].reduce((a, b) => a + b, 0),
    unicodeIcon: sort(unicodeIcon), unicodeIconTotal: [...unicodeIcon.values()].reduce((a, b) => a + b, 0),
    leaks: [...new Set(leaks)].slice(0, 12),
  }
}

const results = []
const run = async (browser, base, routes, opts, tag) => {
  for (const [path, ready] of routes) {
    const page = await makePage(browser, opts)
    const rec = { tag, path }
    try {
      await page.goto(base + path)
      if (ready) await page.locator(ready).first().waitFor({ timeout: 12000 }).catch(() => { rec.notReady = true })
      await page.waitForTimeout(1200)
      rec.audit = await page.evaluate(AUDIT)
      const file = `${OUT}/${tag}-${path.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') || 'root'}-${opts.viewport.width}.png`
      await page.screenshot({ path: file, fullPage: true })
    } catch (e) { rec.error = e.message.split('\n')[0] }
    await page.context().close()
    results.push(rec)
  }
}

if (only !== 'admin') await ensure(USER, [])
if (only !== 'user') await ensure(ADMIN, ['--config', 'vite.admin.config.ts'], { BV_ADMIN_WEB_PORT: '17938' })
const browser = await chromium.launch(launchOptions)
const userRoutes = [['/dashboard', '.market-panel'], ['/brooks', '.chart-frame'], ['/alerts', '.alert-form'], ['/movers', '.mover-table'], ['/research?ui=legacy', '.research-mobile-tabs'], ['/research?ui=dev', '.workbench'], ['/opportunities', '[data-testid=opp-page]'], ['/event-contracts', '[data-testid=opp-ladder]']]
if (only !== 'admin') {
  await run(browser, USER, [['/login', '.auth-form-pane'], ['/register', 'form']], { authed: false, viewport: { width: 1440, height: 900 } }, 'user-anon-desktop')
  await run(browser, USER, userRoutes, { authed: true, viewport: { width: 1440, height: 900 } }, 'user-desktop')
  await run(browser, USER, [['/login', '.auth-form-pane'], ...userRoutes], { authed: true, viewport: { width: 390, height: 844 }, mobile: true }, 'user-mobile')
}
if (only !== 'user') {
  await run(browser, ADMIN, [['/admin/', 'form']], { authed: false, viewport: { width: 1440, height: 900 }, admin: true }, 'admin-anon-desktop')
  await run(browser, ADMIN, [['/admin/', '.admin-layout, main, nav'], ['/admin/panel', 'main'], ['/admin/membership', 'main'], ['/admin/ai', 'main'], ['/admin/knowledge', 'main'], ['/admin/agents', 'main'], ['/admin/prompts', 'main'], ['/admin/evals', 'main'], ['/admin/queues', 'main'], ['/admin/observability', 'main']], { authed: true, viewport: { width: 1440, height: 900 }, admin: true }, 'admin-desktop')
}
await browser.close()
for (const s of servers) { try { process.kill(-s.pid) } catch {} }

let bad = 0
for (const r of results) {
  const a = r.audit
  const reportOnly = r.tag.startsWith('admin-') && !r.tag.includes('anon')
  // 管理端夹具是通用空集合，页面读不到自己要的字段会走 antd 错误边界并显示异常文案——这是夹具缺口不是 UI 泄漏
  if (a) a.leaks = a.leaks.filter((l) => !(reportOnly && l.startsWith('div.ant-result-subtitle')))
  const flag = (n) => (n > 0 ? (reportOnly ? `⚠${n}` : `❌${n}`) : '✓')
  console.log(`\n[${r.tag}] ${r.path}${r.notReady ? ' (ready selector not found)' : ''}${r.error ? ' ERROR ' + r.error : ''}${reportOnly ? ' （管理端：只报告）' : ''}`)
  if (!a) { if (!reportOnly) bad++; continue }
  console.log(`  浅色面 ${flag(a.lightTotal)} · 小字 ${flag(a.smallTotal)} · emoji图标 ${flag(a.emojiTotal)} · 字符图标 ${flag(a.unicodeIconTotal)} · 泄漏 ${flag(a.leaks.length)} · 溢出 ${a.overflow ? (reportOnly ? '⚠' : '❌') + a.overflow : '✓'}`)
  if (a.lightTotal) console.log('    浅色面: ' + a.light.join('\n    '))
  if (a.smallTotal) console.log('    小字: ' + a.small.slice(0, 8).join('\n    '))
  if (a.emojiTotal) console.log('    emoji: ' + a.emoji.join('\n    '))
  if (a.unicodeIconTotal) console.log('    字符图标: ' + a.unicodeIcon.join('\n    '))
  if (a.leaks.length) console.log('    泄漏: ' + a.leaks.join('\n    '))
  if (!reportOnly && a.lightTotal + a.smallTotal + a.emojiTotal + a.unicodeIconTotal + a.leaks.length + (a.overflow ? 1 : 0) > 0) bad++
}
console.log(`\n==== ${results.length} 个页面状态，用户端 ${bad} 个存在违规（管理端只报告）====`)
console.log(`截图：${OUT}`)
if (bad > 0) process.exit(1)
