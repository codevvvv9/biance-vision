import postgres from 'postgres'
import { databaseUrl } from './db.js'

export interface PgListenOptions {
  channel: string
  /** 收到 NOTIFY payload 后的取数与转发；抛错只上报不断开 */
  onNotify: (payload: string) => Promise<void>
  onNotifyError?: (error: unknown) => void
  /** 首连与断线重连失败时的提示 */
  onConnectError?: (error: unknown) => void
  /** 断线重连间隔（默认 15s） */
  retryMs?: number
}

/** LISTEN 专用连接（max 1）+ 断线重连；返回的 stop 幂等关闭连接并取消重试 */
export function pgListen(options: PgListenOptions): () => Promise<void> {
  const connection = postgres(databaseUrl(), { max: 1, connect_timeout: 5 })
  let stopped = false
  let retry: NodeJS.Timeout | undefined
  const start = () => {
    if (stopped) return
    void connection.listen(options.channel, (payload) => {
      void options.onNotify(payload).catch((error) => options.onNotifyError?.(error))
    }).catch((error) => {
      if (stopped) return
      options.onConnectError?.(error)
      retry = setTimeout(start, options.retryMs ?? 15_000)
    })
  }
  start()
  return async () => {
    stopped = true
    clearTimeout(retry)
    await connection.end({ timeout: 1 })
  }
}
