import { and, desc, eq, gte, lt, or, sql } from 'drizzle-orm'
import { structureAlertSwingK, toStructureAlertInput } from 'biance-vision-brooks'
import type { StructureAlertEvent } from 'biance-vision-brooks'
import { requireDb } from '../market/common.js'
import { users } from '../models.js'
import { deliveries, events } from './models.js'
import type { StoredAlertEvent } from './models.js'

export const ALERT_CHANNEL = 'structure_alert_event'

export async function findAlertOwner(username: string): Promise<string | undefined> {
  const [user] = await requireDb().select({ id: users.id }).from(users).where(eq(users.username, username))
  return user?.id
}

function toEvent(row: { event: StoredAlertEvent; delivery: typeof deliveries.$inferSelect.status | null }): StructureAlertEvent {
  const { id, ruleId, interval, openTime, triggeredAt, evidence } = row.event
  // 摆动尺度上线前的证据没有 swingK：读出为标准尺度，对外交付完整的 StructureAlertEvent
  return {
    id, ruleId, interval, openTime, triggeredAt, ...evidence,
    rule: toStructureAlertInput(evidence.rule), swingK: structureAlertSwingK(evidence.swingK),
    delivery: row.delivery ?? 'unconfigured',
  }
}

export async function getAlertEvent(id: string, ownerId?: string) {
  const [row] = await requireDb()
    .select({ event: events, delivery: deliveries.status }).from(events)
    .leftJoin(deliveries, eq(deliveries.eventId, events.id))
    .where(and(eq(events.id, id), ownerId === undefined ? undefined : eq(events.ownerId, ownerId)))
  return row ? { event: toEvent(row), ownerId: row.event.ownerId } : undefined
}

export async function getAlertHistory(ownerId: string, limit: number, before?: string, since?: number, symbol?: string) {
  const db = requireDb()
  const pivot = before ? await getAlertEvent(before, ownerId) : undefined
  if (before && !pivot) return { history: [], next: null }
  const rows = await db.select({ event: events, delivery: deliveries.status }).from(events)
    .leftJoin(deliveries, eq(deliveries.eventId, events.id))
    .where(and(eq(events.ownerId, ownerId),
      since === undefined ? undefined : gte(events.triggeredAt, since),
      symbol === undefined ? undefined : eq(sql<string>`${events.evidence}->'rule'->>'symbol'`, symbol),
      pivot ? or(lt(events.triggeredAt, pivot.event.triggeredAt),
        and(eq(events.triggeredAt, pivot.event.triggeredAt), lt(events.id, pivot.event.id))) : undefined,
    ))
    .orderBy(desc(events.triggeredAt), desc(events.id))
    .limit(limit + 1)
  const history = rows.slice(0, limit).map(toEvent)
  return { history, next: rows.length > limit ? history.at(-1)?.id ?? null : null }
}
