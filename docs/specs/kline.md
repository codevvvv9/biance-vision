# Spec：K 线图表外壳（kline）

> 状态：partial
>
> 来源：2026-12-31 用户要求「项目中所有 K 线右上角可放大（太小看不清），并考虑 K 线如何显示更优雅；先出 UI 设计稿」；设计稿 V1 后用户拍板「全按推荐」；2026-01-01 实现并提交（`77678b1`，分支 `feat/trading-opportunities`），`pnpm release:gate` 34 步全过。视觉与交互规则同时写在 `docs/ui-style-guide.md` §8.1，两处以本 spec 为行为依据、以风格指南为视觉依据，冲突时先修 spec。

> 剩余范围（待办，未排期，2027-01-01 向用户交底后记入）：**A 放大态切换周期**、**B 手机端点图即放大**、**C Brooks 图成交量副图**。三项都尚未动工；A 需要用户先拍板产品规则（见「流程 › 后续升级 A」的待定项）。建议实施顺序 B → C → A（B、C 不依赖产品决策，A 依赖）。实施任一项前先读「klinecharts 画布尺寸三坑」。

## 目标

全站六处 K 线共用一个外壳（`ChartFrame`）：任何一处的 K 线都能右上角一键放大看清，放大前后是同一张图（同一实例、同一段行情、同一滚动位置）；画布内干净（没有默认多行读数块、没有水印、没有左对齐长文字），读数进图例行、图例进脚注；加载 / 出错 / 无数据内外同一套面。klinecharts（9.8.12，Canvas）在 Chrome 下的画布尺寸缺陷在外壳里根治，页面不绕开外壳自己 `init()`。

本领域只管「怎么把图画清楚」；画什么（信号、参考线、Always In）由各业务页传数据，Brooks 标注避让规则见 `docs/specs/brooks-engine.md`。

## 已确定决策

- **放大 = 页内专注浮层，不是原生 Fullscreen API**（iOS Safari 不支持元素全屏，且原生全屏会丢站点外壳）。浮层 `createPortal` 到 `document.body`，`position: fixed; inset: 0`，层级 130（在弹层 61 / 工作台抽屉 115 / 工作台弹层 120 之上，Toast 之下），只切 `visibility`，不经过 `display: none`。
- **放大时搬图表，不重建**：图表挂载节点（`host` div）只创建一次，`useLayoutEffect` 在内嵌槽与浮层槽之间搬动；同一 klinecharts 实例、同一滚动位置、不重新取数、不重复订阅。页面通过 `children(host, expanded)` 渲染图表内容，只渲染一次。
- **放大后看的还是同一段**：K 线宽度按宽度比例放大，内嵌 9px，放大态最多 18px，信号棒横向位置不变。
- **退出**：Esc、右上角收起按钮；焦点归还放大按钮。浏览器全屏里按 Esc 先退浏览器全屏、浮层保留（再按一次才退出放大）。从弹层 / 抽屉里放大时，Esc 只退放大、弹层仍打开（`useLayerFocus` 层叠感知：模块级 `layerStack`，只有栈顶响应 Esc / Tab）。浮层打开期间锁页面滚动（`documentElement.style.overflow = 'hidden'`），关闭恢复。
- **放大按钮永远在 K 线自己的右上角**：有面板头的页面放面板头右侧（`head` 槽），没有的放图例行右端。始终可见（手机没有悬停，这是看 K 线的主入口），`aria-label` =「放大 K 线」，28px；触屏 / ≤480px 视口 44px。桌面 `document.fullscreenEnabled` 为真时浮层头部多一个「浏览器全屏」次级按钮，手机不出现。
- **画布里不画读数与水印**：klinecharts 默认 `candle.tooltip` / `indicator.tooltip` 全关、纵向网格关、轴字 13px。读数在图例行：交易对 · 周期 · 时间 `HH:MM`（落在零点的周期显示 `MM-DD`）· O H L C V（等宽，收盘按涨跌着色），悬停跟随十字线、无悬停显示最新一根。窄图先去「量」（容器宽 ≤480px），手机内嵌只留时间与收盘价（≤360px），放大态全显示；图例行最多两行。
- **叠加信息进脚注，不进画布**：Always In 是脚注标签（`common:chart.alwaysIn`），不是画布水印。参考线（入场 / 止损 / 行权价 / 摆动点）只画线，名字与价格在脚注图例；图里唯一的文字是贴图表区右缘的价签，价签之间、与最新价之间至少 22px，挤时上下错开。Brooks 标注按 信号 > 摆动点 > 内外包 的优先级画，包围盒相交的低优先级标注不画；同级里离证据高亮近的先画。
- **图区高度用 `--chart-body-h`**：各页面在自己的外壳类上设置，默认 440px；面板头 / 图例行 / 脚注换行都在图区之外，不挤图。放大态图区自动撑满浮层。
- **六处落位与现状**：

| 页面 | 调用点 | 组件 | 外壳类 | 图区高度 | 面板头 | 周期切换 |
| --- | --- | --- | --- | --- | --- | --- |
| 大盘 `/dashboard` | `web/src/components/KlineChart.tsx` | `KlineChart` | `.dash-kline-frame` | 460 / 360 | 有 | 有（在 `head` 里） |
| 价格行为 `/brooks` | `web/src/pages/BrooksPage.tsx` | `BrooksChart` | `.brooks-chart-frame` | 580 / 420 / 手机 `max(300px, 60dvh)` | 有 | 有（在 `head` 里） |
| 研究旧版 `/research` | `web/src/research/ResearchPage.tsx` | `BrooksChart` | `.research-chart-frame` | 480 / 360 | 无 | 无（周期由期限推导：`RESEARCH_CHART_INTERVAL[horizon]`，as-of 冻结快照） |
| 研究工作台抽屉 | `web/src/research/WorkbenchChart.tsx` | `BrooksChart` | `.wb-chart-frame` | 440 | 无 | 无（run 的 as-of 冻结） |
| 机会详情弹层 | `web/src/opportunities/OpportunityDetail.tsx` | `BrooksChart` | `.opp-chart` | 300 | 无 | 无（绑定机会的周期） |
| 结构预警详情 | `web/src/pages/StructureAlertDetail.tsx` | `BrooksChart` | `.structure-alert-chart` | 580 / 420 | 无 | 无（绑定事件的周期） |

- **新增 K 线一律进外壳**：渲染在 `BrooksChart` / `KlineChart` 里并传 `frame`，不自建 `init()`。颜色 / 字号 / 间距 / 圆角只用 tokens（`web/src/components/chart` 已在 `pnpm ui:tokens-check` 的扫描范围），图标一律 `web/src/components/Icons.tsx`，用户可见文案进三语词典。
- **门禁**：`pnpm chart:ui-check`（`scripts/qa/chart-focus-ui.mjs`，无后端、`context.route` 夹具）已入 `ci.yml` 与 `scripts/release-gate.ts`（「K 线外壳与放大态浏览器回归」）。改任何 K 线相关代码必须跑它。

## 数据与接口

- `web/src/components/chart/ChartFrame.tsx`（+ `chart-frame.css`、`chartCanvasSizing.ts`）：`ChartFrameProps` = `symbol`、`interval?`（图例行的周期文案，仅展示）、`tags?`（脚注叠加标签）、`head?`（面板头内容，只渲染在内嵌态）、`footer?`（脚注图例）、`focusTitle`、`focusSubtitle?`、`readout?: ChartReadout | null`、`formatPrice?`、`loading?` / `error?` / `empty?`（文案节点，有值即显示对应面）、`className?`、`children(host, expanded)`。
  - `ChartReadout` = `{ time, open, high, low, close, volume, extras?: { label, value }[] }`；读数 span 的类名依次为 `t` / `ohl` / `ohl` / `ohl` / `c` / `vol` / `extra`。
  - 测试锚点（`data-testid`）：`chart-frame`、`chart-frame-body`、`chart-strip`、`chart-readout`、`chart-expand`、`chart-collapse`、`chart-browser-fullscreen`、`chart-focus`、`chart-focus-body`。
- `web/src/brooks/BrooksChart.tsx`：`BrooksFrameProps` = `{ symbol, interval?, head?, focusTitle, focusSubtitle?, loading?, error?, empty?, className? }`；`BrooksChart` 的 `frame` 必填。`BrooksChartHandle` 暴露给页面下载 / 复制的能力不变。常量 `BAR_SPACE_INLINE = 9`、`BAR_SPACE_MAX = 18`。
- `web/src/components/KlineChart.tsx`：`ensureStyles()`（先 `ensureChartCanvasSizing()`，再注册样式 `bv-dark`）、`upDownOverrides(mode)`、`observeChartResize(el, onResize)`、`KlineCanvas`（forwardRef）；均线 `MA_PERIODS = [5, 10, 20, 60]`，成交量副图 `chart.createIndicator('VOL')`。
- `web/src/components/chart/chartCanvasSizing.ts`：`ensureChartCanvasSizing()` 用子类替换 `window.ResizeObserver`，让 `observe(target, { box: 'device-pixel-content-box' })` 抛错，迫使 klinecharts 的特性探测退回 `devicePixelRatio` 同步路径。
- `web/src/hooks/useLayerFocus.ts`：`useLayerFocus(ref, open, modal, close)`，层叠感知。
- 词条（`packages/shared-ui/src/locales/{zh-CN,zh-TW,en-US}/common.json` 的 `chart` 块）：`expand`、`exit`、`browserFullscreen`、`focusLabel`、`hint`、`hintEsc`、`bull`、`bear`、`alwaysIn`、`signalBar`。已删除的旧词条：`brooks:fullscreen`、`dashboard:kline.fullscreen`。
- 样式：`.chart-frame { --chart-body-h: 440px; container-type: inline-size; container-name: chart-frame }`；容器查询 `@container chart-frame (max-width: 480px)` 隐藏读数的量、`(max-width: 360px)` 隐藏时间；`@media (max-width: 480px)` 隐藏脚注；`.chart-focus { z-index: 130; visibility: hidden }`、`.chart-focus.is-open { visibility: visible }`；展开动画只在 `prefers-reduced-motion: no-preference` 下播放。

## 流程

### 放大 / 收起（已实现）

1. 点放大按钮 → `expanded = true` → `useLayoutEffect` 把 `host` 从内嵌槽 `appendChild` 到浮层槽（同一 DOM 节点，React 不重渲染图表内容）→ 浮层加 `is-open` → 焦点进浮层。
2. 图表内容侧的 `ResizeObserver` 回调拿到新宽度：**先 `chart.resize()`，再按宽度比例 `setBarSpace`**（放大态取 `min(18, max(原值, 比例值))`；收回时取 `min(原值, max(9, 比例值))`，即只缩不放大）。
3. 退出：Esc / 收起按钮 → `expanded = false` → `host` 搬回内嵌槽 → 浮层 `visibility: hidden`（常驻 DOM）→ 焦点归还放大按钮 → 恢复页面滚动。
4. 灌数：`applyNewData` 之前把 `settleRef` 置为待补；灌数后下一帧补一次 `chart.resize()`（y 轴宽度在灌数后才量出）。

### klinecharts 画布尺寸三坑（已根治；改动外壳必读）

1. **挂载点搬家时 y 轴画布不触发尺寸同步**（Chrome 下库给每张画布挂 `device-pixel-content-box` 的 ResizeObserver，节点搬到别处时 y 轴画布不触发）→ y 轴被拉伸。修法：`ensureChartCanvasSizing()` 让特性探测返回不支持。
2. **灌数后 y 轴才量出宽度**，主画布背衬不跟随 → 首帧主画布横向拉伸。修法：灌数后下一帧补 `chart.resize()`。
3. **库的 `_executeListener` 同帧只保留第一个排队回调**：回调里先 `resize()` 再 `setBarSpace()`，顺序反了或拆成两次都会被吞掉一个。

`chart:ui-check` 对每处图在放大 / 收起后都断言「坐标轴画布背衬尺寸与 CSS 一致」（`canvasSync`），任何一项改动让这条红了，先查上面三条。

### 后续升级 A：放大态切换周期（待办，需先拍板）

**现状**：周期切换按钮在 `head` 槽里，而 `head` 只渲染在内嵌面板头；浮层头部只有标题 / 副标题 / 浏览器全屏 / 收起。放大后不能切周期。机会详情、结构预警详情本来就没有周期切换（图绑定事件的周期，信号棒 `highlightTime = event.openTime` 与参考线 `levels` 只在该周期有意义）。

**待定项（用户拍板后才可动工；括号内是建议）**：

1. 大盘、价格行为页：放大态允许切周期（做）。
2. 研究旧版、研究工作台抽屉：图是 as-of 冻结的研究快照，切周期会改变研究结论的上下文（不做，保持只读）。
3. 机会详情、结构预警详情：二选一。(甲) 不提供切换，图只服务「看这个信号的证据」；(乙) 放大态允许切周期看大小周期的环境，但切到非事件周期时不画信号棒与参考线，脚注提示「信号与参考线属于 {事件周期}」，数据以事件收盘时间为上限（`/api/klines?symbol&interval&to=closeTime`），退出放大恢复事件周期。建议先做（甲），(乙) 等有真实需要再加。

**实现落点（规则定了之后）**：

- `ChartFrame` 增加可选槽 `focusTools?: ReactNode`，渲染在 `.chart-focus-head` 的标题与按钮之间；窄屏允许换行（`.chart-focus-head` 现在是 `flex-wrap: nowrap`，需为该槽单独放开）。`interval` 是受控展示，跟随当前周期。
- 大盘 / 价格行为：把周期按钮组抽成一个变量，同时传给 `head` 与 `focusTools`，共用同一个切换函数；切换后图留在浮层（`host` 不搬动）、滚动回最新、K 线宽度保持放大态的值。
- 详情类（若选乙）：页面内 `useState(viewInterval)`，非事件周期时给 `BrooksChart` 传 `highlightTime = null`、`levels = []`。
- 切周期 = 重新取数：取数期间浮层保持打开并显示 `loading` 面；灌数后下一帧补 `resize()`（坑 ②）。
- 词条：`common:chart.viewIntervalNote`（三语），脚注提示用。

### 后续升级 B：手机端点图即放大（待办，无产品决策依赖）

**目标**：触屏设备上，内嵌 K 线「点一下」（不拖）就放大，省去先找 44px 按钮的一步；桌面鼠标点图仍是放十字线，不触发放大。

**规则**：

- 生效条件：`expanded === false`，且 `loading` / `error` / `empty` 都没有值（有面时不响应）；设备判定与放大按钮 44px 的条件一致：`matchMedia('(pointer: coarse)')` 或视口 ≤480px。
- 「点按」的判定（在 `host` 上监听 Pointer Events）：同一个 `pointerId`；按下到抬起位移 ≤ 10 CSS px；时长 ≤ 600ms；期间只有这一根手指（出现第二个 `pointerdown` 即取消本次判定）。拖动平移、双指缩放、长按都不算点按。
- 不用 klinecharts 的 `ActionType.OnCandleBarClick`：它只在点到蜡烛上时触发，点图表右侧空白不触发，也区分不了「拖完停在蜡烛上」。
- 监听时不 `preventDefault`、不阻断 klinecharts 自己的手势。
- 放大态点图不收起（放大态点图是放十字线）；手机退出用右上角 44px 收起按钮。内嵌态图例行的放大按钮保留。
- 判定与监听都放在 `ChartFrame`（`host` 由它创建，mask 条件也在它手里），调用方零改动。

**实现落点**：`web/src/components/chart/ChartFrame.tsx`（`useEffect` 绑定 `host` 的 `pointerdown` / `pointerup` / `pointercancel`，依赖 `expanded` 与三个 mask 的布尔值）。

**验收（补进 `scripts/qa/chart-focus-ui.mjs`，用触屏上下文 `viewport 390×844, hasTouch: true, isMobile: true`）**：

- `page.touchscreen.tap` 点内嵌图区中心 → `chart-focus` visible，焦点在浮层。
- CDP `Input.dispatchTouchEvent` 模拟按下 → 移动 60px → 抬起 → 浮层不打开。
- 两指触摸（两个 touch 点）→ 浮层不打开。
- 桌面上下文（无 `hasTouch`）点击图区 → 浮层不打开。
- 放大态点图区 → 浮层仍打开。
- 空态 / 加载态点图区 → 浮层不打开。

### 后续升级 C：Brooks 图成交量副图（待办；有一个待确认的默认方案）

**现状**：大盘图已有成交量副图；Brooks 五处图只有 BROOKS 指标叠在主图，成交量只在图例行读数的 `V` 里。

**建议方案（待用户确认）**：只在放大态显示成交量副图。内嵌图区高度是固定的（机会详情 300px、手机 300px），再切一块给成交量会压矮蜡烛；放大态图区撑满视口，有空间。

**规则（按建议方案）**：

- 进入放大：`chart.createIndicator({ name: 'VOL' }, false, { id: 'volume_pane', height })`，`height` = 放大态图区高度的 18%，下限 64px、上限 120px。退出放大：`chart.removeIndicator('volume_pane')`。
- 增删副图后必须先 `chart.resize()` 再 `setBarSpace`（坑 ③），并保证 `canvasSync` 断言仍绿。
- 成交量柱的涨跌色与蜡烛一致（跟随 `upColor`，`upDownOverrides`）；样式在 `ensureStyles()` 的 `bv-dark` 里补，不写内联。
- 图例行的 `V` 读数保留。大盘图内嵌已有 `VOL`，不重复创建。
- 若用户要求内嵌也显示：只在图区高度 ≥440px 的几处（大盘、价格行为、研究旧版、工作台抽屉、结构预警详情）加 64px 副图；机会详情（300px）与手机仍只在放大态显示。

**实现落点**：`web/src/brooks/BrooksChart.tsx` 的 `BrooksCanvas`——`ResizeObserver` 回调里按 `expandedRef.current` 增删副图；首灌数时若已处于放大态也要建；`ensureStyles()`（`KlineChart.tsx`）补 `VOL` 样式。

**验收（补进 `chart:ui-check`）**：Brooks 内嵌态无副图 → 放大后 `host` 内 canvas 数量增加且出现副图 → 收起后恢复；机会详情放大态同样有副图；大盘图内嵌 / 放大都只有一个成交量副图；所有 `canvasSync` 断言不变。

## 边界与失败处理

- 加载 / 出错 / 无数据：由调用方传文案节点，内外同一套面（`role` 分别为 `status` / `alert` / 无）；有面时不响应点按放大（后续升级 B）。
- 浏览器不支持 `document.fullscreenEnabled`：不出现「浏览器全屏」按钮，其余功能不变。
- 浮层打开时页面滚动锁定；浮层关闭（含从弹层里一起关闭）必须恢复原 `overflow` 值。
- 图表数据为空时不灌数、不设精度、不设 K 线宽度（`BrooksCanvas` 的灌数 effect 以 `bars.length > 0` 为前提）。
- K 线宽度换算规则：放大态 `min(18, max(原值, 比例值))`（只放大），收回时 `min(原值, max(9, 比例值))`（只缩小）。
- 外壳不做的事：不负责取数（页面给 `bars`）、不负责订阅（页面自己 `subscribeKline`）、不决定画哪些信号 / 参考线（业务传）、不提供周期切换（后续升级 A 之前）。
- 改动外壳后 `chart:ui-check` 任一项失败即阻断：不得跳过、不得放宽断言；y 轴 / 主画布尺寸断言失败一律回到「三坑」排查。

## 验收用例

已实现部分。自动化断言（`pnpm chart:ui-check`，27 项，2027-01-01 全绿；每个场景都顺带断言坐标轴画布背衬尺寸与 CSS 一致）：

- [x] 内嵌 ×8（六处桌面 + 手机机会详情 + 手机价格行为）：放大按钮 `aria-label` =「放大 K 线」、桌面 ≥28px / 触屏 ≥44px；图例行读数显示最新收盘。
- [x] 放大 ×8：浮层宽高等于视口、图表挂载节点是同一个 DOM（搬入不重挂载）、焦点进入浮层、图例行出现 Esc 提示。
- [x] 退出 ×8（工作台抽屉用收起按钮，其余用 Esc）：浮层 `visibility: hidden`、节点回到内嵌槽、焦点归还放大按钮。
- [x] 层叠 ×2：机会详情弹层里 Esc 只退放大、弹层保留；再按 Esc 才关弹层。
- [x] 稳定 ×1：全程无页面错误。
- [x] 三语词条齐全（`pnpm check:i18n`）；`web/src/components/chart` 通过 `pnpm ui:tokens-check`；生产构建通过（`release-gate`）。

已实现部分。人工验收（2027-01-01 设计稿对比截图 + 公网链路冒烟，证据见「参考来源」的验收图目录；未做成自动化断言，改外壳时需重新截图对比）：

- [x] 画布内无默认读数块 / 纵向网格 / 水印；读数在图例行，Always In 在脚注。
- [x] 参考线只画线，价签贴图表区右缘且互相避让；Brooks 标注按优先级避让。
- [x] 放大后 K 线变宽、信号棒横向位置不变；收回后不变宽。
- [x] 大盘图含 MA 与成交量副图；手机内嵌读数只剩时间与收盘。
- [x] 窄屏下图例行与放大态头部不溢出。

后续升级（未实施）：

- [ ] **B 手机点图放大**：触屏上下文点按打开浮层；拖动 / 双指 / 长按 / 桌面点击 / 有面时不打开；放大态点按不收起（断言清单见「流程 › 后续升级 B」）。
- [ ] **C Brooks 成交量副图**：放大态出现、收起后移除；涨跌色与蜡烛一致；`canvasSync` 全绿；大盘图不重复创建（断言清单见「流程 › 后续升级 C」）。
- [ ] **A 放大态切换周期**：用户拍板三处待定项并记入本节后，按「流程 › 后续升级 A」补断言（周期文案更新、`/api/klines` 参数为新周期、浮层保持打开、详情类非事件周期无信号棒 / 参考线并有提示、收起后恢复）。

## 参考来源

- `docs/ui-style-guide.md` §8.1（视觉与交互规则）；`.agents/skills/biance-ui-style/SKILL.md`（路由）
- `docs/specs/brooks-engine.md`（Brooks 标注与信号定义）、`docs/specs/ui.md`
- 设计稿与验收图（本地文件，不入库）：`~/Documents/duckstrat/原型-K线/V1 K线-全站放大设计稿.html`；`~/Documents/duckstrat/原型-K线/现状实拍-2026-12-31/`；`~/Documents/duckstrat/原型-K线/验收-设计稿vs实现-2027-01-01/`
- klinecharts 9.8.12 文档：https://klinecharts.com/
- 实现提交：`77678b1 feat(chart): K 线全站放大与精简——ChartFrame 外壳、专注浮层、图例行读数、价签避让`
