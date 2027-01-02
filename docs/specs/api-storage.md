# API 与存储

> 状态：partial

> 五轮复审修复（2026-10-14）：确认指纹与持仓编辑的交叉一致性——`PUT /api/portfolio/:id` 改变身份字段（symbol/side/qty/entryPrice/leverage/riskBudget）时清除 `confirm_fp`（编辑即改变持仓身份）；会话确认冲突路径在刷新 confirmedAt 前核对指纹锚定记录的实际字段，不一致则清除其旧指纹并按草稿新建（修复前：编辑过的记录会被旧指纹误锚定，确认草稿可能返回并刷新一条内容已不同的持仓）。集成锚点：`pnpm linkage:smoke` §3b（编辑后同草稿再确认 → 新建持仓、被编辑记录保持编辑内容且指纹清除）。

> 四轮复审修复（2026-10-14）：(1) 时刻解析不再截断表达——「10点半」=10:30、「10点30秒」=10:00:30（秒位不再误读为分）、「10点30分25秒」支持秒。(2) 确认幂等与重确认语义分离：同指纹确认走 `onConflictDoNothing + 回读`，且**刷新 confirmedAt**——重复提交/重试幂等返回同一持仓（不重复建仓），间隔很久的重确认解除过期标记（修复前被指纹快路径当作旧重试跳过，持仓永久过期）。集成锚点：`pnpm linkage:smoke` §3b（同指纹仅一条持仓 + confirmedAt 刷新）。

> 复审修复（2026-10-13，R2/R3/R5）：(R2) 会话写操作并发幂等——postMessage/patchContext 经 `serializeConversation` 按会话串行（先查后写的窗口去重在串行下闭合）；`portfolio_positions` 新增 `confirm_fp` 列 + (user_id, confirm_fp) 部分唯一索引（迁移 0014），确认写入带指纹、23505 冲突回读已落库持仓——并发确认/双击/重试不重复建仓。(R3) 复盘时刻解析：`parseReplayAsOf` 支持「10:00 / 10点30分」（UTC+8 精确到该时刻），非法/未来时刻 invalid，仅日期保持当日 23:59:59 约定。(R5) 快照降级显式化：`useResearchCandles` 返回 source/fallbackReason，冻结视图下输入包不可读时页面显示「非原始输入、不可复现」警告，不再静默换数据源；确认卡「取消」同步清除服务端待补齐草稿（PATCH draft:null）。回归锚点：`pnpm linkage:smoke`、`pnpm research:smoke` 全绿。

> 评审修复（2026-10-13，F3/F6/F10）：(F3) 资金费率 `listFunding` 增加 `asOf` 过滤（历史复盘不泄漏未来费率）；product_analysis 统一消费快照冻结 funding（类型/水化/装载贯通），旧快照缺 funding 时按 asOf 补读；新增 `GET /api/research/runs/:id/candles?interval=&priceType=`——结果图表读冻结输入包（无包返回 snapshot:false，前端回退实时库）。(F6) 会话持仓草稿闭环：待确认草稿持久化于会话上下文，后续消息槽位合并补齐；确认写入改走共享 `PositionInputSchema`（非法方向/非正数量/越界杠杆 400）；确认幂等（草稿指纹重复确认返回已落库持仓，不重复建仓）；会话消息 10s 同内容窗口去重。(F10) `run_events` 持久化按 run 串行化（消除 SELECT max(seq)+1 竞争；主键 (run_id,seq) 冲突重试一次），终态清理串行链；事件仍先落库拿 seq 再推送。回归锚点：`scripts/p1-regression-check.ts` [评审 F6/F7]、`pnpm linkage:smoke`、`pnpm research:smoke`。

> 修复（2026-10-19，快照双后端分裂）：本地源码进程此前不加载任何 .env，BlobStore 静默落本地磁盘，与容器（MinIO env）形成双后端——容器 worker 写 MinIO、本地 API 读磁盘，图表报「快照不可复现」。修复：入口首位 `import './env.js'` 加载 `server/.env`（不覆盖已有环境变量），启动日志/`/api/health` 暴露 `blobStore` 后端类型；`GET /api/research/runs/:id/candles` 响应新增 `reason`（`ok/no_snapshot/no_row/no_key/blob_missing/hash_mismatch/no_interval`），前端按原因展示回退文案；`loadSnapshotPack` 对「有 key 读不到/哈希不匹配」打 warn。历史磁盘数据用 `pnpm blobs:migrate` 幂等迁入 MinIO。

> 修复验收（2026-10-09 八轮）：(B2/B3) 研究发布门禁落地——validate 阶段重新 `freezeRunConfig()` 比对 configHash（不一致 → `version_mismatch` 拒绝发布），publish 阶段结果装配后经 `ResearchResultV2Schema` 运行时校验（非法结构 → ValidationRejected，不发布）。(D1) `PUT /api/admin/evaluations/datasets/:id` 落地：原地改名或整体替换 items（itemCount 同步），version 不变——版本递增语义仍由 POST 同名新建承担。新增端点见下表（`/api/predictions/stats`、`/api/event-quotes/:id/confirm`）。

> 实现状态（2026-10-01）：端点清单全部落地——/api/market/*、/api/admin/knowledge/*、/api/research/runs*（含 SSE 与 /evidence）、/api/portfolio、/api/event-quotes、/api/predictions*、/api/admin/agents|evaluations|models*（含训练触发）。迁移 0007（知识）/0008（研究）/0009（Agent 版本与评测）已产出并自动执行。

## 目标

定义新 API 族的端点清单与 SSE 事件协议、共享 zod schema 约定、PostgreSQL 实体清单、迁移策略与降级行为。新业务数据以 PostgreSQL 为唯一权威，不延续旧模块的 JSON 双写；数据库不可用时停止新增研究与发布，界面显示实际可用状态。

## 已确定决策

- 请求/响应契约统一放在 `shared/src/contract/`，以 zod schema 表达，server 与 web 同源引用，禁止前后端各自手写类型漂移。
- 保留现有接口兼容：`/api/ai/chat`、`/api/ai/conversations*`（历史消息读取）、`/api/tickers`、`/api/klines`、`/api/alerts*` 等对外契约不变。
- 鉴权沿用现有会话机制：用户接口需登录；`/api/admin/*` 需 superadmin（沿用现有守卫模式）。
- 迁移策略：`drizzle-kit generate` 生成迁移，应用启动时自动执行（沿用现有模式）。
- 数据库不可用：创建研究运行、发布知识/配置等写操作返回 503 且体含 `storage: unavailable`；界面降级为只读并显示实际状态（见 docs/specs/ui.md）。
- pg-boss 使用自己的 schema（`QUEUE_SCHEMA`），与业务表隔离。

## 数据与接口

### 新 API 族端点清单

鉴权列：user=登录用户，admin=superadmin。

| 方法 | 路径 | 要点 | 鉴权 |
| --- | --- | --- | --- |
| GET | `/api/market/symbols?marketType=` | 交易对列表（spot/usdm_perp 分别返回） | user |
| GET | `/api/market/candles?marketType&priceType&symbol&interval&from&to&asOf` | K 线查询；带 `asOf` 时只返回当时已收盘数据 | user |
| GET | `/api/market/snapshot?symbol&marketType&asOf` | 各周期 `closeTime<=asOf` 的最后收盘集合 → `snapshotId` | user |
| GET | `/api/market/funding?symbol` | 资金费率序列（永续） | user |
| GET | `/api/market/open-interest?symbol` | 持仓量序列（永续） | user |
| GET | `/api/market/quality` | 缺口/延迟/修订统计 | user |
| POST | `/api/research/runs` | 创建研究运行，立即返回 `runId` | user |
| GET | `/api/research/runs`、`GET /api/research/runs/:id` | 列表 / 详情 | user |
| POST | `/api/research/runs/:id/cancel` | 取消；此后不再写入后续步骤 | user |
| GET | `/api/research/runs/:id/events` | SSE 进度事件流 + 校验后最终结果 | user |
| GET | `/api/research/runs/:id/result` | 校验后的最终结果（区分 `product: perp\|event`） | user |
| GET/POST | `/api/portfolio` | 持仓列表 / 录入；含 `confirmedAt/staleAfter` 用户确认语义 | user |
| PUT/DELETE | `/api/portfolio/:id` | 修改（重新确认）/ 删除 | user |
| GET/POST | `/api/event-quotes` | 事件报价列表 / 手动录入；`stake` 与 `totalPayout` 分列 | user |
| PUT/DELETE | `/api/event-quotes/:id` | 修改 / 删除 | user |
| GET | `/api/predictions?quoteId=` | 预测记录查询 | user |
| GET | `/api/predictions/stats` | 命中率统计：`estimated` 与 `userConfirmed` 两轨分列（count/hits/hitRate，空轨 hitRate=null） | user |
| POST | `/api/predictions` | 对冻结报价生成预测（模型未就绪/期限不匹配返回 `unavailable` 及原因） | user |
| POST | `/api/predictions/:id/confirm` | 到期后用户确认真实订单结算（`outcomeSource=user_confirmed`） | user |
| POST | `/api/event-quotes/:id/confirm` | 报价级用户确认：写 `quote.userConfirmedOutcome` 并同步该报价下未确认的预测（不覆盖已有确认） | user |
| GET | `/api/predictions/models` | 模型注册表查询（版本/适用期限/状态） | user |
| POST | `/api/admin/knowledge/documents` | 文件上传（MinIO 预签名或 multipart） | admin |
| POST | `/api/admin/knowledge/documents/import-url` | 单 URL 导入 | admin |
| POST | `/api/admin/knowledge/documents/import-manifest` | 资料清单批量导入 | admin |
| GET | `/api/admin/knowledge/documents`、`GET .../documents/:id/preview` | 列表 / 解析预览 | admin |
| POST | `/api/admin/knowledge/documents/:id/reparse`、`POST .../documents/:id/publish` | 重解析 / 发布（生成不可变 knowledgeVersion） | admin |
| GET | `/api/admin/knowledge/search-debug?query=` | 召回/融合/精排各阶段打点 | admin |
| GET | `/api/admin/knowledge/chunks/:id` | 引用定位原文 | admin |
| GET/POST | `/api/admin/agents/versions` | 版本列表 / 新建草稿 | admin |
| PUT | `/api/admin/agents/versions/:id` | 编辑草稿（已发布版本不可变） | admin |
| POST | `/api/admin/agents/versions/:id/publish`、`POST .../versions/:id/rollback` | 发布 / 回滚 | admin |
| POST | `/api/admin/agents/versions/:id/debug-run` | 调试运行 | admin |
| GET/POST/PUT/DELETE | `/api/admin/evaluations/datasets(/:id)` | 评测数据集 CRUD，版本化（PUT 原地改名/替换 items，version 不变；同名新建=version+1 由 POST 承担） | admin |
| POST | `/api/admin/evaluations/runs` | 触发评测（pg-boss 任务） | admin |
| GET | `/api/admin/evaluations/runs/:id` | 评测报告查询 | admin |

### SSE 事件协议（`/api/research/runs/:id/events`）

标准 SSE（`text/event-stream`，`event:` + `data:` JSON）。每条事件带递增 `id:`（`run_events.seq`）；断线重放：服务端按 `?after=seq` 或浏览器自动重连携带的 `Last-Event-ID` 头从游标续发，不丢事件不重复。事件类型：

| 事件 | 含义 |
| --- | --- |
| `step_started` / `step_completed` | 流水线步骤开始/完成；data 含 `runId、step、耗时、费用` |
| `run_published` | 校验通过，附带最终结果（与 `GET .../result` 一致） |
| `run_failed` | 失败；data 含失败步骤与原因（含 `insufficient_evidence`、`budget_exceeded`） |
| `run_cancelled` | 用户取消生效 |

进度事件可即时展示；未校验的结论不通过 SSE 流出为最终结果。

### 实体清单（PostgreSQL，drizzle）

| 表 | 职责 | 关键字段 |
| --- | --- | --- |
| `market_candles` | 各市场/价格类型 K 线 | 复合主键 venue+marketType+priceType+symbol+interval+openTime；decimal OHLCV；isClosed；source；revision |
| `market_snapshots` | 研究冻结快照 | snapshotId、asOf、各周期最后收盘 openTime 集合 |
| `structure_events` | 引擎结构事件 | ruleId、ruleVersion、barIds、knownAt、setupAt/triggerAt/invalidatedAt、provisional |
| `ingest_state` | 每序列最后连续收盘点与补洞游标 | 序列键、游标、缺口登记 |
| `research_runs` | 研究运行主记录 | 输入、状态、asOf（决策时刻，图表按此冻结）、snapshotId、configVersion、knowledgeVersion、modelVersion、取消标记、ctxState 检查点、leaseUntil/leaseOwner 运行租约 |
| `run_steps` | 每步持久化 | 输入/输出/耗时/失败原因/费用 |
| `evidence_items` | 证据冻结 | chunkId/page/figure/contentHash 或行情 bar 引用 |
| `agent_versions` | Agent 配置版本（声明式角色/能力/预算/检索策略） | 草稿→发布不可变→回滚 |
| `knowledge_documents` | 资料文档 | 来源类型 file/url/manifest、状态机 uploaded→parsing→parsed→chunked→indexed→published/failed、来源等级 |
| `knowledge_chunks` | 切分块 | docVersionId、pageNo、figureId、contentHash、terms[]、embedding vector |
| `knowledge_versions` | 知识发布快照 | 不可变 |
| `knowledge_manifest_entries` | 批量导入清单条目 | url/type/topics/access/sourceTier/enabled |
| `portfolio_positions` | 用户确认持仓 | symbol、side、qty、entryPrice、leverage、marginMode、riskBudget、confirmedAt、staleAfter |
| `event_quotes` | 事件合约报价（手动录入） | strikePrice、expiryAt、stake、totalPayout、执行参考价 |
| `predictions` | 预测记录 | 冻结特征向量、期限桶、分位概率、outcomeSource estimated/user_confirmed |
| `prediction_models` | 模型注册表 | 特征版本、训练截止、适用期限、误差、状态、MinIO 工件路径 |
| `eval_datasets` | 评测数据集（四类） | 类型、版本 |
| `eval_runs` | 评测运行与报告 | 数据集版本、指标结果 |

## 流程

1. 新增/变更实体：改 `server/src/models.ts` → `drizzle-kit generate` 生成迁移 → 启动时自动执行。
2. 新增端点：在 `shared/src/contract/` 先写 zod schema，server 路由与 web 调用同源引用。
3. 写路径（创建 run、发布、导入、确认）一律落 PG；失败按上方降级语义返回，不写 JSON 镜像兜底。

## 边界与失败处理

- DB 连接失败/迁移失败：写接口 503 + `storage: unavailable`；已有数据只读可查；界面显示实际可用状态。
- SSE 断线：客户端可按 `runId` 重连 `events` 或回退 `GET .../result`；结果以落库为准。
- 幂等：`market_candles` 复合主键 + `revision` 处理重复/乱序/修订（见 docs/specs/market-data.md）；`knowledge_chunks.contentHash` 去重。
- 兼容红线：现有 `/api/ai/chat` 等接口的字段与行为不变；机器人入口仅新增跳转 `/research` 的链接。

## 验收用例

- [ ] 上表全部端点存在且鉴权符合列值；普通用户访问 `/api/admin/*` 被拒。
- [ ] 任一新端点的请求/响应通过 `shared/src/contract/` 的 zod 校验，server 与 web 无第二份类型定义。
- [ ] SSE 五类事件在真实运行中均可观察到，`run_published` 的 data 与 `GET .../result` 一致。
- [ ] 停库后创建 run / 发布知识返回 503 + `storage: unavailable`，界面进入只读降级。
- [ ] 迁移由 `drizzle-kit generate` 产出、启动自动执行；重复启动幂等。
- [ ] 现有 `/api/ai/chat`、`/api/ai/conversations/:id`、`/api/tickers`、`/api/klines`、`/api/alerts*` 行为回归不变。

## 参考来源

- 仓库内：`server/src/models.ts`、`server/src/index.ts`（现有路由）、`server/drizzle/`、`server/drizzle.config.ts`、docs/specs/market-data.md、docs/specs/knowledge-rag.md、docs/specs/agent-orchestration.md、docs/specs/admin-security.md、docs/brooks-agent-architecture.md（§10）。


## 人工开通、官网联系方式与受管 AI 额度（2026-10-24）

状态：`implemented`；独立临时 PG 数据库集成检查通过，未部署。

| API | 权限与行为 |
| --- | --- |
| `GET/PUT /api/admin/website-config` | 仅管理进程超管；PUT 为 Telegram 用户名、email、expectedRevision；只发布公开快照，版本冲突 409 |
| `POST /api/admin/users/provision` | 仅管理进程超管；普通用户名可自动生成、profileName、totalLimit、dailyLimit、requestsPerMinute；全部成功后 201 返回一次性随机密码与相对登录路径，可附配置的 publicOrigin |
| `GET/PUT /api/admin/users/:username/ai-access` | 超管读取/调整硬上限；修改保留已用计数，不作为清零接口 |
| `POST /api/admin/users/:username/reset-credentials` | 超管重置普通用户随机密码，撤销 PG 中该用户全部会话；独立进程在后续受保护 HTTP 请求核验撤销状态 |
| `GET /api/users/me/ai-access` | 用户只读本人 managed/totalLimit/used/remaining，不返回 AI Key 或其他账号状态 |
| `GET /site-config.json` | Next 仅输出公开联系方式快照；no-store，不依赖用户 API |

AI 额度写在既有 `app_settings` 的 `ai_access:<username>`，结构 version/generation/累计上限及已用/每日日期及已用/每分钟窗口/档案名。PG 条件 UPDATE 原子预留，跨进程并发不超发。每次已受理的聊天、研究入口、翻译计一次；HTTP 错误退回累计/每日额度，频率尝试不退回。已受理任务的异步失败或流式响应中途失败仍计一次。日界为 UTC+8。旧账号无记录时维持原策略，管理员停用仍逐次查 PG 生效。

总额度耗尽为 403 `ai_access_exhausted`；每日/频率耗尽为 429；存储异常拒绝继续。所有判断在调用模型之前进行，终端展示联系开通会员服务；模型自身 Token/工具/档案日限继续取更严格规则。开通 API 采用严格字段校验、JSON 来源检查、超管会话及额外操作频率限制，公开用户域名上的管理 API 始终 404。登录保留持久化防爆破计数、入口用途隔离及 fail-closed。robots/noindex 只限制索引意图，不替代鉴权。

原始密码不持久化、不写日志，只保存 scrypt 哈希；研究/对话/持仓请求体从 HTTP 日志省略。公开配置独立目录仅含公开联系方式，Next 容器无账号、会话、数据库和模型密钥挂载。账号与额度写 PG 事务，AI 档案文件绑定有失败补偿；极端进程崩溃可能遗留无账号的档案绑定，需运维清理，不会产生可登录账号。

## 可配置会员（2026-10-26，implemented）

套餐版本、优惠名额、授权时段、人工收款与用量新增 `membership_*` 表；共享契约见 `shared/src/contract/membership.ts`。管理、本人及公开接口和计量语义统一见 [会员契约](membership.md)。公开 GET `/api/public/membership-plans` 精确匿名放行；其他会员端点保持对应入口认证与数据库分权。本人和管理端状态禁止共享缓存。

## Brooks 结构预警

`/api/alerts/structure` 使用用户会话与稳定账号 ID。规则依赖已采集的币安 `trade` 序列。周期状态与事件以交易所收盘时间为准。

| 方法与路径（相对上述前缀） | 用途 |
|---|---|
| `GET /options` | 已采集的市场、交易对、周期 |
| `GET /`、`POST /` | 规则列表、创建启用的规则 |
| `PATCH /:id`、`DELETE /:id` | 修改 `conditions` 或 `enabled`、删除规则 |
| `GET /history`、`GET /history/:id` | 分页命中历史、保存的命中详情 |
| `GET /settings`、`PUT /settings`、`POST /settings/test` | 通知配置状态、写入或清除 Webhook、测试 |

历史支持 `limit`、`before`、`since` 和 `symbol`，返回 `history` 和下一页令牌 `next`。实时消息 `{ type: "structure_alert", event }` 经既有用户 WebSocket 推送至事件所属账号。客户端按账号持久化 `triggeredAt` 高水位游标，重连、恢复可见及定时补偿以 `since` 分页补拉并按事件 ID 去重；首次打开只建立历史基线，请求或展示失败不推进游标，不使用本机“最近两分钟”作为补拉边界。

worker 以连续的 30 至 500 根已收盘 K 线评估，研究信号只采用当根确认的引擎结果。纯方向规则在进入条件时命中，创建及重新启用前的收盘用于建立基线。两分钟以前的行情用于恢复状态。命中事件和待投递记录同事务保存，按规则、周期和开盘时间唯一。Webhook 地址加密保存，读 API 只返回平台和测试状态。投递任务记录重试进度和最终状态。

规则条件带摆动尺度 `swingK`（1 微观 / 2 精细 / 3 标准 / 5 主要，与 `/brooks` 页同一组尺度，契约见 `shared/src/contract/structure-alerts.ts`），缺省为标准 3，一条规则一个尺度。worker 按规则自己的尺度调用结构引擎：同一收盘时间在不同尺度下各算一帧，同尺度的规则共用一帧。尺度只改变结构判定与依赖摆动点的研究信号（楔形、双顶双底、MTR），Always In 与冲刺在任何尺度下结果一致。尺度是命中判定条件的一部分：修改尺度与修改其他条件一样重置评估基线，旧尺度下的匹配状态不会带入新规则。命中证据记录评估所用的 `swingK`，详情图按同一尺度重算，Webhook 文案注明尺度。尺度上线前落库的规则与证据没有 `swingK`，读出时一律按标准处理（`toStructureAlertInput` / `structureAlertSwingK`），不需要数据迁移。

研究信号选项共 16 个，分常用（楔顶、楔底、双顶、双底、MTR、冲刺）与进阶（H2、L2、ii 向上/向下突破、区间向上/向下突破、外包多头/空头反转、上破空头趋势线、下破多头趋势线）两组，映射到引擎信号种类见 `STRUCTURE_SIGNAL_KINDS`。它们同属一组命中条件：任一被勾选的信号在该根 K 线收盘确认即命中，常用与进阶之间没有优先级。引擎的 `TLB_BULL` 是空头趋势线被收盘上穿，对应选项 `tlb_up`。服务端保存时按契约顺序去重（常用在前），条件比较与顺序无关；证据里的 `matchedSignals` 可能是全部引擎信号种类，推送与界面按 `StructureAlertSignalKind` 映射名称，映射表由类型保证覆盖每个可预警信号。

管理端 `GET /api/admin/observability/overview` 的 `structureAlerts` 汇总最近 24 小时命中及平均/最大收盘延迟、启用规则的四类周期状态、最旧评估时间，以及 Webhook 待投递/失败数、最旧待投递时间和最大尝试次数；数据库不可用时该字段缺省，前端显示明确降级而非伪造零值。专项命令为 `pnpm structure:check`（纯回放）、`pnpm structure:db-check`（独立 PG）和 `pnpm structure:ui-check`（自启动隔离 Vite 的 Chromium 回归）。

## 交易机会（2026-12-28，implemented）

两本内置手册（`event-contract` / `perpetual`）注册在 `shared/src/opportunity/playbooks.ts`；评估管线 `shared/src/opportunity/`（facts / vetoes / alignment / mapping / plan / gate / qualify）为纯函数，`breakevenWinRate` 单一来源在此，`research/event/calc.ts` 反向引用。契约在 `shared/src/contract/opportunities.ts`（`.strict()` zod：`OpportunitySchema`、`QualifyReportSchema`、`PlaybookSettingsSchema`、action 输入）。

表（迁移 `0040_opportunities.sql`）：`opportunity_settings`（每用户每手册一行，`settings_key` 规范化哈希变化即重置评估基线并清 `opportunity_periods`）、`opportunity_periods`（每序列评估游标与增量状态，含 R 提醒游标）、`opportunities`（`UNIQUE (owner_id, playbook_id, market_type, symbol, interval, open_time, kind)`）、`opportunity_actions`、`opportunity_deliveries`；`event_quotes` 增可空 `opportunity_id`。授权：`biance_user` 对五表 SELECT/INSERT/UPDATE（无 DELETE），`db:grants-check` 钉住。

端点（user-api，前缀 `/api/opportunities`，门禁 `featureAccess('opportunities')`）：`GET /playbooks`、`GET|PUT /playbooks/:id/settings`、`POST /playbooks/:id/reset`、`GET /`（status/playbook/symbol/since/limit，响应含 `meta.discipline` 与 `meta.monitor`）、`GET /ladder`、`GET /:id`、`POST /:id/actions`（状态机，非法转移 409 `opportunity_invalid_transition`）、`POST /:id/quote`（关联事件报价）。实时：worker 同事务写投递行并 `pg_notify('opportunity_event', id)` → user-api `pgListen` → `/ws` `{type:'opportunity', opportunity}` 按 owner 过滤；断线用 `since` 补拉。管理端概览新增 `opportunities` 块。专项检查：`opportunities:check`（纯函数回放 16 断言）、`opportunities:db-check`（隔离库+真实路由+fake clock worker 链路）、`opportunities:ui-check`（浏览器 24 断言）。
