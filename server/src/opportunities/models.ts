import { bigint, boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'
import type {
  OpportunityGrade, OpportunityHorizon, OpportunityInterval, OpportunityKind, OpportunityMarketType,
  OpportunitySide, OpportunityStatus, PlaybookConfig, PlaybookId, PlaybookParams, QualifyReport,
} from 'biance-vision-brooks'

/**
 * 交易机会五张表（docs/trading-opportunities-plan.md §3.8）。
 * 迁移 0040_opportunities.sql 与本定义互相一致；唯一键幂等插入在 store.ts。
 */

/** 每用户每手册一行；settings_key 变化 = 评估基线重置（effective_at=now、periods 清空） */
export const opportunitySettings = pgTable('opportunity_settings', {
  ownerId: text('owner_id').notNull(),
  playbookId: text('playbook_id').$type<PlaybookId>().notNull(),
  enabled: boolean('enabled').default(true).notNull(),
  marketType: text('market_type').$type<OpportunityMarketType>().notNull(),
  symbols: jsonb('symbols').$type<string[]>().notNull(),
  params: jsonb('params').$type<PlaybookParams>().notNull(),
  settingsKey: text('settings_key').notNull(),
  effectiveAt: bigint('effective_at', { mode: 'number' }).notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
}, (table) => [primaryKey({ columns: [table.ownerId, table.playbookId] })])

/** 每序列增量评估状态（AI 游程计数等）；settings_key 变化时整批清空 */
export const opportunityPeriods = pgTable('opportunity_periods', {
  ownerId: text('owner_id').notNull(),
  playbookId: text('playbook_id').$type<PlaybookId>().notNull(),
  marketType: text('market_type').$type<OpportunityMarketType>().notNull(),
  symbol: text('symbol').notNull(),
  interval: text('interval').$type<OpportunityInterval>().notNull(),
  status: text('status').$type<'waiting_close' | 'monitoring' | 'waiting_gap' | 'insufficient_data' | 'paused'>().default('waiting_close').notNull(),
  state: jsonb('state').$type<Record<string, unknown>>(),
  openTime: bigint('open_time', { mode: 'number' }),
  evaluatedAt: bigint('evaluated_at', { mode: 'number' }),
}, (table) => [primaryKey({
  columns: [table.ownerId, table.playbookId, table.marketType, table.symbol, table.interval],
})])

/** 机会与排除记录；同一收盘同一信号唯一（停机重放幂等） */
export const opportunities = pgTable('opportunities', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  playbookId: text('playbook_id').$type<PlaybookId>().notNull(),
  marketType: text('market_type').$type<OpportunityMarketType>().notNull(),
  symbol: text('symbol').notNull(),
  interval: text('interval').$type<OpportunityInterval>().notNull(),
  openTime: bigint('open_time', { mode: 'number' }).notNull(),
  closeTime: bigint('close_time', { mode: 'number' }).notNull(),
  knownAt: bigint('known_at', { mode: 'number' }).notNull(),
  kind: text('kind').$type<OpportunityKind>().notNull(),
  grade: text('grade').$type<OpportunityGrade>().notNull(),
  direction: text('direction').$type<'bull' | 'bear'>().notNull(),
  outcome: jsonb('outcome').$type<{ horizon: OpportunityHorizon; side: OpportunitySide } | null>(),
  status: text('status').$type<OpportunityStatus>().default('active').notNull(),
  expiresAt: bigint('expires_at', { mode: 'number' }),
  notified: boolean('notified').default(false).notNull(),
  muteReason: text('mute_reason'),
  report: jsonb('report').$type<QualifyReport>().notNull(),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
}, (table) => [
  uniqueIndex('opportunities_dedupe_key').on(
    table.ownerId, table.playbookId, table.marketType, table.symbol, table.interval, table.openTime, table.kind,
  ),
  index('opportunities_owner_idx').on(table.ownerId, table.createdAt, table.id),
])

/** 用户动作流水（taken / passed / entry / partial_tp / exit）；状态机校验在 store.transition */
export const opportunityActions = pgTable('opportunity_actions', {
  id: text('id').primaryKey(),
  opportunityId: text('opportunity_id').notNull().references(() => opportunities.id, { onDelete: 'cascade' }),
  action: text('action').notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>(),
  createdAt: bigint('created_at', { mode: 'number' }).notNull(),
}, (table) => [index('opportunity_actions_opportunity_idx').on(table.opportunityId, table.createdAt)])

/** 投递队列行（T10 接入；此处只建表与读取占位） */
export const opportunityDeliveries = pgTable('opportunity_deliveries', {
  opportunityId: text('opportunity_id').primaryKey().references(() => opportunities.id, { onDelete: 'cascade' }),
  settingsKey: text('settings_key').notNull(),
  status: text('status').$type<'pending' | 'sent' | 'failed' | 'cancelled'>().default('pending').notNull(),
  attempts: integer('attempts').default(0).notNull(),
  dueAt: bigint('due_at', { mode: 'number' }).notNull(),
  leaseId: text('lease_id'),
})

export type StoredOpportunity = typeof opportunities.$inferSelect
export type StoredOpportunitySettings = typeof opportunitySettings.$inferSelect

/** 手册（admin 编辑发布；docs/specs/opportunity-playbooks-admin.md）。归档不删除——settings 行仍引用 */
export const opportunityPlaybooks = pgTable('opportunity_playbooks', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  status: text('status').$type<'draft' | 'published' | 'archived'>().default('draft').notNull(),
  currentVersion: integer('current_version'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

/** 手册版本：文档 + 配置一体发布；published_at IS NULL = 草稿（同一时间最多一行） */
export const opportunityPlaybookVersions = pgTable('opportunity_playbook_versions', {
  playbookId: text('playbook_id').notNull().references(() => opportunityPlaybooks.id),
  version: integer('version').notNull(),
  docMd: text('doc_md').notNull(),
  config: jsonb('config').$type<PlaybookConfig>().notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  createdBy: text('created_by').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [primaryKey({ columns: [table.playbookId, table.version] })])

export type StoredOpportunityPlaybook = typeof opportunityPlaybooks.$inferSelect
export type StoredOpportunityPlaybookVersion = typeof opportunityPlaybookVersions.$inferSelect
