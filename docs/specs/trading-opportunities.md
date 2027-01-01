# Spec：交易机会（trading-opportunities）

> 状态：implemented
>
> 来源：客户的两张交易规则卡（事件合约 / 永续合约，2026-12-28 提供）与官网改版意见；方案与分步任务见 `docs/trading-opportunities-plan.md`，决策于 2026-12-28 拍板。本文只写已拍板的内容。

## 目标

把用户的交易规则卡变成会盯盘的「手册」：K 线收盘时按手册评估，只把通过全部闸门的机会**列出来并提醒**，没通过的写明原因。支持两本内置手册：事件合约（币安 Event Contracts，10m / 30m / 1h / 1d 四档，Higher / Lower）与永续合约（USDT 永续，日线定方向、4h 找二次进场、分批止盈 + 移动止损）。本领域是**研究工具**：不连接交易账户、不自动下单、不做收益承诺、不抓取事件合约报价；「机会」是用户自己规则的机械化执行结果，不是买卖建议。

## 已确定决策

- **手册是数据**：两本手册以声明式定义注册在 `PLAYBOOKS`（`shared/src/opportunity/playbooks.ts`），评估管线是共享纯函数；加新手册 = 加一个注册项，不改评估引擎。阈值全部是手册参数，默认值取自规则卡，用户可在手册抽屉调整。
- **只在 K 线收盘时评估**：只用已收盘 K 线；高一档周期与方向周期只取 `closeTime ≤ 信号收盘时间` 的已收盘 K 线。
- **摆动尺度固定标准·3**（规则卡「一次设好」）；摆动尺度只影响识别时点，不是用户可调项。
- **事件合约手册**（默认 USDT 永续，可选现货）：

| 规则 | 周期 | 信号 | 周期映射 | 高一档 |
| --- | --- | --- | --- | --- |
| R1 | 5m | H2 / L2 | 10 分钟；H2 → Higher，L2 → Lower | 15m |
| R2 | 5m | 顺势 ii 突破 / 顺势外包反转 | 10 分钟，同向 | 15m |
| R3 | 15m | H2 / L2 / MTR | 30 分钟，同向 | 1h |
| R4 | 1h | MTR | 1 小时，同向 | 1h |
| R5 | 1h | 顺势 H2 / L2 | 1 小时，同向 | 1h |
| R6（状态型） | 4h | Always In 连续保持 ≥2 根 且 日线 Always In 不相反 | 1 天，同向 | 1d |

- **永续合约手册**：信号周期 4h（H2 / L2 主做；顺势 ii 突破 / 顺势外包反转 次做，风险比例减半）；方向周期 1d（只做日线 Always In 的方向，逆日线一律不做）；1h / 15m 只作精细化展示与提醒，不改变 4h 信号的有效性。
- **闸门 ①排雷**（任一命中即排除）：信号周期市场状态为铁丝网（`barbwire`）；结构判定为多空拉锯（`trendStructureDirection === 'neutral'` 或 `trading_range` / `tight_range`）；最近一腿超过前腿（事件合约上限 100%，永续上限 120%）；低质量信号（H1 / L1 / H3 / H4 / L3 / L4、单独的双顶 / 双底、5m 楔形、5m MTR）；永续另加「Always In 方向不明」。
- **「最近一腿 ÷ 前腿」的量法（按规则卡）**：H2 / L2 用 `最近一腿 = ref.target − ref.entry`、`前腿 = |extreme − prevSwing.price|`（`extreme = ref.target − ref.entry + ref.stop`；`prevSwing` 是信号棒当时已确认的最近反向摆动点）；其他信号用 `analysis.legs` 最后一条腿的 `retracementOfPrev`。无值时不排除，证据标「腿比不可用」。不得直接用 `summary.lastLeg` 作 H/L 信号的判定值。
- **闸门 ②方向一致**：信号周期的 Always In、结构判定，以及高一档周期的 Always In，三处方向都等于信号方向。**顺势** = 信号方向与同周期 Always In 方向相同。
- **闸门 ③周期匹配**：事件合约按上表映射；永续合约生成交易计划——入场参考 = `ref.entry`（信号棒高/低点），初始止损 = `ref.stop`（本段回调极值），`1R = |entry − stop|`，数量 =（资金 × 风险比例）÷ 止损距离并按步长向下取整，止盈 +1R 平 45%、+1.5–2R 平 30%、余仓跟随 4h 结构，+1R 后止损移到入场价。
- **闸门 ④门槛**：事件合约的保本胜率 = 付出 ÷ 到账（`stake / totalPayout`，与 `docs/specs/event-contracts.md` 同一公式、同一来源），上限 58%；两个数由用户从 App 确认页抄录，系统不抓取。未录入时闸门为「待输入」，机会可列出但不能标记下单。
- **下单窗口**：事件合约机会自收盘起 **120 秒**内有效，过后 `expired`（只记历史，不提醒）；状态型规则（1 天档）不设窗口，条件失效或当日该档已下单即撤下。永续机会在信号周期收盘价穿过初始止损、或方向周期 Always In 反向前有效。
- **纪律**：事件合约每日最多 3 单、每一档每日 1 单、单档投入为专用资金的 0.5%–1%；永续每日最多 3 单、单笔风险 0.5%–1%、单日已实现亏损达 2% 当天停手。纪律命中时机会**只记录不提醒**（`notified=false` 并写明原因）。「一天」默认按 UTC+8 切，手册可改。
- **提醒**：沿用结构预警的提醒配置（站内通知、安卓原生通知、Server 酱 / 企业微信 / 飞书 Webhook 三选一），不另设一套；被排除的候选不提醒。通知点击深链到 `/opportunities?event=<id>`。
- **使用范围**：所有登录用户可用（与结构预警一致）；门禁走会员 `featureAccess('opportunities')` 单点，套餐配置缺省 true。
- **结构预警不变**：结构预警继续作为通用原始信号提醒；交易机会不复用、不修改用户已建的结构预警规则。
- **调度**：周期任务一律 `setTimeout` 自调度（跑完再排下一次，可清理）；全项目禁止 `setInterval`。
- **终端导航**：导航收敛为单一注册表；新增「事件合约」「交易机会」，登录后默认落地页为 `/opportunities`；研究终端降级到用户菜单（功能、API、会员特性、回归脚本保留）；不做「重要新闻」。
- **保存状态可视化（2027-01-01 拍板）**：手册「已保存」（`opportunity_settings` 行存在，接口上即 `updatedAt > 0`）才在监控，未保存 = 未监控；界面必须按此如实呈现，不得显示未发生的状态——交易机会页状态行按**已保存本数**说话（0 本 →「尚未开始监控 · 保存手册后开始评估」并带「去保存」按钮；设置加载失败 →「监控状态未知」）；右侧纪律栏把未保存的手册标「未保存」（停用仍标「已停用」）；机会空态在 0 本保存时显示「监控还没开始」话术，已保存时保留现文案且主按钮改「打开手册设置」；手册抽屉副标题按当前 tab 保存状态区分（未保存 →「默认值已按手册设好，点「保存」即开始监控」），未保存的 tab 带「未保存」徽标；任一本保存成功后若另一本未保存，给出提示并可一键切换过去。两本手册仍各自独立保存，评估判定（worker 只扫已保存且启用且过基线的手册）不变；事件合约页复用同一抽屉，自动生效。
- **官网**：登录页改为左品牌右表单的双栏，整体黑色科技风（2026-12-28 用户拍板弃浅色面，右栏用 --panel-bg 暗色 tokens；原 --bv-paper* 浅色 token 已删除）；密码框带显示/隐藏开关；注册不开放自助，保持「登录 + 申请开通」；会员套餐 / 研究方法 / 研究演示移出顶部导航，页面与路由保留——研究方法、研究演示沿用页脚与首页的现有入口，会员套餐的入口挪到页脚「联系与使用」组与申请开通页。

## 数据与接口

- 共享契约 `shared/src/contract/opportunities.ts`：`PlaybookId`（`event-contract` | `perpetual`）、`OpportunityStatus`（`rejected` / `active` / `expired` / `taken` / `passed` / `invalidated` / `managing` / `closed`）、`QualifyReport`（四步结果 + 各周期事实快照）、`PlaybookSettings`、动作输入 schema、`OPPORTUNITY_PATH = '/opportunities'`、`opportunityEventPath(id)`。
- 共享纯函数 `shared/src/opportunity/`：`playbooks.ts`、`facts.ts`、`vetoes.ts`、`alignment.ts`、`mapping.ts`、`plan.ts`、`gate.ts`、`qualify.ts`。
- 表：`opportunity_settings`（每用户每手册一行，含 `settings_key` 与 `effective_at` 基线）、`opportunity_periods`（每序列评估游标与增量状态）、`opportunities`（机会与排除记录，`UNIQUE (owner_id, playbook_id, market_type, symbol, interval, open_time, kind)`）、`opportunity_actions`、`opportunity_deliveries`；`event_quotes` 增可空 `opportunity_id`。迁移文件 `0040_opportunities.sql`，授权在 `server/src/dbGrants.ts`。
- 端点（前缀 `/api/opportunities`）：`GET /playbooks`、`GET|PUT /playbooks/:id/settings`、`POST /playbooks/:id/reset`、`GET /`（列表，支持 `status` / `playbook` / `symbol` / `since` / `limit`，响应含今日纪律与监控状态）、`GET /ladder`、`GET /:id`、`POST /:id/actions`、`POST /:id/quote`。
- 实时：`pg_notify('opportunity_event', <id>)` → user-api → `/ws` 消息 `{ type: 'opportunity', opportunity }`；客户端按 owner 去重，断线用 `since` 补拉。
- 复用：`analyzeBrooks`（`shared/src/analyze.ts`）、`readCandles`（`server/src/market/read.ts`）、缺口修复 `Q_BACKFILL`、`structure_alert_settings` 与 Webhook 发送、`BrooksChart`、事件报价 `/api/event-quotes`。

## 流程

1. 用户打开手册抽屉，确认默认参数（或调整）并保存；保存即建立评估基线（`effective_at = now`），之前的 K 线只恢复状态、不产生机会。
2. worker 以 ≤10 秒的 `setTimeout` 轮次扫描已启用手册涉及的 (交易对, 市场, 周期) 序列；某序列出现新的已收盘 K 线时评估。
3. 按信号收盘时间取齐信号周期、高一档周期、方向周期的已收盘连续帧，每帧跑一次 `analyzeBrooks`（按 `(openTime, swingK)` 缓存），提取事实（Always In 方向与持续根数、结构判定、市场状态、腿比、本根收盘确认的信号）。
4. 候选信号 = 本根收盘才确认、且属于手册跟踪清单（或低质量清单）的信号；逐个过闸门 ①→②→③→④。任一失败即落 `rejected` 记录并写明原因，不提醒。
5. 全部通过后做纪律检查；通过则落 `active`（`INSERT … ON CONFLICT DO NOTHING`），同事务写投递行并发 `pg_notify`；窗口到期由后续轮次标记 `expired`。
6. 用户在机会卡上抄录 App 确认页的付出 / 到账，闸门 ④ 即时判定；点「已下单」→ `taken`（可同时生成关联的事件报价），该档当日锁定。
7. 永续机会记录入场后进入 `managing`：每根 1h 收盘算一次 R 倍数，首次跨越 +1R / +1.5R / +2R 各提醒一次；信号周期收盘跌破止损或方向周期 Always In 反向时提醒离场。
8. 已排除、已过期、已放弃、已关闭的记录进入历史，供复盘与统计。

## 边界与失败处理

- 行情缺口或延迟 → 该序列状态标为待补洞 / 延迟，评估暂停且**不误报**；补回后从断点继续，超过下单窗口的旧机会只记历史、不提醒。
- 腿比、高一档事实因摆动点未确认而不可得 → 不以此排除，证据标注「不可用」，详情页可见。
- 事件合约报价不可自动获得（官方仅 App、无 API）→ 保本胜率只能由用户抄录；未录入时不得标记下单。
- 数据库不可用 → 停止新增评估与提醒，页面显示实际可用状态；已落库的机会只读。
- 通知平台失败 → 按既有投递队列重试（60 秒 / 180 秒退避，最多 3 次），失败状态在机会卡与监控概览可见。
- 用户修改手册参数 → 从修改时刻起按新参数评估；历史机会的证据不重算。
- 用户停用手册 → 停止评估与提醒，已有记录保留。
- 不输出胜率预测、不出现「建议买入 / 稳赚」类文案；机会卡与详情页固定附「数值由规则卡计算，不构成投资建议」。
- 安卓深链只接受站内相对路径；新路径上线前用真机验证可直达详情。

## 验收用例

- [x] 四道闸门各自单独失败时 `passed=false`，排除原因正确，后续闸门标「未评估」（`pnpm opportunities:check`）。
- [x] 事件合约映射表六条规则逐一命中：5m H2 → 10 分钟 Higher、5m L2 → 10 分钟 Lower、15m L2 → 30 分钟 Lower、1h MTR → 1 小时、4h 状态型 → 1 天。
- [x] 顺势过滤：Always In 空头时 `II_BREAKOUT_UP` 被排除，多头时通过。
- [x] 腿比阈值两侧边界：事件 99.9% 通过、100.1% 排除；永续 119.9% 通过、120.1% 排除；H/L 信号的判定值不是 `summary.lastLeg.retracementOfPrev`。
- [x] 状态型规则：4h Always In 连续 2 根且日线不相反成立；连续 1 根或日线相反不成立。
- [x] 永续交易计划：入场 97850 / 止损 97210 / 资金 10000 / 风险 1% / 步长 0.001 → 数量 0.156（100 ÷ 640 = 0.15625 按步长向下取整；2026-12-28 裁决修正原锚点笔误 0.154）、1R 640、止盈 98490 与 98810–99130；次做信号风险减半。
- [x] 保本胜率 100 / 180 → 55.6% 通过；100 / 150 → 66.7% 不通过；未录入时不能标记下单；公式与 `research:calc-check` 锚点一致。
- [x] 同一收盘重复评估只落一条机会；两本手册对同一序列共用一次引擎计算。
- [x] 停机恢复后不补发超过 120 秒的旧机会；缺口补回后评估恢复且无误报。
- [x] 纪律：每日上限、每档一单、当日停手命中时机会只记录不提醒；跨日（UTC+8）计数清零。
- [x] 永续持仓跟踪：+1R / +1.5R / +2R 三条提醒各只触发一次；收盘跌破止损或日线反向触发离场提醒。
- [x] 未登录 401；无 `opportunities` 特性的套餐 403；用户看不到他人的机会；非法状态转移 409。
- [x] WS 推送 → toast + 系统通知各至多一次；断线后 `since` 补拉不漏不重；通知深链打开详情且 K 线 `asOf` 等于机会收盘时间。
- [x] 机会页在 1440 与 390 视口无横向溢出；空 / 错误 / 加载 / 满额四态各有独立视觉态；手册表单必填项有红星、失焦校验与人话提示。
- [x] 新增用户可见文案三语齐全（`pnpm check:i18n`）。
- [x] 保存状态可视化（2027-01-01）：两本均未保存 → 状态行「尚未开始监控」+「去保存」、纪律栏两本「未保存」、空态「监控还没开始」、抽屉副标题「点保存即开始监控」且两 tab 带「未保存」徽标；只保存一本 → 状态行只报一本、另一本标「未保存」；保存成功后另一本未保存 → 提示并可一键切换（`pnpm opportunities:ui-check`）。
- [x] 全项目无 `setInterval`（`pnpm timer:check`），worker `stop()` 后不再有周期任务运行。
- [x] 结构预警的 `structure:check` / `structure:db-check` / `structure:ui-check` 在共享基础件抽取后不改动断言全绿。
- [x] 登录后默认进入 `/opportunities`；研究终端入口在用户菜单可用；导航无「重要新闻」。
- [x] 三个页面从站内仍可达：页脚有「会员套餐 / 研究方法 / 研究演示」，申请开通页有「先看会员套餐」，首页仍有「查看研究演示」。
- [x] 官网登录页双栏（全暗科技风）在 320 宽单列、≥1024 双列；`website:browser-check` 与 `login:regression` 通过；密码框显示/隐藏开关可用（明/密文切换已断言）。
- [ ] 生产验收（T18 生产部分，待授权后执行）：VPS 发版、真实账号等收盘见机会、Webhook 深链、安卓 APK 真机通知直达、管理端概览 `opportunities` 块。

## 参考来源

- `docs/trading-opportunities-plan.md`（方案、架构、分步任务 T0–T18）
- `docs/specs/brooks-engine.md`、`docs/specs/event-contracts.md`、`docs/specs/perpetual.md`、`docs/specs/api-storage.md`、`docs/specs/membership.md`、`docs/specs/ui.md`
- 引擎：`shared/src/signals.ts`（`detectHL`、突破形态、MTR）、`shared/src/regime.ts`（市场状态、Always In）、`shared/src/swings.ts`（摆动点、腿）、`shared/src/analyze.ts`
- 结构预警：`server/src/structureAlerts/`（`evaluate.ts`、`worker.ts`、`webhook.ts`、`live.ts`）、`shared/src/contract/structure-alerts.ts`
- 币安事件合约官方说明（仅 App 提供、不开放 API；四种官方期限；核验日期 2026-09-30）：https://www.binance.com/en/support/faq/detail/172247f1c4b8401ab106fb63900f3825
- Brooks 官方术语表：https://www.brookstradingcourse.com/price-action-trading-terms-glossary/
- 客户交易规则卡（本地文件，不入库）：`~/Documents/duckstrat/事件合约价格行为交易机会.docx`、`~/Documents/duckstrat/永续合约价格行为交易机会.docx`
