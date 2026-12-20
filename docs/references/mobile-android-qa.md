# PakePlus Android 与移动端验收记录

日期：2026-11-29。状态：`implemented`，不是 `verified`。

## 已完成

### Web 与既有回归

- `pnpm mobile:check`：通过。通知 12 项（新增原生持久化状态、UUID 回退和 30 秒超时收敛）+ 用户路由四种尺寸、200% 缩放、显式两行顶栏、真实 44px switch、表格焦点、Alerts 手机卡、旧版键盘标签/永久证据 tabpanel/图表恢复、Brooks Portal tooltip 视口边界与二次点击关闭、AI 浮层 + MarketProvider 实时/补拉接线与聚合 Toast + 浏览器 denied 可见指引。
- `node scripts/qa/workbench-ui.mjs`：通过。会话、SSE 发布、引用、冻结图表、历史隔离、移动焦点和双 UI；两处引用均等待动画后正常点击，不再使用 `force:true`。
- `node scripts/qa/workbench-auth.mjs`：通过。登录返回、草稿恢复、运行锁、证据错误、取消、持仓确认与退出清理。
- `pnpm website:browser-check`：通过（官网、公开演示、移动视口、无 JS 降级及终端门禁）。
- `pnpm --filter biance-vision-web test:admin`：通过（管理端 Playwright 全量回归，含共享 Dropdown 和布局检查）。
- `pnpm check:i18n`：通过（词典 key 不一致 0；保留项目既有雷达提示）。
- `pnpm typecheck`：通过。
- `pnpm build`：通过（用户端、管理端、服务端、官网生产构建）。
- 手机截图人工复核：登录、Dashboard、Alerts、新版研究工作台均无页面级横向溢出；Alerts 表单与规则卡、研究输入区可用。

这些浏览器检查使用受控 API fixtures、模拟 WebSocket 和假 `JsBridge`，不触碰真实账号、研究任务、规则或 Webhook，不能替代真实服务/真机验收。

### 上轮遗留项根因修复对照

| 遗留问题 | 根因修复 | 回归证据 |
| --- | --- | --- |
| Brooks tooltip 裁剪/不能再次点击关闭 | Portal 到 body、fixed 视口碰撞与滚动跟随；`:focus-visible` 和芯片 click 状态机分离 | 断言 tooltip 父节点为 body、边界在视口内、第二次点击后移除 |
| channel 未检测/首条通知才创建 | bridge 初始化即创建 channel；检查 channel importance | Kotlin channel importance 与权限状态单测，云端 release 构建 |
| Promise 悬挂/旧 WebView 无 randomUUID | 30 秒超时清 Map/timer；UUID → getRandomValues → 时间随机串回退 | 12 项通知测试含 UUID 缺失与有界超时测试 |
| WebView 重启后权限撤销显示 default | 原生 SharedPreferences 记录 requested/曾 granted，暴露 `notificationPermissionState` | Web 查询原生状态测试 + Kotlin default/denied/granted 状态矩阵 |
| workbench 使用 force click | 等待真实 CSS animations 结束后执行正常 Playwright click | 两处引用正常点击通过，源码无 `force:true` |
| 证据 ARIA 悬空/switch 伪热区/顶栏第三行 | 证据 tabpanel 永久存在并显示空态；真实 44px switch；显式两行 Grid | 空 tabpanel/空态、switch 实盒尺寸、320px header 高度断言 |

独立复审：上述遗留项全部 `Resolved`，旧 Important 项保持闭环，无新增 Critical/Important，代码层面结论为 `Ready to merge: Yes`。真实服务与 Android 真机仍未因此标记通过。

### PakePlus 原生构建

| 项目 | 结果 |
| --- | --- |
| 原生 RED 测试 | [run 46208703468](https://github.com/codevvvv9/PakePlus-Android/actions/runs/46208703468)：按预期因 `AlertNotificationBridge` 尚未实现而失败 |
| 原生单测与 release 构建 | [run 46211813873](https://github.com/codevvvv9/PakePlus-Android/actions/runs/46211813873)：Kotlin 单测和 release 构建通过 |
| Release 资产路径修正后构建 | [run 46223158771](https://github.com/codevvvv9/PakePlus-Android/actions/runs/46223158771)：通过，APK 已实际上传 |
| channel/持久化权限状态 RED | [run 46262329578](https://github.com/codevvvv9/PakePlus-Android/actions/runs/46262329578)：按预期因新 helper 尚未实现而失败 |
| 全部 Minor 修复与 v0.1.2 | [run 46263134158](https://github.com/codevvvv9/PakePlus-Android/actions/runs/46263134158)：Kotlin 单测、channel/权限状态测试与 release 构建通过 |
| v0.1.3 结构预警深链 RED | [run 50473374058](https://github.com/codevvvv9/PakePlus-Android/actions/runs/50473374058)：按预期在 `Run Native Unit Tests` 失败，原因仅为新测试引用的 `notificationDeepLink` / `urlFromNotification` 尚未实现 |
| v0.1.3 实现与构建 | [run 50473637999](https://github.com/codevvvv9/PakePlus-Android/actions/runs/50473637999)：Kotlin 单测、release 构建与 Release 发布通过 |
| 可重放补丁 | `deploy/pakeplus/patches/0001-native-alert-notifications.patch` 在干净上游 `5d1e3011...` 上 `git apply --check` 通过；`0002-structure-alert-notification-link.patch` 在 0001 之上 `git apply --check` 通过；两者重放后的文件树（`5cdb688e...`）与构建分支 HEAD `ca4b74d` 逐字一致 |
| 构建分支 | `codevvvv9/PakePlus-Android@duckstrat-alerts`（HEAD `ca4b74d` = v0.1.3，`75487a5` = v0.1.2）；未修改 fork 的 `main` |

最终 APK（v0.1.3，取代 v0.1.2）：

- [DuckStrat-v0.1.3.apk](https://github.com/codevvvv9/PakePlus-Android/releases/download/DuckStrat-v0.1.3/DuckStrat-v0.1.3.apk)
- 大小：2,207,475 bytes
- SHA-256：`7a24235a067f0c3ae44ba1d21c37591c3bae38a39f14516aa0ef321c6ecebe8b`
- 已下载到本地隔离目录重新计算 hash，与 Release 资产 digest 一致；解析包内清单为 `com.duckstrat.alerts`、`versionName 0.1.3`、`versionCode 1003`（v0.1.2 为 `versionCode 1`，已下载核对），因此同包名升级安装时会被 Android 识别为更新。

上一版 APK（已被取代，保留备查）：

- [DuckStrat-v0.1.2.apk](https://github.com/codevvvv9/PakePlus-Android/releases/download/DuckStrat-v0.1.2/DuckStrat-v0.1.2.apk)，2,207,255 bytes，SHA-256 `ca6036aa824b48c292fafc185723a4556e9347b54137b081f90960f73203f222`。

## 全站移动端补充（2026-11-30）

状态：`implemented`，不是 `verified`。本轮扩大到官网全部公开路由、Admin 全管理流程和特殊页面，不改变上节 APK 的通知契约或既有边界。

- 官网：`website/tests/browser/mobile-site.spec.ts` 从同一 `pagePaths` 数据源枚举 54 个公开路由，覆盖三档手机宽度、header/main/footer 逐元素裁切、44px 触控、16px 输入、菜单键盘交互、横屏和 200% 缩放等效视口；补充两类 404、桌面语言菜单关闭与首页风险控件碰撞检查。公开页原有合格栅格与长文排版保留，小屏结论卡移到图下。
- Admin：`web/tests/admin/mobile.spec.ts` 覆盖登录、十个管理入口、知识上传/文档/清单/版本弹层、会员详情、Agent/Prompt 抽屉、评测弹窗、AI/开通/额度弹窗、监控宽表、风险词编辑、switch、路由错误页与重试。表格支持命名区域和键盘横滚。
- 特殊页：`scripts/qa/mobile-ui.mjs` 新增英文注册、ResearchGate 拒绝/首查失败重试和真实 chunk 错误恢复；`web/tests/geo-mobile-check.ts` 通过真实 Fastify GeoIP 钩子返回的 403 HTML 验证四种尺寸、动态视口、安全区、触控和复制回退。`pnpm mobile:check` 已串联这些检查。
- 适配实现包括官网移动菜单与触控/输入修复，Admin 响应式主题、overlay 作用域、宽表语义、弹层交互和错误摘要换行，以及注册/门禁换行、边框与触控修复。详情与约束见 `docs/specs/ui.md`「全站移动端补充」。

这些检查使用受控接口 fixtures，未证明真实账号、生产部署、屏幕阅读器或 Android 真机行为；状态不得据此升级为 `verified`。

本轮执行结果：`pnpm mobile:check` 通过；官网浏览器 `78 passed / 10 skipped`（条件性真实集成配置未启用）；Admin `59 passed`；双 workbench 脚本通过；i18n 缺失为 0；`web/tests/geo-mobile-check.ts` 独立严格类型检查通过；最终全仓 `pnpm typecheck` 与 `pnpm build` 通过。中途遇到的并行结构预警缺失字段/文件已由对应工作流补齐，未在本轮修改或回退那些文件。

复审跟进：研究/AI/搜索/数字输入字号已统一为触屏至少 16px；桌面语言菜单支持 Escape/外部点击与焦点返回；Market/Movers 仅在真实溢出时保留表格焦点；Admin 顶栏通过 CDP 顶部安全区模拟；用户缩放检查改用等效 CSS 视口；官网首页在 320/360/412px 的中英文控件碰撞断言均通过。

独立跟进复审：全部 Important 已解决，无新增 Critical/Important，代码层面结论为 `Ready to merge: Yes`。真实服务、屏幕阅读器和 Android 真机验收仍不包含在该结论内。

## 结构预警补强验收（2026-12-01）

状态：`implemented`，不是 `verified`。

- `pnpm structure:check`：16 项通过，覆盖六周期、八类引擎确认信号、客户原例、组内任一/组间同时满足、同根多信号、纯方向退出重入及三平台 Webhook 契约。
- `pnpm structure:db-check`：独立 PostgreSQL 自动建库/迁移/清理，覆盖共享帧一次计算、规则修改基线、两周期独立命中、账号隔离、并发 sweep、历史保留、监控汇总、缺口修复、连续失败三次、租约恢复和配置版本取消。
- `pnpm structure:ui-check`：自启动隔离 Vite，覆盖 CRUD/启停、Webhook 设置、首次历史静默、长断线高水位补拉、实时去重和永续事件图。
- 完整 `pnpm release:gate` 在独立 5544 PostgreSQL 与只读最新 BTC/ETH 行情副本上通过，未跳过数据库检查；双 workbench、官网浏览器、全仓类型检查和生产构建通过。
- 另以生产构建、独立数据库、临时普通账号和真实 API/worker/WS 完成一次端到端彩排：UI 创建 1 分钟 Always In 多头 + 双顶规则，收盘后约 1.3 秒生成事件，真实 WebSocket 收到提醒，永续详情加载正确。截图人工复核确认收盘 K 线有琥珀色高亮。临时脚本、账号和数据库已清理。
- 本机未发现可用 adb/Android 设备，环境未提供真实测试 Webhook，生产旧配置也未设置 Webhook；这些结果不构成真实外部平台接收、Android 真机或生产自然行情命中证据。

## v0.27.0 生产部署（2026-12-01）

- PR #88 以 rebase 合并，生产提交 `f76fbfb` 对应 tag `v0.27.0`；最终 PR CI、完整 release gate 与 Release 工作流均通过。
- 生产先完成 82 MB PostgreSQL 备份，再执行迁移和角色同步，五张 `structure_alert_*` 表已创建。app、admin-api、worker、website、research-py 均运行 GHCR `0.27.0` 镜像。
- 公网 `/api/health`、官网、登录 Origin 写冒烟正常，worker 行情采集与回补正常。真实临时普通账号完成登录、结构预警选项、规则创建/删除、WS 订阅和 390px 视口验收；临时账号、规则、脚本和备份镜像内测试记录均已清理。
- 以上是生产基础链路证据，不是 Android 真机、真实外部 Webhook、自然行情命中或完整研究 SSE 流程证据，规格状态继续保持 `implemented`。

## 结构预警摆动尺度与 APK v0.1.3（2026-12-19）

状态：`implemented`，不是 `verified`。本仓库改动经 PR 合入 main，随 `v0.28.0` 发版；生产验收记录见文末对应小节。

### 摆动尺度（网页 + 服务端）

客户反馈结构预警没有「微观 / 精细 / 标准 / 主要」选项。此前规则评估写死标准尺度（`DEFAULT_OPTIONS`，k=3）。本次改为一条规则一个尺度，默认标准，与 `/brooks` 页同一组选项和词典：

- 规则条件新增 `swingK`（1 / 2 / 3 / 5，其他值 400）；worker 按规则尺度调用结构引擎，帧缓存按「收盘时间 + 尺度」分键，同尺度规则共用一帧；改尺度与改其他条件一样重置评估基线。
- 尺度只影响结构判定与楔形、双顶双底、MTR；Always In 与冲刺在任何尺度下结果一致，表单下方有说明文字。
- 规则列表、命中历史、详情证据区与 Webhook 文案注明尺度；详情 K 线图按命中自己的尺度重算。
- 尺度上线前落库的规则与证据没有 `swingK`，读出时按标准处理，不需要数据迁移；数据库集成检查覆盖旧数据归一、启停与等价编辑不重置、改尺度重置。

本轮执行结果：

- `pnpm structure:check`：19 项通过（原 16 项 + 新增 3 项：尺度缺省与非法值及旧数据归一、四尺度确认时点（同一双顶 k=1/2/3/5 分别在第二顶后第 30/31/32/34 根确认且不提前）、Webhook 文案尺度）。
- `pnpm structure:db-check`：通过（一次性 PostgreSQL 17 容器，跑完即删）。新增断言：同收盘不同尺度各算一帧、创建不补报历史、旧规则按标准读出、等价编辑保留基线、改尺度重置、非法尺度 400、证据与 Webhook 文案带尺度。
- `pnpm structure:ui-check`：通过。新增断言：默认选中标准、切到微观后保存的请求体带 `swingK: 1`、列表显示「微观尺度」、编辑回填、通知正文与详情证据区带尺度。
- `pnpm mobile:check`、`pnpm check:i18n`、`pnpm typecheck`、`pnpm build`：通过。

### APK v0.1.3

APK 顶层加载线上站点、不打包前端，所以摆动尺度本身随网页发版生效，不依赖新 APK。新 APK 带两项原生更新：

- 结构预警通知按站内路径直达命中详情。网页在 App 提供 `showNotificationForPath` 时传入 `/alerts?tab=structure&event=<id>`，否则回退到旧的交易对深链；原生只接受白名单路径（价格预警、结构预警列表、单条命中），点击通知时再按完整地址逐字校验。v0.1.2 及更早的 App 点击结构预警通知会落在价格预警页。
- `ppworker.cjs` 由版本号换算 `versionCode`（0.1.3 → 1003）。此前三个版本的 `versionCode` 都是模板默认的 1，本次解析两版 APK 清单已核对。

构建沿用 v0.1.x 的先红后绿流程，运行链接与资产校验见上文「PakePlus 原生构建」。通知渠道显示名由「价格预警」改为「预警通知」（channel id 不变，用户已有设置保留）。

这些结果不构成以下证据：Android 真机上的升级安装、通知点击进入结构预警详情、渠道更名显示、旧版 App 的回退表现，以及生产自然行情下不同尺度的命中差异。

## v0.28.0 生产部署（2026-12-19）

- PR #91 以 rebase 合并，生产提交 `02d3559` 对应 tag `v0.28.0`；PR CI 与 Release 工作流通过，三个镜像和 Release 资产已发布。
- 部署前回收未使用的旧镜像 26GB，完成 100MB 的 PostgreSQL 备份；服务器仓库切到 `v0.28.0`，`BV_VERSION=0.28.0`。compose 命令显式列出两个覆盖文件，没有带上 `.env` 里那层按 digest 固定旧镜像的 `release.override.yml`。
- 切换前等待 5 分钟没有等到无人在线的空档，按发版指令执行；在线连接在约 40 秒后自动重连。migrate 退出码 0，五个应用容器均运行 `0.28.0`。验收后再次回收旧镜像 13GB，磁盘占用由 71% 降到 34%。
- 公网验收：`/api/health` 与 `/api/health/ready` 返回 200；登录入口带 Origin 的写冒烟返回 401（非 403）；官网、`/alerts`、`/login` 返回 200；线上脚本块 `AlertsPage` 含摆动尺度控件，入口脚本含原生路径深链方法。
- 真实接口冒烟（临时普通账号，已删除）：登录 200；创建 `swingK: 1` 的规则返回 201；`swingK: 4` 返回 400 `structure_alert_invalid`；省略尺度保存为 3；改为 5 后周期状态重置；规则列表与命中历史接口正常；退出 200。临时账号及其规则已清理。
- 过程更正：第一次冒烟误在 user-api 容器内创建临时账号。该容器用最小权限账号连库，账号被回退写进了 `users.json` 备份镜像（不参与登录判权），线上用户不受影响；已随即用应用自身的写入路径按数据库重建为与线上一致的镜像。创建临时账号应使用具备属主数据库权限的 worker 或 migrate 容器。
- 既有问题，与本次发版无关：user-api 进程对 `observability_inbox` 没有 `INSERT` 权限，HTTP 4xx/5xx 的诊断写入在重试后丢弃并告警「诊断写入失败」，收件箱自 12-09 起没有来自 user-api 的记录。已于次日 PR #94 修复并加入分权门禁，生产证据见「v0.29.0 生产部署」。
- 以上是生产部署与接口链路证据，不是 Android 真机、真实外部 Webhook 或生产自然行情命中的证据，规格状态继续保持 `implemented`。

## 结构预警进阶信号（方案 B，2026-12-19）

状态：`implemented`，不是 `verified`。

- 需求：客户在 v0.28.0 用上摆动尺度后继续要求「更精细的预警控制」。比较两版 UI 设计稿后定为方案 B——表单「信号」区保留楔形顶/底、双顶/底、主要趋势反转、急刺六个常用信号，其余十个进阶信号收进「更多信号」折叠区，默认折叠，不增加首次使用的复杂度。
- 交互：已选进阶信号的规则自动展开折叠区，按钮上显示「已选 n」；编辑已有规则时同样自动展开。进阶信号按进场（H2、L2）、突破（II 上/下、交易区间上/下）、反转（订单块上/下）、趋势线（上破空头趋势线、下破多头趋势线）四组排列，每项附一句说明。
- 契约（`shared/src/contract/structure-alerts.ts`）：可提醒信号共 16 个（常用 6 + 进阶 10），每个映射到引擎的确认信号；未开放的 H1/H3/H4、L1/L3/L4 仍被校验拒绝。保存时按契约顺序（常用在前、进阶在后）去重，同一规则不因勾选顺序不同而重置基线。Webhook 文案覆盖全部 18 个可提醒的引擎信号类型；简中、繁中、英文词条齐备。
- 证据（PR #93，`c6649f4`）：
  - `pnpm structure:check`：21 项通过，纯回放覆盖进阶信号只在确认 K 线触发、同根多信号，以及 Webhook 三平台文案（含 `H2 多头二次进场、上破空头趋势线`）。
  - `pnpm structure:db-check`：通过，含尺度断言与进阶信号的契约顺序去重（`['double_top','h2']`）。
  - `pnpm structure:ui-check`：通过，覆盖默认折叠、展开/收起、「已选 1」、四个分组与十个复选框、编辑时自动展开，以及常用/进阶两条通知正文。
  - `pnpm mobile:check`（16 项 + 两个浏览器脚本）、`pnpm check:i18n`、全仓 `tsc`：通过。
- 同批根修的两个既有问题：
  - PR #94（`287316a`）：`observability_inbox` 的 `INSERT` 纳入角色同步白名单，user-api 的 4xx/5xx 诊断不再因 42501 被整批丢弃；`diagnosticSink` 落库改用事件自身的来源（浏览器上报此前被写成 server）。`db:grants-check` 增至 32 项（G12–G14 以 `biance_user` 独立进程走真实落盘路径），变异验证确认去掉修复后三项均失败。
  - PR #95（`e6487b0`）：新增 `deploy/vps/release.sh`，compose 文件由脚本显式 `-f` 指定，不读 `.env` 的 `COMPOSE_FILE`；预检、备份、迁移退出码、健康与 Origin 冒烟串成一条，起栈前任一步失败都不动线上。README §6 改为按脚本发版。
- 门禁中发现并根修的第三个既有问题：PR #96（`c5a4223`）。`web test:admin` 在高负载机器上偶发失败——上传弹窗的开场动画在截图之后才开播，用例量到缩放途中的控件。抽出 `expectDialogOpenAnimation`（除位移归零、无未完成动画外，还要求 rc-motion 的生命周期类已移除），并冻结页面时钟把该时序变成确定性复现：去掉等待 3/3 稳定失败，保留等待 5/5 通过。只动测试文件。
- 完整 `pnpm release:gate` 在 `c5a4223` 上 27 步全部通过，未跳过数据库检查。运行环境：独立 PostgreSQL 17（`pgvector/pgvector:pg17`，127.0.0.1:5434）+ 本机 MinIO；库内行情用仓库自带的首启动回补（`backfillRecent`，币安官方接口、与 ingest 相同的幂等落库）写入 BTC/ETH 的真实 K 线（现货/永续 × 成交价/指数价/标记价 × 七个周期）。研究流程集成的到期结算要读「到期那一分钟」的已收盘指数价，门禁运行期间每 100 秒刷新一次 1m/5m 行情。
- 以上是本地门禁与接口链路证据，不是 Android 真机、真实外部 Webhook 或生产自然行情命中的证据。

## v0.29.0 生产部署（2026-12-20）

- PR #93、#94、#95、#96 均以 rebase 合并，生产提交 `c5a4223` 对应 tag `v0.29.0`；各 PR CI、`c5a4223` 上的完整 release gate 与 Release 工作流（[run 50569650136](https://github.com/codevvvv9/biance-vision/actions/runs/50569650136)）均通过，三个镜像与 GitHub Release 已发布。
- 首次改用 `deploy/vps/release.sh` 发版：预检时在线 WS 连接为 0；回收未使用镜像后完成 100.9MB 的 PostgreSQL 备份（`backups/biance-pre-v0.29.0-20261220T023046Z.dump.gz`）；切 tag 与 `BV_VERSION=0.29.0`，拉取镜像并核对 compose 解析到的镜像 tag；因无人在线未等待即起栈；migrate 退出码 0；本机 health `{"ok":true,"entry":"user-api"}`，公网 health 200，登录空请求体的 Origin 写冒烟返回 401（非 403）。收尾回收旧镜像 13.02GB，磁盘占用 34%。admin-api、app、worker、website、research-py 均运行 `0.29.0`，切换前后都没有在线连接被打断。
- 公网验收：`/alerts` 的脚本块 `AlertsPage-oNlWprwp.js` 含「更多信号」按钮、进阶信号区与信号说明文案键；`/api/health/ready` 为 `{"ready":true}`，官网、`/alerts`、`/login` 返回 200。
- 诊断写入修复的生产证据：未登录访问结构预警接口（401）后，`observability_inbox` 立即出现 `server / user / http_4xx` 记录——这是 12-09 以来收件箱里第一批来自 user-api 的记录；app、admin-api、worker 启动以来「诊断写入失败」告警均为 0，错误日志为 0。
- 真实接口冒烟（临时普通账号，在 worker 容器创建，已删除）：登录 200；以 `signals: ["tlb_up","h2","double_top","h2"]`、`swingK: 1` 创建规则返回 201，落库为 `["double_top","h2","tlb_up"]`（按契约顺序去重）、`swingK: 1`、周期状态 `waiting_close`；未开放的 `h1` 返回 400 `structure_alert_invalid`；16 个信号全选返回 201；规则列表为 `[{swingK:3,n:16},{swingK:1,n:3}]`；退出 200。清理后 users 表无临时账号、无孤儿规则，`users.json` 按数据库重建为 7 条。
- 服务器根修（PR #95 发现的回滚地雷）：`.env` 的 `COMPOSE_FILE` 改回 `docker-compose.yml:deploy/vps/compose.override.yml`；钉着 10-28 旧 digest 的 `deploy/release.override.yml` 是未被 git 跟踪的服务器本地文件，已归档到 `backups/stale-override-20261220T024026Z/`（改前的 `.env` 备份同目录，权限 600）。不带 `-f` 的 `docker compose config --images` 现在把全部应用镜像解析为 `0.29.0`，被跟踪文件无改动。
- Android v0.1.4（fork 提交 `fa46416`，[run 50498331657](https://github.com/codevvvv9/PakePlus-Android/actions/runs/50498331657)，Release `DuckStrat-v0.1.4`）：`DuckStrat-v0.1.4.apk` 2,207,475 字节，SHA-256 `1332caab0ced56fff814c0e83395d6136af2f4fe06e7b0c869be48cf77b59b7c`；清单为包名 `com.duckstrat.alerts`、versionCode 1004、versionName 0.1.4。原生代码与 v0.1.3 逐字相同，只递增版本号以对齐网页 v0.29.0；APK 加载线上站点，进阶信号与摆动尺度控件无需重装即可见。
- 以上是生产部署与接口链路证据，不是 Android 真机、真实外部 Webhook 或生产自然行情命中的证据。

## 尚未完成的验收

以下项目没有被本次证据证明，不能写成通过：

- 生产自然行情命中及收盘后 90 秒目标仍需用受控规则观察；本次没有向生产注入假 K 线或假事件。
- 本次真实账号验收覆盖结构预警 REST/WS 与 UI，不覆盖完整研究 SSE 业务流。
- 尚未在 Android 13+ 真机安装 APK 验证首次授权、拒绝后设置恢复、前后台通知、通知深链、旋转、软键盘和断网去重。
- 尚未验证 App 进程被杀后的真实行为。只有配置并验证受控 Webhook 后，才能声明存在进程外提醒；未配置时此能力不可用。
- 当前 Release 使用 PakePlus 模板的测试签名，仅适合个人/内部测试。正式分发前必须换成用户私有签名并重新构建。
- 目标网络的 GeoIP/Origin 准入仍需在真机验证；不得为让 APK 可用而关闭现有地区或来源策略。
- 摆动尺度的接口链路已随 v0.28.0 在生产用临时账号验证；仍需用真实账号保留一条非标准尺度规则，在生产自然行情下观察命中与延迟。
- 进阶信号的接口与界面已随 v0.29.0 在生产用临时账号验证；尚未在生产自然行情下观察进阶信号的真实命中与 Webhook 推送。
- v0.1.4（原生代码与 v0.1.3 相同）未在 Android 真机验证：从旧版覆盖安装、结构预警通知点击进入命中详情、渠道显示名更新，以及旧版 App 在新网页下的回退表现。

## 后续验收顺序

1. 用生产受控规则等待自然命中并测量收盘延迟（含进阶信号）；需要时另补完整研究 SSE 流程验收。
2. 在 Android 13+ 真机安装上述 v0.1.4 APK（覆盖安装旧版），按 `deploy/pakeplus/README.md` 清单完成权限、通知、深链、旋转和重连检查。
3. 如需进程外提醒，配置并验证独立 Webhook；否则明确保持不可用。
4. 全部真实验收通过后，将本文件和 `docs/specs/ui.md` 状态升级为 `verified`。
