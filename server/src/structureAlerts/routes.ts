import { randomUUID } from 'node:crypto'
import { and, desc, eq, inArray, isNotNull, isNull, lt, or } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import {
  STRUCTURE_ALERT_INTERVALS, STRUCTURE_ALERT_MARKETS, STRUCTURE_ALERT_PATH, STRUCTURE_ALERT_SIGNALS,
  StructureAlertInputSchema, toStructureAlertInput,
} from 'biance-vision-brooks'
import type {
  StructureAlertInput, StructureAlertRule, StructureAlertSettings, StoredStructureAlertInput,
} from 'biance-vision-brooks'
import { requireDb } from '../market/common.js'
import { ingestState } from '../models.js'
import type { SessionRecord } from '../users.js'
import { periods, rules, settings } from './models.js'
import { findAlertOwner, getAlertEvent, getAlertHistory } from './store.js'
import { encryptWebhook, providerFor, sendWebhook, webhookAvailable } from './webhook.js'

const PATH = '/api' + STRUCTURE_ALERT_PATH
const error = (statusCode: number, code: string) => Object.assign(new Error(code), { statusCode, code })
const unavailable = () => error(503, 'structure_webhook_unavailable')
const missing = () => error(404, 'structure_alert_not_found')
const invalid = () => error(400, 'structure_alert_invalid')

async function supportedSeries() {
  return requireDb().select({
    symbol: ingestState.symbol, marketType: ingestState.marketType, interval: ingestState.interval,
  }).from(ingestState).where(and(eq(ingestState.priceType, 'trade'),
    inArray(ingestState.marketType, [...STRUCTURE_ALERT_MARKETS]),
    inArray(ingestState.interval, [...STRUCTURE_ALERT_INTERVALS]), isNotNull(ingestState.lastClosedOpenTime)))
    .orderBy(ingestState.symbol, ingestState.marketType, ingestState.interval)
}

async function parseInput(body: unknown): Promise<StructureAlertInput> {
  const result = StructureAlertInputSchema.safeParse(body)
  if (!result.success) throw invalid()
  const input = result.data
  input.intervals = STRUCTURE_ALERT_INTERVALS.filter((interval) => input.intervals.includes(interval))
  input.alwaysIn = [...new Set(input.alwaysIn)].sort()
  input.structure = [...new Set(input.structure)].sort()
  // 按契约顺序去重保存（常用在前、进阶在后），列表展示与表单顺序一致
  input.signals = STRUCTURE_ALERT_SIGNALS.filter((signal) => input.signals.includes(signal))
  const supported = await supportedSeries()
  if (!input.intervals.every((interval) => supported.some((row) =>
    row.symbol === input.symbol && row.marketType === input.marketType && row.interval === interval))) {
    throw error(400, 'structure_series_unavailable')
  }
  return input
}

/** 参与命中判定的全部条件（含摆动尺度）：任一项变化都须重置评估基线，旧尺度下的匹配状态不能带入新规则 */
function conditionKey(conditions: StoredStructureAlertInput) {
  const { symbol, marketType, intervals, alwaysIn, structure, signals, swingK } = toStructureAlertInput(conditions)
  // 各组先排序再比较：同一组条件的不同保存顺序（进阶信号上线前的规则按字母序保存）不算改动
  return JSON.stringify([symbol, marketType, [...intervals].sort(), [...alwaysIn].sort(),
    [...structure].sort(), [...signals].sort(), swingK])
}

function toRule(rule: typeof rules.$inferSelect, rows: (typeof periods.$inferSelect)[]): StructureAlertRule {
  return {
    ...toStructureAlertInput(rule.conditions), id: rule.id, enabled: rule.enabled, updatedAt: rule.updatedAt,
    periods: rule.conditions.intervals.map((interval) => {
      const row = rows.find((item) => item.interval === interval)
      return { interval, status: row?.status ?? 'waiting_close', evaluatedAt: row?.evaluatedAt ?? null }
    }),
  }
}

async function getSettings(ownerId: string): Promise<StructureAlertSettings> {
  const [setting] = await requireDb().select({ provider: settings.provider, status: settings.status })
    .from(settings).where(eq(settings.ownerId, ownerId))
  return {
    provider: setting?.provider ?? null,
    status: webhookAvailable() ? setting?.status ?? 'unconfigured' : 'unavailable',
  }
}

export function registerStructureAlertRoutes(app: FastifyInstance, requireSession: (req: FastifyRequest) => SessionRecord) {
  async function owner(req: FastifyRequest): Promise<string> {
    const id = await findAlertOwner(requireSession(req).username)
    if (!id) throw error(401, 'unauthorized')
    return id
  }

  app.get(PATH + '/options', async (req) => {
    await owner(req)
    return { series: await supportedSeries() }
  })

  app.get(PATH, async (req) => {
    const ownerId = await owner(req)
    const rows = await requireDb().select({ rule: rules, period: periods }).from(rules)
      .leftJoin(periods, eq(periods.ruleId, rules.id)).where(eq(rules.ownerId, ownerId))
      .orderBy(desc(rules.updatedAt))
    const grouped = new Map<string, { rule: typeof rules.$inferSelect; periods: (typeof periods.$inferSelect)[] }>()
    for (const { rule, period } of rows) {
      const group = grouped.get(rule.id) ?? { rule, periods: [] }
      if (period) group.periods.push(period)
      grouped.set(rule.id, group)
    }
    return { rules: [...grouped.values()].map((row) => toRule(row.rule, row.periods)) }
  })

  app.post(PATH, async (req, reply) => {
    const ownerId = await owner(req)
    const conditions = await parseInput(req.body)
    const rule = await requireDb().transaction(async (tx) => {
      const id = randomUUID()
      const now = Date.now()
      const [row] = await tx.insert(rules).values({
        id, ownerId, conditions, effectiveAt: now, updatedAt: now,
      }).returning()
      const states = await tx.insert(periods).values(conditions.intervals.map((interval) => ({ ruleId: id, interval }))).returning()
      return toRule(row, states)
    })
    return reply.code(201).send({ rule })
  })

  app.patch<{ Params: { id: string } }>(PATH + '/:id', async (req) => {
    const ownerId = await owner(req)
    const body = req.body
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid()
    const { enabled, conditions } = body as { enabled?: unknown; conditions?: unknown }
    if ((enabled === undefined && conditions === undefined) ||
      (enabled !== undefined && typeof enabled !== 'boolean') ||
      Object.keys(body).some((key) => key !== 'enabled' && key !== 'conditions')) throw invalid()
    const input = conditions === undefined ? undefined : await parseInput(conditions)
    const id = req.params.id
    const rule = await requireDb().transaction(async (tx) => {
      const owned = and(eq(rules.id, id), eq(rules.ownerId, ownerId))
      const [current] = await tx.select().from(rules).where(owned).for('update')
      if (!current) throw missing()
      const next = input ?? current.conditions
      const active = enabled ?? current.enabled
      const now = Date.now()
      const reset = (!current.enabled && active) || (input !== undefined && conditionKey(input) !== conditionKey(current.conditions))
      const [row] = await tx.update(rules).set({ conditions: next, enabled: active, updatedAt: now,
        effectiveAt: reset ? now : current.effectiveAt,
      }).where(owned).returning()
      if (reset) {
        await tx.delete(periods).where(eq(periods.ruleId, id))
        const states = await tx.insert(periods).values(next.intervals.map((interval) => ({ ruleId: id, interval }))).returning()
        return toRule(row, states)
      }
      return toRule(row, await tx.select().from(periods).where(eq(periods.ruleId, id)))
    })
    return { rule }
  })

  app.delete<{ Params: { id: string } }>(PATH + '/:id', async (req) => {
    const ownerId = await owner(req)
    const [row] = await requireDb().delete(rules)
      .where(and(eq(rules.id, req.params.id), eq(rules.ownerId, ownerId))).returning({ id: rules.id })
    if (!row) throw missing()
    return { ok: true }
  })

  app.get<{ Querystring: { limit?: string; before?: string; since?: string; symbol?: string } }>(PATH + '/history', async (req) => {
    const ownerId = await owner(req)
    const { limit, before, since, symbol } = req.query
    const last = since === undefined ? undefined : Number(since)
    const size = limit === undefined ? 30 : Number(limit)
    if ((last !== undefined && (!Number.isSafeInteger(last) || last < 0)) ||
        !Number.isSafeInteger(size) || size < 1 || size > 100 ||
        (symbol !== undefined && !/^[A-Z0-9]{4,20}$/.test(symbol))) throw invalid()
    return getAlertHistory(ownerId, size, before, last, symbol)
  })

  app.get<{ Params: { id: string } }>(PATH + '/history/:id', async (req) => {
    const row = await getAlertEvent(req.params.id, await owner(req))
    if (!row) throw missing()
    return { event: row.event }
  })

  app.get(PATH + '/settings', async (req) => ({ settings: await getSettings(await owner(req)) }))

  app.put(PATH + '/settings', async (req) => {
    const ownerId = await owner(req)
    const body = req.body as { webhookUrl?: unknown } | undefined
    if (typeof body?.webhookUrl !== 'string' || body.webhookUrl.length > 500) throw invalid()
    const url = body.webhookUrl.trim()
    const db = requireDb()
    if (!url) {
      await db.delete(settings).where(eq(settings.ownerId, ownerId))
    } else {
      const provider = providerFor(url)
      if (!provider) throw error(400, 'structure_webhook_invalid')
      if (!webhookAvailable()) throw unavailable()
      const fields = { provider, encryptedUrl: encryptWebhook(url, ownerId), version: randomUUID(), status: 'untested' as const }
      await db.insert(settings).values({ ownerId, ...fields })
        .onConflictDoUpdate({ target: settings.ownerId, set: fields })
    }
    return { settings: await getSettings(ownerId) }
  })

  app.post(PATH + '/settings/test', async (req) => {
    const ownerId = await owner(req)
    if (!webhookAvailable()) throw unavailable()
    const db = requireDb()
    const now = Date.now()
    const [configured] = await db.update(settings).set({ testedAt: now })
      .where(and(eq(settings.ownerId, ownerId), or(isNull(settings.testedAt), lt(settings.testedAt, now - 10_000)))).returning()
    if (!configured) throw error(409, 'structure_webhook_test_unavailable')
    const result = await sendWebhook(configured)
    await db.update(settings).set({ status: result === 'sent' ? 'connected' : 'failed' })
      .where(and(eq(settings.ownerId, ownerId), eq(settings.version, configured.version)))
    return { settings: await getSettings(ownerId) }
  })
}
