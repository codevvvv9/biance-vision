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
| 可重放补丁 | `deploy/pakeplus/patches/0001-native-alert-notifications.patch`，在干净上游 `5d1e3011...` 上 `git apply --check` 通过 |
| 构建分支 | `codevvvv9/PakePlus-Android@duckstrat-alerts`；未修改 fork 的 `main` |

最终 APK：

- [DuckStrat-v0.1.2.apk](https://github.com/codevvvv9/PakePlus-Android/releases/download/DuckStrat-v0.1.2/DuckStrat-v0.1.2.apk)
- 大小：2,207,255 bytes
- SHA-256：`ca6036aa824b48c292fafc185723a4556e9347b54137b081f90960f73203f222`
- 已下载到本地隔离目录并重新计算 hash，与 Release 资产元数据一致。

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

## 尚未完成的验收

以下项目没有被本次证据证明，不能写成通过：

- 生产自然行情命中及收盘后 90 秒目标仍需用受控规则观察；本次没有向生产注入假 K 线或假事件。
- 本次真实账号验收覆盖结构预警 REST/WS 与 UI，不覆盖完整研究 SSE 业务流。
- 尚未在 Android 13+ 真机安装 APK 验证首次授权、拒绝后设置恢复、前后台通知、通知深链、旋转、软键盘和断网去重。
- 尚未验证 App 进程被杀后的真实行为。只有配置并验证受控 Webhook 后，才能声明存在进程外提醒；未配置时此能力不可用。
- 当前 Release 使用 PakePlus 模板的测试签名，仅适合个人/内部测试。正式分发前必须换成用户私有签名并重新构建。
- 目标网络的 GeoIP/Origin 准入仍需在真机验证；不得为让 APK 可用而关闭现有地区或来源策略。

## 后续验收顺序

1. 用生产受控规则等待自然命中并测量收盘延迟；需要时另补完整研究 SSE 流程验收。
2. 在 Android 13+ 真机安装上述 APK，按 `deploy/pakeplus/README.md` 清单完成权限、通知、深链、旋转和重连检查。
3. 如需进程外提醒，配置并验证独立 Webhook；否则明确保持不可用。
4. 全部真实验收通过后，将本文件和 `docs/specs/ui.md` 状态升级为 `verified`。
