import { bigint, boolean, integer, pgTable, primaryKey, text, jsonb } from 'drizzle-orm/pg-core'
import type {
  StructureAlertDelivery, StructureAlertEvent, StructureAlertInput, StructureAlertInterval,
  StructureAlertProvider, StructureAlertSettings, StructureAlertStatus, StructureAlertSwingK,
  StoredStructureAlertInput,
} from 'biance-vision-brooks'

/** 命中证据的落库形态：摆动尺度上线前的历史记录没有 swingK，读出时归一为标准 */
export type StoredAlertEvidence = Omit<StructureAlertEvent, 'id' | 'ruleId' | 'interval' | 'openTime' | 'triggeredAt' | 'delivery' | 'rule' | 'swingK'> & {
  rule: StoredStructureAlertInput
  swingK?: StructureAlertSwingK
}

export const rules = pgTable('structure_alert_rules', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  conditions: jsonb('conditions').$type<StoredStructureAlertInput>().notNull(),
  enabled: boolean('enabled').default(true).notNull(),
  effectiveAt: bigint('effective_at', { mode: 'number' }).notNull(),
  updatedAt: bigint('updated_at', { mode: 'number' }).notNull(),
})

export const periods = pgTable('structure_alert_periods', {
  ruleId: text('rule_id').notNull(),
  interval: text('interval').$type<StructureAlertInterval>().notNull(),
  status: text('status').$type<StructureAlertStatus>().default('waiting_close').notNull(),
  openTime: bigint('open_time', { mode: 'number' }),
  matched: boolean('matched'),
  evaluatedAt: bigint('evaluated_at', { mode: 'number' }),
}, (table) => [primaryKey({ columns: [table.ruleId, table.interval] })])

export const events = pgTable('structure_alert_events', {
  id: text('id').primaryKey(),
  ownerId: text('owner_id').notNull(),
  ruleId: text('rule_id').notNull(),
  interval: text('interval').$type<StructureAlertInterval>().notNull(),
  openTime: bigint('open_time', { mode: 'number' }).notNull(),
  triggeredAt: bigint('triggered_at', { mode: 'number' }).notNull(),
  evidence: jsonb('evidence').$type<StoredAlertEvidence>().notNull(),
})

export const settings = pgTable('structure_alert_settings', {
  ownerId: text('owner_id').primaryKey(),
  version: text('version').notNull(),
  provider: text('provider').$type<StructureAlertProvider>().notNull(),
  encryptedUrl: text('encrypted_url').notNull(),
  status: text('status').$type<'untested' | 'connected' | 'failed'>().default('untested').notNull(),
  testedAt: bigint('tested_at', { mode: 'number' }),
})

export const deliveries = pgTable('structure_alert_deliveries', {
  eventId: text('event_id').primaryKey(),
  settingsVersion: text('settings_version').notNull(),
  status: text('status').$type<Exclude<StructureAlertDelivery, 'unconfigured'>>().default('pending').notNull(),
  attempts: integer('attempts').default(0).notNull(),
  dueAt: bigint('due_at', { mode: 'number' }).notNull(),
  leaseId: text('lease_id'),
})

export type StoredAlertEvent = typeof events.$inferSelect
export type StoredAlertSettings = typeof settings.$inferSelect
