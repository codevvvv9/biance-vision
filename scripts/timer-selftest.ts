#!/usr/bin/env tsx
/**
 * createTicker 自测（交易机会方案 T2 验收：fake timers 断言 clearTimeout 被调用）。
 *
 * createTicker 是 setTimeout 自调度基元（shared/src/timer.ts，全项目禁 setInterval）；
 * web 的 useTicker 只是它的 React 包装（fnRef + useEffect + enabled），在 node 环境
 * 无 React 渲染器/定时器环境可直接验证，故本脚本只直测 createTicker——useTicker 的
 * stop 语义与其完全同源（卸载/enabled=false 即调 ticker.stop()），浏览器侧行为由
 * mobile:check / structure:ui-check 钉住。
 *
 * 用法：pnpm timer:selftest（并入 timer:check）
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTicker } from '../shared/src/timer.js'

/** 临时替换 globalThis.clearTimeout，记录每次调用后转发真实现 */
function spyClearTimeout() {
  const calls: unknown[] = []
  const real = globalThis.clearTimeout
  const g = globalThis as { clearTimeout: typeof clearTimeout }
  g.clearTimeout = ((h?: unknown) => {
    calls.push(h)
    return real(h as Parameters<typeof clearTimeout>[0])
  }) as typeof clearTimeout
  return { calls, restore() { g.clearTimeout = real } }
}

test('start 后首个 tick 触发回调，随后自调度（setTimeout 链）', async () => {
  const spy = spyClearTimeout()
  try {
    let n = 0
    const t = createTicker(() => { n++ }, 20)
    t.start()
    await new Promise((r) => setTimeout(r, 70))
    assert.ok(n >= 2, `期望自调度多轮，实际 ${n} 轮`)
    assert.equal(spy.calls.length, 0, '运行中不应 clearTimeout')
    t.stop()
  } finally { spy.restore() }
})

test('stop() 清理 pending 句柄：clearTimeout 被调用且回调不再触发', async () => {
  const spy = spyClearTimeout()
  try {
    let n = 0
    const t = createTicker(() => { n++ }, 30)
    t.start()
    t.stop()
    assert.equal(spy.calls.length, 1, 'stop() 必须调用 clearTimeout')
    assert.ok(spy.calls[0] !== null, '被清理的句柄非空')
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(n, 0, 'stop 后不应再触发回调')
    assert.equal(t.isRunning(), false)
  } finally { spy.restore() }
})

test('stop() 幂等：重复 stop 不重复 clearTimeout', () => {
  const spy = spyClearTimeout()
  try {
    const t = createTicker(() => {}, 100)
    t.start()
    t.stop()
    t.stop()
    assert.equal(spy.calls.length, 1, `第二次 stop 时句柄已为 null，不应再 clearTimeout；实际 ${spy.calls.length} 次`)
  } finally { spy.restore() }
})

test('immediate: true 时 start 即跑一轮，再进入自调度', async () => {
  const spy = spyClearTimeout()
  try {
    let n = 0
    const t = createTicker(() => { n++ }, 50, { immediate: true })
    t.start()
    assert.equal(n, 1, 'immediate 首轮同步触发')
    await new Promise((r) => setTimeout(r, 120))
    assert.ok(n >= 2, '首轮结束后继续自调度')
    t.stop()
    const after = n
    await new Promise((r) => setTimeout(r, 80))
    assert.equal(n, after, 'stop 后不再触发')
  } finally { spy.restore() }
})

test('回调抛错走 onError 且不中断自调度', async () => {
  const spy = spyClearTimeout()
  try {
    let n = 0
    const errors: unknown[] = []
    const t = createTicker(() => {
      n++
      if (n === 1) throw new Error('boom')
    }, 20, { onError: (e) => errors.push(e) })
    t.start()
    await new Promise((r) => setTimeout(r, 70))
    assert.equal(errors.length, 1, '首轮错误交给 onError')
    assert.ok(n >= 2, '出错后仍继续自调度')
    t.stop()
  } finally { spy.restore() }
})
