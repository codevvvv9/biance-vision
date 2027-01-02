import { expect, test } from '@playwright/test'
import { pagePaths } from '../../lib/publications'
import { config, versionId } from '../../../web/tests/admin/membership-data'

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.route('**/api/public/membership-plans', route => route.fulfill({ json: {
    plans: [{ ...config, id: 'monthly', versionId, revision: 1 }],
    campaign: { id: 'founders', name: 'First 100 members', enabled: true, capacity: 100, used: 7, remaining: 93, startsAt: null, endsAt: null, revision: 1 },
    refreshSeconds: 60,
    serverTime: Date.now(),
  } }))
})

const locales = ['en', 'zh', 'zh-TW'] as const
const routes = locales.flatMap(locale => pagePaths.map(path => `/${locale}${path ? `/${path}` : ''}`))

for (const route of routes) {
  test(`${route} reflows at phone widths without losing content`, async ({ page }) => {
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(route)
    await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    if (route.endsWith('/pricing')) await expect(page.locator('.pricing-grid')).toContainText('15')
    await page.evaluate(() => document.fonts.ready)
    for (const width of [320, 360, 412]) {
      await page.setViewportSize({ width, height: 844 })
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth), `${route} overflows at ${width}px`).toBeLessThanOrEqual(width)
      const clippedContent = await page.locator('body *').evaluateAll(elements => elements.flatMap(element => {
        if (element instanceof SVGElement || element.closest('.hero-background, .product-glow, .sr-only, .skip-link')) return []
        const html = element as HTMLElement
        const style = getComputedStyle(html)
        if (html.getClientRects().length === 0 || style.visibility === 'hidden' || style.opacity === '0') return []
        const box = html.getBoundingClientRect()
        if (box.left >= -1 && box.right <= innerWidth + 1) return []
        return [`${html.tagName.toLowerCase()}.${html.className} ${JSON.stringify(html.textContent?.trim().slice(0, 60))}: left=${box.left.toFixed(1)}, right=${box.right.toFixed(1)}`]
      }))
      expect(clippedContent, `${route} has visibly clipped content at ${width}px`).toEqual([])
    }
    expect(errors).toEqual([])
  })
}

test('all public routes provide touch-sized primary controls', async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 360, height: 844 })
  const failures: string[] = []
  for (const route of routes) {
    await page.goto(route)
    const smallTargets = await page.locator('button, summary, input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"], a.button, nav a, .article-toc a').evaluateAll(elements => elements.flatMap(element => {
      const html = element as HTMLElement
      if (html.getClientRects().length === 0 || getComputedStyle(html).visibility === 'hidden') return []
      const box = html.getBoundingClientRect()
      if (box.width >= 44 && box.height >= 44) return []
      return [`${html.tagName.toLowerCase()}.${html.className} ${JSON.stringify(html.textContent?.trim().slice(0, 60))}: ${box.width.toFixed(1)}x${box.height.toFixed(1)}`]
    }))
    failures.push(...smallTargets.map(target => `${route}: ${target}`))
    const zoomTriggeringInputs = await page.locator('input:not([type="hidden"]), textarea, select').evaluateAll(elements => elements.flatMap(element => {
      if (element.getClientRects().length === 0) return []
      const fontSize = Number.parseFloat(getComputedStyle(element).fontSize)
      return fontSize >= 16 ? [] : [`${element.tagName.toLowerCase()}: ${fontSize}px`]
    }))
    failures.push(...zoomTriggeringInputs.map(target => `${route}: input triggers iOS zoom, ${target}`))
  }
  expect(failures).toEqual([])
})

test('desktop language menu dismisses on Escape and outside click with focus restored', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/en')
  const menu = page.locator('.lang-menu')
  const summary = menu.locator('summary')
  await summary.click()
  expect(await menu.evaluate(element => element.open)).toBe(true)
  await page.keyboard.press('Escape')
  expect(await menu.evaluate(element => element.open)).toBe(false)
  await expect(summary).toBeFocused()
  await summary.click()
  await page.locator('.hero-copy > p').first().click()
  expect(await menu.evaluate(element => element.open)).toBe(false)
})

test('public navigation, article anchors and not-found pages remain usable at 200% zoom and in landscape', async ({ page }) => {
  for (const route of ['/en', '/zh/guides/second-entry-h2', '/zh-TW/demo/wait-for-confirmation', '/en/missing-mobile-page', '/missing-mobile-page']) {
    await page.goto(route)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    for (const width of [844, 422]) {
      // 200% browser zoom on an 844px landscape viewport leaves 422 CSS px.
      // CSS body zoom does not update media queries and is not an equivalent test.
      await page.setViewportSize({ width, height: 390 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${route} at ${width}px`).toBeLessThanOrEqual(width)
    }
  }
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto('/en')
  await page.getByRole('button', { name: 'Toggle navigation', exact: true }).click()
  const navigation = page.getByRole('navigation', { name: 'Main navigation', exact: true })
  await expect(navigation.getByRole('link', { name: 'Log in', exact: true })).toBeVisible()
  // T17 导航精简：主导航只留使用指南；登录链接落地终端 /opportunities（ui=dev 深链）
  await expect(navigation.locator('.nav-links a')).toHaveCount(1)
  await expect(navigation.getByRole('link', { name: 'Log in', exact: true })).toHaveAttribute('href', /returnTo=%2Fopportunities/)
  await page.keyboard.press('Escape')
  await expect(navigation).toBeHidden()
  await expect(page.getByRole('button', { name: 'Toggle navigation', exact: true })).toBeFocused()
  await page.setViewportSize({ width: 844, height: 390 })
  await page.getByRole('button', { name: 'Toggle navigation', exact: true }).click()
  const lastNavigationAction = navigation.getByRole('link', { name: 'Request access', exact: true })
  await lastNavigationAction.scrollIntoViewIfNeeded()
  await expect(lastNavigationAction).toBeInViewport()
  await page.goto('/en/guides/second-entry-h2')
  await page.locator('.article-toc a[href="#sources"]').click()
  await expect(page.locator('#sources')).toBeInViewport()
})

test('home narrative controls and conclusion do not overlap at phone widths', async ({ page }) => {
  for (const width of [320, 360, 412]) {
    await page.setViewportSize({ width, height: 740 })
    for (const locale of ['en', 'zh']) {
      await page.goto(`/${locale}`)
      const targets = await page.locator('[data-playback]').locator('[data-risk], [class*="conclusion"]').evaluateAll(elements => elements.flatMap(element => {
        if (element.getClientRects().length === 0) return []
        const box = element.getBoundingClientRect()
        return [{ text: element.textContent?.trim().slice(0, 50), left: box.left, right: box.right, top: box.top, bottom: box.bottom }]
      }))
      const overlaps: string[] = []
      for (let first = 0; first < targets.length; first++) {
        for (let second = first + 1; second < targets.length; second++) {
          const a = targets[first], b = targets[second]
          if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) {
            overlaps.push(`${a.text} ↔ ${b.text}`)
          }
        }
      }
      expect(overlaps, locale).toEqual([])
    }
  }
})
