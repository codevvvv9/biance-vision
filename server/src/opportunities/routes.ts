import { eq } from 'drizzle-orm'
import { z } from 'zod'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import {
  PLAYBOOK_IDS, PLAYBOOKS, OPPORTUNITY_STATUSES, OpportunityActionInputSchema, PlaybookSettingsSchema,
  type OpportunityStatus, type PlaybookId, type PlaybookSettings,
} from 'biance-vision-brooks'
import { assertFeatureAccess } from '../membership/access.js'
import type { SessionRecord } from '../users.js'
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

  function playbookParam(req: FastifyRequest): PlaybookId {
    const id = (req.params as { id: string }).id
    if (!PLAYBOOK_IDS.includes(id as PlaybookId)) throw error(404, 'not_found')
    return id as PlaybookId
  }

  function optional<T extends string>(values: readonly T[], raw: string | undefined, parse: (v: string) => T): T | undefined {
    if (raw === undefined || !values.includes(raw as T)) return undefined
    return parse(raw)
  }

  // ---- 手册定义 + 当前用户设置与监控状态 ----
  app.get(PATH + '/playbooks', async (req) => {
    const ownerId = await owner(req)
    return {
      playbooks: PLAYBOOK_IDS.map((id) => PLAYBOOKS[id]),
      settings: await Promise.all(PLAYBOOK_IDS.map(async (playbookId) => ({
        ...await getSettings(ownerId, playbookId), playbookId,
      }))),
    }
  })

  app.get(PATH + '/playbooks/:id/settings', async (req) => {
    return { settings: await getSettings(await owner(req), playbookParam(req)) }
  })

  app.put(PATH + '/playbooks/:id/settings', async (req) => {
    const ownerId = await owner(req)
    const playbookId = playbookParam(req)
    const parsed = PlaybookSettingsSchema.safeParse({ ...(req.body as Record<string, unknown>), playbookId })
    if (!parsed.success) throw error(400, 'validation_failed')
    return { settings: await saveSettings(ownerId, playbookId, parsed.data) }
  })

  app.post(PATH + '/playbooks/:id/reset', async (req) => {
    return { settings: await resetSettings(await owner(req), playbookParam(req)) }
  })

  // ---- 机会流（status/playbook/symbol/since/limit 过滤 + meta.discipline + meta.monitor） ----
  app.get(PATH, async (req) => {
    const ownerId = await owner(req)
    const query = req.query as Record<string, string | undefined>
    const now = Date.now()
    const result = await listOpportunities(ownerId, {
      status: optional<OpportunityStatus>(OPPORTUNITY_STATUSES, query.status, (v) => v as OpportunityStatus),
      playbookId: optional(PLAYBOOK_IDS, query.playbook, (v) => v as PlaybookId),
      symbol: query.symbol,
      since: query.since !== undefined && Number.isFinite(Number(query.since)) ? Number(query.since) : undefined,
      limit: query.limit !== undefined && Number.isFinite(Number(query.limit)) ? Number(query.limit) : undefined,
    })
    return {
      opportunities: result.opportunities.map(toOpportunity),
      next: result.next,
      meta: {
        discipline: {
          'event-contract': await discipline(ownerId, 'event-contract', now),
          perpetual: await discipline(ownerId, 'perpetual', now),
        },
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
