---
name: biance-ui-style
description: biance-vision 项目级 UI 设计规范与交互语言。当任务涉及 web/、website/、packages/shared-ui/ 的任何 UI 改动（新页面、样式调整、组件、交互、响应式、文案）时使用：先读仓库内 docs/ui-style-guide.md 全文，按其色彩 token、间距体系、控件语义、弹层/向导/空态规则实现，提交前跑 §11 自查清单命令。
---

# biance-ui-style（biance-vision 项目级约束）

规范的事实文件在本仓库：**`docs/ui-style-guide.md`**（仓库根相对路径）。本 skill 只是项目内路由：命中 UI 任务时，第一步读该文件，再做任何编辑。

## 执行规则

1. 读 `docs/ui-style-guide.md` 全文。**涉及交易机会/事件合约/手册抽屉/官网登录的 UI 时，还必须先打开 V1 设计稿对照**（路径与视觉签名见规范 §0.1，本机 `~/Documents/duckstrat/原型-交易机会/` 下两个 HTML；无限画布含设计系统一屏与全部 10 屏）。禁止只凭文字描述实现 UI。
2. 实现：**先按规范 §1–§3 的基础变量表**——颜色只用 `web/src/styles/tokens.css` 的变量（§1 三张表给出每个变量的色值、用途与对比度；软底用 `--*-soft`、遮罩 `--scrim`），字号只用 §2 的刻度（最小 12px），间距只用 `--sp-1..8`，圆角只用 `--radius` / `--radius-sm` / `999px`，图标一律 SVG；视图切换用 segmented tab、平行过滤用 chips；弹层按 §7（分隔线、Escape、焦点归还）；空态按 §8（人话 + CTA）。界面不出现原始枚举与词条键（§2.1）。
3. 硬性禁令（§10）：硬编码色值、`var(--x, 兜底色值)`、未定义变量、字号 <12px、非刻度间距/圆角、emoji 当图标、原始枚举/词条键上屏、`href="#"` 死链、网格纹理背景、数据动画、JSX 中文字面量、`setInterval`、缺 aria、登录页以外的白色/浅色面。
4. 提交前跑 §11 命令：`pnpm typecheck && pnpm check:i18n && pnpm ui:tokens-check && pnpm mobile:check`；新页面/组件目录加进 `scripts/check-ui-tokens.ts` 的 `SCOPES`；改任何页面都跑 `pnpm ui:standards-check`（全站路由逐页审计，用户端违规即失败）；改机会页加 `opportunities:ui-check`，改结构预警加 `structure:ui-check`，改任何 K 线图加 `chart:ui-check`（K 线一律经 `ChartFrame` 外壳渲染，见规范 §8.1），改官网/登录加 `website:check && pnpm login:regression`。
5. `pnpm timer:check` 必须保持 0 处 `setInterval`。

## 编排时的强制约束

派发涉及 UI 的 worker 任务时，任务书必须包含：

- 「先读 `docs/ui-style-guide.md`（含 §1 基础变量色值表、§2 字号刻度、§3 间距/圆角）；涉及交易机会模块的页面，动手前用浏览器打开 §0.1 列出的 V1 原型 HTML 对照对应画面，实现以原型为准」
- 「颜色/字号/间距/圆角只能用规范 §1–§3 的变量与刻度；`pnpm ui:tokens-check` 必须 0 违规」
- 「报告前完成 §11 自查清单并附各命令结果，附实现截图」
- 「违反 §10 禁止清单任何一条 = 打回」

规范与现状冲突时（如旧页面未遵守）：不要静默偏离——在报告中列出冲突点，按用户裁决处理。规范 §0.1 的「用户已拍板」清单优先级最高，任何早期文档/截图与之冲突时以拍板为准。
