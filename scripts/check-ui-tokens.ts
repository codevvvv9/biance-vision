/**
 * UI 基础变量守卫（docs/ui-style-guide.md §1–§3、§10）
 *
 * 受检范围内的 CSS / TSX 只能使用 web/src/styles/tokens.css 里定义的变量：
 *   1. 不写死色值（#hex / rgb() / hsl()）；软底、遮罩一律引用语义变量
 *   2. var(--x) 的 x 必须在 tokens.css（或本文件）里有定义；不允许 var(--x, 字面量兜底)
 *   3. font-size 不小于 12px
 *   4. margin / padding / gap 只用 --sp-* 刻度（0 / auto / calc(var(--sp-*)) 允许）
 *   5. border-radius 只用 --radius / --radius-sm / 999px / 50% / 0
 *   6. 界面代码（TSX）里不用 emoji 当图标；行内 style 不写色值
 *   7. t('ns:key.path') 静态词条必须存在于 zh-CN 词典（动态拼接的词条只列出供人工核对）
 *
 * 另有三条全站硬规则（不区分存量/新代码）：< 12px 字号、Unicode 字符/emoji 当图标、词典文案带 emoji。
 *
 * 运行：pnpm ui:tokens-check        新样式目录一律加进 SCOPES；存量目录在文末只做统计。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = new URL('../', import.meta.url).pathname
const TOKENS_FILE = 'web/src/styles/tokens.css'
/** 受检范围（相对仓库根）：交易机会模块起，新页面/组件目录一律追加到这里 */
const SCOPES = ['web/src/opportunities', 'web/src/components/chart']
/** 只统计不判失败的范围（存量）：列出写死色值数量，供逐步清零 */
const LEGACY_SCOPES = ['web/src/styles', 'web/src/pages', 'web/src/research', 'web/src/components', 'web/src/brooks', 'web/src/ai', 'web/src/membership']
const LOCALES = 'packages/shared-ui/src/locales/zh-CN'

type Violation = { rule: string; file: string; line: number; detail: string }
const violations: Violation[] = []
const notes: string[] = []

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

// ---------- tokens ----------
const tokenNames = new Set<string>()
for (const m of readFileSync(join(ROOT, TOKENS_FILE), 'utf8').matchAll(/(--[a-z0-9-]+)\s*:/gi)) tokenNames.add(m[1])

const lineOf = (text: string, index: number): number => text.slice(0, index).split('\n').length
const rel = (file: string): string => relative(ROOT, file)
const SPACING_PROPS = /^(margin|padding|gap|row-gap|column-gap)(-(top|right|bottom|left))?$/

/** 按顶层空白切分声明值（括号内的空白不切，calc(var(--sp-8) * 2 + var(--sp-6)) 是一个片段） */
function splitTopLevel(value: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of value.trim()) {
    if (ch === '(') depth++
    if (ch === ')') depth--
    if (/\s/.test(ch) && depth === 0) {
      if (cur) out.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur) out.push(cur)
  return out
}

function checkCss(file: string): void {
  const text = readFileSync(file, 'utf8')
  const localTokens = new Set<string>()
  for (const m of text.matchAll(/(--[a-z0-9-]+)\s*:/g)) localTokens.add(m[1])
  // 逐条声明检查（property: value），避免把选择器里的 #id 当成色值
  for (const m of text.matchAll(/([a-z-]+)\s*:\s*([^;{}]+)/g)) {
    const prop = m[1]!
    const value = m[2]!
    const line = lineOf(text, m.index!)
    if (/^--/.test(prop)) {
      // 组件内自定义属性：值里同样不许写死色值
      if (/#[0-9a-fA-F]{3,8}\b/.test(value) || /(?:rgba?|hsla?)\(/.test(value)) {
        violations.push({ rule: '写死色值', file: rel(file), line, detail: `${prop}: ${value.trim()}` })
      }
      continue
    }
    if (/#[0-9a-fA-F]{3,8}\b/.test(value) || /(?:rgba?|hsla?)\(/.test(value)) {
      violations.push({ rule: '写死色值', file: rel(file), line, detail: `${prop}: ${value.trim()}` })
    }
    for (const v of value.matchAll(/var\(\s*(--[a-z0-9-]+)\s*(,)?/g)) {
      if (v[2]) violations.push({ rule: 'var 带字面量兜底', file: rel(file), line, detail: `${prop}: ${value.trim()}` })
      else if (!tokenNames.has(v[1]!) && !localTokens.has(v[1]!)) {
        violations.push({ rule: '未定义的变量', file: rel(file), line, detail: `${v[1]} 不在 ${TOKENS_FILE}` })
      }
    }
    if (prop === 'font-size') {
      const px = /([\d.]+)px/.exec(value)
      if (px && Number(px[1]) < 12) violations.push({ rule: '字号小于 12px', file: rel(file), line, detail: value.trim() })
    }
    if (SPACING_PROPS.test(prop)) {
      const parts = splitTopLevel(value)
      for (const part of parts) {
        if (/^(0|auto)$/.test(part) || /^var\(--sp-\d+\)$/.test(part)) continue
        if (/^calc\(.*\)$/.test(part) && !/\d+(\.\d+)?px/.test(part)) continue
        violations.push({ rule: '间距不在 --sp-* 刻度', file: rel(file), line, detail: `${prop}: ${value.trim()}` })
        break
      }
    }
    if (prop === 'border-radius') {
      const ok = value.trim().split(/\s+/).every((p) => /^(var\(--radius(-sm)?\)|999px|50%|0)$/.test(p))
      if (!ok) violations.push({ rule: '圆角不用 --radius 变量', file: rel(file), line, detail: value.trim() })
    }
  }
}

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function checkTsx(file: string, dict: Map<string, Set<string>>): void {
  const raw = readFileSync(file, 'utf8')
  const text = stripComments(raw)
  for (const m of text.matchAll(/\p{Extended_Pictographic}/gu)) {
    violations.push({ rule: '界面代码用 emoji 当图标', file: rel(file), line: lineOf(text, m.index!), detail: m[0] })
  }
  for (const m of text.matchAll(/style=\{\{[^}]*\}\}/g)) {
    if (/#[0-9a-fA-F]{3,8}['"]/.test(m[0]) || /rgba?\(/.test(m[0])) {
      violations.push({ rule: '行内 style 写死色值', file: rel(file), line: lineOf(text, m.index!), detail: m[0].slice(0, 80) })
    }
  }
  for (const m of text.matchAll(/\bt\(\s*(['"])([a-z-]+):([A-Za-z0-9_.-]+)\1/g)) {
    const keys = dict.get(m[2]!)
    if (keys && !keys.has(m[3]!)) violations.push({ rule: '词条不存在于 zh-CN 词典', file: rel(file), line: lineOf(text, m.index!), detail: `${m[2]}:${m[3]}` })
  }
  for (const m of text.matchAll(/\bt\(\s*`([a-z-]+):([A-Za-z0-9_.-]*)\$\{/g)) {
    notes.push(`${rel(file)}:${lineOf(text, m.index!)} 动态词条 ${m[1]}:${m[2]}\${…} —— 请确认每个取值都有词条`)
  }
}

// ---------- 词典（zh-CN 为基准） ----------
const dict = new Map<string, Set<string>>()
const flatKeys = (obj: unknown, prefix: string, out: Set<string>): void => {
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const key = prefix ? `${prefix}.${k}` : k
      if (v && typeof v === 'object') flatKeys(v, key, out)
      else out.add(key)
    }
  }
}
for (const file of readdirSync(join(ROOT, LOCALES))) {
  if (!file.endsWith('.json')) continue
  const keys = new Set<string>()
  flatKeys(JSON.parse(readFileSync(join(ROOT, LOCALES, file), 'utf8')), '', keys)
  dict.set(file.replace(/\.json$/, ''), keys)
}

// ---------- 执行 ----------
let scanned = 0
for (const scope of SCOPES) {
  for (const file of walk(join(ROOT, scope))) {
    if (file.endsWith('.css')) { checkCss(file); scanned++ }
    else if (file.endsWith('.tsx')) { checkTsx(file, dict); scanned++ }
  }
}

const legacyColorCounts: [number, string][] = []
for (const scope of LEGACY_SCOPES) {
  try {
    for (const file of walk(join(ROOT, scope))) {
      if (!file.endsWith('.css') || rel(file) === TOKENS_FILE) continue
      const css = readFileSync(file, 'utf8')
      const n = [...css.matchAll(/#[0-9a-fA-F]{3,8}\b|(?:rgba?|hsla?)\(/g)]
        .filter((m) => {
          // 只统计声明值里的色值（跳过选择器里的 #id）
          const before = css.slice(0, m.index!)
          const lastBrace = Math.max(before.lastIndexOf('{'), before.lastIndexOf(';'))
          // 声明值 = 上一条声明/规则起点之后出现了「属性:」
          return before.slice(lastBrace + 1).includes(':')
        }).length
      if (n > 0) legacyColorCounts.push([n, rel(file)])
    }
  } catch { /* 目录不存在则跳过 */ }
}

// ---------- 全站硬规则（存量与新代码一视同仁；规范 §2 最小字号 / §3.1 图标） ----------
// a) 任何样式表不得出现 < 12px 的字号（含管理端）
for (const file of walk(join(ROOT, 'web/src'))) {
  if (file.endsWith('.css')) {
    const css = readFileSync(file, 'utf8')
    for (const m of css.matchAll(/font-size:\s*(?:[0-9](?:\.\d)?|1[01](?:\.\d)?)px/g)) {
      violations.push({ rule: '字号小于 12px（全站）', file: rel(file), line: lineOf(css, m.index!), detail: m[0] })
    }
    continue
  }
  if (!file.endsWith('.tsx')) continue
  // c) TSX 里不把 Unicode 字符当图标：只报「独占一个文本节点」的 ✕ ✓ ▲ ▼ ◆ ▮ ☰ ↗ ↑ ↓ 等，正文里夹带的不算
  const tsx = stripComments(readFileSync(file, 'utf8'))
  for (const m of tsx.matchAll(/>\s*[✕✖✗✓▲▼◆▮☰◉⌾◫✦⚡●○×↗↘↑↓]\s*</gu)) {
    violations.push({ rule: 'Unicode 字符当图标（全站）', file: rel(file), line: lineOf(tsx, m.index!), detail: m[0].trim() })
  }
  for (const m of tsx.matchAll(/\p{Extended_Pictographic}/gu)) {
    violations.push({ rule: '界面代码用 emoji 当图标（全站）', file: rel(file), line: lineOf(tsx, m.index!), detail: m[0] })
  }
}
// b) 三语词典文案不带 emoji（图标由 TSX 的 SVG 承担）
for (const locale of ['zh-CN', 'zh-TW', 'en-US']) {
  for (const file of readdirSync(join(ROOT, 'packages/shared-ui/src/locales', locale))) {
    if (!file.endsWith('.json')) continue
    const text = readFileSync(join(ROOT, 'packages/shared-ui/src/locales', locale, file), 'utf8')
    for (const m of text.matchAll(/\p{Extended_Pictographic}/gu)) {
      violations.push({ rule: '词典文案带 emoji', file: `packages/shared-ui/src/locales/${locale}/${file}`, line: lineOf(text, m.index!), detail: m[0] })
    }
  }
}

if (notes.length) {
  console.log(`ℹ 动态词条 ${notes.length} 处（不判失败，人工核对）：`)
  for (const n of notes) console.log(`   ${n}`)
}
console.log(`ℹ 存量样式写死色值（不在受检范围，仅统计，逐步清零）：`)
for (const [n, file] of legacyColorCounts.sort((a, b) => b[0] - a[0]).slice(0, 12)) console.log(`   ${String(n).padStart(4)}  ${file}`)
const legacyTotal = legacyColorCounts.reduce((s, [n]) => s + n, 0)
console.log(`   共 ${legacyTotal} 处 / ${legacyColorCounts.length} 个文件`)

if (violations.length) {
  console.error(`\n✖ ui:tokens-check 失败：${violations.length} 处（扫描 ${scanned} 个文件：${SCOPES.join(', ')}）`)
  const byRule = new Map<string, Violation[]>()
  for (const v of violations) byRule.set(v.rule, [...(byRule.get(v.rule) ?? []), v])
  for (const [rule, list] of byRule) {
    console.error(`\n[${rule}] ${list.length} 处`)
    for (const v of list) console.error(`   ${v.file}:${v.line}  ${v.detail}`)
  }
  process.exit(1)
}
console.log(`\n✔ ui:tokens-check 通过（扫描 ${scanned} 个文件：${SCOPES.join(', ')}；token ${tokenNames.size} 个）`)
