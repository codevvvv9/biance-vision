# 交易机会（事件合约 + 永续合约）实现方案

> 状态：**已拍板（2026-12-28），待执行**；代码零改动，正式 spec 已落 `docs/specs/trading-opportunities.md`（planned）。本文写给「不看对话上下文也能动手」的执行者：需求理解 → UI 设计 → 架构 → 分步任务 → 交接说明（§6）。
>
> 配套效果图（本地文件，不入公开仓库）：`~/Documents/duckstrat/原型-交易机会/V1 交易机会-可交互原型.html`、`V1 交易机会-无限画布.html`、`design-system/duckstrat-terminal.md`。
>
> 需求原件：`~/Documents/duckstrat/事件合约价格行为交易机会.docx`、`永续合约价格行为交易机会.docx`、`新建 DOCX 文档.docx`（官网改版 + 导航）。2026-12-28 整理。

## 0. 一句话结论

客户要的不是「又一个预警」，而是把他的两份**交易规则**（事件合约、永续合约，下文称「规则卡」）变成软件：软件替他盯盘，按规则卡把「值得看一眼的交易机会」**随时列出来、提醒他**，并替他把「排雷、方向一致、周期对应、门槛、纪律」这五件事先过一遍。规则卡里的每一条都能对应到现有系统的能力（Brooks 引擎、结构预警、事件报价），缺的是中间一层「**手册（Playbook）**」和它上面的页面。官网改版是第二条线。

**全项目硬约束（本次会话用户明令）**：禁止使用 `setInterval`，一律用可清理的 `setTimeout` 自调度。现有 22 处存量 `setInterval` 一并改造，见任务 T1/T2。

---

## 1. 需求理解

### 1.1 三份文档各说了什么

| 文档 | 内容 | 性质 |
| --- | --- | --- |
| 事件合约价格行为交易机会.docx | 「交易规则提醒卡：结构预警执行清单：设置 → 预警 → 下单」。四段：①结构预警怎么设 ②预警响后三步走（排雷 → 方向一致 → 查表选周期）③下单前十项检查 ④四条铁律 | **事件合约手册**（10m/30m/1h/1d 四档，Higher/Lower） |
| 永续合约价格行为交易机会.docx | 「永续合约价格行为交易操作方案」。七段：只跟踪的信号 / 操作周期 / 下单前检查 / 仓位计算 / 止损规则 / 分批止盈 / 日常纪律 | **永续合约手册**（日线定方向 → 4h 等 H2/L2 → 小风险入场 → 分批止盈 + 移动止损）。标题下的「打印版 · 贴电脑旁专用」只是文档备注，**不是需求**，系统不做打印/贴纸相关功能 |
| 新建 DOCX 文档.docx | 官网简化成两个界面（品牌 + 登录）；删「会员套餐 / 研究方法 / 研究演示」；「研究对话不好用，可以删掉」；导航：行情大盘、重要新闻、价格行为、结构预警，**加事件合约、交易机会** | **官网改版 + 导航调整**（第二条线） |

### 1.2 事件合约手册的规则，逐条翻译成系统行为

| 规则卡原文 | 系统行为 |
| --- | --- |
| 周期 5 分钟 + 15 分钟；摆动尺度标准-3；Always In 多+空；结构判定多+空 | 这是现有「新建结构规则」的配置。新方案里**不再让用户手动建规则**，手册内置这些评估设置 |
| 研究信号全勾「只做背景」；进阶只勾 H2、L2、顺势 ii 突破、顺势外包反转 | 手册的「跟踪信号」只读清单；背景信号不触发机会，只出现在证据里 |
| 只在 K 线收盘时推送 | 只评估已收盘 K 线（引擎入口本就拒绝未收盘 K 线） |
| 第 1 步 排雷：铁丝网 / 多空拉锯 / 最近一腿超过前腿 100% / 低质量信号（H1、L1、单独双顶双底、5m 楔形、5m MTR） | **闸门 ①**：任一命中即 `rejected`，写明原因，**不提醒**，进「已排除」列表 |
| 第 2 步 方向一致：Always In、结构判定、高一档周期（做 10m 看 15m；做 30m/1h 看 1h）同向 | **闸门 ②**：三个方向都等于信号方向才通过 |
| 第 3 步 查表：5m H2/L2→10 分钟；5m 顺势 ii/外包→10 分钟；15m H2/L2/MTR→30 分钟；1h MTR/顺势 H2·L2→1 小时；4h AI 连续保持 + 日线不相反→1 天 | **闸门 ③**：信号 → 事件周期 + 方向（H2→Higher，L2→Lower）的固定映射表 |
| 检查 1–7 | 对应闸门 ①②③（已收盘、非铁丝网拉锯、三处一致、只做 H2/L2、腿 ≤100%、高一档不相反、信号周期严格对应） |
| 检查 8：收盘后前 2 分钟内下单（过半就放弃） | **下单窗口** `closeTime + 120s`；窗口内为 `active`，过后 `expired`（只记历史，不再提醒）。「过半」含义待确认，见 §1.5 |
| 检查 9：确认页保本胜率 ≤58%（付出 ÷ 到账 ≤ 0.58） | **闸门 ④**：用户把 App 确认页的「付出 / 到账」抄进卡片，系统算 `stake / totalPayout` 并判通过与否（官方无 API，不能自动取） |
| 检查 10：这一档只下一单，仓位用专用资金的 0.5%–1% | **纪律**：每档每日 1 单（下单后该档锁定）；卡片给出建议投入区间 |
| 铁律：一天 0–3 单，空仓正常；5m 信号只做 10m 合约；铁丝网+拉锯=空仓；保本 >58% 不做 | **纪律**：事件合约每日上限 3，满了之后新机会只记录不提醒；其余三条已由闸门保证 |

### 1.3 永续合约手册的规则，逐条翻译成系统行为

| 规则卡原文 | 系统行为 |
| --- | --- |
| 主做 H2 / L2；次做顺势 ii 突破、顺势外包线反转（降低仓位） | 跟踪信号分两档 `main` / `secondary`，次做风险比例减半 |
| 直接空仓：铁丝网、多空拉锯、Always In 方向不明、最近一腿 >120% | 闸门 ①（永续版，腿阈值 120%，多一条「AI 不明」） |
| 日线定大方向（只做 AI 的方向）；4 小时找 H2/L2；1h/15m 精细入场 + 移动止损；逆日线一律不做 | 信号周期 4h；方向周期 1d；1h/15m 作为「精细化」视图（v1 展示 + 提醒，已定） |
| 检查：日线 AI 明确且同向 / 4h 非铁丝网拉锯 / 出现 H2 或 L2 / 腿 ≤120% / 止损已定单笔风险 ≤1% / 已计划分批止盈 | **六项检查** = 闸门 ①② + 交易计划自动生成（止损取 H2 的 `ref.stop` 回调低点，风险比例来自手册设置） |
| 仓位 =（总资金 × 风险比例）÷ 止损距离；单笔最大亏损 0.5%–1% | 交易计划：`qty = (funds × risk%) ÷ abs(entry − stop)`，按步长向下取整（复用 `research/perp/calc.ts` 的取整思路，公式单一来源） |
| 初始止损：信号低点 / 最近摆动低点（L2 反之） | 引擎 H2/L2 的 `ref.entry`（信号棒高/低点）与 `ref.stop`（本段回调极值）**已经存在**，直接取用 |
| 移动止损：+1R 移保本；之后跟随 4h 结构；反向 AI 或结构破坏 → 全部离场 | 记录入场后进入 **持仓跟踪**：按已收盘 K 线算 R 倍数，到 +1R 提醒「移保本」；4h 收盘跌破止损 / 日线 AI 反转 → 提醒「离场」 |
| 止盈：1R 平 40–50%；1.5–2R 再平 30%；余仓跟随 | 交易计划里的三个止盈档 + 到价提醒（基于收盘价，不盘中刷） |
| 纪律：每天先看日线再看 4h；一天最多 2–3 单；单日亏损达 2% 当天停手；只做顺势二次进场 | 永续每日上限 3；单日已实现亏损 ≥2% → 当天停手（新机会只记录不提醒） |

### 1.4 「交易机会」与现有功能的关系

```
结构预警（已有）   =  16 类信号 × 6 个周期的「原始信号提醒」——用户自己建规则，响了再人工过一遍规则卡
交易机会（新增）   =  手册（规则卡）自动评估 → 四道闸门 → 只把「全过」的列出来并提醒；没过的写明为什么
事件合约（新增页） =  四档（10m/30m/1h/1d）各自现在什么状态、触发源是什么、今天这档下没下单
事件报价（已有）   =  App 抄录的报价与到期结算（stake / totalPayout / 研究估算 vs 用户确认）——下单后关联进来做复盘统计
```

结构预警**保留不动**（通用原始信号用），交易机会页提供「用手册执行这套规则」的入口；两者评估互不影响。

### 1.5 需求没写死的点：已确定决策（2026-12-28 拍板）

| # | 问题 | 决策 |
| --- | --- | --- |
| 1 | 「收盘后前 2 分钟内下单（过半就放弃）」 | 下单窗口 = 收盘后 **120 秒**，过窗口即 `expired`；文案写「收盘后 2 分钟内下单，过时放弃」 |
| 2 | 4h Always In「连续保持」几根 | **2 根**（8 小时），手册里可改（1–6） |
| 3 | 「最近一腿超过前腿」怎么量 | **按规则卡**：最近一腿 ÷ 前一腿，阈值事件 100% / 永续 120%；精确定义见 §3.3.1 |
| 4 | 1 天档（状态型）是否受 2 分钟窗口约束 | 不受；条件失效或当日该档已下单即撤下，保本门槛照常 |
| 5 | 「一天」按哪个时区切 | UTC+8，手册可改 |
| 6 | 「重要新闻」 | **不做**；导航里不放这个入口 |
| 7 | 「研究对话不好用，可以删掉」 | **降级**：登录默认落地页改为 `/opportunities`；研究终端从主导航移到用户菜单；研究功能、API、会员 `research` 特性、回归脚本全部保留，以后逐步淡化 |
| 8 | 官网「注册」 | **不开放自助注册**，保持「登录 + 申请开通」 |
| 9 | 会员套餐 / 研究方法 / 研究演示 | **只移出顶部导航，页面与路由保留**（已被搜索引擎收录，不做 301）。站内入口：研究方法、研究演示本来就在页脚和首页有多处链接，保持不动；**会员套餐页目前只有顶栏一个入口**，挪到页脚「联系与使用」组，并在「申请开通」页加一行「先看会员套餐」 |
| 10 | 交易机会给谁用 | 所有登录用户可用（同结构预警）；门禁走 `featureAccess('opportunities')` 单点，套餐配置缺省 true |
| 11 | 永续 1h / 15m 精细入场 | v1 展示小周期 + 提醒，不改变 4h 信号有效性；触发式精细入场放 v2 |
| 12 | 提醒渠道 | 沿用结构预警那套 Webhook 配置 + 站内 + 安卓 |
| 13 | 事件合约盯哪个市场 | 默认 USDT 永续，手册可选现货 |

---

## 2. UI 设计方案

效果图：`V1 交易机会-可交互原型.html`（可点：筛选、倒计时、保本计算、下单/放弃、详情、手册、表单校验、登录页浅/深切换）；`V1 交易机会-无限画布.html`（全部画面 + 设计系统一屏看）。两份都是**演示数据，非实时行情**。

### 2.1 设计立场

- **沿用终端现有设计系统**（`web/src/styles/tokens.css` 单一数据源）：暗色色阶靠 `--bg-0..3`，青色 `--cyan` 是唯一强调色（每屏 ≤ 2 处：主按钮 + 选中 tab），涨/多/通过走 `--up`，跌/空/排除走 `--down`，等待/临期走 `--amber`，数值一律 `--mono` 等宽。不新造颜色。
- **视觉签名**：机会卡 = **四道闸门条**（① 排雷 → ② 方向一致 → ③ 周期匹配 → ④ 门槛）+ **收盘后两分钟倒计时条**。闸门一定带文字（通过 / 排除 / 待定 / 未评估），不能只靠颜色——这是规则卡「三步走」的直接可视化，客户一眼就知道系统替他做了哪几步、卡在哪一步。
- **「已排除」是一等公民**：规则卡说「一天 0–3 单，空仓是正常操作」，所以页面必须回答「为什么现在没有机会」，否则客户会以为系统坏了。
- 永续机会用 **R 倍数阶梯**（−1R … +3R）讲交易计划与持仓跟踪，1R = 入场到初始止损的距离，和规则卡一致。
- 表单遵守既有红线：必填红星 + 前端校验 + 人话提示（手册抽屉里的腿阈值、保本上限、投入比例都有失焦校验）。

### 2.2 信息架构与导航

客户截图里的侧栏（行情大盘 / 官网 / 价格行为 / 结构预警）是**研究工作台 `/research?ui=dev` 的侧栏**，也是登录后的默认落地页；终端顶栏另有一套 `TABS`（大盘总览 / 预警中心 / 价格行为 / 研究终端）。两套导航写死在两处，这次顺手收敛为**单一导航注册表**：

```
web/src/nav/registry.ts  ← 唯一数据源（顶栏、工作台侧栏、手机导航三处都从这里渲染）
行情大盘 /dashboard · 价格行为 /brooks · 结构预警 /alerts?tab=structure
事件合约 /event-contracts（新） · 交易机会 /opportunities（新，登录后默认页）
官网（外链） · 研究终端 /research（已定：降级到用户菜单，不在主导航）
```

导航标签用客户叫法：`结构预警`（现在叫「预警中心」，页面里价格预警/结构预警两个 tab 都保留）。

### 2.3 页面一：交易机会 `/opportunities`（建议作为登录后默认页）

桌面 1440：左主栏（机会流）+ 右栏 320px（纪律与监控）。手机 390：单列，卡片化，底部固定两颗 44px 大按钮。

**页头**：标题「交易机会」；状态行「● 监控中 · 2 本手册 · 3 个交易对 · 数据至 14:35（5m）」；右侧「手册设置」。
**筛选**：手册（全部 / 事件合约 / 永续合约）× 状态（可操作 n / 已排除 n / 历史）× 交易对 chips。

**机会卡 · 事件合约**（效果图卡 A）

```
[事件合约·10 分钟] BTCUSDT·永续·5m   ↗ Higher                 ◔ 剩余 01:24
H2 多头二次进场 · 14:35 收盘 · 标准·3
━━━━━━━━━━━━━━━━━━━━━ (琥珀倒计时条，随窗口耗尽缩短)
┌①排雷 通过──┬②方向一致 通过─┬③周期匹配 10m─┬④保本≤58% 通过────┐
│无铁丝网·无拉锯│ AI 多·结构 多   │5m H2→10 分钟  │付出[100] 到账[180]  │
│本腿 72%     │ 高一档 15m 多   │H2→Higher     │        = 55.6%     │
└────────────┴───────────────┴─────────────┴───────────────────┘
今日 10 分钟档未下单 · 事件合约今日 1/3 · 建议投入 50–100 USDT   [已下单 Higher][放弃][看 K 线]
✓ 提醒已送达：站内通知 · 企业微信 Webhook · 14:35:41（收盘后 41 秒）
```

- 闸门 ④ 的两个输入框就是「抄 App 确认页」：输入即算 `付出 ÷ 到账`，≤58% 变通过、>58% 变排除并提示「超过 58%，再整齐也不做」。空着显示「待输入」。
- 倒计时归零 → 卡片变虚线边框、状态「已过期」、动作收起，只留「查看证据」。
- 点「已下单」→ 卡片变为「已下单 · 14:36 记录 · 这一档今天已锁，到期后请在事件合约页确认结算」，右栏今日计数 +1、该档位锁一格。

**机会卡 · 永续合约**（效果图卡 B）：左侧六项检查清单（日线 AI 同向 / 4h 非铁丝网拉锯 / 出现 H2 / 腿 ≤120% / 止损已定风险 ≤1% / 分批止盈已计划），右侧交易计划表：入场参考（信号棒高点）、初始止损（回调低点）、1R、数量、第一止盈 +1R 平 45%、第二止盈 +1.5–2R 平 30%、余仓跟随 4h 结构、+1R 移保本。数量由后端按「资金 × 风险% ÷ 止损距离」算好。动作：记录入场（填实际成交价）/ 放弃 / 看 4h K 线 / 1h 精细化。

**机会卡 · 持仓跟踪**（效果图卡 C）：记录入场后出现。R 阶梯显示当前 +0.60R，下面是「接下来的提醒」：+1R → 止损移到入场价并平 45%；+1.5–2R → 再平 30%；离场 → 日线 AI 反转或 4h 收盘跌破止损；今日纪律 −0.30% / −2% 停手。动作：记录分批止盈 / 已离场。

**右栏**
1. **今日纪律**：事件合约 今日 1/3（三格槽位）；10 分钟档 已下单 1（锁）；30 分钟 / 1 小时 / 1 天 0/0/0；永续合约 今日 1/3；单日亏损 −0.30% / −2% 停手。满额时顶部横幅「事件合约今日已满 3 单：新机会只记录、不提醒，明天 00:00 恢复」。
2. **下一根收盘**：5m · 10 分钟档 03:40；15m · 30 分钟档 08:40；1h · 1 小时档 23:40；4h · 1 天档 / 永续入场 01:23:40；1d · 永续大方向 09:23:40。——规则卡「只在收盘时评估」的直接体现，客户知道下次什么时候会有动静。
3. **监控状态**：每个交易对一行（正常 · 延迟 8s / 15m 待补洞，永续评估暂停 / 数据延迟，评估暂停）；两本手册的开关；提醒渠道。

**已排除 tab**：一行一条：时间 · 交易对·周期 · 信号 · 排除原因（红字=闸门排除，灰字=不在手册范围）·「证据」。
**历史 tab**：最近 7 天表格（时间 / 手册 / 信号 / 方向 / 结果）。

**状态覆盖**（效果图「状态覆盖」页，都要有独立视觉态）：加载骨架 + 「超过 15 秒会提示比平时慢」；空态「现在没有可操作的机会 · 一天 0–3 单是正常的，空仓也是操作」+ 下一根收盘时间 + 「查看今日已排除」；错误「机会服务暂时连不上 · 行情入库正常但评估在 14:31 后没有更新 · 已评估到的机会都还在」+ 重新加载 + 错误编号；边界：超长交易名、闸门中途失败后后续闸门显示「未评估」、满额与停手横幅。

### 2.4 机会详情（通知深链落点 `/opportunities?event=<id>`）

桌面弹层 960px，两栏。左：**下单前十项检查**逐条打勾/打叉并附证据（如「本腿 412 点 ÷ 前腿 572 点 → 72%」），下方 K 线（复用 `BrooksChart`，按该机会自己的摆动尺度与 `asOf` 重算，高亮收盘确认棒、入场参考虚线、失效位虚线）。右：高一档周期的 Always In / 结构判定 / 市场状态；**「这条提醒是怎么来的」时间线**（收盘 → K 线入库 → 评估完成 → 提醒送达，引擎版本）——让「收盘到收到多久」可追溯；付出 / 到账输入；底部「放弃」「已在 App 下单」。
手机端是全屏层：返回按钮 + 十项检查（证据折到第二行）+ 小 K 线 + 底部两颗大按钮。

### 2.5 页面二：事件合约 `/event-contracts`

交易对选择 + **四档梯子**（10 分钟 / 30 分钟 / 1 小时 / 1 天四列）：

| 档 | 触发源（写在卡头下） | 卡内 |
| --- | --- | --- |
| 10 分钟 | 5m H2/L2 · 顺势 ii · 顺势外包 | 当前候选：Higher · 倒计时；证据一行（信号 / 三处方向 / 腿比）；保本输入 + 「已在 App 下单」；今日此档 0/1 |
| 30 分钟 | 15m H2/L2 · 15m MTR | 观望：等什么信号、下一根收盘时间、高一档状态、最近一次被排除的原因 |
| 1 小时 | 1h MTR · 1h 顺势 H2/L2 | 同上 |
| 1 天 | 4h AI 连续保持 ≥n 根 + 日线不相反 | 状态型：条件成立 / 不成立，已连续几根，每次 4h 收盘复核 |

梯子下方：**信号 → 事件周期对照表**（规则卡那张表，只读，「在手册中查看」）与**今日下单与结算**（时间 / 档位 / 信号 / 投入 / 到账 / 进行中·已确认；「补录 App 里的真实结算」——复用现有事件报价的确认结算能力）。

### 2.6 交易手册抽屉（两页共用，「一次设好」）

从「手册设置」打开，tab 切换事件合约 / 永续合约。分区完全按规则卡的段落：
跟踪范围（交易对 chips、市场固定 USDT 永续、摆动尺度标准·3 只读、只在收盘评估固定开启）→ 跟踪的信号（只读清单，按周期）+ 「4h AI 至少连续几根」→ 排雷（铁丝网 / 拉锯 / 低质量信号 开关；腿阈值输入，默认事件 100 / 永续 120）→ 方向一致与高一档规则 → 下单窗口与门槛（窗口分钟数、保本上限 58%、专用资金、单档投入 %）→ 纪律（每日上限、每档一单、5m 只做 10m）→ 提醒（站内 / 手机 / Webhook 连接状态 / 已排除只记录）。
底部：「恢复默认设置」「保存」。界面文案说「手册默认」，不提「规则卡」——软件用户看到的是手册，不是那份文档。

### 2.7 官网（第二条线）

- **登录页**（终端 `/login`，官网「登录」指向它）改为**双栏**：左 56% 深色品牌面（小黄鸭标识 + 「价格行为与策略研究社区」+「先避风险，再做判断。」+ 三个真实数字：16 类结构信号 / 6 个评估周期 / 2 本交易手册；细同心弧线呼应客户参考图）；右 44% 登录表单：账号、密码（必填红星 + 失焦校验）、《用户协议》勾选、登录、语言切换、「没有账号？申请开通」「忘记密码请联系管理员」。采用**左暗右浅**（客户参考图方向，需新增 `--bv-paper*` 四个浅色 token）；效果图里的**全暗**版留作备选。
- **导航精简**：顶部导航只保留「使用指南」+ 右侧语言 / 登录 / 申请开通；品牌文字改为「价格行为与策略研究社区」。会员套餐 / 研究方法 / 研究演示移出顶部导航（已定：页面与路由保留）。**站内入口核对结果（2026-12-28 查代码）**：研究方法仍有页脚链接、首页首屏标语链接、RISK RUN 小游戏里的「了解研究方法」；研究演示仍有页脚链接、首页「查看研究演示」与场景行链接、指南文章的「继续沿证据阅读」；会员套餐**只有顶栏这一个入口**，所以把它挪到页脚「联系与使用」组，并在申请开通页加一行「先看会员套餐 →」。首屏右侧现有小黄鸭场景与 RISK RUN 小游戏不动。
- 登录成功默认进入 `/opportunities`（已定）；注册保持不开放自助，右栏是「登录 + 申请开通」（已定）。

### 2.8 文案基调

全程「提醒 / 机会 / 候选 / 通过 / 排除 / 观望」，不出现「建议买入」「稳赚」「胜率预测」；卡片脚注固定一句「数值由规则卡计算，不构成投资建议」。这与 `docs/specs/product.md`「研究工具、不自动下单、不做收益承诺」一致。

---

## 3. 架构实现方案

### 3.1 硬原则（沿用你对方案的一贯要求）

1. **解耦 / 高内聚低耦合**：交易机会是独立领域模块 `opportunity`，与结构预警、研究域只通过「共享基础件」和「共享契约」交互；不改结构预警的对外行为。
2. **OCP**：规则卡是数据（手册定义），不是散落的 if。加第三本手册 = 在 `PLAYBOOKS` 注册表加一个对象 + 一个页面 tab，不改评估引擎。
3. **不写死**：阈值（58% / 100% / 120% / 2 分钟 / 3 单 / 1%）全部是手册参数，有默认值，可被用户在手册抽屉里调整；路径、文案走契约与 i18n。
4. **零副作用污染**：需要动到的现有文件逐个列出（§3.12），每个都被现有回归脚本钉住；其余文件零改动，用 `git diff --stat` 核对。
5. **禁用 `setInterval`**：所有周期任务用 `setTimeout` 自调度（跑完再排下一次，句柄可 `clearTimeout`）。
6. **数值后端算、前端只渲染**（沿用 UI spec）：保本胜率、数量、R 倍数、止盈档位都在后端/共享纯函数里算；公式在 `shared/` 只定义一次。

### 3.2 分层与模块边界

```
┌─ shared/src/opportunity/        纯函数 · 零 I/O · server 与 web 共用（包名 biance-vision-brooks，即 shared/）
│   playbooks.ts   PLAYBOOKS 注册表：事件合约手册 / 永续合约手册（规则卡 → 数据）
│   facts.ts       从 BrooksAnalysis 提取 FrameFacts（AI 方向/结构/市场状态/腿比/已确认信号）
│   vetoes.ts      闸门①：铁丝网 / 拉锯 / 腿超比 / 低质量信号 / AI 不明
│   alignment.ts   闸门②：AI · 结构 · 高一档 同向
│   mapping.ts     闸门③：信号 → 事件周期 + 方向（固定表）
│   plan.ts        永续交易计划：数量 / 1R / 止盈档 / 保本；R 倍数与下一提醒
│   gate.ts        闸门④：保本胜率（唯一公式，research/event/calc.ts 反过来引用它）
│   qualify.ts     管线：veto → align → map → gate → window，输出 QualifyReport
│   └ contract 在 shared/src/contract/opportunities.ts（zod：枚举、实体、设置、路径常量）
│
┌─ server/src/opportunities/       I/O 与编排（新目录）
│   models.ts      5 张表（drizzle）        store.ts      读写（幂等插入、计数、状态机）
│   frames.ts      多周期取数 + analyzeBrooks → FrameFacts（asOf 因果）
│   evaluate.ts    一个收盘事件 → 候选信号 → qualify → 机会 / 排除记录
│   worker.ts      setTimeout 自调度：sweep + 过期/失效扫描 + 投递队列
│   lifecycle.ts   active → expired | taken | passed | invalidated | managing | closed
│   notify.ts      文案单点 + 入队 + pg_notify      routes.ts   REST
│
├─ 共享基础件（从结构预警抽出来，两边共用；结构预警改为引用，行为不变）
│   server/src/market/closedFrame.ts   已收盘连续帧的截取 / 缺口 / 不足判定（原 evaluateAlertFrame 的前半段）
│   server/src/market/sweep.ts         目标序列扫描（并发 4、按 latestClosedOpen 判断是否需要评估、缺口修复钩子）
│   server/src/delivery/queue.ts       带租约/退避/版本取消的投递队列循环（原 processAlertDeliveries）
│   server/src/pgListen.ts             LISTEN 连接 + 断线重连（原 listenForStructureAlerts）
│   server/src/structureAlerts/webhook.ts  增加 sendWebhookMessage(setting, {title,text,path})，原 sendWebhook 调它
│
└─ web/src/opportunities/          页面（新目录）+ web/src/nav/registry.ts（导航唯一数据源）
```

**复用而不是复制**：Brooks 引擎 `analyzeBrooks`（`shared/src/analyze.ts:39`）、已收盘判定与窗口常量（`structureAlerts/evaluate.ts:27-83`）、行情读取 `readCandles`（`server/src/market/read.ts:16`）、缺口修复 `Q_BACKFILL`（`server/src/worker.ts:277-281`）、Webhook 配置与发送（`structure_alert_settings` + `webhook.ts:73-123`）、WS 通道 `/ws` 与客户端通知链（`MarketContext` / `alertDelivery.ts` / `notify.ts` 的 `sysNotify`）、K 线组件 `BrooksChart`、事件报价 `/api/event-quotes`（关联下单记录）、会员门禁 `featureAccess`。

### 3.3 引擎事实：规则卡里每个概念在代码里对应什么

| 规则卡概念 | 现有实现（已核实） | 本次要补的 |
| --- | --- | --- |
| H2 / L2 | `detectHL`（`shared/src/signals.ts:69-197`），`ref.entry`=信号棒高/低点，`ref.stop`=本段回调极值，`ref.target`=AB=CD 等距 | 无 |
| ii 突破 / 外包线反转 | `II_BREAKOUT_UP/DOWN`、`OB_REVERSAL_UP/DOWN`（`signals.ts:400-530`） | **顺势过滤**：信号方向 = 同周期 Always In 方向（引擎目前无此过滤） |
| MTR | `MTR_BULL/BEAR`（TLB → 测试 → 起点击穿/强反转棒） | 无 |
| Always In | `analysis.alwaysIn.direction`（`regime.ts:195-233`，同向 ≥4 根才翻转） | 「连续保持 n 根」的游程计数（worker 增量状态） |
| 结构判定 / 多空拉锯 | `summary.trendStructureDirection`（bull/bear/neutral，`swings.ts:187-203`；neutral=ranging=「多空拉锯」） | 无 |
| 铁丝网 | `RegimeType 'barbwire'`（`regime.ts:59-68`，最近 3 根重叠 ≤1.5×最大棒幅且含 doji） | 无 |
| 最近一腿 / 前腿 | `Leg.retracementOfPrev`（`swings.ts:118,155`，相邻两腿幅度比）；H2/L2 的 `ref.entry/stop/target`（`signals.ts:128-145,170-190`） | **按规则卡**：最近一腿 ÷ 前一腿，阈值事件 100% / 永续 120%。⚠ 不能直接取 `summary.lastLeg.retracementOfPrev`：H2 信号棒那一刻回调低点往往还没确认（摆动点要 k=3 根后才成立），`lastLeg` 多半还是趋势腿，比值会偏大而误杀。H/L 信号的量法见 §3.3.1 |
| 高一档周期 | 研究域有固定映射 `EXEC_TF/BACKGROUND_TF`（`services/marketSnapshot.ts:54-55`），**引擎本身单序列** | 多周期 `FrameFacts` 组装 + 对齐判定（因果：各周期只取 `closeTime ≤ 信号收盘时间` 的已收盘 K 线） |
| 保本胜率 | `breakevenWinRate`（`server/src/research/event/calc.ts`）= `stake / totalPayout` | 公式上移到 shared 单一来源 |
| 仓位公式 | `research/perp/calc.ts` 的 `maxPositionByRisk`（风险预算 ÷ 止损距离，步进取整） | 复用其取整；交易计划的止盈档/保本规则是新逻辑 |
| R 倍数 / 移动止损 / 分批止盈 | **无** | `plan.ts` 新写 |

#### 3.3.1 「最近一腿 ÷ 前腿」的精确定义（已定：按规则卡）

- **H2 / L2**（`detectHL`，`shared/src/signals.ts:69-197`）：状态机里 `extreme` 是本轮趋势极值、`stop` 是回调极值、`target = entry + (extreme − stop)`。由此：
  - `extreme = ref.target − ref.entry + ref.stop`（多头空头同一式，由 target 公式反推，不用改引擎）；
  - **最近一腿**（刚走完的回调腿）`= |extreme − ref.stop| = ref.target − ref.entry`；
  - **前腿**（推到极值的那条趋势腿）`= |extreme − prevSwing.price|`，`prevSwing` = `analysis.swings` 里 `confirmIndex ≤ 信号棒索引` 的最近一个反向摆动点（多头取低点、空头取高点）——只用信号棒当时已确认的摆动点，保证因果；
  - `ratio = 最近一腿 ÷ 前腿`；找不到 `prevSwing` → 不判，证据标「腿比不可用」。
- **其他信号**（MTR / ii / 外包 / 状态型）：`ratio = analysis.legs.at(-1).retracementOfPrev`（允许 provisional 腿，取信号棒当根的值）；无值 → 不判。
- 证据同时写入「最近一腿点数 / 前腿点数 / 比值 / 量法」，详情页展示成「本腿 412 点 ÷ 前腿 572 点 = 72%」。
- 引擎信号算法不改（`ENGINE_VERSION` 不变）：以上全部在 `shared/src/opportunity/facts.ts` 里从 `BrooksAnalysis` 派生。

### 3.4 手册定义（数据，不是代码）

```ts
// shared/src/opportunity/playbooks.ts（示意）
export const EVENT_PLAYBOOK: PlaybookDefinition = {
  id: 'event-contract',
  marketTypes: ['usdm_perp'],                       // 已定：默认 USDT 永续，手册可选现货
  swingK: 3,                                        // 规则卡：标准-3，只读
  rules: [                                          // 每条 = 「哪个周期收盘时评估什么」
    { signal: { interval: '5m',  kinds: ['H2','L2'] },            grade: 'main',     requiresTrend: false, higher: '15m', horizon: '10m' },
    { signal: { interval: '5m',  kinds: ['II_BREAKOUT_*','OB_REVERSAL_*'] }, grade: 'main', requiresTrend: true, higher: '15m', horizon: '10m' },
    { signal: { interval: '15m', kinds: ['H2','L2','MTR_*'] },    grade: 'main',     requiresTrend: false, higher: '1h',  horizon: '30m' },
    { signal: { interval: '1h',  kinds: ['MTR_*'] },              grade: 'main',     requiresTrend: false, higher: '1h',  horizon: '1h'  },
    { signal: { interval: '1h',  kinds: ['H2','L2'] },            grade: 'main',     requiresTrend: true,  higher: '1h',  horizon: '1h'  },
    { state:  { interval: '4h',  kind: 'always_in_hold', },       grade: 'state',    higher: '1d',        horizon: '1d'  },   // 连续 ≥n 根且日线不相反
  ],
  vetoes: ['barbwire', 'whipsaw', { id: 'leg_overshoot', maxPct: 100 }, 'low_quality', 'direction_mismatch'],
  validity: { kind: 'window', seconds: 120 },      // 已定：窗口 120 秒；状态型规则不设窗口
  gate: { kind: 'breakeven', maxRate: 0.58 },
  discipline: { maxPerDay: 3, onePerTier: true, timezone: 'Asia/Shanghai' },
  defaults: { funds: 10000, stakePct: [0.5, 1], holdBars: 2 },
};
```

永续手册同构：信号周期 4h（H2/L2 主做；顺势 ii/外包 次做、风险减半）、方向周期 1d、腿阈值 120%、`gate: { kind: 'risk', riskPct: [0.5, 1] }`、`validity: { kind: 'until_invalidated' }`、每日上限 3、单日亏损停手 2%。

### 3.5 评估管线（一次收盘事件）

```
K 线入库（已有：market:ingest）
   │  worker 的 setTimeout tick（≤10s 间隔，跑完再排）
   ▼
sweep：目标序列 = 启用的手册设置 × 交易对 × 该手册涉及的周期（去重）
   │  某 (symbol, marketType, interval) 的最新已收盘 openTime 超过上次评估 → 需要评估
   ▼
frames：按 asOf = 该根收盘时间，取信号周期 + 高一档周期 + 方向周期的已收盘连续帧
   │  每 (openTime, swingK) 只跑一次 analyzeBrooks，转成 FrameFacts
   ▼
候选信号：只取 knownAtIndex === 最后一根（即「这根收盘才确认」）且命中手册跟踪清单的信号
   │  （H1/L1/单独双顶双底/5m 楔形/5m MTR 也列为候选，但固定走「低质量信号」排除）
   ▼
qualify（纯函数）→ QualifyReport { steps[4], passed, vetoes[], outcome, expiresAt }
   │
   ├─ passed=false → 落 opportunities(status='rejected', report 含排除原因)，不提醒
   └─ passed=true  → 纪律检查（今日上限 / 该档已下 / 当日停手）
                        ├─ 命中纪律 → status='active', notified=false, muteReason='daily_limit' …（只记录）
                        └─ 通过 → status='active'，INSERT … ON CONFLICT DO NOTHING，
                                   同事务写投递行（若有 Webhook）+ pg_notify('opportunity_event', id)
```

**因果与幂等**：同结构预警——唯一键 `(owner_id, playbook_id, market_type, symbol, interval, open_time, kind)`；停机恢复时只恢复状态、**不补发超过 LIVE_WINDOW（2 分钟）的旧机会**；缺口走既有 `Q_BACKFILL`，补回来的历史 K 线只更新状态不提醒。

**方向周期 / 高一周期的取法**：信号 K 线 14:35 收盘时，15m/1h/4h/1d 各取 `closeTime ≤ 14:35:00` 的最后一根已收盘 K 线。日线 AI 在 4h 收盘时评估（16:00），取的是前一天收盘的日线。

### 3.6 生命周期

| 状态 | 进入条件 | 离开 |
| --- | --- | --- |
| `rejected` | 任一闸门失败 | 终态（进「已排除」，保留 N 天） |
| `active` | 全部通过且纪律允许；事件合约 `expiresAt = closeTime + 120s` | 用户下单 → `taken`；放弃 → `passed`；窗口到期 → `expired`；状态型条件失效 → `invalidated` |
| `taken`（事件） | 用户记录下单（可带 stake/payout/expiry，关联 `event_quotes`） | 到期后由事件报价结算流程回填结果 |
| `managing`（永续） | 用户记录入场价与数量 | 记录分批止盈（仍 managing）；已离场 → `closed`；收盘跌破止损 / 日线 AI 反转 → 提醒并 `invalidated`（用户仍可手动 `closed`） |
| `closed` | 用户记录离场（带离场价） | 终态；已实现 R 计入当日纪律 |

持仓跟踪提醒由同一 tick 驱动：每根 1h 收盘后对 `managing` 的机会算一次 R，`+1R` 首次跨越 → 提醒「止损移到入场价并平 45%」；`+1.5R/+2R` → 「再平 30%」；4h 收盘 < 止损 或 日线 AI 反向 → 「全部离场」。提醒只基于**收盘价**，不盘中刷（与规则卡「只在收盘时评估」一致）。

### 3.7 调度：全部 `setTimeout`（禁 `setInterval`）

```ts
// shared/src/timer.ts —— server / web 共用
export function createTicker(fn: () => Promise<void> | void, ms: number, opts: { immediate?: boolean; onError?: (e: unknown) => void } = {}) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  const schedule = () => { if (!running) return; timer = setTimeout(async () => { await run(); }, ms); };
  async function run() { try { await fn(); } catch (e) { opts.onError?.(e); } finally { schedule(); } }
  return { start() { if (running) return; running = true; if (opts.immediate) void run(); else schedule(); },
           stop() { running = false; if (timer) clearTimeout(timer); timer = null; },
           isRunning: () => running };
}
```

要点：回调**结束后**才排下一次（不会重入、不会堆积）；`stop()` 可清理；web 侧再包一个 `useTicker(fn, ms)`（卸载时 `stop`）。结构预警 worker 现有的 `setInterval(ticks, 10_000)`（`server/src/structureAlerts/worker.ts:175`）改成 `createTicker`，并在 worker 退出钩子里 `stop()`。机会 worker 与它并列，各自一个 ticker。

### 3.8 数据模型（迁移 `0040_opportunities.sql`）

```sql
opportunity_settings (owner_id, playbook_id, enabled, market_type, symbols jsonb, params jsonb,
                      settings_key text,      -- (marketType, symbols, params) 的规范化哈希：变了就重置评估基线（同结构预警 conditionKey）
                      effective_at bigint, updated_at bigint, PRIMARY KEY (owner_id, playbook_id))
opportunity_periods  (owner_id, playbook_id, market_type, symbol, interval, open_time, status, state jsonb, evaluated_at,
                      PRIMARY KEY (owner_id, playbook_id, market_type, symbol, interval))   -- 增量状态：AI 游程计数等
opportunities        (id, owner_id, playbook_id, market_type, symbol, interval, open_time, close_time, known_at,
                      kind, grade, direction, outcome jsonb, status, expires_at, notified, mute_reason,
                      report jsonb,        -- 四步结果 + 各周期 FrameFacts 快照（证据，可复现）
                      created_at,
                      UNIQUE (owner_id, playbook_id, market_type, symbol, interval, open_time, kind))
opportunity_actions  (id, opportunity_id → opportunities ON DELETE CASCADE, action, payload jsonb, created_at)
opportunity_deliveries (opportunity_id PK → opportunities ON DELETE CASCADE, settings_version, status, attempts, due_at, lease_id)
```

权限沿用分权：`biance_app`（worker/owner）全权；`biance_user`（user-api）对五张表 SELECT/INSERT/UPDATE，授权写在 `server/src/dbGrants.ts`，`pnpm db:grants-check` 钉住。`event_quotes` 增加可空列 `opportunity_id`（下单时关联，结算统计复用现有 `outcomeSource` 语义）。

### 3.9 API（挂在 user-api，`OPPORTUNITY_PATH = '/opportunities'`）

| 方法 路径 | 用途 | 门禁 |
| --- | --- | --- |
| `GET /api/opportunities/playbooks` | 两本手册的定义 + 当前用户的设置与监控状态 | `assertFeatureAccess('opportunities')` |
| `GET /PUT /api/opportunities/playbooks/:id/settings` | 读 / 保存手册参数（zod 校验；`settings_key` 变化 → `effective_at = now`、periods 清空） | 同上 |
| `POST /api/opportunities/playbooks/:id/reset` | 恢复默认（规则卡数值） | 同上 |
| `GET /api/opportunities?status&playbook&symbol&since&limit` | 机会流（含 `meta.discipline` 今日计数、`meta.monitor` 各序列状态）；`since` 供断线补拉 | 同上 |
| `GET /api/opportunities/ladder?symbol=` | 事件合约四档当前态势（候选 / 观望 / 排除原因 / 今日此档） | 同上 |
| `GET /api/opportunities/:id` | 详情（report 全量） | 同上 + 所有权 |
| `POST /api/opportunities/:id/actions` | `{ action: taken / passed / entry / partial_tp / exit, payload }`，状态机校验，非法转移 409 | 同上 + 所有权 |
| `POST /api/opportunities/:id/quote` | 把「已下单」写成一条 `event_quotes`（带 `opportunityId`），复用现有到期结算 | 同上 + 所有权 |

所有请求/响应 schema 在 `shared/src/contract/opportunities.ts`；错误码进 `errors.json` 三语（`errors:selftest`）。

实时：worker `pg_notify('opportunity_event', <id>)` → user-api `pgListen` → 按 owner 推到已有 `/ws`：`{ type: 'opportunity', opportunity }`。客户端 `MarketContext.handleMessage` 增加 `opportunity` 分支（与 `structure_alert` 并列），去重用 `AlertDeliveryTracker` 新 topic `'opportunity'`，toast + 提示音 + `sysNotify({ href: opportunityEventPath(id) })`；断线补拉 `GET /api/opportunities?since=<游标>&status=active`。

### 3.10 提醒文案（单点 `notify.ts`，Webhook / 站内 / 安卓共用）

```
BTCUSDT · 事件合约 10 分钟 · Higher
5m H2 多头二次进场 14:35 收盘，四道闸门全部通过。下单窗口 2 分钟，先在 App 确认页核对保本胜率 ≤58%。
打开：/opportunities?event=<id>
```
永续：`ETHUSDT · 永续合约 · 做多\n4h H2 多头二次进场 12:00 收盘，六项检查通过。入场参考 97,850.0 · 止损 97,210.0 · 1R 0.66% · 风险 1% → 0.154 BTC。`
持仓提醒：`ETHUSDT 永续多单 已到 +1R：按规则把止损移到入场价，并平 45%。`
文案词条在 `opportunities` 命名空间；**不出现**「建议」「必涨」「胜率」。

### 3.11 前端结构

- `web/src/nav/registry.ts`：`NAV_ITEMS` 单一数据源；`Header.tsx` 的 `TABS`、`WorkbenchPage.tsx:364` 的侧栏 JSX、手机导航都改为 `NAV_ITEMS.map(...)`。新增 `nav.eventContracts` / `nav.opportunities` / `nav.research`（用户菜单里的研究终端入口）三语词条（`packages/shared-ui/src/locales/*/common.json`）。
- `web/src/opportunities/`：`OpportunitiesPage.tsx`、`EventContractsPage.tsx`、`OpportunityDetail.tsx`、`PlaybookDrawer.tsx`、`components/`（OpportunityCard / GateStrip / PlanTable / DisciplinePanel / CandleClock / WatchPanel / RejectedList / StatePanels）、`useOpportunities.ts`（列表 + 筛选 + 补拉游标）、`opportunities.css`（新文件，全部 token，不写死色值）。
- 路由在 `web/src/App.tsx` 加两条 lazy 路由 `/opportunities`、`/event-contracts`；详情走 `?event=` 深链（与结构预警 `?event=` 同款）；门禁用 `ResearchGate` 同款模式的 `FeatureGate`（或直接复用 `ResearchGate`，feature 参数化）。
- i18n：新命名空间 `opportunities`（`packages/shared-ui/src/locales/{zh-CN,zh-TW,en-US}/opportunities.json`），`pnpm check:i18n` 要求三语键集合一致，zh-TW 用 `pnpm --filter @biance/shared-ui sync:zh-tw` 生成。

### 3.12 需要改动的现有文件（零改动清单之外的全部）

| 文件 | 改动 | 钉住它的回归 |
| --- | --- | --- |
| `server/src/structureAlerts/worker.ts` | `setInterval` → `createTicker`；sweep 改调共享 `runSeriesSweep` | `pnpm structure:check`、`structure:db-check` |
| `server/src/structureAlerts/evaluate.ts` | 帧截取前半段抽到 `market/closedFrame.ts`，本文件改为调用 | `structure:check` |
| `server/src/structureAlerts/webhook.ts` | 抽出 `sendWebhookMessage`，`sendWebhook` 变薄 | `structure:check`（Webhook 载荷/重试矩阵） |
| `server/src/structureAlerts/live.ts` | 改调共享 `pgListen` | `structure:db-check`（LISTEN 验证） |
| `server/src/worker.ts` | 启动/停止机会 worker；结构预警 worker 传 `stop` | `structure:db-check` |
| `server/src/index.ts` | 注册机会路由、LISTEN 转发到 `/ws` | `opportunities:db-check` |
| `server/src/dbGrants.ts` | 新表授权 | `db:grants-check` |
| `server/src/membership/access.ts` + `shared` 的 `MembershipFeatureAccess` | feature 增加 `'opportunities'`（默认 true） | `membership:check` |
| `server/src/research/event/calc.ts` | `breakevenWinRate` 改为引用 shared 公式 | `research:calc-check` |
| `server/src/models.ts` + 迁移 | `event_quotes.opportunity_id`；新表 | 迁移 |
| `server/src/observability/adminRoutes.ts` | 概览加 `opportunities` 块 | 现有 observability 检查 |
| `web/src/App.tsx` | 两条路由 + 登录后落地目标 | 现有 Shell 测试 |
| `web/src/components/Header.tsx`、`web/src/research/WorkbenchPage.tsx` | 导航改读注册表 | `structure:ui-check`（工作台结构预警入口断言）、`mobile:check` |
| `web/src/market/MarketContext.tsx`、`web/src/types.ts` | WS `opportunity` 分支与类型 | `structure:ui-check`、`mobile-notify-check` |
| `web/src/pages/LoginPage.tsx` + 新 `web/src/styles/auth-split.css` | 双栏登录 | `login:regression`、官网 `terminal.spec` |
| `website/components/Header.tsx`、`website/lib/site.ts` | 导航精简、`loginUrl` 落地页 | `website:browser-check`（需同步改 `website.spec` / `pricing.spec` / `mobile-site.spec`） |
| 22 处 `setInterval` 调用点（§4 T2 清单） | 改 `createTicker` / `useTicker` | 新守卫 `timer:check` |

其余文件（研究流水线、知识库、管理端、行情采集、价格预警、官网其余页面）**零改动**。

### 3.13 风险与对策

| 风险 | 对策 |
| --- | --- |
| 客户把「机会」理解为「买卖建议」 | 文案只说候选/通过/排除；详情页附「这条提醒是怎么来的」证据链；页脚免责 |
| 多周期取数的因果错误（未来函数） | `frames.ts` 只取 `closeTime ≤ asOf`；`opportunities:check` 用回放 fixture 断言高一档取到的是哪一根 |
| 评估风暴：3 个交易对 × 2 本手册 × 5 个周期 | 帧按 `(openTime, swingK)` 缓存，一个收盘事件各周期只算一次；sweep 只在 `openTime` 推进时评估 |
| 与结构预警重复提醒 | 机会提醒与结构预警是两条通道；手册页提供「同时保留/关闭同交易对的结构预警规则」的提示，不替用户改规则 |
| 安卓深链新路径 | `showNotificationForPath` 接受站内相对路径；上线前用 APK v0.1.4 真机验证 `/opportunities?event=` 能直达（见 `docs/references/mobile-android-qa.md`） |
| 抽基础件时改坏结构预警 | 先抽后用，`structure:check` / `structure:db-check` / `structure:ui-check` 三道全绿才进入下一步 |

---

## 4. 分步任务 spec 清单

执行约定：**逐个任务提交**，每个任务结束必须满足它的「验收」里列出的命令与断言；涉及现有模块的任务，`git diff --stat` 只允许出现该任务「涉及文件」里的路径（零污染核对）。规模：S ≤ 半天，M ≈ 1 天，L ≈ 2–3 天。

依赖图：
```
T0 ─ T1 ─ T2 ─┬─ T3 ─ T4 ─┬─ T6 ─ T7 ─ T8 ─ T9 ─ T10 ─┬─ T12 ─ T13 ─ T14 ─ T15 ─ T16 ─ T18
              └─ T5 ───────┘                            └─ T11 ───────────────┘
                                                       T17（官网，可并行，依赖 T11 的落地页决策）
```

### 阶段 0 · 立项与守卫

**T0 · 正式 spec（已由方案侧完成，2026-12-28）**
- 已做：`docs/specs/trading-opportunities.md`（七段式，状态 `planned`，已写入 §1.5 的全部决策）；`docs/specs/README.md` 索引加行；`docs/specs/product.md` 增「交易机会」一节。
- 执行 agent 的职责：每完成一个任务，把 spec 里对应的「验收用例」逐条核对后勾上；实现偏离 spec 时**先改 spec 再改代码**；状态只在满足 README 的升级条件时前进（planned → partial → implemented）。
- 随后续任务补的小节：`docs/specs/api-storage.md` 加「机会」实体与端点（T7 完成时）；`docs/specs/ui.md` 加「交易机会」布局与状态（T12–T14 完成时）。
- 验收：三份 spec 的「验收用例」能逐条对应 §1.2 / §1.3 的规则行。

**T1 · `setInterval` 禁用守卫（S）**
- 目标：新增 `scripts/check-no-setinterval.ts`（仿 `scripts/check-i18n.ts` 的写法）：扫描 `server/src web/src shared/src packages/*/src website/app website/components website/lib scripts`，命中 `setInterval(` 即失败；排除注释与变量名（如 `setIntervalState(` 不算，要求后面紧跟 `(` 且前面不是标识符字符）。`package.json` 加 `"timer:check": "tsx scripts/check-no-setinterval.ts"`；接入 `.github/workflows/ci.yml` 与 `scripts/release-gate.ts`（放在 typecheck 之后）。
- 验收：`pnpm timer:check` 在 T2 完成前失败并列出 22 处；给一个临时 fixture 文件含 `setInterval(()=>{},1)` 时报错、含 `const setIntervalValue = useState()` 时不报错。

**T2 · `createTicker` 与 22 处存量替换（M）**
- 目标：`shared/src/timer.ts` 新增 `createTicker`（§3.7）；`web/src/hooks/useTicker.ts`（或放入 `packages/shared-ui`）新增 `useTicker(fn, ms, { enabled })`，卸载/`enabled` 变化时 `stop()`。替换全部存量：
  - server（11 处）：`users.ts:179`、`index.ts:233/249/873`、`geoblock.ts:137/179`、`research/runs/routes.ts:565`、`observability/metrics.ts:84`、`observability/diagnosticSink.ts:164`、`structureAlerts/worker.ts:175`、`knowledge/jobs.ts:33`
  - web（9 处）：`research/ResearchPage.tsx:285/291`、`research/WorkbenchPage.tsx:215`、`research/ResearchResult.tsx:84`、`research/useResearchRun.ts:273`、`admin/knowledge/hooks/useDocPolling.ts:58`、`components/Header.tsx:121`、`market/MarketContext.tsx:240`、`pages/StructureAlerts.tsx:188`
  - 其他（2 处）：`packages/shared-ui/src/telemetry/index.ts:156`（含 `:42` 的类型标注）、`scripts/membership-load.ts:134`
  - server 进程的每个 ticker 都在退出钩子（SIGTERM/SIGINT）里 `stop()`；worker 优雅退出等待在跑的一轮结束。
- 验收：`pnpm timer:check` 通过；`pnpm typecheck`；`pnpm structure:check && pnpm structure:db-check && pnpm mobile:check` 全绿（轮询/刷新行为不变）；手动验证：`Header` 的时钟每秒走、卸载后不再触发（测试里用 fake timers 断言 `clearTimeout` 被调用）。

### 阶段 1 · 纯函数层（零 I/O，全部可单测）

**T3 · 契约与公式单一来源（M）**
- 目标：`shared/src/contract/opportunities.ts`：`PlaybookId`、`OpportunityStatus`、`GateId`、`VetoId`、`OpportunityKind`、`OPPORTUNITY_PATH='/opportunities'`、`opportunityEventPath(id)`、`OpportunitySchema`、`QualifyReportSchema`、`PlaybookSettingsSchema`、各 action 的 input schema（`.strict()`）；经 `shared/src/contract/index.ts` 导出。`shared/src/opportunity/gate.ts`：`breakevenWinRate(stake, totalPayout)`，`server/src/research/event/calc.ts` 改为引用（删掉本地重复定义）。
- 验收：`pnpm typecheck`；`pnpm research:calc-check` 仍通过（锚点数值不变：stake=100、totalPayout=180 → 55.6%）；`research:calc-check` 新增一条断言「事件合约手册门槛 0.58 的判定结果与公式一致」。

**T4 · 手册定义、事实提取、评估管线与回放测试（L）**
- 目标：`shared/src/opportunity/` 的 `playbooks.ts`（§3.4，两本手册）、`facts.ts`（`toFrameFacts(analysis, interval)`：AI 方向与持续根数、结构方向、`regime`、腿比〔相邻腿比 + 同向腿比两个值〕、本根收盘确认的信号及 `ref`）、`vetoes.ts`、`alignment.ts`、`mapping.ts`（信号→周期固定表 + 「顺势」判定）、`plan.ts`（数量 = 资金×风险% ÷ |entry−stop|，按 step 向下取整；1R；止盈 1R 平 45%、1.5–2R 平 30%；保本规则；`rMultiple`；`nextReminder`）、`qualify.ts`（管线，输出 `QualifyReport`，每一步带证据字段）。新增 `scripts/opportunities-check.ts`（`tsx --test`，`pnpm opportunities:check`）。
- 验收（都要在 `opportunities:check` 里有断言）：
  1. 四道闸门各自单独失败 → `passed=false` 且 `vetoes[0].id` 正确、后续闸门标「未评估」；
  2. 全部通过 → `outcome = { horizon:'10m', side:'Higher' }`（5m H2）与 `{ horizon:'30m', side:'Lower' }`（15m L2）；映射表五行逐一断言；
  3. 顺势过滤：AI 空头时的 `II_BREAKOUT_UP` 被排除，AI 多头时通过；
  4. 腿比（§3.3.1）：H2/L2 用 `pullback = ref.target − ref.entry`、`prevTrend = |extreme − prevSwing.price|`（`extreme = ref.target − ref.entry + ref.stop`）计算，阈值事件 100% / 永续 120% 两侧边界（99.9% 过、100.1% 排除）；**必须有断言钉住陷阱**：同一根 H2 信号棒上 `summary.lastLeg.retracementOfPrev` 可能量的是趋势腿而非回调腿，判定值不得取它；非 H/L 信号用 `legs.at(-1).retracementOfPrev`；无值 → 不排除且证据标「腿比不可用」；
  5. 状态型规则：4h AI 连续 2 根且日线不相反 → `1d` 候选；连续 1 根或日线相反 → 不成立；
  6. 永续计划：entry 97850 / stop 97210 / 资金 10000 / 风险 1% / step 0.001 → 数量 0.154、1R 640、止盈价 98490 与 98810–99130；
  7. 窗口：`expiresAt = closeTime + 120000`，状态型规则 `expiresAt = null`；
  8. R 跟踪：entry 3412.6 / stop 3365.2 / 现价 3441.0 → +0.60R，下一提醒为「+1R 移保本」；
  9. 因果：给定 `asOf`，高一档帧取到的 `closeTime ≤ asOf`，且不是未收盘那根（用 `analyzeBrooks` 的 `asOf` 入口保证）。
  - fixture 生成沿用 `scripts/structure-alerts-check.ts` 的 `trendingWalk(seed)` 思路：确定性随机游走，为每个场景找一个能让真实引擎产出目标信号的种子。

### 阶段 2 · 共享基础件抽取（结构预警零行为变化）

**T5 · 抽取五个基础件（M）**
- 目标与涉及文件：
  1. `server/src/market/closedFrame.ts` ← `structureAlerts/evaluate.ts:31-83` 的帧截取（waiting_close / waiting_gap / insufficient_data / 连续窗口）；
  2. `server/src/market/sweep.ts` ← `structureAlerts/worker.ts:21-156` 的目标序列扫描（并发 4、`latestClosedOpen` 判断、缺口修复钩子）；
  3. `server/src/delivery/queue.ts` ← `processAlertDeliveries`（`webhook.ts:146-178`）的租约/退避/版本取消循环，表访问通过适配器注入；
  4. `server/src/pgListen.ts` ← `structureAlerts/live.ts:6-30`；
  5. `sendWebhookMessage(setting, { title, text, path })` ← `webhook.ts:73-123`，`sendWebhook` 改为组装文案后调它。
  结构预警五个文件改为引用基础件，删掉被抽走的实现。
- 验收：`pnpm structure:check && pnpm structure:db-check && pnpm structure:ui-check` 全绿且**不修改任何断言**；`git diff --stat` 只含上述新文件与结构预警的五个文件。

### 阶段 3 · 服务端

**T6 · 数据模型、迁移与授权（S）**
- 目标：`server/src/opportunities/models.ts`（五张表，§3.8）；迁移 `server/drizzle/0040_opportunities.sql`；`event_quotes` 加可空 `opportunity_id` + 索引；`server/src/dbGrants.ts` 授权（`biance_user` SELECT/INSERT/UPDATE，`biance_app` 全权）。
- 验收：隔离库迁移成功；`pnpm db:grants-check` 通过并包含新表；`biance_user` 对 `opportunity_settings` 可以 UPSERT、对 `opportunities` 不能 DELETE（按分权自测的写法断言）。

**T7 · store、routes、门禁与 DB 集成测试（L）**
- 目标：`opportunities/store.ts`（设置读写、`settings_key` 变化重置基线、幂等插入、列表 + `since` 游标、状态机 `transition()`、今日计数、ladder 查询）；`opportunities/routes.ts`（§3.9 全部端点，`registerOpportunityRoutes(app, requireSession)`，在 `server/src/index.ts:708` 旁挂载）；`MembershipFeature` 增 `'opportunities'`，套餐配置缺省 true；新增 `scripts/opportunities-db-check.ts`（`pnpm opportunities:db-check`，仿 `structure-alerts-db-check.ts`：隔离库 + 真实路由 + 固定会话）。
- 验收（db-check 断言）：401；手册设置读/写/重置；改参数 → `effective_at` 更新、periods 清空；所有权隔离（B 看不到 A 的机会）；非法状态转移 409（`rejected → taken`）；`ladder` 返回四档；`meta.discipline` 计数随 `taken` 动作变化；无 `opportunities` 特性的套餐 → 403 `feature_unavailable`。

**T8 · 机会 worker（setTimeout 自调度）与评估落库（L）**
- 目标：`opportunities/frames.ts`（多周期取数 → `toFrameFacts`，帧缓存键 `(openTime, swingK)`）；`opportunities/evaluate.ts`（§3.5 管线，调 `qualify`）；`opportunities/worker.ts`（`startOpportunityWorker({ ingest, repair })` 返回 `{ stop }`：一个 `createTicker`，每轮 `runSeriesSweep` → 评估 → 过期/失效扫描 → `runDeliveryQueue`）；`server/src/worker.ts` 启动并在退出时 `stop()`；`observability/adminRoutes.ts` 概览增加 `opportunities` 块（24h 机会/排除数、收盘到机会的平均/最大延迟、序列状态计数、待投递/失败）。
- 验收（db-check 扩展）：同一收盘重复 sweep 只落一条；两本手册对同一 (symbol, interval) 共用一次引擎计算（帧缓存命中断言）；缺口 → `Q_BACKFILL` 单例键 → 补回后恢复且不补发超过 2 分钟的旧机会；纪律满额时机会 `notified=false, muteReason='daily_limit'`；worker `stop()` 后不再有写入（用 fake clock 断言）。

**T9 · 生命周期与持仓跟踪（M）**
- 目标：`opportunities/lifecycle.ts`：事件机会过期扫描（`expiresAt < now` → `expired`）；永续 `active` 的失效判定（信号周期收盘价穿过 `ref.stop` 或方向周期 AI 反向 → `invalidated`）；`managing` 的 R 跟踪（每根 1h 收盘算一次，跨越 +1R / +1.5R / +2R 各只提醒一次；4h 收盘 < 止损 或 日线 AI 反向 → 离场提醒）；日切按手册时区，跨日后纪律计数清零。
- 验收（db-check）：过期后状态与列表归属正确；`managing` 的三条提醒各只触发一次（重复收盘不重复提醒）；`closed` 动作带离场价 → 已实现 R 写入 → 当日已实现亏损 ≥2% 时新机会被静默。

**T10 · 推送链路（M）**
- 目标：`opportunities/notify.ts`（§3.10 文案单点，三语词条）；同事务写 `opportunity_deliveries` + `pg_notify('opportunity_event', id)`；`pgListen` → `/ws` `{ type:'opportunity', opportunity }`；Webhook 走 `sendWebhookMessage`，深链 `BV_STRUCTURE_ALERT_ORIGIN + opportunityEventPath(id)`（同一环境变量，不改名）。
- 验收：db-check 用 LISTEN 收到事件并校验 payload；Webhook 三家 provider 的载荷与结构预警同一形状（title/text + 链接）；投递失败 60s/180s 退避、3 次后 failed、设置版本变化后取消。

### 阶段 4 · 前端

**T11 · 导航注册表、路由与落地页（M）**
- 目标：`web/src/nav/registry.ts`（`NAV_ITEMS`：id / to / labelKey / order / visible? / external?）；`Header.tsx`、`WorkbenchPage.tsx:364`、手机导航改为读注册表；`App.tsx` 加 `/opportunities`、`/event-contracts` 两条 lazy 路由（`ErrorBoundary` + `Suspense` 同现有写法）；登录成功与 `website/lib/site.ts` 的 `loginUrl` 落地页改为 `/opportunities`（已定：研究对话降级）；研究终端入口移到 Header 右侧的用户菜单（现有用户下拉里加一项），不在主导航。导航里**没有**「重要新闻」。
- 验收：`pnpm check:i18n`（新增 `nav.eventContracts` / `nav.opportunities` 三语）；`pnpm structure:ui-check` 的工作台「结构预警」入口断言仍通过；`pnpm mobile:check`（320/390 宽顶栏不溢出）；未登录访问 `/opportunities` 落到登录并保留 `returnTo`。

**T12 · 交易机会页与详情（L）**
- 目标：`web/src/opportunities/OpportunitiesPage.tsx` + 组件（§2.3）+ `useOpportunities.ts`（列表 / 筛选 / `since` 补拉 / 40s 兜底刷新用 `useTicker`）+ `opportunities.css`；`OpportunityDetail.tsx`（§2.4，`?event=` 深链，`BrooksChart` 按机会的 `swingK` 与 `asOf=closeTime` 重算，复用 `StructureAlertDetail.tsx` 的取数方式）；`MarketContext` 增加 `opportunity` 分支（去重 topic `'opportunity'`、toast、`beep`、`sysNotify` 深链）与断线补拉。
- 验收：见 T16 的浏览器脚本；代码级：保本胜率不由前端计算（调用后端 `gate` 结果或共享纯函数，二者只能存在一处）；`CountUp`/数值动画禁用（沿用既有纪律：数据值不做动画）；倒计时用 `useTicker`。

**T13 · 事件合约页（M）**
- 目标：`EventContractsPage.tsx`：交易对选择、四档梯子（数据来自 `GET /ladder`）、对照表（来自手册定义，只读）、「今日下单与结算」（关联 `event_quotes`，复用现有「确认结算」三选按钮）。手机端四档改纵向卡片。
- 验收：梯子四列在 1440 不换行、在 390 纵向排列；「已在 App 下单」→ 调 `POST /:id/actions` 再 `POST /:id/quote`（可选）→ 该档锁定；对照表内容与 `PLAYBOOKS['event-contract']` 一致（不手写第二份）。

**T14 · 交易手册抽屉（M）**
- 目标：`PlaybookDrawer.tsx`（§2.6）：两本手册 tab；只读区来自手册定义；可编辑区用 `PlaybookSettingsSchema` 校验，**必填红星 + 失焦校验 + 人话提示 + 提交时汇总并聚焦第一个错误**（用户表单红线）；「恢复默认设置」调 `/reset`；界面文案用「手册默认」，不出现「规则卡」「打印」。
- 验收：空值/越界值的错误文案逐条可见（腿阈值 50–200、保本上限 50–70、投入 0.5–1）；保存成功后提示「从下一根 K 线收盘起生效」；抽屉支持 Escape、焦点约束与返回（沿用工作台抽屉的既有做法）。

**T15 · i18n（S）**
- 目标：`opportunities` 命名空间三语 JSON；`nav.*` 三语；Webhook 文案三语；`pnpm --filter @biance/shared-ui sync:zh-tw` 生成繁体。
- 验收：`pnpm check:i18n`、`pnpm errors:selftest` 通过；`web/src/opportunities` 下无中文字面量。

**T16 · 浏览器验收脚本（M）**
- 目标：`scripts/qa/opportunities-ui.mjs`（Chromium + 受控接口 + `routeWebSocket`，仿 `scripts/qa/structure-alerts-ui.mjs`），`pnpm opportunities:ui-check`，接入 CI。
- 验收（脚本内断言）：1440 与 390 两个视口无横向溢出；筛选三组各自生效；闸门四态渲染；保本输入 100/180 → 通过、100/150 → 排除文案；倒计时归零 → 过期态；「已下单」→ 纪律计数 +1、该档锁定、动作消失；满额横幅与停手横幅出现条件；空 / 错误 / 加载三态各自可达；WS 推送 → toast + `window.Notification`（去重，同 id 最多一次）+ 深链路径；断线后 `since` 补拉；详情深链打开后 K 线 `asOf` 等于机会的 `closeTime`。

### 阶段 5 · 官网与发版

**T17 · 官网导航精简 + 双栏登录（M，决策已定：研究降级 / 不开放注册 / 页面保留）**
- 目标：`website/components/Header.tsx:61-66` 的 `nav` 只留 `guides`，右侧语言 / 登录 / 申请开通，品牌文字「价格行为与策略研究社区」；`website/lib/site.ts` 的 `loginUrl` 落地页；`web/src/pages/LoginPage.tsx` 改双栏（左 `AuthCanvas`/`AuthFx` 品牌面，右表单），新样式文件 `web/src/styles/auth-split.css`，浅色面用新增 token `--bv-paper/--bv-paper-text/--bv-paper-muted/--bv-paper-line`（进 `packages/brand/tokens.css`）；会员套餐 / 研究方法 / 研究演示的页面与路由保留，顶部导航不再链接它们；站内入口按 §2.7 的核对结果处理：`website/components/Footer.tsx` 的「联系与使用」组新增「会员套餐」链接（放在「申请开通」旁边），`website/lib/pages.tsx` 的 `ContactPage` 加「先看会员套餐 →」链接；研究方法、研究演示现有的页脚与首页链接不动。登录右栏采用左暗右浅（`--bv-paper*`）。同步更新 `website/tests/browser/website.spec.ts`（"View research demo" 链接断言）、`pricing.spec.ts`、`mobile-site.spec.ts:99`（登录链接）。
- 验收：`pnpm website:check && pnpm website:browser-check`；`pnpm login:regression`；登录页在 320 宽单列、≥1024 双列；浅色面文字对比度 ≥ 4.5:1（用 audit 或手工核对 `--bv-paper-muted` 对 `--bv-paper`）。

**T18 · 发版与生产验收（S）**
- 目标：版本号（建议 v0.30.0）；`docs/specs/*` 状态 planned → implemented（逐条核对验收用例后再改）；`docs/user-manual-v3.md` 增「交易机会」章节；release notes；部署顺序 **migrate → 角色同步 → 起 user-api 与 worker**（`deploy/vps/release.sh`）。
- 验收（生产，真实账号）：保存手册 → 等一根 5m 收盘（≤90s）→ 交易机会页出现机会或排除记录 → Webhook 收到（含深链）→ 安卓 APK v0.1.4 点击通知直达 `/opportunities?event=` → 「已下单」后事件合约页该档锁定 → 管理端监控概览出现 `opportunities` 块。把结果记入 `docs/releases/`。

---

## 5. 不做什么（本轮明确排除）

- 不自动下单、不接交易账户、不抓取事件合约报价（官方无 API）、不做胜率预测或收益承诺。
- 不做「打印规则卡」之类功能：规则文档标题下的「打印版 · 贴电脑旁专用」只是备注，不是需求。
- 不删除研究对话（已定：降级，以后逐步淡化）；不下线官网被移出顶部导航的页面（已定：保留，站内入口在页脚）；不做「重要新闻」（已定：不需要）；不开放自助注册（已定）。
- 不改 Brooks 引擎的信号算法（H2/L2/ii/外包/MTR 的识别逻辑保持 `ENGINE_VERSION 2.0.0`）；只在外围加「顺势」「腿比阈值」「多周期对齐」。
- 结构预警的对外行为、API、文案一律不变。

---

## 6. 交给其他 agent 执行的交接说明

### 6.1 能不能直接交接

可以。本文与 `docs/specs/trading-opportunities.md` 就是写给「不看对话上下文」的执行者的：每个任务都有目标、涉及文件、要点、可执行的验收命令与断言；执行者需要的额外背景在 §3.3（引擎事实，带行号与陷阱）和 §3.12（允许改动的现有文件清单）。

### 6.2 派发单位与顺序

- 默认**一次派一个 T 编号**（§6.3 的提示词），按 §4 的依赖图顺序推进，每个任务回来验收后再派下一个。如果想一个会话逐步做完，用 §6.4 的开场提示词——它强制「一个任务 → 汇报 → 停下等验收」，并且一个任务一个提交，上下文丢了也能靠 git log 接上。
- 可并行的只有两处：T3（shared 纯函数）与 T5（server 基础件抽取）互不相干，可以同时派给两个会话；T17（官网）可以与阶段 3 并行，但它与 T12 都挨着登录/落地页逻辑，稳妥起见排在 T12 之后。
- 同一批文件不要开两个会话同时改（这个仓库此前出过并行会话互相覆盖）。

### 6.3 每个任务的派发提示词（直接复制，替换 `<n>`）

```
你在 biance-vision 仓库（pnpm monorepo）。执行 docs/trading-opportunities-plan.md 的任务 T<n>。
先读：该文档的 §0、§1.5、§3.1、§3.3（含 3.3.1）、§3.7、§3.12、§4 中 T<n> 全文，以及 docs/specs/trading-opportunities.md。
硬约束：
1. 只改 T<n>「涉及文件」里列出的路径；结束前跑 git diff --stat 核对，多出来的文件要么撤回，要么在报告里逐个说明原因。
2. 全项目禁止 setInterval（§3.7）；周期任务一律 createTicker / useTicker。
3. 验收不许用 mock 或编造数据糊弄：T<n> 列出的验收命令必须真实跑通并把输出贴进报告；跑不了的（例如需要本机 PostgreSQL / MinIO 前置条件）如实写「未跑 + 原因」，不许写「应该能过」。
4. 不顺手重构，不改与 T<n> 无关的行为；发现 spec 与代码现状冲突时停下来，在报告里列出冲突点，等确认。
5. 遵守仓库既有纪律：用户可见文案三语齐全（pnpm check:i18n）；必填字段红星 + 前端校验 + 人话提示；数值后端算、前端只渲染；数据值不做动画。
交付：改动文件清单、每条验收命令的真实输出、git diff --stat、未解决问题。不要提交，不要推送。
```

### 6.4 一个会话逐步做完的开场提示词（直接复制）

```
你是 biance-vision 仓库（pnpm monorepo：server / web / shared / packages / website）的实现工程师。目标：按 docs/trading-opportunities-plan.md 的任务清单，从 T1 到 T18 逐个实现「交易机会」功能（事件合约 + 永续合约两本交易手册），每个任务做完停下等我验收。全程用中文。

一、先读这些，读完再动手（按顺序）
1. docs/trading-opportunities-plan.md 全文。重点：§1.5 已确定决策、§3.1 硬原则、§3.3（含 3.3.1 腿比量法）、§3.7 调度、§3.12 允许改动的文件、§4 任务清单、§6 交接说明。
2. docs/specs/trading-opportunities.md（正式 spec，实现以它为准）和 docs/specs/README.md（七段约定与状态流转）。
3. 做到对应任务时再读：docs/specs/brooks-engine.md、event-contracts.md、perpetual.md、api-storage.md，以及 ui.md 的「Brooks 多条件预警」一节。
4. UI 任务（T12–T14、T17）动手前看效果图（演示数据，不是真实行情）：~/Documents/duckstrat/原型-交易机会/V1 交易机会-可交互原型.html、同目录的 V1 交易机会-无限画布.html 与 design-system/duckstrat-terminal.md。
5. 改 shared/src 里与引擎相关的代码前，先读 .agents/skills/brooks-market-engine/SKILL.md。
6. 本机环境看仓库根的 LOCAL_NOTES.md（本地文件，不入库）。已知事实：数据库类验收（structure:db-check、opportunities:db-check 等）需要 127.0.0.1:5434 上有 PostgreSQL，并预建 biance_app、biance_user 两个角色；测试脚本会自己建隔离库。宿主 3200 端口常年被既有容器占用，本地起服务不要用它。

二、开工第一步
1. 从 main 新建分支 feat/trading-opportunities。
2. 工作区里有 4 个未提交的文档改动（docs/trading-opportunities-plan.md、docs/specs/trading-opportunities.md、docs/specs/README.md、docs/specs/product.md），先把它们作为第一个提交，提交信息：docs: 交易机会方案与正式 spec。
3. 用不超过 15 行回复我三件事：你对整体方案的理解、你的任务顺序、本机是否满足第 6 条的数据库前置条件（不满足写缺什么）。然后直接开始 T1，不用等我回复。

三、每个任务的闭环（T0 已完成；按依赖顺序 T1→T2→T3→T4→T5→T6→…→T18）
1. 读 T<n> 全文和它涉及文件的现状，用 3–5 行说明打算怎么改（不用等我确认）。
2. 实现。
3. 跑 pnpm typecheck，再真实运行 T<n>「验收」里列出的每一条命令和断言。
4. 跑 git diff --stat，逐个核对改动是否都在 T<n> 的涉及文件（或方案 §3.12 清单）里。
5. 在分支上提交一个 commit（一个任务一个提交；信息沿用仓库风格，如 feat(opportunities): …；不要 push）。
6. 按第四节的格式汇报，然后停下，等我说「通过，继续」再做下一个任务。我说「通过」之前不要开始下一个任务。

四、汇报格式（每个任务一份）
任务 T<n> 报告
- 改动文件：贴 git diff --stat 的输出
- 实现要点：3–6 行
- 验收：逐条列 T<n> 的验收项，每条写命令和关键输出；没跑的写「未跑 + 原因」
- 与 spec / 方案的偏离、未解决的问题（没有就写「无」）
- 提交：commit hash 与提交信息
最后一行写：等待验收，通过请回复「通过，继续 T<n+1>」。

五、硬约束（违反任何一条，这个任务算失败）
1. 全项目禁止 setInterval，任何新代码也一样。周期任务只用 createTicker（T2 会建好，写法见方案 §3.7）或 web 端的 useTicker。
2. 只改 T<n> 涉及的文件。确实需要动清单外的文件时，停下来说明原因，等我同意。
3. 验收不许用 mock、假数据或「应该能过」糊弄：命令要真实运行，输出要贴出来；环境不满足就如实写未跑并说明缺什么。测试 fixture 可以用确定性生成的数据（沿用 scripts/structure-alerts-check.ts 的 trendingWalk 思路），但断言必须跑真实代码路径。
4. 不改 Brooks 引擎的信号算法（ENGINE_VERSION 保持 2.0.0），不改结构预警已有的断言和对外行为（API、文案、推送）。
5. 不顺手重构，不改与当前任务无关的行为；不删研究对话，不做「重要新闻」，不开放自助注册。
6. 遇到下列情况立即停下汇报，不要自己拍板：spec 与代码现状冲突；方案有遗漏或自相矛盾；某个验收项无法实现；需要改数据库分权或部署脚本。
7. 不 push、不打 tag、不部署、不操作线上服务器；不要对既有的 biance-vision 容器栈执行 docker compose up / down。

六、仓库既有纪律（CI 和验收都会查）
- 用户可见文案三语齐全（zh-CN / zh-TW / en-US；pnpm check:i18n；繁体可用 pnpm --filter @biance/shared-ui sync:zh-tw 生成），代码里不写中文字面量。
- 表单必填项：红星 + 前端校验 + 人话提示；不静默禁用按钮，不把后端原始校验 JSON 直接透给用户。
- 数值由后端或共享纯函数计算，前端只渲染；数据值不做动画。
- 新错误码进三语 errors.json（pnpm errors:selftest）；样式只用 tokens.css 的变量，不写死色值；新样式放独立文件。
- 新增的检查脚本要同时接进 .github/workflows/ci.yml 和 scripts/release-gate.ts。

七、已经拍板的决策（不要再问，也不要改）
下单窗口 = 收盘后 120 秒；4h Always In 连续 2 根算「保持」；腿比按规则卡「最近一腿 ÷ 前腿」（事件合约上限 100%，永续 120%，量法见方案 §3.3.1）；1 天档是状态型、不设窗口；日切按 UTC+8；研究对话降级（登录默认页改为 /opportunities，入口进用户菜单，功能与回归脚本全部保留）；不做重要新闻；不开放自助注册；官网的会员套餐 / 研究方法 / 研究演示只移出顶部导航、页面保留，会员套餐的入口挪到页脚和申请开通页；交易机会登录即可用，门禁走 featureAccess('opportunities')；提醒沿用结构预警的 Webhook 配置；事件合约默认盯 USDT 永续。

八、长会话提醒
每个任务都已提交，所以上下文被压缩后，用 git log 和方案 §4 重新定位到「最后一个通过验收的任务」，不要凭记忆继续。
```

### 6.5 每个任务回来后的验收（由你或方案侧做）

只看三样，三样都过再派下一个：
1. `git diff --stat` 是否只含该任务允许的文件；
2. 验收命令的输出是否真实、是否覆盖 T<n> 列出的每一条断言；
3. 声称的行为变化是否有断言钉住（没有断言的行为不算完成）。
