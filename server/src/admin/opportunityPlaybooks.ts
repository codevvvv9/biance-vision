/**
 * 机会手册管理端点（docs/specs/opportunity-playbooks-admin.md）：
 * 文档 doc_md + 配置 config 双层一体版本化——草稿/发布/回滚/归档全走 DB；
 * 发布即失效手册加载层缓存（本进程立即，user-api/worker ≤30 秒 TTL 跟随）。
 * 写操作（发布/回滚/归档/恢复/新建）记审计；草稿保存与 import-parse 不记。
 * import-parse 只解析不落库：.md 走 Node 原生解析，.docx 走 research-py Docling 通道。
 */
import { and, asc, desc, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { PlaybookConfigSchema, type PlaybookConfig } from 'biance-vision-brooks'
import { getDb } from '../db.js'
import { kv, log } from '../logger.js'
import { recordAudit } from '../audit.js'
import type { SessionRecord } from '../users.js'
import { parseNative, nativeFormatOf } from '../knowledge/parse.js'
import { blockStats, blocksToMarkdown } from '../knowledge/blocksToMarkdown.js'
import { parseDocument } from '../researchpy.js'
import { invalidatePlaybookCache } from '../opportunities/playbookStore.js'
import { opportunityPlaybookVersions, opportunityPlaybooks } from '../opportunities/models.js'
import type { StoredOpportunityPlaybook, StoredOpportunityPlaybookVersion } from '../opportunities/models.js'

const PATH = '/api/admin/opportunity-playbooks'
const MAX_IMPORT_BYTES = 10 * 1024 * 1024

const error = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode })

/** 新建手册的初始配置：单条默认规则（保证草稿可过 schema；发布前 admin 必须复核） */
export function initialConfig(): PlaybookConfig {
  return {
    marketTypes: ['usdm_perp'],
    legMaxPct: 100,
    requiresDirectionClear: false,
    dailyLossStop: false,
    breakevenMaxRate: null,
    holdBars: 2,
    validity: { kind: 'window', seconds: 120 },
    rules: [{
      id: 'R1', interval: '5m', kinds: ['H2', 'L2'], grade: 'main',
      requiresTrend: false, higher: '15m', horizon: '10m', side: 'by_direction', window: true,
    }],
  }
}

const NEW_MANUAL_SCHEMA = z.object({
  slug: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/, '标识用小写字母/数字/连字符，2-40 字符'),
  name: z.string().min(1).max(60),
}).strict()

async function getManual(id: string): Promise<StoredOpportunityPlaybook> {
  const [row] = await getDb()!.select().from(opportunityPlaybooks).where(eq(opportunityPlaybooks.id, id)).limit(1)
  if (row === undefined) throw error(404, '手册不存在')
  return row
}

async function listVersions(playbookId: string): Promise<StoredOpportunityPlaybookVersion[]> {
  return getDb()!.select().from(opportunityPlaybookVersions)
    .where(eq(opportunityPlaybookVersions.playbookId, playbookId))
    .orderBy(desc(opportunityPlaybookVersions.version))
}

async function currentDraft(playbookId: string): Promise<StoredOpportunityPlaybookVersion | null> {
  const [row] = await getDb()!.select().from(opportunityPlaybookVersions)
    .where(and(eq(opportunityPlaybookVersions.playbookId, playbookId), isNull(opportunityPlaybookVersions.publishedAt)))
    .orderBy(desc(opportunityPlaybookVersions.version)).limit(1)
  return row ?? null
}

/** 草稿保存：无草稿则按最高已发布版本 +1 新建；有草稿则原位覆盖（版本号不随保存次数膨胀） */
async function nextDraftVersion(playbookId: string): Promise<number> {
  const draft = await currentDraft(playbookId)
  if (draft !== null) return draft.version
  const [top] = await getDb()!.select({ version: opportunityPlaybookVersions.version })
    .from(opportunityPlaybookVersions)
    .where(eq(opportunityPlaybookVersions.playbookId, playbookId))
    .orderBy(desc(opportunityPlaybookVersions.version)).limit(1)
  return (top?.version ?? 0) + 1
}

function invalidate(): void {
  invalidatePlaybookCache()
  log.info('opportunities', '手册缓存已失效（本进程立即生效）')
}

interface DraftInput {
  docMd: string
  config: PlaybookConfig
  name?: string
  /** 乐观锁：手册行 updated_at 的毫秒时间戳；不匹配 409 */
  expectedUpdatedAt?: number
}

/** 存草稿（zod 校验在端点层做，字段级错误返回前端） */
async function saveDraft(id: string, session: SessionRecord, input: DraftInput): Promise<StoredOpportunityPlaybookVersion> {
  const db = getDb()!
  const manual = await getManual(id)
  if (input.expectedUpdatedAt !== undefined && manual.updatedAt.getTime() !== input.expectedUpdatedAt) {
    throw error(409, '手册已被其他人修改，请刷新后重试')
  }
  const version = await nextDraftVersion(id)
  const rows = await db.insert(opportunityPlaybookVersions)
    .values({ playbookId: id, version, docMd: input.docMd, config: input.config, publishedAt: null, createdBy: session.username })
    .onConflictDoUpdate({
      target: [opportunityPlaybookVersions.playbookId, opportunityPlaybookVersions.version],
      set: { docMd: input.docMd, config: input.config, createdBy: session.username },
    })
    .returning()
  await db.update(opportunityPlaybooks)
    .set({ name: input.name?.trim() || manual.name, updatedAt: new Date() })
    .where(eq(opportunityPlaybooks.id, id))
  log.ok('opportunities', '手册草稿保存', kv({ 手册: id, 版本: version, 操作者: session.username }))
  return rows[0]
}

async function publishDraft(id: string, session: SessionRecord): Promise<StoredOpportunityPlaybookVersion> {
  const db = getDb()!
  const manual = await getManual(id)
  if (manual.status === 'archived') throw error(400, '手册已归档，先恢复再发布')
  const draft = await currentDraft(id)
  if (draft === null) throw error(400, '没有待发布的草稿：先修改内容并保存草稿')
  const published = await db.transaction(async (tx) => {
    const rows = await tx.update(opportunityPlaybookVersions)
      .set({ publishedAt: new Date() })
      .where(and(
        eq(opportunityPlaybookVersions.playbookId, id),
        eq(opportunityPlaybookVersions.version, draft.version),
        isNull(opportunityPlaybookVersions.publishedAt),
      ))
      .returning()
    if (rows.length === 0) throw error(409, '发布冲突（草稿状态已变化），请刷新后重试')
    await tx.update(opportunityPlaybooks)
      .set({ status: 'published', currentVersion: draft.version, updatedAt: new Date() })
      .where(eq(opportunityPlaybooks.id, id))
    return rows[0]
  })
  invalidate()
  recordAudit(session, {
    action: 'playbook_publish', target: id,
    detail: `发布手册「${manual.name}」v${draft.version}`,
  })
  log.ok('opportunities', '手册发布', kv({ 手册: id, 版本: draft.version, 操作者: session.username }))
  return published
}

/** 回滚：复制历史已发布版本内容存为新版本并立即发布（原版本内容不变） */
async function rollbackTo(id: string, session: SessionRecord, toVersion: number): Promise<StoredOpportunityPlaybookVersion> {
  const db = getDb()!
  const manual = await getManual(id)
  const [target] = await db.select().from(opportunityPlaybookVersions)
    .where(and(
      eq(opportunityPlaybookVersions.playbookId, id),
      eq(opportunityPlaybookVersions.version, toVersion),
    )).limit(1)
  if (target === undefined || target.publishedAt === null) throw error(400, '只能回滚到已发布的历史版本')
  const version = await nextDraftVersion(id)
  if (version === toVersion) throw error(400, '该版本已是最新，无需回滚')
  const created = await db.transaction(async (tx) => {
    const rows = await tx.insert(opportunityPlaybookVersions)
      .values({
        playbookId: id, version, docMd: target.docMd, config: target.config,
        publishedAt: new Date(), createdBy: session.username,
      })
      .returning()
    await tx.update(opportunityPlaybooks)
      .set({ status: 'published', currentVersion: version, updatedAt: new Date() })
      .where(eq(opportunityPlaybooks.id, id))
    return rows[0]
  })
  invalidate()
  recordAudit(session, {
    action: 'playbook_rollback', target: id,
    detail: `手册「${manual.name}」回滚：v${toVersion} 的内容发布为 v${version}`,
  })
  log.ok('opportunities', '手册回滚', kv({ 手册: id, 自: toVersion, 新版本: version, 操作者: session.username }))
  return created
}

async function setStatus(id: string, session: SessionRecord, status: 'archived' | 'published'): Promise<void> {
  const manual = await getManual(id)
  if (status === 'archived' && manual.currentVersion === null) throw error(400, '尚未发布过的手册无需归档')
  if (status === 'published' && manual.currentVersion === null) throw error(400, '尚未发布过的手册无法恢复')
  await getDb()!.update(opportunityPlaybooks).set({ status, updatedAt: new Date() })
    .where(eq(opportunityPlaybooks.id, id))
  invalidate()
  recordAudit(session, {
    action: status === 'archived' ? 'playbook_archive' : 'playbook_restore',
    target: id,
    detail: status === 'archived'
      ? `归档手册「${manual.name}」（用户端不再列出、引擎停止评估）`
      : `恢复手册「${manual.name}」`,
  })
}

export function registerOpportunityPlaybookAdminRoutes(
  app: FastifyInstance,
  deps: { requireSuperadmin: (req: FastifyRequest) => SessionRecord },
): void {
  /** 手册列表（含草稿版本号与当前发布版规则数；直读 DB，不经 TTL 缓存） */
  app.get(PATH, async () => {
    const db = getDb()!
    const rows = await db.select().from(opportunityPlaybooks).orderBy(asc(opportunityPlaybooks.id))
    const versions = await db.select().from(opportunityPlaybookVersions)
    const draftByPlaybook = new Map<string, number>()
    const publishedByPlaybook = new Map<string, StoredOpportunityPlaybookVersion>()
    for (const v of versions) {
      if (v.publishedAt === null) {
        draftByPlaybook.set(v.playbookId, Math.max(draftByPlaybook.get(v.playbookId) ?? 0, v.version))
      } else {
        const existing = publishedByPlaybook.get(v.playbookId)
        if (existing === undefined || existing.version < v.version) publishedByPlaybook.set(v.playbookId, v)
      }
    }
    return {
      playbooks: rows.map((row) => {
        const published = row.currentVersion !== null ? publishedByPlaybook.get(row.id) : undefined
        const current = published !== undefined && published.version === row.currentVersion
          ? published
          : [...publishedByPlaybook.values()].filter((v) => v.playbookId === row.id)
            .sort((a, b) => b.version - a.version)[0]
        return {
          id: row.id,
          name: row.name,
          status: row.status,
          currentVersion: row.currentVersion,
          draftVersion: draftByPlaybook.get(row.id) ?? null,
          rulesCount: current?.config.rules.length ?? null,
          updatedAt: row.updatedAt.getTime(),
          expectedUpdatedAt: row.updatedAt.getTime(),
        }
      }),
    }
  })

  /** 新建手册（初始配置 = 单条默认规则；文档给骨架，admin 再编辑） */
  app.post(PATH, async (req) => {
    const session = deps.requireSuperadmin(req)
    const parsed = NEW_MANUAL_SCHEMA.safeParse(req.body)
    if (!parsed.success) throw error(400, parsed.error.issues[0]?.message ?? '参数不合法')
    const { slug, name } = parsed.data
    const [existing] = await getDb()!.select({ id: opportunityPlaybooks.id })
      .from(opportunityPlaybooks).where(eq(opportunityPlaybooks.id, slug)).limit(1)
    if (existing !== undefined) throw error(409, `手册标识已存在：${slug}`)
    const config = initialConfig()
    await getDb()!.insert(opportunityPlaybooks).values({ id: slug, name, status: 'draft', currentVersion: null })
    await getDb()!.insert(opportunityPlaybookVersions).values({
      playbookId: slug, version: 1, docMd: `# ${name}\n\n> 由管理端新建：先在「评估配置」确认规则与阈值，再回来补这份文档。\n`,
      config, publishedAt: null, createdBy: session.username,
    })
    invalidate()
    recordAudit(session, { action: 'playbook_create', target: slug, detail: `新建手册「${name}」（${slug}）` })
    log.ok('opportunities', '新建手册', kv({ 手册: slug, 名称: name, 操作者: session.username }))
    return { id: slug }
  })

  /** 导入解析：.md/.docx → Markdown（只解析不落库；解析结果必须人工确认） */
  app.post(PATH + '/import-parse', async (req) => {
    deps.requireSuperadmin(req)
    if (!req.isMultipart()) throw error(400, '请用 multipart/form-data 上传文件（file 字段）')
    let file: { buffer: Buffer; filename: string } | null = null
    for await (const part of req.parts({ limits: { fileSize: MAX_IMPORT_BYTES, files: 1 } })) {
      if (part.type === 'file') file = { buffer: Buffer.from(await part.toBuffer()), filename: part.filename }
    }
    if (file === null) throw error(400, '缺少 file 字段（.docx 或 .md 文件）')
    const { buffer, filename } = file
    if (buffer.byteLength === 0) throw error(400, '文件为空')
    const lower = filename.toLowerCase()
    const startedAt = Date.now()
    let docMd: string
    let stats: { headings: number; tables: number; paragraphs: number }
    if (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.txt')) {
      const isMarkdown = lower.endsWith('.md') || lower.endsWith('.markdown')
      const text = buffer.toString('utf8')
      if (isMarkdown) {
        // Markdown 原文直接采用（原生解析只为统计结构）
        const parsed = parseNative('md', text)
        docMd = text.trim()
        stats = blockStats(parsed.blocks)
      } else {
        const parsed = parseNative('txt', text)
        docMd = blocksToMarkdown(parsed.blocks)
        stats = blockStats(parsed.blocks)
      }
    } else if (lower.endsWith('.docx')) {
      const response = await parseDocument({
        docId: `playbook-${Date.now()}`,
        fileName: filename,
        contentBase64: buffer.toString('base64'),
      })
      if (response.status !== 'ok') throw error(422, `解析失败：${response.error ?? '文档内容无法识别'}；可转存 .md 重试，或直接在编辑器书写`)
      // PyParseBlock.text 可空 → 归一成 ParsedBlock（空文本块丢弃）
      const blocks = response.blocks
        .filter((block) => typeof block.text === 'string' && block.text.trim() !== '')
        .map((block) => ({ kind: block.kind, text: block.text ?? undefined, level: block.level ?? undefined }))
      docMd = blocksToMarkdown(blocks)
      stats = blockStats(blocks)
    } else {
      throw error(400, '不支持的文件类型：仅支持 .docx / .md / .txt（PDF 需 OCR，暂不支持）')
    }
    if (docMd.trim() === '') throw error(422, '解析结果为空：文档可能没有正文内容')
    if (docMd.length > 200_000) throw error(422, '解析结果超过 20 万字，请拆分后再导入')
    log.info('opportunities', '手册文档导入解析', kv({
      文件: filename, 大小: buffer.byteLength, 标题: stats.headings, 表格: stats.tables, 耗时: `${Date.now() - startedAt}ms`,
    }))
    return { docMd, stats, fileName: filename }
  })

  /** 详情：手册行 + 版本列表 + 当前草稿内容（编辑器载入） */
  app.get(PATH + '/:id', async (req) => {
    deps.requireSuperadmin(req)
    const id = (req.params as { id: string }).id
    const manual = await getManual(id)
    const versions = await listVersions(id)
    const draft = await currentDraft(id)
    const published = versions.find((v) => v.version === manual.currentVersion && v.publishedAt !== null) ?? null
    return {
      manual: {
        id: manual.id, name: manual.name, status: manual.status,
        currentVersion: manual.currentVersion, updatedAt: manual.updatedAt.getTime(),
      },
      versions: versions.map((v) => ({
        version: v.version,
        publishedAt: v.publishedAt?.getTime() ?? null,
        createdBy: v.createdBy,
        createdAt: v.createdAt.getTime(),
      })),
      draft: draft === null ? null : { version: draft.version, docMd: draft.docMd, config: draft.config },
      published: published === null ? null : { version: published.version, docMd: published.docMd, config: published.config },
    }
  })

  /** 历史版本正文（预览/回滚确认） */
  app.get(PATH + '/:id/versions/:version', async (req) => {
    deps.requireSuperadmin(req)
    const id = (req.params as { id: string }).id
    const version = Number((req.params as { version: string }).version)
    if (!Number.isInteger(version)) throw error(400, '版本号不合法')
    const [row] = await getDb()!.select().from(opportunityPlaybookVersions)
      .where(and(
        eq(opportunityPlaybookVersions.playbookId, id),
        eq(opportunityPlaybookVersions.version, version),
      )).limit(1)
    if (row === undefined) throw error(404, '版本不存在')
    return {
      version: row.version,
      docMd: row.docMd,
      config: row.config,
      publishedAt: row.publishedAt?.getTime() ?? null,
      createdBy: row.createdBy,
    }
  })

  /** 存草稿（config 过 schema；失败返回字段级错误） */
  app.put(PATH + '/:id/draft', async (req) => {
    const session = deps.requireSuperadmin(req)
    const id = (req.params as { id: string }).id
    const body = (req.body ?? {}) as Record<string, unknown>
    const parsed = PlaybookConfigSchema.safeParse(body.config)
    if (!parsed.success) {
      throw Object.assign(new Error(parsed.error.issues[0]?.message ?? '配置不合法'), {
        statusCode: 400,
        fieldErrors: parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
      })
    }
    const docMd = typeof body.docMd === 'string' ? body.docMd : ''
    if (docMd.trim() === '' || docMd.length > 200_000) throw error(400, '文档须为 1-200000 字')
    const draft = await saveDraft(id, session, {
      docMd,
      config: parsed.data,
      name: typeof body.name === 'string' ? body.name : undefined,
      expectedUpdatedAt: typeof body.expectedUpdatedAt === 'number' ? body.expectedUpdatedAt : undefined,
    })
    const manual = await getManual(id)
    return {
      draft: { version: draft.version, docMd: draft.docMd, config: draft.config },
      expectedUpdatedAt: manual.updatedAt.getTime(),
    }
  })

  /** 发布当前草稿 */
  app.post(PATH + '/:id/publish', async (req) => {
    const session = deps.requireSuperadmin(req)
    const id = (req.params as { id: string }).id
    const published = await publishDraft(id, session)
    const manual = await getManual(id)
    return {
      version: published.version,
      status: manual.status,
      currentVersion: manual.currentVersion,
    }
  })

  /** 回滚到历史已发布版本（复制内容发布为新版本） */
  app.post(PATH + '/:id/rollback', async (req) => {
    const session = deps.requireSuperadmin(req)
    const id = (req.params as { id: string }).id
    const parsed = z.object({ toVersion: z.number().int().positive() }).strict().safeParse(req.body)
    if (!parsed.success) throw error(400, '参数不合法：toVersion')
    const created = await rollbackTo(id, session, parsed.data.toVersion)
    const manual = await getManual(id)
    return { version: created.version, currentVersion: manual.currentVersion }
  })

  /** 归档 / 恢复 */
  app.post(PATH + '/:id/archive', async (req) => {
    const session = deps.requireSuperadmin(req)
    await setStatus((req.params as { id: string }).id, session, 'archived')
    return { ok: true }
  })
  app.post(PATH + '/:id/restore', async (req) => {
    const session = deps.requireSuperadmin(req)
    await setStatus((req.params as { id: string }).id, session, 'published')
    return { ok: true }
  })
}
