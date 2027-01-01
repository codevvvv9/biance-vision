/**
 * 机会手册管理域的纯函数验收（docs/specs/opportunitunes-playbooks-admin.md 修订名：
 * opportunity-playbooks-admin.md「验收用例」可离线核对的部分）：
 * - 配置 schema：内置两本往返（configFromDefinition ↔ definitionFromConfig）无损；
 *   空信号 / 规则 id 重复 / 阈值越界 / 空规则表被拦，错误为字段级人话。
 * - 播种资产：server/assets/playbooks/*.md 存在且含规则表（Word 规则卡转换产物）。
 * - 解析块序列化：blocksToMarkdown / blockStats（标题层级、表格原样、figure 丢弃、空块过滤）。
 * 运行：pnpm opportunity-playbooks:check（tsx --test）。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

import {
  BUILTIN_PLAYBOOK_IDS, PlaybookConfigSchema,
  configFromDefinition, definitionFromConfig,
  EVENT_CONTRACT_PLAYBOOK, PERPETUAL_PLAYBOOK,
} from '../shared/dist/index.js'
import type { ParsedBlock } from '../server/src/knowledge/chunk.js'
import { blocksToMarkdown, blockStats } from '../server/src/knowledge/blocksToMarkdown.js'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const ASSETS = path.join(ROOT, 'server', 'assets', 'playbooks')

const BUILTINS = { 'event-contract': EVENT_CONTRACT_PLAYBOOK, perpetual: PERPETUAL_PLAYBOOK }

test('内置两本手册的配置过 schema 且往返无损', () => {
  for (const id of BUILTIN_PLAYBOOK_IDS) {
    const def = BUILTINS[id]
    const config = configFromDefinition(def)
    const parsed = PlaybookConfigSchema.safeParse(config)
    assert.equal(parsed.success, true, `${id} 配置应过 schema：${JSON.stringify(parsed.success ? '' : parsed.error?.issues)}`)
    const roundtrip = definitionFromConfig(id, def.name, parsed.data!)
    assert.deepEqual(roundtrip, def, `${id} 往返应无损`)
  }
})

test('swingK 锁标准·3，不在配置 schema 里', () => {
  const config = configFromDefinition(EVENT_CONTRACT_PLAYBOOK) as Record<string, unknown>
  assert.equal('swingK' in config, false, '配置不得携带 swingK（引擎锁死）')
  assert.equal(definitionFromConfig('x', '任意名', config as never).swingK, 3)
})

test('schema 拦截：规则空信号 / 规则 id 重复 / 腿比越界 / 空规则表', () => {
  const base = configFromDefinition(EVENT_CONTRACT_PLAYBOOK)
  const emptyKinds = { ...base, rules: base.rules.map((r) => ({ ...r, kinds: [] })) }
  assert.equal(PlaybookConfigSchema.safeParse(emptyKinds).success, false)
  const dupIds = { ...base, rules: [...base.rules, { ...base.rules[0]! }] }
  const dup = PlaybookConfigSchema.safeParse(dupIds)
  assert.equal(dup.success, false)
  assert.match(dup.error!.issues[0]!.message, /重复/)
  const legOut = { ...base, legMaxPct: 250 }
  assert.equal(PlaybookConfigSchema.safeParse(legOut).success, false)
  const noRules = { ...base, rules: [] }
  assert.equal(PlaybookConfigSchema.safeParse(noRules).success, false)
})

test('schema 拦截：保本胜率越界 / 下单窗口越界 / 越界周期（4h 不能当高一档）', () => {
  const base = configFromDefinition(PERPETUAL_PLAYBOOK)
  assert.equal(PlaybookConfigSchema.safeParse({ ...base, breakevenMaxRate: 0.9 }).success, false)
  const windowOut = { ...base, validity: { kind: 'window', seconds: 30 } }
  assert.equal(PlaybookConfigSchema.safeParse(windowOut).success, false)
  const badHigher = {
    ...base,
    rules: base.rules.map((r) => ({ ...r, higher: '4h' })),
  }
  assert.equal(PlaybookConfigSchema.safeParse(badHigher).success, false, '高一档闭集是 15m/1h/1d')
})

test('播种资产存在且含规则表（Word 转换产物）', () => {
  for (const id of BUILTIN_PLAYBOOK_IDS) {
    const md = readFileSync(path.join(ASSETS, `${id}.md`), 'utf8')
    assert.ok(md.includes('|'), `${id}.md 应含 GFM 规则表`)
    assert.ok(md.length > 400, `${id}.md 不应是骨架（实际 ${md.length} 字）`)
  }
})

const blocksOf = (...blocks: ParsedBlock[]): ParsedBlock[] => blocks

test('blocksToMarkdown：标题层级 / 表格原样 / 段落 / figure 丢弃 / 空块过滤', () => {
  const blocks = blocksOf(
    { kind: 'heading', level: 1, text: '手册' },
    { kind: 'text', text: '  只在收盘评估。  ' },
    { kind: 'table', text: '| a | b |\n| - | - |\n| 1 | 2 |' },
    { kind: 'figure', figureId: 'fig-1', text: 'ignored' },
    { kind: 'heading', text: '无级别标题' },
    { kind: 'text', text: '   ' },
  )
  const md = blocksToMarkdown(blocks)
  // 缺层级默认 H1（实现约定：?? 1）
  assert.equal(md, '# 手册\n\n只在收盘评估。\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n# 无级别标题')
  const stats = blockStats(blocks)
  assert.deepEqual(stats, { headings: 2, tables: 1, paragraphs: 1 })
})

test('blocksToMarkdown：空输入返回空串', () => {
  assert.equal(blocksToMarkdown([]), '')
  assert.equal(blocksToMarkdown([{ kind: 'figure', text: 'x' }]), '')
})
