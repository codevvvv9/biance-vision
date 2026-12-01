/// <reference lib="dom" />

import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import type { Page } from '@playwright/test'

const webRequire = createRequire(new URL('../package.json', import.meta.url))
const { chromium } = webRequire('@playwright/test') as typeof import('@playwright/test')
const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const outputDir = process.env.WORKBENCH_QA_OUTPUT || path.join(tmpdir(), 'bv-workbench-qa')
mkdirSync(outputDir, { recursive: true })

async function assertFits(page: Page, label: string): Promise<void> {
  const dimensions = await page.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }))
  assert.ok(dimensions.content <= dimensions.viewport + 1, `${label}: horizontal overflow ${dimensions.content} > ${dimensions.viewport}`)
  const smallTargets = await page.locator('.btn').evaluateAll(elements => elements.flatMap(element => {
    const box = element.getBoundingClientRect()
    return box.width + 0.01 >= 44 && box.height + 0.01 >= 44 ? [] : [`${box.width}x${box.height}`]
  }))
  assert.deepEqual(smallTargets, [], `${label}: every action must be at least 44x44 CSS px`)
}

process.env.GEO_BLOCK_CN = 'on'
process.env.GEO_BLOCK_CN_LIST = fileURLToPath(new URL('../../server/data/cn-ip-list.txt', import.meta.url))
delete process.env.GEO_BLOCK_ALLOW
const { initGeoBlock, isRegionBlocked, geoBlockStatus, registerGeoBlock } = await import('../../server/src/geoblock.js')
initGeoBlock()
assert.ok(geoBlockStatus().active, 'GeoIP fixture must use the real active CN range list')
assert.equal(isRegionBlocked('1.0.1.1'), true, 'fixture IP must be blocked by the real range list')

const app = Fastify({ logger: false })
app.get('/mobile-geo-check', async () => ({ ok: true }))
registerGeoBlock(app, () => '1.0.1.1')
await app.ready()
const response = await app.inject({ method: 'GET', url: '/mobile-geo-check', headers: { accept: 'text/html' } })
assert.equal(response.statusCode, 403)
assert.match(response.headers['content-type'] ?? '', /text\/html/)

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_EXECUTABLE || (existsSync(macChrome) ? macChrome : undefined) })
const errors: string[] = []
try {
  const context = await browser.newContext({ viewport: { width: 320, height: 740 }, isMobile: true, hasTouch: true })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  await page.route('http://geo.test/', route => route.fulfill({ status: 403, contentType: 'text/html; charset=utf-8', body: response.body }))
  await page.goto('http://geo.test/')
  await page.locator('h1').waitFor()
  assert.match(await page.locator('meta[name="viewport"]').getAttribute('content') ?? '', /viewport-fit=cover/)
  for (const size of [{ width: 320, height: 740 }, { width: 360, height: 800 }, { width: 412, height: 915 }, { width: 844, height: 390 }]) {
    await page.setViewportSize(size)
    await assertFits(page, `GeoIP 403 at ${size.width}x${size.height}`)
  }
  await page.locator('#copy').click()
  await page.waitForFunction(() => /已复制|复制失败/.test(document.querySelector('#copy')?.textContent ?? ''))
  await page.screenshot({ path: path.join(outputDir, 'mobile-geoip-403.png'), fullPage: true, animations: 'disabled' })
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ passed: ['real Fastify GeoIP 403', 'four phone sizes', 'viewport/safe-area', '44px actions', 'copy fallback'], screenshot: path.join(outputDir, 'mobile-geoip-403.png') }))
} finally {
  await browser.close()
  await app.close()
}
