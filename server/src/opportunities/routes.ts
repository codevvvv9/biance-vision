import { eq } from 'drizzle-orm'
import { z } from 'zod'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import {
  OPPORTUNITY_STATUSES, OpportunityActionInputSchema, PlaybookSettingsSchema,
  type OpportunityStatus, type PlaybookId, type PlaybookSettings,
} from 'biance-vision-brooks'
import { assertFeatureAccess } from '../membership/access.js'
import type { SessionRecord } from '../users.js'
import { getPlaybookRow, publishedPlaybooks } from './playbookStore.js'
import type { LoadedPlaybook } from './playbookStore.js'
import {
  discipline, findOwner, getOpportunity, getSettings, ladder, listOpportunities,
  linkEventQuote, monitor, resetSettings, saveSettings, toOpportunity, transition, TransitionError,
} from './store.js'

const PATH = '/api/opportunities'

const error = (statusCode: number, code: string) => Object.assign(new Error(code), { statusCode, code })

/** POST /:id/quote 的输入（T3 契约未含 quote schema，本地 .strict() 单点；与 event_quotes 列对齐） */
const OpportunityQuoteInputSchema = z.object({
  stake: z.number().positive(),
  totalPayout: z.number().positive(),
  direction: z.enum(['above', 'below']),
  expiryAt: z.number().int().positive(),
  strikePrice: z.number().nonnegative(),
}).strict()

export function registerOpportunityRoutes(app: FastifyInstance, requireSession: (req: FastifyRequest) => SessionRecord) {
  /** 门禁 + 所有权：featureAccess('opportunities') 单点，owner 取 users.id（找不到回退用户名） */
  async function owner(req: FastifyRequest): Promise<string> {
    const session = requireSession(req)
    await assertFeatureAccess(session.username, 'opportunities')
    return findOwner(session.username)
  }

  /** 手册存在性走加载层（DB 权威）；id 不存在 404 */
  async function playbookParam(req: FastifyRequest): Promise<LoadedPlaybook> {
    const id = (req.params as { id: string }).id
    const row = await getPlaybookRow(id)
    if (row === undefined) throw error(404, 'not_found')
    return row
  }

  function optional<T extends string>(values: readonly T[], raw: string | undefined, parse: (v: string) => T): T | undefined {
    if (raw === undefined || !values.includes(raw as T)) return undefined
    return parse(raw)
  }

  // ---- 手册定义（已发布，含文档） + 当前用户设置与监控状态 ----
  app.get(PATH + '/playbooks', async (req) => {
    const ownerId = await owner(req)
    const books = await publishedPlaybooks()
    return {
      playbooks: books.map((book) => ({ ...book.definition!, docMd: book.docMd })),
      settings: await Promise.all(books.map(async (book) => ({
        ...await getSettings(ownerId, book.id), playbookId: book.id,
      }))),
    }
  })

  app.get(PATH + '/playbooks/:id/settings', async (req) => {
    const book = await playbookParam(req)
    return { settings: await getSettings(await owner(req), book.id) }
  })

  app.put(PATH + '/playbooks/:id/settings', async (req) => {
    const ownerId = await owner(req)
    const book = await playbookParam(req)
    if (book.status !== 'published') throw error(409, 'playbook_not_published')
    const parsed = PlaybookSettingsSchema.safeParse({ ...(req.body as Record<string, unknown>), playbookId: book.id })
    if (!parsed.success) throw error(400, 'validation_failed')
    return { settings: await saveSettings(ownerId, book.id, parsed.data) }
  })

  app.post(PATH + '/playbooks/:id/reset', async (req) => {
    const book = await playbookParam(req)
    if (book.status !== 'published') throw error(409, 'playbook_not_published')
    return { settings: await resetSettings(await owner(req), book.id) }
  })

  // ---- 机会流（status/playbook/symbol/since/limit 过滤 + meta.discipline + meta.monitor） ----
  app.get(PATH, async (req) => {
    const ownerId = await owner(req)
    const query = req.query as Record<string, string | undefined>
    const now = Date.now()
    const result = await listOpportunities(ownerId, {
      status: optional<OpportunityStatus>(OPPORTUNITY_STATUSES, query.status, (v) => v as OpportunityStatus),
      playbookId: query.playbook as PlaybookId | undefined,
      symbol: query.symbol,
      since: query.since !== undefined && Number.isFinite(Number(query.since)) ? Number(query.since) : undefined,
      limit: query.limit !== undefined && Number.isFinite(Number(query.limit)) ? Number(query.limit) : undefined,
    })
    // 纪律计数按已发布手册逐本返回（内置两本已播种发布，键向后兼容）
    const books = await publishedPlaybooks()
    const disciplineEntries = await Promise.all(books.map(async (book) =>
      [book.id, await discipline(ownerId, book.id, now)] as const))
    return {
      opportunities: result.opportunities.map(toOpportunity),
      next: result.next,
      meta: {
        discipline: Object.fromEntries(disciplineEntries),
        monitor: await monitor(ownerId, now),
      },
    }
  })

  app.get(PATH + '/ladder', async (req) => {
    const symbol = (req.query as { symbol?: string }).symbol
    return { tiers: await ladder(await owner(req), symbol) }
  })

  app.get(PATH + '/:id', async (req) => {
    const row = await getOpportunity((req.params as { id: string }).id, await owner(req))
    if (!row) throw error(404, 'not_found')
    return { opportunity: toOpportunity(row) }
  })

  app.post(PATH + '/:id/actions', async (req) => {
    const ownerId = await owner(req)
    const parsed = OpportunityActionInputSchema.safeParse(req.body)
    if (!parsed.success) throw error(400, 'validation_failed')
    try {
      return { opportunity: toOpportunity(await transition((req.params as { id: string }).id, ownerId, parsed.data)) }
    } catch (e) {
      if (e instanceof TransitionError) throw error(e.statusCode, e.code)
      throw e
    }
  })

  /** 「已下单」写成一条 event_quotes（带 opportunityId，复用现有到期结算） */
  app.post(PATH + '/:id/quote', async (req) => {
    const ownerId = await owner(req)
    const row = await getOpportunity((req.params as { id: string }).id, ownerId)
    if (!row) throw error(404, 'not_found')
    const parsed = OpportunityQuoteInputSchema.safeParse(req.body)
    if (!parsed.success) throw error(400, 'validation_failed')
    const quoteId = await linkEventQuote(row, parsed.data)
    return { quote: { id: quoteId, opportunityId: row.id } }
  })
}
