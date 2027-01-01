/**
 * 手册加载层（docs/specs/opportunity-playbooks-admin.md「加载层单点」）：
 * DB opportunity_playbooks 是唯一权威；内置两本常量只作播种与兜底。
 * 懒式 TTL 30s 刷新（读取比对时间戳 + 去重 promise；全项目禁 setInterval）。
 * admin-api 发布/回滚/归档后同进程 invalidate 立即生效，user-api/worker ≤30 秒跟随——
 * 评估按 K 线收盘节拍（粒度 ≥60s > TTL），语义仍是「下一根收盘按新配置」。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { asc } from 'drizzle-orm'
import {
  BUILTIN_PLAYBOOK_IDS, PLAYBOOKS, PlaybookConfigSchema,
  configFromDefinition, definitionFromConfig,
  type PlaybookConfig, type PlaybookDefinition,
} from 'biance-vision-brooks'
import { kv, log } from '../logger.js'
import { requireDb } from '../market/common.js'
import { opportunityPlaybookVersions, opportunityPlaybooks } from './models.js'

export interface LoadedPlaybook {
  id: string
  name: string
  status: 'draft' | 'published' | 'archived'
  currentVersion: number | null
  /** 当前发布版文档；从未发布 = null */
  docMd: string | null
  /** 当前发布版配置；从未发布 = null */
  config: PlaybookConfig | null
  /** 引擎入参；配置损坏或未发布 = null（该手册不参与评估） */
  definition: PlaybookDefinition | null
}

const TTL_MS = 30_000
const ASSETS_DIR = path.join(fileURLToPath(new URL('../..', import.meta.url)), 'assets', 'playbooks')

let cache: Map<string, LoadedPlaybook> | null = null
let loadedAt = 0
let reloading: Promise<Map<string, LoadedPlaybook>> | null = null

/** 播种文档：server/assets/playbooks/<id>.md（Word 规则卡一次性转换的产物） */
function readAssetDoc(id: string): string {
  try {
    return fs.readFileSync(path.join(ASSETS_DIR, `${id}.md`), 'utf8').trim()
  } catch {
    log.warn('opportunities', '手册播种文档缺失', kv({ 手册: id, 目录: ASSETS_DIR }))
    return `# ${PLAYBOOKS[id]?.name ?? id}\n`
  }
}

/** 表空时幂等播种两本内置手册（发布 v1；config 取自内置常量） */
async function seedIfEmpty(): Promise<void> {
  const db = requireDb()
  const existing = await db.select({ id: opportunityPlaybooks.id }).from(opportunityPlaybooks).limit(1)
  if (existing.length > 0) return
  for (const id of BUILTIN_PLAYBOOK_IDS) {
    const def = PLAYBOOKS[id]
    await db.insert(opportunityPlaybooks)
      .values({ id, name: def.name, status: 'published', currentVersion: 1 })
      .onConflictDoNothing()
    await db.insert(opportunityPlaybookVersions)
      .values({
        playbookId: id, version: 1, docMd: readAssetDoc(id),
        config: configFromDefinition(def), publishedAt: new Date(), createdBy: 'system-seed',
      })
      .onConflictDoNothing()
  }
  log.ok('opportunities', '内置手册播种完成', kv({ 手册: BUILTIN_PLAYBOOK_IDS.join(' / ') }))
}

function toLoaded(
  row: typeof opportunityPlaybooks.$inferSelect,
  published: typeof opportunityPlaybookVersions.$inferSelect | undefined,
): LoadedPlaybook {
  if (published === undefined) {
    return { id: row.id, name: row.name, status: row.status, currentVersion: null, docMd: null, config: null, definition: null }
  }
  // DB 是权威，但配置仍过一遍 schema（防御：手改库/旧版本残留）；失败不落定义，该手册不评估
  const parsed = PlaybookConfigSchema.safeParse(published.config)
  if (!parsed.success) {
    log.error('opportunities', '手册配置校验失败（该手册不参与评估）',
      kv({ 手册: row.id, 版本: published.version, 问题: parsed.error.issues[0]?.message ?? '' }))
    return {
      id: row.id, name: row.name, status: row.status, currentVersion: published.version,
      docMd: published.docMd, config: null, definition: null,
    }
  }
  return {
    id: row.id, name: row.name, status: row.status, currentVersion: published.version,
    docMd: published.docMd, config: parsed.data,
    definition: definitionFromConfig(row.id, row.name, parsed.data),
  }
}

async function reload(): Promise<Map<string, LoadedPlaybook>> {
  const map = new Map<string, LoadedPlaybook>()
  const db = requireDb()
  await seedIfEmpty()
  const rows = await db.select().from(opportunityPlaybooks).orderBy(asc(opportunityPlaybooks.id))
  const versions = await db.select().from(opportunityPlaybookVersions).orderBy(asc(opportunityPlaybookVersions.version))
  for (const row of rows) {
    // 当前发布版 = 手册表指针指向且已发布的版本；指针缺失兜底取最高已发布版本
    const published = versions.filter((v) => v.playbookId === row.id && v.publishedAt !== null)
    const current = published.find((v) => v.version === row.currentVersion) ?? published.at(-1)
    map.set(row.id, toLoaded(row, current))
  }
  return map
}

async function ensureFresh(): Promise<Map<string, LoadedPlaybook>> {
  if (cache !== null && Date.now() - loadedAt < TTL_MS) return cache
  if (reloading === null) {
    reloading = reload()
      .then((map) => {
        cache = map
        loadedAt = Date.now()
        return map
      })
      .finally(() => {
        reloading = null
      })
  }
  return reloading
}

/** 全部手册（含草稿/归档行；admin 列表用）。definition 仅已发布时有值 */
export async function allPlaybooks(): Promise<LoadedPlaybook[]> {
  return [...(await ensureFresh()).values()]
}

export async function getPlaybookRow(id: string): Promise<LoadedPlaybook | undefined> {
  return (await ensureFresh()).get(id)
}

/** 已发布手册（用户端列表与引擎消费的范围） */
export async function publishedPlaybooks(): Promise<LoadedPlaybook[]> {
  return (await allPlaybooks()).filter((row) => row.status === 'published' && row.definition !== null)
}

/**
 * 引擎取手册定义：DB 命中返回已发布定义（含归档前的存量机会行处理）；
 * id 不在 DB（迁移窗口/DB 降级）回落内置常量并 warn——兜底不是常规路径。
 */
export async function getPublishedDefinition(id: string): Promise<PlaybookDefinition | undefined> {
  const row = (await ensureFresh()).get(id)
  if (row === undefined) {
    const builtin = PLAYBOOKS[id]
    if (builtin !== undefined) {
      log.warn('opportunities', '手册不在 DB（回落内置常量兜底）', kv({ 手册: id }))
      return builtin
    }
    return undefined
  }
  return row.definition ?? undefined
}

/** admin 发布/回滚/归档后调用：下一笔读取强制重载（本进程立即生效） */
export function invalidatePlaybookCache(): void {
  loadedAt = 0
}
