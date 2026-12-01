import postgres from 'postgres'
import { databaseUrl } from '../db.js'
import { log } from '../logger.js'
import { ALERT_CHANNEL, getAlertEvent } from './store.js'

export function listenForStructureAlerts(
  onEvent: (row: NonNullable<Awaited<ReturnType<typeof getAlertEvent>>>) => Promise<void>,
): () => Promise<void> {
  const connection = postgres(databaseUrl(), { max: 1, connect_timeout: 5 })
  let stopped = false
  let retry: NodeJS.Timeout | undefined
  const start = () => {
    if (stopped) return
    void connection.listen(ALERT_CHANNEL, (id) => {
      void getAlertEvent(id).then(async (row) => {
        if (row) await onEvent(row)
      }).catch(() => log.warn('structure-alerts', '实时转发失败，可从历史补拉'))
    }).catch(() => {
      if (stopped) return
      log.warn('structure-alerts', '实时转发未连接，稍后重试')
      retry = setTimeout(start, 15_000)
    })
  }
  start()
  return async () => {
    stopped = true
    clearTimeout(retry)
    await connection.end({ timeout: 1 })
  }
}
