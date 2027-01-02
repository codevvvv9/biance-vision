/**
 * 镜像内容静态防呆（image:ship-check，v0.30.0 发版事故教训）：
 * server 在容器里运行的是 server/dist，镜像只带 Dockerfile COPY --from=build 罗列的路径。
 * server/src 里任何相对 import 一旦解析到镜像未携带的路径，本地/CI（有全量源码）全绿、
 * 上了生产直接 ERR_MODULE_NOT_FOUND 崩溃循环（v0.30.0：notify.ts 运行时 import
 * packages/shared-ui/src/locales 词条 JSON，镜像没带 → app/worker 起不来）。
 *
 * 守卫方式：shipped 集合直接从 Dockerfile 运行阶段 COPY --from=build 行解析（单一数据源，
 * 不维护第二份清单）；扫描 server/src 全部静态/动态 import 的相对说明符，按 dist 镜像定位
 * 解析到仓库根路径，落在任何 shipped 前缀之外即失败。fs 动态读（import.meta.url 相对读文件）
 * 静态扫描抓不到，因此额外钉住两条已知运行时资源：
 *   1. server/assets/playbooks 播种文档必须存在（playbookStore 按 dist 相对路径读）；
 *   2. Dockerfile 必须携带 server/assets 与 packages/shared-ui/src/locales 两个目录。
 *
 * 运行：pnpm image:ship-check
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import posix from 'node:path/posix'

const ROOT = path.resolve(import.meta.dirname, '..')

let failed = 0
const fail = (msg: string): void => {
  failed++
  console.error(`  ✖ ${msg}`)
}
const ok = (msg: string): void => console.log(`  ✔ ${msg}`)

// ---- 1. 解析 Dockerfile 运行阶段 shipped 集合 ----
const dockerfile = readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8')
// 只取第二个 FROM（运行阶段）之后的 COPY --from=build <src> <dest>
const stages = dockerfile.split(/^FROM /m)
const runtimeStage = stages[stages.length - 1]
const shipped = new Set<string>()
for (const line of runtimeStage.split('\n')) {
  const m = /^COPY --from=build \S+ (\S+)\s*$/.exec(line.trim())
  if (m) shipped.add(m[1].replace(/^\.\//, '').replace(/\/$/, ''))
}
if (shipped.size === 0) {
  console.error('镜像内容静态防呆 ✖：Dockerfile 运行阶段未解析到任何 COPY --from=build 行')
  process.exit(1)
}
ok(`Dockerfile 运行阶段 shipped 集合：${[...shipped].sort().join('、')}`)

// ---- 2. server/src 相对 import 必须落在 shipped 集合内 ----
function listTs(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name)
    const st = statSync(p)
    if (st.isDirectory()) listTs(p, out)
    else if (/\.(ts|mts)$/.test(name)) out.push(p)
  }
  return out
}

const srcDir = path.join(ROOT, 'server', 'src')
const files = listTs(srcDir)
const specRe = [
  /from\s*['"]([^'"]+)['"]/g, // import … from / export … from（含 with { type: 'json' }）
  /^\s*import\s*['"]([^'"]+)['"]/gm, // 裸副作用 import
  /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g, // 动态 import
]

let checked = 0
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  // 镜像内该文件位于 server/dist（src 与 dist 目录结构镜像）
  const rel = path.relative(ROOT, file).replace(/\\/g, '/')
  const imageDir = posix.dirname(`/app/${rel.replace(/^server\/src\//, 'server/dist/')}`)
  for (const re of specRe) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(text)) !== null) {
      const spec = m[1]
      if (!spec.startsWith('./') && !spec.startsWith('../')) continue // 裸包名走 --prod 安装，不查
      checked++
      const resolved = posix.normalize(posix.join(imageDir, spec)).replace(/^\/app\//, '')
      const inside = [...shipped].some((p) => resolved === p || resolved.startsWith(`${p}/`))
      if (!inside) {
        fail(`${rel} 相对 import '${spec}' 解析到 ${resolved}，镜像未携带（在 Dockerfile 运行阶段加 COPY，或改为包名 import）`)
      }
    }
  }
}
ok(`server/src 相对 import 已比对镜像 shipped 集合（${files.length} 个文件 / ${checked} 条相对 import）`)

// ---- 3. 已知运行时资源钉住（fs 动态读静态扫描抓不到）----
const assetDir = path.join(ROOT, 'server', 'assets', 'playbooks')
let assetCount = 0
try {
  assetCount = readdirSync(assetDir).filter((f) => f.endsWith('.md') && statSync(path.join(assetDir, f)).size > 0).length
} catch { /* 目录不存在按 0 处理 */ }
if (assetCount === 0) fail('server/assets/playbooks 缺少非空播种文档（playbookStore 运行时读取）')
else ok(`server/assets/playbooks 播种文档在库（${assetCount} 篇）`)

for (const mustShip of ['server/assets', 'packages/shared-ui/src/locales']) {
  if (!shipped.has(mustShip)) fail(`Dockerfile 必须携带 ${mustShip}（运行时资源：手册播种文档 / 服务端通知文案）`)
  else ok(`Dockerfile 已携带 ${mustShip}`)
}

if (failed > 0) {
  console.error(`\n镜像内容静态防呆未通过 ✖（${failed} 项失败）`)
  process.exit(1)
}

console.log(`\n镜像内容静态防呆全部通过 ✔（shipped ${shipped.size} 路径 / import ${checked} 条 / 资源断言 2 项）`)
