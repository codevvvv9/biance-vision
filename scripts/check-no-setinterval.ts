#!/usr/bin/env node
/**
 * setInterval 禁用守卫（交易机会方案 T1，docs/trading-opportunities-plan.md §3.7）：
 * 全项目硬约束——禁止 `setInterval`，所有周期任务一律 `setTimeout` 自调度
 * （跑完再排下一次，句柄可 clearTimeout），周期任务统一走 shared/src/timer.ts
 * 的 `createTicker`（web 侧 `useTicker`）。
 *
 * 扫描范围：server/src、web/src、shared/src、packages 各包 src、
 *           website/app、website/components、website/lib、scripts
 * 命中规则：标识符 `setInterval` 后紧跟 `(`（调用），且前面不是标识符字符
 * （排除 `foo.setInterval(` 之外的属性访问同理——属性访问也是调用，同样算命中；
 * 排除的是 `setIntervalState(` 这类更长标识符与 `type X = typeof setInterval`
 * 这类非调用引用）。注释（// 与块注释）整段剥离后再判。
 *
 * 已知豁免（另一条 lane 负责改造，过渡期预期仅剩这一处）：
 *   server/src/structureAlerts/worker.ts —— 结构预警 worker 自身的 ticker。
 *
 * 用法：pnpm timer:check
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.join(__dirname, '..')

const SCAN_ROOTS = [
  'server/src',
  'web/src',
  'shared/src',
  'packages/shared-ui/src',
  'packages/brand/src',
  'packages/platform-contracts/src',
  'website/app',
  'website/components',
  'website/lib',
  'scripts',
]

/** 过渡期说明：server/src/structureAlerts/worker.ts 的 1 处由并行 lane 改造，
 *  守卫不设豁免——T2 完成后 timer:check 恰好剩该一处为预期；全改造完成后归零。 */
const KNOWN_ALLOWED = new Set<string>()

const CALL_RE = /(^|[^A-Za-z0-9_$])setInterval\s*\(/g

/** 逐字符剥离注释与字符串字面量（保留换行与行列结构），避免 `/*` 出现在
 *  字符串/行注释（如 URL 路径 `/api/admin/*`）时被误判为块注释起点 */
function stripComments(src: string): string {
  let out = ''
  let i = 0
  const n = src.length
  const keep = (ch: string) => { out += ch === '\n' ? '\n' : ' ' }
  while (i < n) {
    const c = src[i]
    const next = src[i + 1]
    if (c === '/' && next === '/') { while (i < n && src[i] !== '\n') keep(src[i++]); continue }
    if (c === '/' && next === '*') { keep('/'); keep('*'); i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) keep(src[i++]); if (i < n) { keep('*'); keep('/'); i += 2 } continue }
    if (c === '"' || c === "'" || c === '`') {
      const quote = c
      out += c; i++
      while (i < n) {
        if (src[i] === '\\') { keep(src[i]); keep(src[i + 1] ?? ' '); i += 2; continue }
        if (src[i] === quote) { out += quote; i++; break }
        if (src[i] === '\n' && quote !== '`') { out += '\n'; i++; break }
        out += src[i]; i++
      }
      continue
    }
    out += c; i++
  }
  return out
}

function* walk(dir: string): Generator<string> {
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) yield* walk(full)
    else if (/\.(ts|tsx|mts|cts|mjs|js)$/.test(name)) yield full
  }
}

const hits: string[] = []
for (const rel of SCAN_ROOTS) {
  const abs = path.join(ROOT, rel)
  for (const file of walk(abs)) {
    const relPath = path.relative(ROOT, file).replaceAll('\\', '/')
    const src = stripComments(readFileSync(file, 'utf8'))
    for (const m of src.matchAll(CALL_RE)) {
      const line = src.slice(0, m.index + m[1].length).split('\n').length
      const entry = `${relPath}:${line}`
      if (KNOWN_ALLOWED.has(relPath)) continue
      hits.push(entry)
    }
  }
}

if (hits.length > 0) {
  console.error(`✗ timer:check 失败：发现 ${hits.length} 处 setInterval 调用（全项目禁用，请改用 shared/src/timer.ts 的 createTicker / web 的 useTicker，setTimeout 自调度）：`)
  for (const h of hits) console.error(`  ${h}`)
  process.exit(1)
}
console.log('✓ timer:check 通过：全项目无 setInterval 调用')
