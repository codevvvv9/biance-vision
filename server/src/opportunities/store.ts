import { createHash, randomUUID } from 'node:crypto'
import { and, desc, eq, gte, sql } from 'drizzle-orm'
import {
  PLAYBOOKS,
  type Opportunity, type OpportunityActionInput, type OpportunityHorizon, type OpportunityStatus,
  type PlaybookId, type PlaybookParams, type PlaybookSettings,
} from 'biance-vision-brooks'
import { requireDb } from '../market/common.js'
import { eventQuotes, users } from '../models.js'
import { getPublishedDefinition } from './playbookStore.js'
import { opportunityActions, opportunityPeriods, opportunities, opportunitySettings } from './models.js'
import type { StoredOpportunity } from './models.js'

/** 手册设置的规范化哈希（marketType + symbols + params）：变化 = 评估基线重置（同结构预警 conditionKey） */
export function settingsKey(playbookId: PlaybookId, marketType: string, symbols: string[], params: PlaybookParams): string {
  const canonical = JSON.stringify([playbookId, marketType, [...symbols].sort(), params])
  return createHash('sha256').update(canonical).digest('hex')
}

/** 手册默认参数（reset 与首次读取的单一来源）：从已发布配置派生；DB 未命中回落内置常量 */
export async function defaultSettings(playbookId: PlaybookId): Promise<PlaybookSettings> {
  const playbook = (await getPublishedDefinition(playbookId)) ?? PLAYBOOKS[playbookId]
  return {
    playbookId,
    enabled: true,
    marketType: 'usdm_perp',
    symbols: ['BTCUSDT', 'ETHUSDT'],
    params: {
      legMaxPct: playbook.legMaxPct,
      maxPerDay: 3,
      funds: 10_000,
      riskPct: 0.01,
      stakePct: [0.005, 0.01],
      stepSize: 0.001,
      holdBars: playbook.holdBars,
      maxBreakevenRate: playbook.breakevenMaxRate ?? 0.58,
      timezone: 'Asia/Shanghai',
    },
  }
}

export interface StoredSettings extends PlaybookSettings {
  settingsKey: string
  effectiveAt: number
  updatedAt: number
}

/** 所有权锚点：users.id；找不到用户名对应 id 时回退用用户名本身（db-check 的固定会话直造 username） */
export async function findOwner(username: string): Promise<string> {
  const [user] = await requireDb().select({ id: users.id }).from(users).where(eq(users.username, username))
  return user?.id ?? username
}

export async function getSettings(ownerId: string, playbookId: PlaybookId): Promise<StoredSettings> {
  const [row] = await requireDb().select().from(opportunitySettings)
    .where(and(eq(opportunitySettings.ownerId, ownerId), eq(opportunitySettings.playbookId, playbookId)))
  if (!row) return { ...await defaultSettings(playbookId), settingsKey: '', effectiveAt: 0, updatedAt: 0 }
  return {
    playbookId, enabled: row.enabled, marketType: row.marketType, symbols: row.symbols, params: row.params,
    settingsKey: row.settingsKey, effectiveAt: row.effectiveAt, updatedAt: row.updatedAt,
  }
}

/** 保存手册参数：settings_key 变化 → effective_at=now 且该手册的 periods 清空（旧基线的增量状态不能带入） */
export async function saveSettings(
  ownerId: string,
  playbookId: PlaybookId,
  input: { enabled: boolean; marketType: PlaybookSettings['marketType']; symbols: string[]; params: PlaybookParams },
  now = Date.now(),
): Promise<StoredSettings> {
  const db = requireDb()
  const key = settingsKey(playbookId, input.marketType, input.symbols, input.params)
  const previous = await db.select({ settingsKey: opportunitySettings.settingsKey, effectiveAt: opportunitySettings.effectiveAt })
    .from(opportunitySettings)
    .where(and(eq(opportunitySettings.ownerId, ownerId), eq(opportunitySettings.playbookId, playbookId)))
  const changed = previous.length === 0 || previous[0].settingsKey !== key
  const effectiveAt = changed ? now : previous[0].effectiveAt
  await db.insert(opportunitySettings)
    .values({ ownerId, playbookId, ...input, settingsKey: key, effectiveAt, updatedAt: now })
    .onConflictDoUpdate({
      target: [opportunitySettings.ownerId, opportunitySettings.playbookId],
      set: { ...input, settingsKey: key, effectiveAt, updatedAt: now },
    })
  if (changed) {
    await db.delete(opportunityPeriods)
      .where(and(eq(opportunityPeriods.ownerId, ownerId), eq(opportunityPeriods.playbookId, playbookId)))
  }
  return { playbookId, ...input, settingsKey: key, effectiveAt, updatedAt: now }
}

export async function resetSettings(ownerId: string, playbookId: PlaybookId, now = Date.now()): Promise<StoredSettings> {
  const { playbookId: _id, enabled, marketType, symbols, params } = await defaultSettings(playbookId)
  return saveSettings(ownerId, playbookId, { enabled, marketType, symbols, params }, now)
}

/** 幂等插入（停机重放/重复 sweep 只落一条）；冲突时返回已存在的那条 */
export async function insertOpportunity(row: typeof opportunities.$inferInsert, now = Date.now()): Promise<StoredOpportunity | undefined> {
  const db = requireDb()
  const inserted = await db.insert(opportunities).values(row)
    .onConflictDoNothing({
      target: [opportunities.ownerId, opportunities.playbookId, opportunities.marketType,
        opportunities.symbol, opportunities.interval, opportunities.openTime, opportunities.kind],
    })
    .returning()
  if (inserted.length > 0) return inserted[0]
  const [existing] = await db.select().from(opportunities).where(and(
    eq(opportunities.ownerId, row.ownerId),
    eq(opportunities.playbookId, row.playbookId),
    eq(opportunities.marketType, row.marketType),
    eq(opportunities.symbol, row.symbol),
    eq(opportunities.interval, row.interval),
    eq(opportunities.openTime, row.openTime),
    eq(opportunities.kind, row.kind),
  ))
  return existing
}

export async function getOpportunity(id: string, ownerId: string): Promise<StoredOpportunity | undefined> {
  const [row] = await requireDb().select().from(opportunities)
    .where(and(eq(opportunities.id, id), eq(opportunities.ownerId, ownerId)))
  return row
}

export interface ListOptions {
  status?: OpportunityStatus
  playbookId?: PlaybookId
  symbol?: string
  since?: number
  limit?: number
}

export async function listOpportunities(ownerId: string, options: ListOptions = {}) {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200)
  const rows = await requireDb().select().from(opportunities)
    .where(and(
      eq(opportunities.ownerId, ownerId),
      options.status === undefined ? undefined : eq(opportunities.status, options.status),
      options.playbookId === undefined ? undefined : eq(opportunities.playbookId, options.playbookId),
      options.symbol === undefined ? undefined : eq(opportunities.symbol, options.symbol),
      options.since === undefined ? undefined : gte(opportunities.createdAt, options.since),
    ))
    .orderBy(desc(opportunities.createdAt), desc(opportunities.id))
    .limit(limit + 1)
  return { opportunities: rows.slice(0, limit), next: rows.length > limit ? rows[limit - 1].id ?? null : null }
}

/**
 * 状态机：active → taken|passed|managing(entry)；managing → managing(partial_tp)|closed(exit)。
 * 其余来源（rejected/expired/taken/passed/invalidated/closed）都是终态或非法来源 → 409。
 */
const TRANSITIONS: Record<OpportunityActionInput['action'], { from: OpportunityStatus[]; to: OpportunityStatus }> = {
  taken: { from: ['active'], to: 'taken' },
  passed: { from: ['active'], to: 'passed' },
  entry: { from: ['active'], to: 'managing' },
  partial_tp: { from: ['managing'], to: 'managing' },
  exit: { from: ['managing'], to: 'closed' },
}

export class TransitionError extends Error {
  constructor(readonly statusCode: number, readonly code: string) {
    super(code)
  }
}

/** 动作（状态机 + 所有权校验；taken 要求闸门④已录入付出/到账且通过） */
export async function transition(
  id: string,
  ownerId: string,
  input: OpportunityActionInput,
  now = Date.now(),
): Promise<StoredOpportunity> {
  const db = requireDb()
  const [row] = await db.select().from(opportunities)
    .where(and(eq(opportunities.id, id), eq(opportunities.ownerId, ownerId)))
  if (!row) throw new TransitionError(404, 'not_found')
  const rule = TRANSITIONS[input.action]
  if (!rule.from.includes(row.status)) throw new TransitionError(409, 'opportunity_invalid_transition')
  if (input.action === 'taken') {
    if (!row.report.canTake || row.report.passed === false) {
      throw new TransitionError(409, 'opportunity_invalid_transition')
    }
  }
  const { action, ...payload } = input
  await db.insert(opportunityActions).values({
    id: randomUUID(), opportunityId: row.id, action, payload, createdAt: now,
  })
  const [updated] = await db.update(opportunities).set({ status: rule.to }).where(eq(opportunities.id, row.id)).returning()
  return updated
}

/** 手册时区（默认 UTC+8）的当日零点 */
export function dayStartMs(now: number, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-US',
    { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', timeZoneName: 'longOffset' })
    .formatToParts(new Date(now))
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  const offset = (get('timeZoneName').match(/GMT([+-]\d{2}):(\d{2})/) ?? [undefined, '+00', '00'])
    .slice(1).map(Number)
  const offsetMs = (offset[0] * 60 + Math.sign(offset[0]) * offset[1]) * 60_000
  return Date.UTC(Number(get('year')), Number(get('month')) - 1, Number(get('day'))) - offsetMs
}

export interface DisciplineCount {
  takenToday: number
  maxPerDay: number
  tiers: Partial<Record<OpportunityHorizon, number>>
}

/** 今日纪律：taken 计数（按手册时区日切）+ 分档计数（事件合约每档一单） */
export async function discipline(ownerId: string, playbookId: PlaybookId, now = Date.now()): Promise<DisciplineCount> {
  const settingsRow = await getSettings(ownerId, playbookId)
  const start = dayStartMs(now, settingsRow.params.timezone || 'Asia/Shanghai')
  const rows = await requireDb().select({
    horizon: sql<string | null>`${opportunities.outcome} ->> 'horizon'`,
  }).from(opportunities)
    .where(and(
      eq(opportunities.ownerId, ownerId),
      eq(opportunities.playbookId, playbookId),
      eq(opportunities.status, 'taken'),
      gte(opportunities.createdAt, start),
    ))
  const tiers: DisciplineCount['tiers'] = {}
  for (const row of rows) {
    if (row.horizon !== null) tiers[row.horizon as OpportunityHorizon] = (tiers[row.horizon as OpportunityHorizon] ?? 0) + 1
  }
  return { takenToday: rows.length, maxPerDay: settingsRow.params.maxPerDay, tiers }
}

export interface LadderTier {
  horizon: OpportunityHorizon
  /** candidate = 该档当前可操作机会；watch = 观望 */
  status: 'candidate' | 'watch'
  opportunity: Opportunity | null
  takenToday: number
  lastRejected: { id: string; kind: string; createdAt: number } | null
}

const LADDER_HORIZONS: OpportunityHorizon[] = ['10m', '30m', '1h', '1d']

/** 事件合约四档梯子：候选 / 观望 / 排除原因 / 今日此档 */
export async function ladder(ownerId: string, symbol: string | undefined, now = Date.now()): Promise<LadderTier[]> {
  const db = requireDb()
  const start = dayStartMs(now, 'Asia/Shanghai')
  const rows = await db.select().from(opportunities)
    .where(and(
      eq(opportunities.ownerId, ownerId),
      eq(opportunities.playbookId, 'event-contract'),
      symbol === undefined ? undefined : eq(opportunities.symbol, symbol),
      gte(opportunities.createdAt, now - 24 * 3600_000),
    ))
    .orderBy(desc(opportunities.createdAt))
  const count = await discipline(ownerId, 'event-contract', now)
  return LADDER_HORIZONS.map((horizon) => {
    const candidate = rows.find((row) =>
      row.status === 'active' && row.outcome?.horizon === horizon) ?? null
    const rejected = rows.find((row) =>
      row.status === 'rejected' && row.outcome?.horizon === horizon) ?? null
    return {
      horizon,
      status: candidate ? 'candidate' : 'watch',
      opportunity: candidate ? toOpportunity(candidate) : null,
      takenToday: count.tiers[horizon] ?? 0,
      lastRejected: rejected ? { id: rejected.id, kind: rejected.kind, createdAt: rejected.createdAt } : null,
    }
  })
}

export function toOpportunity(row: StoredOpportunity): Opportunity {
  return {
    id: row.id, playbookId: row.playbookId, marketType: row.marketType, symbol: row.symbol,
    interval: row.interval, openTime: row.openTime, closeTime: row.closeTime, knownAt: row.knownAt,
    kind: row.kind, grade: row.grade, direction: row.direction, status: row.status,
    expiresAt: row.expiresAt, notified: row.notified, muteReason: row.muteReason,
    report: row.report, createdAt: row.createdAt,
  }
}

/** 监控占位（T8 接入评估扫描后填充真实状态）：字段齐、值来自 periods 表现状 */
export async function monitor(ownerId: string, now = Date.now()) {
  const rows = await requireDb().select({
    playbookId: opportunityPeriods.playbookId, marketType: opportunityPeriods.marketType,
    symbol: opportunityPeriods.symbol, interval: opportunityPeriods.interval,
    status: opportunityPeriods.status, openTime: opportunityPeriods.openTime, evaluatedAt: opportunityPeriods.evaluatedAt,
  }).from(opportunityPeriods).where(eq(opportunityPeriods.ownerId, ownerId))
  return { checkedAt: now, series: rows }
}

/** 「已下单」写成一条 event_quotes（带 opportunityId，复用现有到期结算） */
export async function linkEventQuote(
  opportunity: StoredOpportunity,
  input: { stake: number; totalPayout: number; direction: 'above' | 'below'; expiryAt: number; strikePrice: number },
  now = Date.now(),
): Promise<string> {
  const [row] = await requireDb().insert(eventQuotes).values({
    userId: opportunity.ownerId, symbol: opportunity.symbol,
    strikePrice: String(input.strikePrice), expiryAt: input.expiryAt, asOf: now,
    stake: String(input.stake), totalPayout: String(input.totalPayout), direction: input.direction,
    orderState: 'submitted', strikeStatus: 'locked', opportunityId: opportunity.id,
  }).returning({ id: eventQuotes.id })
  return row.id
}
