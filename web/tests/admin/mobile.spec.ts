import type { Locator } from '@playwright/test'
import { expect, test, type Page } from './fixtures'
import { membership, plan, refresh } from './membership-data'

const routes = ['', 'panel', 'membership', 'ai', 'knowledge', 'agents', 'prompts', 'evals', 'queues', 'observability']

async function expectNoOuterOverflow(page: Page, width: number, label: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth), label).toBeLessThanOrEqual(width)
}

async function smallTargets(page: Page) {
  return page.locator('button, input:not([type="hidden"], [type="checkbox"], [type="radio"], [type="file"]), select, textarea, .ant-select-selector, .ant-input-number, .ant-input-affix-wrapper, .ant-tabs-tab, .ant-checkbox-wrapper, .ant-radio-wrapper, .ant-switch, .ant-pagination-item-link, nav a, [role="button"]').evaluateAll(elements => elements.flatMap(element => {
    const html = element as HTMLElement
    if (html.getClientRects().length === 0 || getComputedStyle(html).visibility === 'hidden') return []
    if (html.matches('.ant-select-input, .ant-input-number-input, .ant-input-number-action, .ant-input-affix-wrapper input, .ant-tabs-tab-btn')) return []
    const box = html.getBoundingClientRect()
    if (box.width >= 44 && box.height >= 44) return []
    return [`${html.tagName.toLowerCase()}.${html.className} ${JSON.stringify(html.textContent?.trim().slice(0, 60))}: ${box.width.toFixed(1)}x${box.height.toFixed(1)}`]
  }))
}

test('admin login reflows on phones and keeps form controls touch-sized', async ({ page, apiFixture }) => {
  apiFixture.setAuthenticated(false)
  await page.goto('/admin/knowledge?view=documents')
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/)
  await expect(page.getByRole('button', { name: '登录管理后台', exact: true })).toBeVisible()
  for (const width of [320, 360, 412]) {
    await page.setViewportSize({ width, height: 844 })
    await expectNoOuterOverflow(page, width, `admin login at ${width}`)
    expect(await smallTargets(page)).toEqual([])
    await expect.poll(async () => Number.parseFloat(await page.getByLabel('账号', { exact: true }).evaluate(input => getComputedStyle(input).fontSize))).toBeGreaterThanOrEqual(16)
  }
})

test('every admin route reflows at phone widths and in landscape', async ({ page }) => {
  test.setTimeout(120_000)
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  for (const route of routes) {
    await page.goto(`/admin/${route}`)
    await expect(page.locator('main h2').first()).toBeVisible()
    await expect(page.locator('.ant-spin-spinning, .ant-spin-blur')).toHaveCount(0)
    const overflowFailures: string[] = []
    for (const [width, height] of [[320, 740], [360, 800], [412, 915], [844, 390]]) {
      await page.setViewportSize({ width, height })
      try {
        await expectNoOuterOverflow(page, width, `${route || 'panel'} at ${width}x${height}`)
      } catch {
        overflowFailures.push(`${route || 'panel'} at ${width}x${height}: ${await page.evaluate(() => document.documentElement.scrollWidth)}px`)
      }
    }
    expect(overflowFailures).toEqual([])
  }
  expect(errors).toEqual([])
})

test('every admin route provides touch-sized primary controls', async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 360, height: 800 })
  const failures: string[] = []
  for (const route of routes) {
    await page.goto(`/admin/${route}`)
    await expect(page.locator('main h2').first()).toBeVisible()
    await expect(page.locator('.ant-spin-spinning, .ant-spin-blur')).toHaveCount(0)
    failures.push(...(await smallTargets(page)).map(target => `${route || 'panel'}: ${target}`))
  }
  expect(failures).toEqual([])
})

test('wide tables scroll in a named keyboard-focusable region, not the page', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/admin/queues')
  const region = page.locator('.ant-table-content').first()
  await expect(region).toHaveAttribute('role', 'region')
  await expect(region).toHaveAttribute('tabindex', '0')
  await expect(region).toHaveAttribute('aria-label', /队列/)
  await expect.poll(() => region.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
  await region.focus()
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => region.evaluate(element => element.scrollLeft)).toBeGreaterThan(0)
  await expectNoOuterOverflow(page, 320, 'queue table region')
})

test('knowledge upload and document drawers fit a phone and keep their actions reachable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.clock.install()
  await page.goto('/admin/knowledge')
  // 冻结页面时钟后再打开弹窗/抽屉，复现高负载机器上的时序（2026-12-19 发版门禁因此偶发失败）：
  // 开场动画要等下一帧才开播，而「可见」与截图（只快进已在播放的动画）都等不到那一帧，
  // 动画在截图之后才开播——不等它结束就量尺寸，量到的是缩放途中的控件。
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
  await page.getByRole('button', { name: '上传资料', exact: true }).click()
  let dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await page.screenshot({ animations: 'disabled' })
  await page.clock.resume()
  await expectDialogOpenAnimation(dialog, 'knowledge upload dialog')
  await expectNoOuterOverflow(page, 320, 'knowledge upload dialog')
  expect(await smallTargets(dialog)).toEqual([])
  let box = await dialog.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(320)
  await page.getByRole('button', { name: /close|关闭/i }).click()
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
  await page.getByRole('button', { name: '结构分析方法与二次入场.pdf', exact: true }).click()
  dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  await page.screenshot({ animations: 'disabled' })
  await page.clock.resume()
  await expectDialogOpenAnimation(dialog, 'knowledge document drawer')
  await expectNoOuterOverflow(page, 320, 'knowledge document drawer')
  expect(await smallTargets(dialog)).toEqual([])
  box = await dialog.boundingBox()
  expect(box).not.toBeNull()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(320)
})

/**
 * 等弹窗/抽屉的开场动画真正结束再量尺寸；`toBeVisible` 在动画开播前就已成立。
 * 「位移归零、没有未完成的动画」在动画开播前同样成立，所以还要求 rc-motion 的生命周期类
 * （*-appear / *-enter / *-leave 及其 -start / -active）已经摘掉——它们从首次渲染起就在，动画结束才移除。
 */
async function expectDialogOpenAnimation(dialog: Locator, label: string) {
  await expect.poll(() => dialog.evaluate(element => {
    const target = element.closest('.ant-drawer-content-wrapper') ?? element.querySelector('.ant-modal') ?? element
    const matrix = new DOMMatrixReadOnly(getComputedStyle(target).transform)
    const opening = [...target.classList].some(name => /-(appear|enter|leave)(-(start|active))?$/.test(name))
    const animations = target.getAnimations({ subtree: true }).filter(animation => animation.effect?.getTiming().iterations !== Infinity)
    return !opening && matrix.a === 1 && matrix.d === 1 && Math.abs(matrix.m41) < 1 && Math.abs(matrix.m42) < 1 && animations.every(animation => animation.playState === 'finished')
  }), `${label} opening animation`).toBe(true)
}

async function expectPhoneDialog(page: Page, label: string) {
  const dialog = page.getByRole('dialog').last()
  await expect(dialog).toBeVisible()
  await expectDialogOpenAnimation(dialog, label)
  await expectNoOuterOverflow(page, 320, label)
  const box = await dialog.boundingBox()
  expect(box, label).not.toBeNull()
  expect(box!.x, label).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width, label).toBeLessThanOrEqual(320)
  await expect.poll(() => smallTargets(dialog), label).toEqual([])
  const undersizedInputs = () => dialog.locator('input:not([type="hidden"], [type="checkbox"], [type="radio"], [type="file"]), textarea').evaluateAll(elements => elements.flatMap(element => {
    if (element.getClientRects().length === 0) return []
    const fontSize = Number.parseFloat(getComputedStyle(element).fontSize)
    return fontSize >= 16 ? [] : [`${element.tagName.toLowerCase()}.${element.className}: ${fontSize}px`]
  }))
  await expect.poll(undersizedInputs, label).toEqual([])
  const controls = dialog.locator('button:visible, input:visible, textarea:visible, [role="button"]:visible')
  if (await controls.count()) {
    const last = controls.last()
    await last.scrollIntoViewIfNeeded()
    await expect(last, `${label} last control is reachable`).toBeInViewport()
  }
  return dialog
}

test('membership plan and member detail dialogs support complete phone workflows', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.route('**/api/admin/membership/users**', route => route.fulfill({ json: {
    users: [{ username: 'member', managed: true, membership_disabled: false, chat_policy: { disabled: false }, config: plan.draft, revision: 1, used: 4, ends_at: new Date(membership.current.endsAt).toISOString() }],
    total: 1,
    refresh,
  } }))
  await page.route('**/api/admin/users/member/membership', route => route.fulfill({ json: {
    membership,
    receipts: [{ id: 'receipt-1', action: 'bind', expected_amount: '15', paid_amount: '15', currency: 'USDT', paid_at: '2026-11-01T00:00:00.000Z', payment_reference: 'fixture-reference', note: 'mobile fixture', voided_at: null }],
    history: [{ id: 'history-1', starts_at: '2026-11-01T00:00:00.000Z', ends_at: '2026-12-01T00:00:00.000Z', revoked_at: null, config: { name: '月付会员' }, revision: 1 }],
  } }))
  await page.goto('/admin/membership')
  await page.getByRole('button', { name: '新增套餐', exact: true }).click()
  await expectPhoneDialog(page, 'new membership plan')
  await page.getByRole('button', { name: /close|关闭/i }).click()
  await page.getByRole('tab', { name: '用户会员', exact: true }).click()
  await page.getByRole('button', { name: '开通／续费／详情', exact: true }).click()
  const dialog = await expectPhoneDialog(page, 'member detail')
  await expect(dialog.locator('.ant-table-content[role="region"]')).toHaveCount(3)
})

test('agent and prompt editors fit phone forms and preserve keyboard access', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.route('**/api/admin/agents/versions**', route => route.fulfill({ json: {
    versions: [{ id: 'agent-draft', label: 'Draft A', status: 'draft', config: { original: true }, createdAt: 1792800000000 }],
    currentVersionId: null,
  } }))
  await page.goto('/admin/agents')
  await page.getByRole('tab', { name: '版本管理', exact: true }).click()
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  await expectPhoneDialog(page, 'agent editor')
  await page.getByRole('button', { name: /close|关闭/i }).click()
  await page.route('**/api/admin/prompts**', route => route.fulfill({ json: {
    templates: [{ id: 'prompt-draft', name: 'translate', scene: '', status: 'draft', version: 2, content: 'Original', note: '', createdAt: 1792800000000, publishedAt: null }],
    pointers: [],
  } }))
  await page.goto('/admin/prompts')
  await page.getByRole('button', { name: '编辑', exact: true }).click()
  await expectPhoneDialog(page, 'prompt editor')
})

test('evaluation dataset, training and report dialogs remain usable on phones', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.route('**/api/admin/evaluations/runs/run-1', route => route.fulfill({ json: { report: { status: 'completed', metrics: { pass: 1 }, items: [] } } }))
  await page.goto('/admin/evals?view=datasets')
  await page.getByRole('button', { name: '新建数据集', exact: true }).click()
  await expectPhoneDialog(page, 'new evaluation dataset')
  await page.getByRole('button', { name: /close|关闭/i }).click()
  await page.getByRole('tab', { name: '模型', exact: true }).click()
  await page.getByRole('button', { name: '触发训练', exact: true }).click()
  await expectPhoneDialog(page, 'model training')
  await page.getByRole('button', { name: /close|关闭/i }).click()
  await page.getByRole('tab', { name: '评测运行', exact: true }).click()
  await page.getByRole('button', { name: '报告', exact: true }).first().click()
  await expectPhoneDialog(page, 'evaluation report')
})

test('knowledge manifest and version history dialogs fit a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/admin/knowledge')
  await page.getByRole('button', { name: '清单导入', exact: true }).click()
  await expectPhoneDialog(page, 'manifest import')
  await page.getByRole('button', { name: /close|关闭/i }).click()
  await page.getByRole('button', { name: '版本历史', exact: true }).click()
  await expectPhoneDialog(page, 'knowledge versions')
})

test('AI, provisioning and allowance dialogs fit a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.route('**/api/admin/users/fixture-user/ai-access', route => route.fulfill({ json: { access: { totalLimit: 100, used: 1, dailyLimit: 10, requestsPerMinute: 6 } } }))
  await page.goto('/admin/panel')
  await page.getByRole('button', { name: '展开或收起导航', exact: true }).click()
  await page.getByRole('button', { name: 'AI 配置', exact: true }).click()
  await expectPhoneDialog(page, 'AI settings')
  await expect(page.getByRole('dialog')).toHaveCount(1)
  await page.getByRole('button', { name: /close|关闭/i }).click()
  await page.getByRole('button', { name: '生成用户并配置 AI', exact: true }).click()
  await expectPhoneDialog(page, 'provision user')
  await page.getByRole('button', { name: /close|关闭/i }).click()
  await page.getByRole('button', { name: '额度 / 重置密码', exact: true }).click()
  await expectPhoneDialog(page, 'allowance and credentials')
})

test('observability and membership records use their own scroll regions', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.route('**/api/admin/observability/alerts', route => route.fulfill({ json: {
    items: [{ ruleKey: 'queue-backlog', dimension: 'market:ingest', state: 'open', severity: 'high', firstSeen: '2026-11-29T00:00:00.000Z', lastSeen: '2026-11-30T00:00:00.000Z', resolvedAt: null, ackedBy: null }],
    observedAt: new Date().toISOString(),
  } }))
  await page.route('**/api/admin/observability/errors**', route => route.fulfill({ json: {
    items: [{ fingerprint: 'fixture-fingerprint-with-a-long-value', release: 'mobile', source: 'web', firstSeen: '2026-11-29T00:00:00.000Z', lastSeen: '2026-11-30T00:00:00.000Z', count: 3, status: 'open', sample: { message: 'fixture' } }],
    nextCursor: null,
    observedAt: new Date().toISOString(),
  } }))
  await page.route('**/api/admin/observability/logs**', route => route.fulfill({ json: {
    items: [{ source: 'web', kind: 'client_error', requestId: 'fixture-request-id', originRequestId: 'fixture-origin-id', payload: { message: 'a long diagnostic payload that must not compress every table header into vertical text' }, receivedAt: '2026-11-30T00:00:00.000Z' }],
    note: 'fixture',
    observedAt: new Date().toISOString(),
  } }))
  await page.goto('/admin/observability')
  await page.getByRole('button', { name: '查询', exact: true }).click()
  await expect(page.locator('.ant-table-content')).toHaveCount(3)
  for (const region of await page.locator('.ant-table-content').all()) {
    await expect(region).toHaveAttribute('role', 'region')
    await expect(region).toHaveAttribute('tabindex', '0')
    await expect.poll(() => region.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true)
  }
  await expectNoOuterOverflow(page, 320, 'observability data tables')
})

test('admin header clears a real emulated top safe-area inset', async ({ page }) => {
  await page.setViewportSize({ width: 740, height: 360 })
  await page.goto('/admin')
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24, left: 0, bottom: 0, right: 0 } })
  const header = page.locator('header').first()
  await expect(header).toHaveCSS('top', '0px')
  await expect(header).toHaveCSS('padding-top', '24px')
  const title = await header.locator('span').first().boundingBox()
  expect(title!.y).toBeGreaterThanOrEqual(24)
})

test('admin route errors fit a phone and reload the failed chunk', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.route('**/AdminKnowledgePage-*.js', route => route.abort())
  await page.goto('/admin/knowledge')
  await expect(page.locator('.ant-result')).toBeVisible()
  await expectNoOuterOverflow(page, 320, 'admin route error')
  expect(await smallTargets(page)).toEqual([])
  await page.unroute('**/AdminKnowledgePage-*.js')
  await page.getByRole('button', { name: /重试|Retry/i }).click()
  await expect(page.getByRole('heading', { name: '知识库', exact: true })).toBeVisible()
})

test('switch handles stay centered inside their expanded touch target', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/admin/agents')
  const control = page.locator('.ant-switch').first()
  const controlBox = await control.boundingBox()
  const handleBox = await control.locator('.ant-switch-handle').boundingBox()
  expect(controlBox!.height).toBeGreaterThanOrEqual(44)
  const controlCenter = controlBox!.y + controlBox!.height / 2
  const handleCenter = handleBox!.y + handleBox!.height / 2
  expect(Math.abs(controlCenter - handleCenter)).toBeLessThanOrEqual(1)
})

test('website risk editor uses the admin bundle layout and a touch-sized slider', async ({ page }) => {
  await page.route('**/api/admin/website-config', route => route.fulfill({ json: {
    contacts: { version: 1, revision: 1, telegram: 'fixture_contact', email: 'fixture@example.test', updatedAt: 1792800000000 },
    heroGame: { version: 1, revision: 1, speedScale: 1, updatedAt: 1792800000000, risks: [
      { zh: '市场噪声', en: 'Noise', glyph: '≈' },
      { zh: '过度自信', en: 'Confidence', glyph: '!' },
      { zh: '证据不足', en: 'Evidence', glyph: '?' },
    ] },
  } }))
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/admin/panel')
  await page.getByRole('tab', { name: '官网设置', exact: true }).click()
  const row = page.locator('.hero-game-risk-row').first()
  await expect(row).toHaveCSS('display', 'flex')
  await expect(row).toHaveCSS('flex-wrap', 'wrap')
  await expectNoOuterOverflow(page, 320, 'website risk editor')
  expect(await smallTargets(row)).toEqual([])
  const slider = page.locator('.ant-slider').first()
  expect((await slider.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  const handle = slider.getByRole('slider')
  const handleBox = await handle.boundingBox()
  const sliderBox = await slider.boundingBox()
  expect(handleBox!.y).toBeGreaterThanOrEqual(sliderBox!.y)
  expect(handleBox!.y + handleBox!.height).toBeLessThanOrEqual(sliderBox!.y + sliderBox!.height)
  await handle.focus()
  await page.keyboard.press('ArrowRight')
  await expect(handle).toHaveAttribute('aria-valuenow', '1.05')
  await page.setViewportSize({ width: 1440, height: 1000 })
  await expect(row).toHaveCSS('flex-wrap', 'nowrap')
  await expect.poll(async () => (await row.locator('.hero-game-risk-glyph').boundingBox())!.width).toBe(64)
  await expect.poll(async () => {
    const inputTops = await row.locator('input').evaluateAll(inputs => inputs.map(input => input.getBoundingClientRect().top))
    return new Set(inputTops).size
  }).toBe(1)
})
