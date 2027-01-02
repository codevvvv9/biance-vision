/**
 * 数据库分权自测（W3-S4，docs/admin-isolation-plan.md §3.5 验收项）：
 * 在独立测试库上执行 dbMigrate 的角色同步，再以 biance_user 直连断言权限矩阵：
 * - 白名单 RW 表可 INSERT/DELETE（合法放行方向）；
 * - RO 表（users 等）SELECT 通过、INSERT 被拒；
 * - 纯管理表（eval_* / agent_versions / knowledge_manifest_entries）INSERT 被拒
 *   （§3.5「user-api 数据库账号无管理表写权限」）。
 * - 诊断收件箱只授 INSERT，并以 biance_user 起独立进程跑真实 diagnosticSink 落盘
 *   （2026-12-19 修复：此前漏授权且旧自测没覆盖这条路径，user-api 的诊断一直被丢弃）。
 * 运行：pnpm db:grants-check（独立测试库，结束 DROP；不读写开发/生产数据）
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const nodeRequire = createRequire(new URL('../server/package.json', import.meta.url))
// `typeof import('postgres')` 会在 typecheck 报 TS2307（运行时经 createRequire 正常；
// 与 login-regression.ts 同款处理）——这里只用到的最小接口形态
const postgres = nodeRequire('postgres') as PgFactory
interface PgRow { [k: string]: unknown }
interface PgClient {
  unsafe(q: string): Promise<PgRow[]>
  end(opts?: { timeout?: number }): Promise<unknown>
}
interface PgFactory {
  (url: string, opts?: Record<string, unknown>): PgClient & { <T = PgRow>(q: TemplateStringsArray, ...v: unknown[]): Promise<T[]> }
}

const SERVER_DIR = new URL('../server/', import.meta.url).pathname
const TEST_DB = 'bv_grants_check'

let failures = 0
let checks = 0
function check(name: string, ok: boolean, detail = ''): void {
  checks++
  console.log(`${ok ? '✔' : '✖'} ${name}${!ok && detail !== '' ? `（${detail}）` : ''}`)
  if (!ok) failures++
}

function baseDatabaseUrl(): URL {
  let url: string | undefined = process.env.DATABASE_URL
  if (!url) {
    try {
      const text = readFileSync(path.join(SERVER_DIR, '.env'), 'utf8')
      const m = text.match(/^DATABASE_URL=(.+)$/m)
      if (m) url = m[1].trim().replace(/^["']|["']$/g, '')
    } catch { /* 无 .env 用默认 */ }
  }
  return new URL(url ?? 'postgresql://biance_app:biance_app@127.0.0.1:5434/biance_vision')
}

const base = baseDatabaseUrl()
const testUrl = new URL(base.toString())
testUrl.pathname = `/${TEST_DB}`

async function main(): Promise<void> {
  const admin = new URL(base.toString())
  admin.username = 'postgres'
  admin.password = process.env.PG_SUPER_PASSWORD ?? 'postgres'
  admin.pathname = '/postgres'
  const root = postgres(admin.toString(), { max: 1, onnotice: () => {} })
  await root.unsafe(`drop database if exists ${TEST_DB} with (force)`)
  await root.unsafe(`create database ${TEST_DB} owner ${base.username}`)
  // Role passwords are cluster-wide. Preserve the existing deployment's credential during this test.
  const [previousRole] = await root.unsafe("SELECT rolpassword FROM pg_authid WHERE rolname='biance_user'")
  await root.end({ timeout: 1 })

  try {
    // 1) 跑迁移建表（模拟 migrate 容器第一段）
    process.env.DATABASE_URL = testUrl.toString()
    const { initDb, getDb } = await import('../server/src/db.js')
    const ok = await initDb({ migrate: true })
    check('G1 测试库迁移完成', ok, ok ? '' : 'initDb 失败')

    // 2) 建最小表结构下的最小权限账号（同步 DCL）
    process.env.BV_DB_USER_PASSWORD = 'grants-check-pw'
    const { syncDbUserRole } = await import('../server/src/dbGrants.js')
    const dclUrl = new URL(testUrl.toString())
    dclUrl.username = 'postgres'
    dclUrl.password = process.env.PG_SUPER_PASSWORD ?? 'postgres'
    const dcl = postgres(dclUrl.toString(), { max: 1, onnotice: () => {} })
    const stmts = await syncDbUserRole(dcl)
    await dcl.end({ timeout: 1 })
    check('G2 角色同步执行（biance_user 白名单 GRANT）', stmts >= 8, `语句=${stmts}`)
    void getDb

    // 3) 以 biance_user 直连断言权限矩阵
    const userUrl = new URL(testUrl.toString())
    userUrl.username = 'biance_user'
    userUrl.password = 'grants-check-pw'
    const u = postgres(userUrl.toString(), { max: 1, onnotice: () => {} })

    // RW 白名单：合法写放行（行内字段最少化；各表 NOT NULL 约束不同，逐表给最小列）
    const rwOk = await u`insert into alert_rules (id, symbol, type, value, enabled, armed, created_at, updated_at) values ('g1','BTCUSDT','price_above',1,true,false,now(),now())`
      .then(() => true, () => false)
    check('G3 RW 表可写（alert_rules INSERT 放行）', rwOk)
    await u`delete from alert_rules where id = 'g1'`.then(() => undefined, () => undefined)

    const sessOk = await u`insert into auth_sessions (token_hash, username, role, purpose, expires_at) values ('g2','g','user','user',now())`
      .then(() => true, () => false)
    check('G4 RW 表可写（auth_sessions INSERT 放行）', sessOk)
    await u`delete from auth_sessions where token_hash = 'g2'`.then(() => undefined, () => undefined)

    // RO：users SELECT 放行 / INSERT 被拒（§3.5 验收）
    const selOk = await u`select count(*) from users`.then(() => true, () => false)
    check('G5 users SELECT 放行（判权读取）', selOk)
    const usersWrite = await u`insert into users (id, username, password_hash, role) values ('g3','hack','x','user')`
      .then(() => 'allowed', (e: { code?: string }) => e.code)
    check('G6 users INSERT 被拒（42501，user-api 不可改用户表）', usersWrite === '42501', String(usersWrite))

    const chunksSel = await u`select count(*) from knowledge_chunks`.then(() => true, () => false)
    check('G7 knowledge_chunks SELECT 放行（聊天检索）', chunksSel)
    const chunksWrite = await u`insert into knowledge_chunks (id, doc_id, doc_version_id, chunk_index, kind, text) values ('g4','d','d#1',1,'text','x')`
      .then(() => 'allowed', (e: { code?: string }) => e.code)
    check('G8 knowledge_chunks INSERT 被拒（42501，解析写只在 worker/admin）', chunksWrite === '42501', String(chunksWrite))

    const { RW_TABLES, RO_TABLES } = await import('../server/src/dbGrants.js')
    for (const table of RO_TABLES.filter(t => t.startsWith('membership_'))) {
      const selected = await u.unsafe(`SELECT count(*) FROM ${table}`).then(() => true, () => false)
      const write = await u.unsafe(`INSERT INTO ${table} DEFAULT VALUES`).then(() => 'allowed', (e: {code?: string}) => e.code)
      check(`会员商业表 ${table} 只读`, selected && write === '42501', String(write))
    }
    for (const table of RW_TABLES.filter(t => t.startsWith('membership_'))) {
      const [rights] = await u.unsafe(`SELECT has_table_privilege(current_user,'${table}','SELECT,INSERT,UPDATE,DELETE') AS allowed`)
      check(`会员计量表 ${table} 可读写`, rights.allowed === true)
    }

    for (const table of ['structure_alert_rules', 'structure_alert_periods', 'structure_alert_settings']) {
      const [rights] = await u.unsafe(`SELECT has_table_privilege(current_user,'${table}','SELECT,INSERT,UPDATE,DELETE') AS allowed`)
      check(`结构预警表 ${table} 可读写`, rights.allowed === true)
    }
    for (const table of ['structure_alert_events', 'structure_alert_deliveries']) {
      const selected = await u.unsafe(`SELECT count(*) FROM ${table}`).then(() => true, () => false)
      const write = await u.unsafe(`INSERT INTO ${table} DEFAULT VALUES`).then(() => 'allowed', (e: { code?: string }) => e.code)
      check(`结构预警表 ${table} 只读`, selected && write === '42501', String(write))
    }

    // 交易机会五张表（T6）：user-api 可 SELECT/INSERT/UPDATE、不可 DELETE（证据链删除只属于 owner）
    const { RW_NO_DELETE_TABLES } = await import('../server/src/dbGrants.js')
    for (const table of RW_NO_DELETE_TABLES) {
      const [rights] = await u.unsafe(`SELECT has_table_privilege(current_user,'${table}','SELECT,INSERT,UPDATE') AS rw,
        has_table_privilege(current_user,'${table}','DELETE') AS del`)
      check(`机会表 ${table} 可读写且不可 DELETE`, rights.rw === true && rights.del === false, JSON.stringify(rights))
    }

    // 漏归类普查（v0.30.x 事故教训）：0041 手册两表漏归类 → user-api 查手册 500；
    // 上面的矩阵断言只覆盖已归类表，漏归类的表根本不在清单里就不会被断言。
    // 故钉住机制本身：public 全部业务表必须出现在任一白名单，新增表不归类直接红。
    {
      const { RW_TABLES, RO_TABLES, INSERT_ONLY_TABLES, DENIED_TABLES } = await import('../server/src/dbGrants.js')
      const classified = new Set<string>([
        ...RW_NO_DELETE_TABLES, ...RW_TABLES, ...RO_TABLES, ...INSERT_ONLY_TABLES, ...DENIED_TABLES,
      ])
      const allTables = (await u.unsafe(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE '\\_\\_drizzle%' ORDER BY tablename`,
      )).map((r) => r.tablename as string)
      const unclassified = allTables.filter((t) => !classified.has(t))
      check(`漏归类普查：public 全部 ${allTables.length} 张业务表均已归类白名单`, unclassified.length === 0, unclassified.join(','))
    }

    // 纯管理表：全被拒（遍历白名单常量，新归类表自动纳入断言）
    const { DENIED_TABLES } = await import('../server/src/dbGrants.js')
    for (const t of DENIED_TABLES) {
      const r = await u.unsafe(`insert into ${t} default values`)
        .then(() => 'allowed', (e: { code?: string }) => e.code)
      check(`G9 ${t} INSERT 被拒（42501，管理域）`, r === '42501', String(r))
    }

    // G11 pgboss 队列 schema 授权（v0.17.1 修复：app 以 biance_user 入队；
    // 此前 DCL 漏授 → user-api startQueue 42501 降级、知识库解析/研究 run 入队断）
    {
      const dclq = postgres(dclUrl.toString(), { max: 1, onnotice: () => {} })
      await dclq.unsafe(`CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION biance_app`)
      await dclq.unsafe(`SET ROLE biance_app`)
      await dclq.unsafe(`DROP TABLE IF EXISTS pgboss.g11_new`)
      await dclq.unsafe(`CREATE TABLE pgboss.g11_new (id int)`) // 以 biance_app 建：测 DEFAULT PRIVILEGES 继承
      await dclq.unsafe(`RESET ROLE`)
      await dclq.end({ timeout: 1 })
      const dclr = postgres(dclUrl.toString(), { max: 1, onnotice: () => {} })
      const stmts2 = await syncDbUserRole(dclr).finally(() => { void dclr.end({ timeout: 1 }) })
      const qIns = await u.unsafe(`insert into pgboss.g11_new values (1)`)
        .then(() => true, () => false)
      check('G11 pgboss 表可写（biance_user 入队链路；DCL 重放+DEFAULT PRIVILEGES）', qIns && stmts2 >= 8, `写入=${qIns} 语句=${stmts2}`)
      const dclq2 = postgres(dclUrl.toString(), { max: 1, onnotice: () => {} })
      await dclq2.unsafe(`DROP TABLE IF EXISTS pgboss.g11_new`)
      await dclq2.end({ timeout: 1 })
    }

    // G12 诊断收件箱（2026-12-19 修复）：user-api 的 diagnosticSink 直接 INSERT observability_inbox。
    // 此前既不在白名单、迁移 0031 也只授了聚合函数 → 4xx/5xx 诊断写入 42501，重试后整批丢弃。
    // 只授 INSERT：读取与 14 天清理都在 worker / admin-api（owner）。
    {
      const [inbox] = await u.unsafe(`SELECT has_table_privilege(current_user,'observability_inbox','INSERT') AS insert,
        has_table_privilege(current_user,'observability_inbox','SELECT') AS select,
        has_table_privilege(current_user,'observability_inbox','UPDATE') AS update,
        has_table_privilege(current_user,'observability_inbox','DELETE') AS delete`)
      check('G12 observability_inbox 仅可 INSERT（诊断收件箱；不可读、不可改、不可删）',
        inbox.insert === true && inbox.select === false && inbox.update === false && inbox.delete === false, JSON.stringify(inbox))
      // metric_batches（0032 授 SELECT+INSERT）：批次上报允许，UPDATE/DELETE 拒（聚合在 worker）
      const [batches] = await u.unsafe(`SELECT has_table_privilege(current_user,'observability_metric_batches','INSERT') AS insert,
        has_table_privilege(current_user,'observability_metric_batches','SELECT') AS select,
        has_table_privilege(current_user,'observability_metric_batches','UPDATE') AS update,
        has_table_privilege(current_user,'observability_metric_batches','DELETE') AS delete`)
      check('G12b observability_metric_batches 仅可读写入（指标批次上报；不可改、不可删）',
        batches.insert === true && batches.select === true && batches.update === false && batches.delete === false, JSON.stringify(batches))
      // 真实写入路径：以 biance_user 起独立进程跑 diagnosticSink（服务端事件 + 浏览器事件 + 错误指纹聚合）
      const probeUrl = new URL(testUrl.toString())
      probeUrl.username = 'biance_user'
      probeUrl.password = 'grants-check-pw'
      const probe = spawnSync('pnpm', ['exec', 'tsx', 'scripts/qa/diagnostic-sink-probe.ts'], {
        cwd: new URL('../', import.meta.url).pathname,
        env: { ...process.env, DATABASE_URL: probeUrl.toString() },
        encoding: 'utf8',
        timeout: 60_000,
      })
      const line = (probe.stdout ?? '').split('\n').find((text) => text.startsWith('DIAGNOSTIC_SINK_PROBE ')) ?? ''
      let stats: Record<string, unknown> = {}
      try { stats = line === '' ? {} : JSON.parse(line.slice('DIAGNOSTIC_SINK_PROBE '.length)) } catch { /* 下方按失败处理 */ }
      check('G13 诊断 sink 以 biance_user 实际落盘（服务端 + 浏览器 + 指纹聚合，无丢弃）',
        probe.status === 0 && stats.ok === true && stats.dropped === 0 && stats.lastErrorAt === null && stats.queueItems === 0,
        `exit=${probe.status} stats=${line || '(无输出)'} ${(probe.stderr ?? '').slice(-300)}`)
      const owner = postgres(testUrl.toString(), { max: 1, onnotice: () => {} })
      const rows = await owner.unsafe(`SELECT source, kind FROM observability_inbox WHERE kind LIKE 'grants_check_%' ORDER BY kind`)
      const groups = await owner.unsafe(`SELECT count(*)::int AS n FROM observability_error_groups WHERE fingerprint = 'grants-check-fingerprint'`)
      await owner.end({ timeout: 1 })
      const expected = [
        { source: 'browser', kind: 'grants_check_browser' },
        { source: 'server', kind: 'grants_check_error' },
        { source: 'server', kind: 'grants_check_server' },
      ]
      check('G14 收件箱来源标记正确（浏览器事件落为 browser，不再被写成 server）且指纹聚合经函数写入',
        JSON.stringify(rows) === JSON.stringify(expected) && groups[0]?.n === 1, JSON.stringify({ rows, groups }))
    }

    // 密码轮换语义：ALTER ROLE 后旧密码失效
    await u.end({ timeout: 1 })
    const dcl2 = postgres(dclUrl.toString(), { max: 1, onnotice: () => {} })
    await dcl2.unsafe(`ALTER ROLE biance_user WITH LOGIN PASSWORD 'rotated-pw';`)
    await dcl2.end({ timeout: 1 })
    const oldPw = new URL(testUrl.toString())
    oldPw.username = 'biance_user'
    oldPw.password = 'grants-check-pw'
    const stale = await postgres(oldPw.toString(), { max: 1 })`select 1`
      .then(() => 'connected', (e: { code?: string }) => e.code)
    check('G10 旧密码失效（轮换经 migrate 重放生效）', stale === '28P01', String(stale))
  } finally {
    process.env.DATABASE_URL = base.toString()
    const root2 = postgres(
      (() => {
        const a = new URL(base.toString())
        a.username = 'postgres'
        a.password = process.env.PG_SUPER_PASSWORD ?? 'postgres'
        a.pathname = '/postgres'
        return a.toString()
      })(),
      { max: 1, onnotice: () => {} },
    )
    await root2.unsafe(`drop database if exists ${TEST_DB} with (force)`).catch(() => {})
    if (previousRole) await root2.unsafe(`ALTER ROLE biance_user PASSWORD ${previousRole.rolpassword === null ? 'NULL' : `'${String(previousRole.rolpassword).replace(/'/g, "''")}'`}`)
    await root2.end({ timeout: 1 }).catch(() => {})
  }
}

await main()
console.log(failures === 0 ? `\n数据库分权自测全部通过 ✔（${checks} 项）` : `\n失败 ${failures} 项 ✖`)
process.exit(failures === 0 ? 0 : 1)
