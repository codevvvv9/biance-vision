/**
 * 机会推送链路（docs/trading-opportunities-plan.md §3.10）：文案单点、投递行与
 * pg_notify。机会落库与投递行/通知同一事务；Webhook 复用结构预警的
 * sendWebhookMessage（同一份配置与加密），深链沿用 BV_STRUCTURE_ALERT_ORIGIN。
 */
import { and, asc, eq, lte, sql } from 'drizzle-orm'
import { opportunityEventPath } from 'biance-vision-brooks'
import {
  DELIVERY_LEASE_MS, DELIVERY_MAX_ATTEMPTS, deliveryBackoffMs, runDeliveryQueue,
} from '../delivery/queue.js'
import type { DeliveryQueueAdapter, DeliverySendResult, DeliveryStatus, DeliveryTask } from '../delivery/queue.js'
import type { Opportunity } from 'biance-vision-brooks'
import { requireDb } from '../market/common.js'
import { pgListen } from '../pgListen.js'
import { log } from '../logger.js'
import { sendWebhookMessage } from '../structureAlerts/webhook.js'
import { settings as alertSettings } from '../structureAlerts/models.js'
import type { StoredAlertSettings } from '../structureAlerts/models.js'
import { opportunityDeliveries, opportunities, opportunitySettings } from './models.js'
import { getPlaybookRow } from './playbookStore.js'
import { toOpportunity } from './store.js'

export const OPPORTUNITY_CHANNEL = 'opportunity_event'

/** drizzle transaction 回调的句柄（db.ts 未导出 Db 类型：transaction 的回调参数再取首参） */
type TransactionOf<T extends { transaction: (...args: never[]) => unknown }> =
  Parameters<Parameters<T['transaction']>[0]>[0]
export type OpportunityTx = TransactionOf<ReturnType<typeof requireDb>>

/** 机会落库事务内调用：写投递行（若该用户配置了 Webhook）并发 LISTEN 通知 */
export async function enqueueOpportunityDelivery(
  tx: OpportunityTx, opportunityId: string, ownerId: string, settingsKey: string, now: number,
): Promise<void> {
  const [configured] = await tx.select({ ownerId: alertSettings.ownerId }).from(alertSettings)
    .where(eq(alertSettings.ownerId, ownerId))
  if (configured) {
    await tx.insert(opportunityDeliveries)
      .values({ opportunityId, settingsKey, dueAt: now })
      .onConflictDoNothing()
  }
  await tx.execute(sql`select pg_notify(${OPPORTUNITY_CHANNEL}, ${opportunityId})`)
}

/** LISTEN 收到 id 后的取数：机会 + ownerId（转发层按 owner 过滤 /ws 客户端） */
export async function getOpportunityEvent(id: string): Promise<{ opportunity: Opportunity; ownerId: string } | undefined> {
  const [row] = await requireDb().select().from(opportunities).where(eq(opportunities.id, id))
  return row ? { opportunity: toOpportunity(row), ownerId: row.ownerId } : undefined
}

/** /ws 转发过滤：只有 owner 本人收到（纯函数，回归钉住） */
export function routeOpportunityTo(recipientOwnerId: string | undefined, eventOwnerId: string): boolean {
  return recipientOwnerId !== undefined && recipientOwnerId === eventOwnerId
}

// ---- §3.10 文案单点：词条文件 packages/shared-ui/src/locales/<lang>/opportunities.json ----
import zhCn from '../../../packages/shared-ui/src/locales/zh-CN/opportunities.json' with { type: 'json' }
import zhTw from '../../../packages/shared-ui/src/locales/zh-TW/opportunities.json' with { type: 'json' }
import enUs from '../../../packages/shared-ui/src/locales/en-US/opportunities.json' with { type: 'json' }

export type OpportunityLocale = 'zh-CN' | 'zh-TW' | 'en-US'
const DICTS = { 'zh-CN': zhCn, 'zh-TW': zhTw, 'en-US': enUs } as const

type OpportunityDict = typeof zhCn

const SIDE_TEXT: Record<Opportunity['direction'], Record<OpportunityLocale, string>> = {
  bull: { 'zh-CN': '做多', 'zh-TW': '做多', 'en-US': 'Long' },
  bear: { 'zh-CN': '做空', 'zh-TW': '做空', 'en-US': 'Short' },
}

const KIND_TEXT: Record<string, Record<OpportunityLocale, string>> = {
  H2: { 'zh-CN': 'H2 多头二次进场', 'zh-TW': 'H2 多頭二次進場', 'en-US': 'H2 bull second entry' },
  L2: { 'zh-CN': 'L2 空头二次进场', 'zh-TW': 'L2 空頭二次進場', 'en-US': 'L2 bear second entry' },
  MTR_BULL: { 'zh-CN': '多头 MTR', 'zh-TW': '多頭 MTR', 'en-US': 'Bull MTR' },
  MTR_BEAR: { 'zh-CN': '空头 MTR', 'zh-TW': '空頭 MTR', 'en-US': 'Bear MTR' },
  II_BREAKOUT_UP: { 'zh-CN': 'ii 向上突破', 'zh-TW': 'ii 向上突破', 'en-US': 'ii breakout up' },
  II_BREAKOUT_DOWN: { 'zh-CN': 'ii 向下突破', 'zh-TW': 'ii 向下突破', 'en-US': 'ii breakout down' },
  OB_REVERSAL_UP: { 'zh-CN': '外包多头反转', 'zh-TW': '外包多頭反轉', 'en-US': 'outside bull reversal' },
  OB_REVERSAL_DOWN: { 'zh-CN': '外包空头反转', 'zh-TW': '外包空頭反轉', 'en-US': 'outside bear reversal' },
  always_in_hold: { 'zh-CN': 'Always In 连续保持', 'zh-TW': 'Always In 連續保持', 'en-US': 'Always In hold streak' },
}

function kindText(kind: string, locale: OpportunityLocale): string {
  return KIND_TEXT[kind]?.[locale] ?? kind
}

/** 手册名：词典只收内置两本；动态手册回退用 id（admin 起名时建议与 id 语义一致） */
function bookNameOf(dict: OpportunityDict, playbookId: string): string {
  return (dict.bookName as Record<string, string>)[playbookId] ?? playbookId
}

function dictOf(locale: OpportunityLocale): OpportunityDict {
  return DICTS[locale] as OpportunityDict
}

/** 机会提醒文案（§3.10；措辞不含「建议 / 必涨 / 胜率」）。动态手册由调用方传 DB 手册名，缺省回退 id */
export function opportunityMessage(opportunity: Opportunity, playbookName?: string, locale: OpportunityLocale = 'zh-CN'): { title: string; text: string; path: string } {
  const dict = dictOf(locale)
  const bookLabel = playbookName ?? bookNameOf(dict, opportunity.playbookId)
  const side = SIDE_TEXT[opportunity.direction][locale]
  const kind = kindText(opportunity.kind, locale)
  const time = new Date(opportunity.closeTime).toISOString().slice(11, 16)
  const pendingInput = opportunity.report.steps.some((step) => step.gate === 'threshold' && step.status === 'pending_input')
  const lines = [
    `${bookLabel} · ${opportunity.symbol} · ${side}`,
    `${kind} ${time} ${dict.closedAt}，${pendingInput ? dict.pendingGate : dict.passedGate}`,
  ]
  const plan = opportunity.report.plan
  if (plan) {
    lines.push(`${dict.planLine}：${plan.entry} / ${dict.stop} ${plan.stop} · 1R ${plan.oneR} · ${plan.qty}`)
  }
  if (opportunity.expiresAt !== null) lines.push(dict.windowNote)
  return { title: `${opportunity.symbol} ${bookLabel}`, text: lines.join('\n'), path: opportunityEventPath(opportunity.id) }
}

/** 持仓跟踪提醒文案（+1R 移保本 / +1.5R / +2R / 离场） */
export function opportunityReminderMessage(opportunity: Opportunity, label: string, locale: OpportunityLocale = 'zh-CN'): { title: string; text: string; path: string } {
  const dict = dictOf(locale)
  return {
    title: `${opportunity.symbol} ${dict.manageTitle}`,
    text: dict.reminderTemplate.replace('{label}', label),
    path: opportunityEventPath(opportunity.id),
  }
}

// ---- 投递队列：复用 delivery/queue.ts 的租约/退避/版本取消 ----

/** 投递一条机会 Webhook：文案走 opportunityMessage（手册名从加载层取，动态手册显示 DB 名称），发送走结构预警同一条 sendWebhookMessage */
async function deliverOpportunityWebhook(setting: StoredAlertSettings, opportunity: Opportunity): Promise<DeliverySendResult> {
  const book = await getPlaybookRow(opportunity.playbookId)
  const message = opportunityMessage(opportunity, book?.name)
  return sendWebhookMessage(setting, message)
}

const opportunityDeliveryAdapter: DeliveryQueueAdapter<DeliveryTask> = {
  async claim(now, leaseId, limit) {
    return requireDb().transaction(async (tx) => {
      const due = await tx.select().from(opportunityDeliveries)
        .where(and(eq(opportunityDeliveries.status, 'pending'), lte(opportunityDeliveries.dueAt, now)))
        .orderBy(asc(opportunityDeliveries.dueAt)).limit(limit).for('update', { skipLocked: true })
      const active: DeliveryTask[] = []
      for (const row of due) {
        const expired = row.attempts >= DELIVERY_MAX_ATTEMPTS
        await tx.update(opportunityDeliveries).set(expired
          ? { status: 'failed', leaseId: null }
          : { attempts: row.attempts + 1, dueAt: now + DELIVERY_LEASE_MS, leaseId })
          .where(eq(opportunityDeliveries.opportunityId, row.opportunityId))
        if (!expired) active.push({ id: row.opportunityId, attempts: row.attempts, settingsVersion: row.settingsKey })
      }
      return active
    })
  },
  async deliver(task) {
    const [row] = await requireDb().select({ opportunity: opportunities, setting: alertSettings })
      .from(opportunities).leftJoin(alertSettings, eq(alertSettings.ownerId, opportunities.ownerId))
      .where(eq(opportunities.id, task.id))
    if (!row) return 'failed'
    if (!row.setting) return 'cancelled'
    // settings_key 变化 = 手册参数已改：旧队列行取消投递（同结构预警的版本取消）
    const [current] = await requireDb().select({ settingsKey: opportunitySettings.settingsKey })
      .from(opportunitySettings)
      .where(and(eq(opportunitySettings.ownerId, row.opportunity.ownerId), eq(opportunitySettings.playbookId, row.opportunity.playbookId)))
    if (current === undefined || current.settingsKey !== task.settingsVersion) return 'cancelled'
    return deliverOpportunityWebhook(row.setting, toOpportunity(row.opportunity))
  },
  async settle(task, leaseId, status: DeliveryStatus, now) {
    await requireDb().update(opportunityDeliveries).set({ status, leaseId: null, dueAt: now + deliveryBackoffMs(task.attempts) })
      .where(and(eq(opportunityDeliveries.opportunityId, task.id), eq(opportunityDeliveries.leaseId, leaseId)))
  },
  onFailed(task) {
    log.warn('opportunities', 'Webhook 投递失败', task.id)
  },
}

export async function processOpportunityDeliveries(now = Date.now()): Promise<void> {
  return runDeliveryQueue(opportunityDeliveryAdapter, now)
}

/** user-api 侧的 LISTEN 订阅：opportunity_event → 取数 → 转发回调（调用方按 owner 过滤 /ws） */
export function listenForOpportunities(
  onEvent: (event: { opportunity: Opportunity; ownerId: string }) => Promise<void>,
): () => Promise<void> {
  return pgListen({
    channel: OPPORTUNITY_CHANNEL,
    onNotify: async (id) => {
      const event = await getOpportunityEvent(id)
      if (event) await onEvent(event)
    },
    onNotifyError: () => log.warn('opportunities', '实时转发失败，可从历史补拉'),
    onConnectError: () => log.warn('opportunities', '实时转发未连接，稍后重试'),
  })
}
