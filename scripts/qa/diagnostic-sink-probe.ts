/**
 * 诊断收件箱探针（`pnpm db:grants-check` 的子进程，也可单独跑）：
 * 以 DATABASE_URL 指定的数据库账号启动 diagnosticSink，写三条事件后尽力落盘，输出统计。
 *   - 服务端事件（access_sample 一类，不带指纹）
 *   - 浏览器上报事件（source 应落为 browser）
 *   - 带指纹的错误事件（同时走 observability_upsert_error_group 受控函数）
 * 把 DATABASE_URL 指向最小权限账号，即可复现「user-api 进程写诊断」的真实路径：
 * 2026-12-19 之前该路径因缺 INSERT 授权一直失败并被丢弃，而旧自测没有覆盖到。
 *
 * 用法：DATABASE_URL=postgresql://biance_user:…@host/db pnpm exec tsx scripts/qa/diagnostic-sink-probe.ts
 * 输出：一行 `DIAGNOSTIC_SINK_PROBE {…统计 JSON…}`
 */
import { initDb } from '../../server/src/db.js'
import {
  diagnosticSinkStats, stopDiagnosticSink, tryRecord, tryRecordBrowser,
} from '../../server/src/observability/diagnosticSink.js'

const connected = await initDb({ migrate: false })
if (!connected) {
  console.log(`DIAGNOSTIC_SINK_PROBE ${JSON.stringify({ ok: false, reason: '数据库不可用' })}`)
  process.exit(0)
}

tryRecord('user', 'diagnostic-sink-probe', { kind: 'grants_check_server', payload: { probe: true } })
tryRecordBrowser('user', 'diagnostic-sink-probe', {
  kind: 'grants_check_browser', eventId: 'grants-check-browser', payload: { probe: true },
})
tryRecord('user', 'diagnostic-sink-probe', { kind: 'grants_check_error', payload: { code: 'probe_error' } },
  { fingerprint: 'grants-check-fingerprint' })
// 周期 flush 是 5 秒；stop 会立即 flush 并把没写出的计入 dropped
await stopDiagnosticSink()
console.log(`DIAGNOSTIC_SINK_PROBE ${JSON.stringify({ ok: true, ...diagnosticSinkStats() })}`)
process.exit(0)
