/**
 * 上线门槛（release gate，docs/specs/evaluation-deployment.md）：
 * 依次执行 typecheck → 纯引擎自测（causality/selftest/calc-check）→ DB 集成自测
 * （knowledge/research smoke，需 docker compose 的 PostgreSQL 与库内行情）→ web 生产构建。
 * 任一环节失败即退出非零，不发布。
 *
 * 运行：pnpm release:gate
 * 可选：GATE_SKIP_DB=1 跳过 DB 集成自测（纯前端/引擎发版场景）
 */
import { spawnSync } from 'node:child_process'

interface Step {
  name: string
  cmd: string
  skip?: boolean
}

const skipDb = process.env.GATE_SKIP_DB === '1'

const steps: Step[] = [
  { name: 'typecheck（全仓）', cmd: 'pnpm typecheck' },
  // T1（交易机会方案）：setInterval 禁用守卫，紧跟 typecheck 之后
  { name: 'setInterval 禁用守卫（timer:check）', cmd: 'pnpm timer:check' },
  // UI 基础变量守卫（docs/ui-style-guide.md §1–§3）：写死色值/未定义变量/小字号/非刻度间距
  { name: 'UI 基础变量守卫（ui:tokens-check）', cmd: 'pnpm ui:tokens-check' },
  // P0-4：安全专项（Q 快赢+P0 来源/CSRF/requestId/错误契约；无 DB 依赖不随 GATE_SKIP_DB 跳过）
  { name: '安全专项门禁（security:gate-check）', cmd: 'pnpm security:gate-check' },
  // v0.30.0 发版事故守卫：server 运行时 import 必须落在镜像 shipped 集合内（否则生产启动崩溃）
  { name: '镜像内容静态防呆（image:ship-check）', cmd: 'pnpm image:ship-check' },
  { name: '结构引擎因果性（456 项）', cmd: 'pnpm brooks:causality' },
  { name: '结构引擎自测（36 项）', cmd: 'pnpm brooks:selftest' },
  { name: '结构预警纯回放', cmd: 'pnpm structure:check' },
  { name: '产品计算锚点（30 项）', cmd: 'pnpm research:calc-check' },
  { name: '交易机会纯回放（四道闸门/映射/腿比/R 跟踪）', cmd: 'pnpm opportunities:check' },
  { name: '管理端域名门禁（35 项）', cmd: 'pnpm admin:gate-check' },
  { name: '错误码 i18n 自测（8 项）', cmd: 'pnpm errors:selftest' },
  { name: '登录回归（入口同构/计数/锁定，需 PG）', cmd: 'pnpm login:regression', skip: skipDb },
  { name: 'chatPolicy 原子成功累计（P1-3/C，需 PG）', cmd: 'pnpm chat:usage-atomic-check', skip: skipDb },
  { name: "共享限流原语（P1-2，需 PG）", cmd: "pnpm rate-limit:atomic-check", skip: skipDb },
  { name: "幂等原语（P1-5，需 PG）", cmd: "pnpm idempotency:atomic-check", skip: skipDb },
  { name: "可观测专项（P2a，需 PG）", cmd: "pnpm observability:gate-check", skip: skipDb },
  { name: '知识库集成（需 PG）', cmd: 'pnpm knowledge:smoke', skip: skipDb },
  { name: '知识库权限底座（需 PG）', cmd: 'pnpm knowledge:access-check', skip: skipDb },
  { name: '双入口切分（W3-S3，28 项，需 PG）', cmd: 'pnpm admin:dual-check', skip: skipDb },
  { name: '数据库分权（W3-S4，12 项，需 PG）', cmd: 'pnpm db:grants-check', skip: skipDb },
  { name: '结构预警独立 PG 集成', cmd: 'pnpm structure:db-check', skip: skipDb },
  { name: '研究流程集成（需 PG+行情）', cmd: 'pnpm research:smoke', skip: skipDb },
  { name: '官网入口契约', cmd: 'pnpm website:check' },
  { name: '人工开通与 AI 硬额度（独立测试库）', cmd: 'pnpm access:check', skip: skipDb },
  { name: '会员事务、AI 绑定与轮询生命周期', cmd: 'pnpm membership:check', skip: skipDb },
  { name: '官网生产构建', cmd: 'pnpm build:website' },
  { name: '管理端受控浏览器回归', cmd: 'pnpm --dir web test:admin' },
  { name: '结构预警与长断线浏览器回归', cmd: 'pnpm structure:ui-check' },
  { name: 'K 线外壳与放大态浏览器回归', cmd: 'pnpm chart:ui-check' },
  { name: '交易机会浏览器验收', cmd: 'pnpm opportunities:ui-check' },
  { name: '全站 UI 规范浏览器审计', cmd: 'pnpm ui:standards-check' },
  { name: '移动通知与移动端回归', cmd: 'pnpm mobile:check' },
  { name: 'web 生产构建', cmd: 'pnpm --dir web build' },
]

let failed = 0
for (const s of steps) {
  if (s.skip) {
    console.log(`⏭ SKIP ${s.name}`)
    continue
  }
  console.log(`\n━━ ${s.name}：${s.cmd}`)
  const r = spawnSync(s.cmd, { shell: true, stdio: 'inherit' })
  if (r.status !== 0) {
    console.error(`✖ FAIL ${s.name}`)
    failed++
    break // 门槛串行：首个失败即止
  }
  console.log(`✔ PASS ${s.name}`)
}

if (failed > 0) {
  console.error('\n上线门槛未通过 ✖ —— 修复后重试；不得带伤发布')
  process.exit(1)
}
console.log(skipDb ? '\n部分检查通过（已跳过数据库检查）' : '\n上线门槛全部通过 ✔')
