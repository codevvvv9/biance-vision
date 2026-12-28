import { log } from '../logger.js'
import { pgListen } from '../pgListen.js'
import { ALERT_CHANNEL, getAlertEvent } from './store.js'

export function listenForStructureAlerts(
  onEvent: (row: NonNullable<Awaited<ReturnType<typeof getAlertEvent>>>) => Promise<void>,
): () => Promise<void> {
  return pgListen({
    channel: ALERT_CHANNEL,
    onNotify: async (id) => {
      const row = await getAlertEvent(id)
      if (row) await onEvent(row)
    },
    onNotifyError: () => log.warn('structure-alerts', '实时转发失败，可从历史补拉'),
    onConnectError: () => log.warn('structure-alerts', '实时转发未连接，稍后重试'),
  })
}
