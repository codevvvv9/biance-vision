# 机会手册管理（admin 手册编辑与发布）

> 状态：partial（2027-01-01 全量实施 + 浏览器级 E2E 通过：发布→用户端 ≤30 秒跟随（TTL 两阶段实测）、回滚/归档/恢复、乐观锁 409、导入解析（.md 与真实 .docx 经 Docling）全链路真实点验；ui:standards-check 30 页用户端 0 违规；三端 typecheck 全绿；实施中修 4 个 UI 缺陷（archive 词条缺失、admin/opportunities 词典单花括号插值、列表「版本」按钮抽屉不弹、纪律栏手册行硬编码两本）。剩余：线上（VPS）发版后人工点验一遍管理端流程）

## 目标

把交易机会两本手册（`event-contract` / `perpetual`）的「手册文档」与「评估配置」从代码常量（`shared/src/opportunity/playbooks.ts`）挪进数据库，由 admin 管理端统一编辑、发布、回滚；用户端与评估引擎自动跟随已发布版本。12-28 的两份 Word 规则卡一次性转 Markdown 入库后退役，数据库成为唯一数据源。

关键设计（2027-01-01 与用户对齐）：

- **双层一体**：手册 = 文档 Markdown（人看，富文本编辑）+ 配置 JSON（引擎吃，结构化表单编辑），同版本发布。只改文档不改行为；改配置才改行为。杜绝「文档与行为脱钩」的假配置。
- **能力边界**：admin 能配的是引擎已有能力闭集内的组合——信号种类、周期→档位映射、高一档、顺势要求、下单窗口、阈值范围、规则行增删、手册名称与文档。**不能**新增引擎未实现的信号种类（那是代码开发）；摆动尺度锁 `标准·3` 不开放（排雷与周期映射按 3 调参）；「只在收盘评估」固定开启。
- **导入解析（2027-01-01 追加拍板）**：「新建手册」支持上传 `.docx` / `.md`，服务端复用知识库解析链路产出结构化块，再序列化为 Markdown 文档带入编辑器**人工确认**。解析只产出文档层，**不改评估配置**——规则与阈值仍在结构化表单确认后随同一版本发布，杜绝「传个 Word 就改了引擎行为」。
- **生效机制**：发布后经加载层 TTL 缓存（30 秒）对 user-api / worker 生效；在 5m/15m/1h/4h 收盘评估节奏下无感。不做跨进程即时通知。
- **版本化**：草稿与发布都是版本行；发布与回滚写审计日志；历史版本永远可查、随时可回（回滚 = 复制旧版内容发布为新版本）。

UI 设计稿（V1，用户已过目待确认细节）：

- `~/Documents/duckstrat/原型-交易机会/手册管理/V1 机会手册管理-可交互原型.html`（可点：列表/编辑器双 tab/版本抽屉/发布确认/校验拦截/用户端查看原文）
- `~/Documents/duckstrat/原型-交易机会/手册管理/V1 机会手册管理-无限画布.html`（六屏总览 + 设计系统）
- 管理端视觉完全沿用现有 admin 体系（antd darkAlgorithm + tokens.css，`web/src/admin/app/Theme.tsx` 已把 tokens 映射到 antd token），无新增色值；实现时图标用 `react-icons`（与 admin 现有菜单一致），设计稿中的内联 SVG 仅为原型示意。

## 已确定决策

- **手册入库**：新表 `opportunity_playbooks`（手册）+ `opportunity_playbook_versions`（版本：`doc_md` + `config` jsonb）。草稿 = 未发布版本行（`published_at IS NULL`）；发布 = 写 `published_at` + 更新手册表 `current_version`；回滚 = 取旧版内容生成新版本并发布。
- **内置手册播种**：两本内置手册 id 保持 `'event-contract'` / `'perpetual'` 不变（存量 `opportunity_settings` 行引用这两个 id，不受影响）。加载层在表空时从内置常量 + 随库 Markdown 资产幂等播种（`server/assets/playbooks/event-contract.md`、`perpetual.md`，由 Word 转换而来）。
- **配置 schema 单点**：`shared/src/contract/opportunities.ts` 新增 `PlaybookConfigSchema`（zod），字段复用现有闭集枚举（`OPPORTUNITY_KINDS` / `OPPORTUNITY_INTERVALS` / `OPPORTUNITY_HORIZONS` / `OPPORTUNITY_GRADES`）；范围与现在一致（腿比 50–200、保本胜率 50–70、AI 保持 1–6、窗口 60–600 秒）；`swingK` 用 `z.literal(3)` 保持定义形状兼容。用户端抽屉的参数范围从硬编码改为引用同一 schema 派生，消除双份硬编码。
- **加载层单点**：新增 `server/src/opportunities/playbookStore.ts`——启动预载全部已发布手册；读取走进程内缓存，懒式 TTL 30 秒刷新（每次读取比对时间戳，过期则发去重 promise 异步刷新，不用 `setInterval`，符合全项目硬规则）；admin-api 发布路径同进程立即失效。缓存未命中且 DB 无该 id 时回落内置常量并打 warn 日志（仅作迁移窗口兜底，不作为常规路径）。
- **引擎消费改造**：`server/src/opportunities/evaluate.ts`、`lifecycle.ts`、`store.ts`（`defaultSettings`）三处 `PLAYBOOKS[id]` 常量直读改为经 playbookStore 异步读取；默认参数（腿比/保本胜率/holdBars 等）从「已发布配置」派生而非编译期常量。引擎纯函数模块（qualify/vetoes/alignment/mapping/plan/facts）继续以 `PlaybookDefinition` 为入参，不改。
- **PlaybookId 放宽**：`shared/src/contract/opportunities.ts` 的 `PLAYBOOK_IDS` 改名保留为 `BUILTIN_PLAYBOOK_IDS`（播种与兜底用）；`PlaybookId` 类型放宽为 `string`，涉及处（settings 端点 zod、抽屉、引擎 map key）同步调整；未知 id 在引擎路径报「手册不存在」。
- **admin-api**：新路由模块 `server/src/admin/opportunityPlaybooks.ts`，全部 `requireSuperadmin` + 写审计日志（沿用 admin 既有审计模式）。
- **admin 页面**：`web/src/admin/AdminPlaybooksPage.tsx`，注册进 `web/src/admin/routes.tsx`（菜单「手册管理」，排在「评测」之后）；页面结构对齐 AdminPromptsPage 先例（列表 + 编辑器 + 版本对比），纯中文（admin 现状无 i18n）。编辑器 = 左 Markdown 文本域 + 右 MiniMarkdown 实时预览（复用 `packages/shared-ui/src/components/MiniMarkdown.tsx`）；配置 tab = 规则卡列表 + 阈值表单 + 锁定项只读行；校验错误 = 顶部错误汇总（heading + 锚点链接）+ 行内错误，`保存草稿`/`发布` 均先过 schema。
- **用户端**：`GET /api/opportunities/playbooks` 改为返回已发布手册列表（含 `doc_md`）；手册抽屉 tab 动态化；抽屉新增「查看手册原文」（MiniMarkdown 弹层，只读，显示版本号）；「手册固定/只读」标注改为「管理端发布」语义。上一轮已拍板未实施的三个如实呈现坑（未保存不监控的状态行/纪律栏/空态文案）**不在本 spec 范围**，另行实施。
- **归档不删除**：手册只能归档（用户端不列出、引擎不评估），不提供硬删除——`opportunity_settings` 行仍引用它。
- **导入解析复用知识库链路**：`.md` 走 Node 原生解析（`server/src/knowledge/parse.ts`），`.docx` 走 research-py `/tasks/parse-document`（Docling，`server/src/researchpy.ts`）；新增纯函数把 `ParsedBlock[]`（heading 含层级 / table / text）序列化为 Markdown（表格 → GFM 表）。首版种子仍由 T3 离线转换；此后规则卡改版直接走该通道，不再回改 Word。v1 不收 PDF（手册场景不值得引入 OCR 链路；知识库已有，后续需要再开）。

## 数据与接口

### Migration `server/drizzle/0041_opportunity_playbooks.sql`

```sql
CREATE TABLE opportunity_playbooks (
  id text PRIMARY KEY,                 -- 'event-contract' | 'perpetual' | 新手册 slug
  name text NOT NULL,
  status text NOT NULL DEFAULT 'draft', -- draft | published | archived
  current_version integer,             -- 当前发布版本号；从未发布时为 NULL
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE opportunity_playbook_versions (
  playbook_id text NOT NULL REFERENCES opportunity_playbooks(id),
  version integer NOT NULL,
  doc_md text NOT NULL,
  config jsonb NOT NULL,               -- PlaybookConfigSchema 校验后的对象
  published_at timestamptz,            -- NULL = 草稿
  created_by text NOT NULL,            -- admin 用户名
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (playbook_id, version)
);
```

草稿同一时间最多一行（保存草稿 = upsert `version = max(version)+1` 的未发布行，覆盖旧草稿）。

### shared 契约（`shared/src/contract/opportunities.ts`）

- `PlaybookConfigSchema = z.object({ marketTypes: min(1), legMaxPct: 50–200, requiresDirectionClear: boolean, dailyLossStop: boolean（修订 2027-01-01：当日亏损 ≥2% 停手开关——原先绑死 `playbookId === 'perpetual'` 字面量，手册 DB 化后必须进配置；内置事件=关、永续=开）, breakevenMaxRate: 0.5–0.7 | null, holdBars: 1–6, validity: window(60–600)|until_invalidated, rules: z.array(PlaybookRuleSchema).min(1).max(16) })`；`PlaybookRuleSchema`：`id`（`/^[A-Z]{1,4}\d{1,3}$/`，同手册内唯一）、`interval`、`kinds`（`OPPORTUNITY_KINDS` 子集，min 1）、`grade`、`requiresTrend`、`higher`（闭集 15m/1h/1d）、`horizon`、`side: 'by_direction'`、`window`。
- `PlaybookDefinition`（`shared/src/opportunity/playbooks.ts`）保持形状不变，作为「配置 + 元信息」的运行时形态；内置两本常量保留（播种源 + 兜底）。
- 端点（admin-api，前缀 `/api/admin/opportunity-playbooks`）：

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/` | 列表：id、name、status、currentVersion、draftVersion、rulesCount、updatedAt |
| POST | `/` | 新建手册：body `{ slug, name }`；config 以单条默认规则初始化（5m · H2/L2 · 10 分钟档 · 默认阈值），落 `status='draft'` 行 |
| POST | `/import-parse` | multipart 上传 `.docx` / `.md`（≤10 MB）：解析为 Markdown，返回 `{ docMd, stats: { headings, tables, paragraphs } }`；**只解析不落库**，文档由前端带入编辑器草稿 |
| GET | `/:id` | 详情 + 全部版本元信息（不含正文） |
| GET | `/:id/versions/:version` | 版本正文：`doc_md` + `config` |
| PUT | `/:id/draft` | 保存草稿（body：`doc_md` + `config` + `name`；服务端过 `PlaybookConfigSchema`，失败返回字段级错误） |
| POST | `/:id/publish` | 发布当前草稿；写审计；失效本进程缓存 |
| POST | `/:id/rollback` | body `{ toVersion }`；复制该版内容存为新版本并发布 |
| POST | `/:id/archive` / `/:id/restore` | 归档 / 恢复 |

- 用户端（user-api，`server/src/opportunities/routes.ts` 改造）：`GET /api/opportunities/playbooks` 返回全部 `status='published'` 手册的 `PlaybookDefinition` + `doc_md` + 该用户 settings（响应结构在现有契约上扩展字段，不破坏旧字段）；settings PUT/reset 端点不变，仅校验 playbook id 存在且已发布。

## 流程

1. **播种**：worker/app/admin 任一进程首次加载 playbookStore 时，若 `opportunity_playbooks` 为空 → 插入两本内置手册（name/id/config 取自 `playbooks.ts` 常量；`doc_md` 读 `server/assets/playbooks/*.md`），各发布 v1。
2. **导入解析（新建手册）**：「新建手册」→ 上传 Word → `POST /import-parse` 解析为 Markdown → 结果弹层（结构统计 + 渲染预览 + 边界提醒）→ 「进入编辑器确认」→ 新手册草稿带入 `doc_md` → admin 依次核对文档与「评估配置」→ 保存草稿 → 发布。也可不经上传直接「从空白开始」。
3. **编辑**：admin 打开编辑器 → 载入草稿（无草稿则载入当前发布版副本）→ 左栏改 Markdown（右侧 MiniMarkdown 实时预览）/ 配置 tab 改规则与阈值 → 「保存草稿」过 schema → 存草稿行。
4. **发布**：「发布」→ 服务端再过 schema → 写 `published_at` + `current_version` + 审计 → admin-api 进程立即失效缓存；user-api/worker 进程在 ≤30 秒 TTL 内刷新。
5. **引擎评估**：`sweepOpportunities`（worker）每个收盘周期经 playbookStore 取手册 → 按 published config 跑四道闸门；`defaultSettings(ownerId, playbookId)` 从该手册已发布 config 派生默认值。
6. **用户端**：抽屉列出已发布手册 → 选手册看文档（查看手册原文）/ 改参数 → 保存 settings（行不变，仍按 `(owner, playbook_id)`）。
7. **回滚**：版本抽屉选历史版本 → 「回滚到此版」→ 确认弹层（说明生成新版本）→ 复制旧内容发布为新版本。

## 边界与失败处理

- **配置 schema 校验失败**：admin 保存/发布返回字段级错误（如「规则 R1 至少保留一种信号」），不落库；引擎路径遇 `config` 解析失败（理论不可能，防御性）按该手册本周期跳过评估并 error 日志，不影响其他手册。
- **DB 无手册且播种失败**：回落内置常量 + warn；用户端列表返回内置两本（标记 `source: 'builtin-fallback'` 仅日志用，前端不展示）。
- **发布后 TTL 窗口**：≤30 秒内新旧配置并存于不同进程，属预期（「下一根收盘按新配置评估」口径不受影响——收盘粒度 ≥ 60s > 30s）。
- **归档手册**：引擎跳过、用户端不列出；已产生机会与历史记录不动。
- **并发编辑**：草稿保存用 `updated_at` 乐观锁（PUT 带 `expectedUpdatedAt`，不匹配返回 409 提示刷新）。
- **解析失败**：不支持的扩展名 / 超过 10 MB 返回 400 人话错误；`.docx` 损坏、research-py 不可达或超时（沿用 120 秒）返回「解析失败：可转存 .md 重试，或直接在编辑器书写」。解析结果**永远不直接落库**，必须经编辑器人工确认并保存草稿。
- **新建手册的初始配置**：单条默认规则（5m · H2/L2 · 10 分钟档 · 默认阈值），保证草稿可过 schema；发布前 admin 必须在「评估配置」复核。
- **审计**：publish/rollback/archive/restore 各记一条（操作人、手册、版本、时间）；draft 保存与 import-parse 不记审计。

## 验收用例

- [x] 空库首次启动播种两本内置手册且幂等（重启不重复插行）。
- [x] 播种后的 `doc_md` 与 `server/assets/playbooks/*.md` 一致，MiniMarkdown 渲染含 GFM 表格。
- [x] admin 列表展示两本手册的状态/版本/规则数；「原文」弹层渲染正确。
- [x] 保存草稿：合法配置落草稿行；清空某规则 `kinds` 保存被拦，错误文案为字段级人话；范围越界（腿比 250）同样被拦。
- [x] 发布：`current_version` 前进、审计日志新增一条、admin-api 缓存立即失效；user-api `GET /playbooks` 在 ≤30 秒内返回新配置。
- [ ] 发布后引擎行为：worker 下一轮 sweep 用新 config（如把 R1 的 kinds 移除 MTR 后，15m MTR 候选不再出自 event-contract 手册）——用注入收盘 K 线的集成测试断言。
- [x] 回滚：回滚 v1 → 生成 v2+1 版本（内容同 v1）并发布；审计记录。
- [x] 归档：用户端列表不含、引擎 sweep 跳过、恢复后两者复原。
- [x] `defaultSettings` 从已发布 config 派生（改 legMaxPct 后新用户 settings 默认值跟随；老用户已有 settings 行不受影响）。
- [x] 未知 playbook id 的 settings PUT 返回「手册不存在」；引擎路径不抛未捕获异常。
- [x] 乐观锁：并发保存草稿后者 409。
- [x] 导入解析：上传 `.md` 与 `.docx` 各一份，返回 `docMd` 与文档内容一致（标题层级、GFM 表格），`stats` 数字正确；全程不产生 DB 写入。
- [ ] 解析失败路径：上传 `.pdf`、超 10 MB、损坏 docx → 400 人话错误，不落库。
- [x] 新建手册走完「导入 → 编辑器确认 → 保存草稿 → 发布」后出现在用户端列表，引擎按其 config 评估。
- [x] `PlaybookId` 放宽后 `pnpm typecheck` 全仓通过；用户端三语词典新增词条齐（`查看手册原文`/`管理端发布` 等）。
- [ ] `pnpm ui:tokens-check`、`pnpm ui:standards-check` 通过（用户端抽屉改动）；admin 页面过 admin 既有断言门禁。

## 实施顺序（T1–T8）

1. T1 契约：`PlaybookConfigSchema` + `PlaybookId` 放宽 + 影响面编译修复。
2. T2 migration 0041 + 表 + drizzle schema。
3. T3 Word→Markdown：用 docx 工具链转换两份 `.docx`（`~/Documents/duckstrat/事件合约价格行为交易机会.docx`、`永续合约价格行为交易机会.docx`）为 `server/assets/playbooks/*.md`（规则表转 GFM 表格），人工比对原文后入库资产。此后规则卡改版走 T5 的线上导入通道，不再回改 Word。
4. T4 playbookStore 加载层（播种 + TTL 缓存 + 失效）+ 引擎三处消费改造。
5. T5 admin-api 端点（列表 / 新建 / import-parse / 详情 / 读版本 / 存草稿 / 发布 / 回滚 / 归档）+ 审计；import-parse 复用知识库解析链路 + 新增 blocks→Markdown 序列化纯函数（单测钉住表格/标题层级）。
6. T6 admin 页面 AdminPlaybooksPage（列表 / 编辑器双 tab / 版本抽屉 / 发布与回滚确认 / 校验错误模式），按设计稿实现。
7. T7 用户端：routes 返回 doc_md、抽屉动态 tab + 查看手册原文 + 词条三语。
8. T8 验收清单逐条跑 + `pnpm release:gate`。

## 参考来源

- 规则卡（Word，转换后退役）：`~/Documents/duckstrat/事件合约价格行为交易机会.docx`、`~/Documents/duckstrat/永续合约价格行为交易机会.docx`
- 现有手册常量：`shared/src/opportunity/playbooks.ts`
- 契约：`shared/src/contract/opportunities.ts`
- 引擎消费点：`server/src/opportunities/evaluate.ts`、`lifecycle.ts`、`store.ts`
- admin 先例：`server/src/adminApi.ts`（`requireSuperadmin`）、`server/src/admin/routes.ts`、`web/src/admin/AdminPromptsPage.tsx`、`web/src/admin/routes.tsx`
- 渲染复用：`packages/shared-ui/src/components/MiniMarkdown.tsx`
- 设计稿：`~/Documents/duckstrat/原型-交易机会/手册管理/V1 机会手册管理-可交互原型.html`、同目录 `V1 机会手册管理-无限画布.html`
- 关联 spec：`docs/specs/trading-opportunities.md`（手册行为本体）、`docs/specs/admin-security.md`（审计）
