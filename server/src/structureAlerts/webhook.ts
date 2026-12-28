import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { and, asc, eq, lte } from 'drizzle-orm'
import { DEFAULT_STRUCTURE_ALERT_SWING_K, structureAlertEventPath, structureAlertSwingK } from 'biance-vision-brooks'
import type { StructureAlertProvider, StructureAlertSignalKind, StructureAlertSwingK } from 'biance-vision-brooks'
import { requireDb } from '../market/common.js'
import {
  DELIVERY_CLAIM_LIMIT, DELIVERY_LEASE_MS, DELIVERY_MAX_ATTEMPTS, deliveryBackoffMs, runDeliveryQueue,
} from '../delivery/queue.js'
import type { DeliveryQueueAdapter, DeliverySendResult, DeliveryStatus, DeliveryTask } from '../delivery/queue.js'
import { log } from '../logger.js'
import { deliveries, events, settings } from './models.js'
import type { StoredAlertEvent, StoredAlertSettings } from './models.js'

const endpointPattern = {
  ftqq: /^https:\/\/sctapi\.ftqq\.com\/SCT[A-Za-z0-9_-]+\.send$/,
  wecom: /^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[A-Za-z0-9_-]+$/,
  feishu: /^https:\/\/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9_-]+$/,
} satisfies Record<StructureAlertProvider, RegExp>

export function providerFor(url: string): StructureAlertProvider | undefined {
  return (Object.keys(endpointPattern) as StructureAlertProvider[]).find((provider) => endpointPattern[provider].test(url))
}

function webhookKey() {
  const hex = process.env.BV_STRUCTURE_ALERT_KEY ?? ''
  return /^[a-fA-F0-9]{64}$/.test(hex) ? Buffer.from(hex, 'hex') : undefined
}

export function webhookAvailable(): boolean {
  return webhookKey() !== undefined
}

export function encryptWebhook(url: string, ownerId: string) {
  const key = webhookKey()
  if (!key) throw new Error('Webhook key unavailable')
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(ownerId))
  const encrypted = Buffer.concat([cipher.update(url, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url')
}

function decryptWebhook(setting: StoredAlertSettings) {
  const key = webhookKey()
  if (!key) throw new Error('Webhook key unavailable')
  const bytes = Buffer.from(setting.encryptedUrl, 'base64url')
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
  cipher.setAAD(Buffer.from(setting.ownerId))
  cipher.setAuthTag(bytes.subarray(12, 28))
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8')
}

async function responseCode(response: Response, key: string): Promise<number | undefined> {
  const reader = response.body?.getReader()
  if (!reader) return
  let size = 0
  const chunks: Uint8Array[] = []
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > 8192) return
      chunks.push(value)
    }
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
    const code = body?.[key]
    return typeof code === 'number' ? code : undefined
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

/** 三家推送的统一发送：解密取 URL、按 provider 组 payload（title 截 32 字），正文末尾拼深链 */
export async function sendWebhookMessage(setting: StoredAlertSettings,
  message: { title: string; text: string; path: string },
): Promise<DeliverySendResult> {
  let url: string
  try {
    url = decryptWebhook(setting)
  } catch {
    return 'failed'
  }
  if (providerFor(url) !== setting.provider) return 'failed'
  const configuredOrigin = process.env.BV_STRUCTURE_ALERT_ORIGIN ?? ''
  const parsedOrigin = URL.canParse(configuredOrigin) ? new URL(configuredOrigin) : null
  const origin = parsedOrigin && ['https:', 'http:'].includes(parsedOrigin.protocol) ? parsedOrigin.origin : 'https://duckstrat.com'
  const link = new URL(message.path, origin).href
  const text = `${message.text}\n${link}`
  const payload = {
    ftqq: { title: message.title.slice(0, 32), desp: text },
    wecom: { msgtype: 'text', text: { content: text } },
    feishu: { msg_type: 'text', content: { text } },
  }[setting.provider]
  try {
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      return response.status === 429 || response.status >= 500 ? 'retry' : 'failed'
    }
    const code = await responseCode(response, setting.provider === 'wecom' ? 'errcode' : 'code')
    if (code === 0) return 'sent'
    if (code === 429 ||
        (setting.provider === 'wecom' && code === 45009) ||
        (setting.provider === 'feishu' && (code === 11232 || code === 11233))) return 'retry'
    return 'failed'
  } catch {
    return 'retry'
  }
}

export async function sendWebhook(setting: StoredAlertSettings, event?: StoredAlertEvent): Promise<DeliverySendResult> {
  const title = event ? `${event.evidence.rule.symbol} ${event.interval} 结构预警` : 'DuckStrat 结构预警测试'
  const path = event ? structureAlertEventPath(event.id) : '/alerts?tab=structure'
  const swingK = event ? structureAlertSwingK(event.evidence.swingK) : DEFAULT_STRUCTURE_ALERT_SWING_K
  const text = event
    ? [
        title,
        event.evidence.rule.marketType === 'spot' ? '币安现货' : '币安 USDT 永续',
        `摆动尺度 ${SWING_K_TEXT[swingK]}（k=${swingK}）`,
        `收盘 ${new Date(event.evidence.knownAt).toISOString()} · ${event.evidence.close}`,
        // 证据来自 jsonb（类型是全部引擎信号种类）：按字符串安全查表，查不到的回落为种类名
        event.evidence.matchedSignals.map((kind) => (SIGNAL_TEXT as Record<string, string | undefined>)[kind] ?? kind).join('、') ||
          `Always In ${directionText(event.evidence.alwaysIn)} · 结构 ${directionText(event.evidence.structure)}`,
      ].join('\n')
    : 'Webhook 测试消息'
  return sendWebhookMessage(setting, { title, text, path })
}

function directionText(direction: string): string {
  return direction === 'bull' ? '多头' : direction === 'bear' ? '空头' : '未形成'
}

/** 推送文案与界面词典（brooks:scales.<k>.t）保持同一组名称 */
const SWING_K_TEXT: Record<StructureAlertSwingK, string> = { 1: '微观', 2: '精细', 3: '标准', 5: '主要' }

/** 推送文案里各信号的名称，与界面词典 alerts:structure.signal.<id> 一致；Record 类型保证新增可预警信号时这里必须同步 */
const SIGNAL_TEXT: Record<StructureAlertSignalKind, string> = {
  DOUBLE_TOP: '双顶', DOUBLE_BOTTOM: '双底', WEDGE_TOP: '楔顶', WEDGE_BOTTOM: '楔底',
  MTR_BULL: '多头 MTR', MTR_BEAR: '空头 MTR', SPIKE_UP: '向上冲刺', SPIKE_DOWN: '向下冲刺',
  H2: 'H2 多头二次进场', L2: 'L2 空头二次进场',
  II_BREAKOUT_UP: 'ii 向上突破', II_BREAKOUT_DOWN: 'ii 向下突破',
  TR_BREAKOUT_UP: '区间向上突破', TR_BREAKOUT_DOWN: '区间向下突破',
  OB_REVERSAL_UP: '外包多头反转', OB_REVERSAL_DOWN: '外包空头反转',
  TLB_BULL: '上破空头趋势线', TLB_BEAR: '下破多头趋势线',
}

/** 结构预警投递的表访问：structure_alert_deliveries / events / settings 三步触库 */
const alertDeliveryAdapter: DeliveryQueueAdapter<DeliveryTask> = {
  async claim(now, leaseId, limit) {
    return requireDb().transaction(async (tx) => {
      const due = await tx.select().from(deliveries)
        .where(and(eq(deliveries.status, 'pending'), lte(deliveries.dueAt, now)))
        .orderBy(asc(deliveries.dueAt)).limit(limit).for('update', { skipLocked: true })
      const active: DeliveryTask[] = []
      for (const task of due) {
        const expired = task.attempts >= DELIVERY_MAX_ATTEMPTS
        await tx.update(deliveries).set(expired
          ? { status: 'failed', leaseId: null }
          : { attempts: task.attempts + 1, dueAt: now + DELIVERY_LEASE_MS, leaseId })
          .where(eq(deliveries.eventId, task.eventId))
        if (!expired) active.push({ id: task.eventId, attempts: task.attempts, settingsVersion: task.settingsVersion })
      }
      return active
    })
  },
  async deliver(task) {
    const [row] = await requireDb().select({ event: events, setting: settings }).from(events)
      .leftJoin(settings, eq(settings.ownerId, events.ownerId)).where(eq(events.id, task.id))
    const setting = row?.setting
    return setting?.version === task.settingsVersion ? await sendWebhook(setting, row.event) : 'cancelled'
  },
  async settle(task, leaseId, status: DeliveryStatus, now) {
    await requireDb().update(deliveries).set({ status, leaseId: null, dueAt: now + deliveryBackoffMs(task.attempts) })
      .where(and(eq(deliveries.eventId, task.id), eq(deliveries.leaseId, leaseId)))
  },
  onBatchFull(size, limit) {
    if (size === limit) log.info('structure-alerts', 'Webhook 待投递批次已满')
  },
  onFailed(task) {
    log.warn('structure-alerts', 'Webhook 投递失败', task.id)
  },
}

export async function processAlertDeliveries(now = Date.now()) {
  return runDeliveryQueue(alertDeliveryAdapter, now)
}
