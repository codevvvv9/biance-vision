---
name: biance-ui-style
description: biance-vision 项目级 UI 设计规范与交互语言。当任务涉及 web/、website/、packages/shared-ui/ 的任何 UI 改动（新页面、样式调整、组件、交互、响应式、文案）时使用：先读仓库内 docs/ui-style-guide.md 全文，按其色彩 token、间距体系、控件语义、弹层/向导/空态规则实现，提交前跑 §11 自查清单命令。
---

# biance-ui-style（biance-vision 项目级约束）

规范的事实文件在本仓库：**`docs/ui-style-guide.md`**（仓库根相对路径）。本 skill 只是项目内路由：命中 UI 任务时，第一步读该文件，再做任何编辑。

## 执行规则

1. 读 `docs/ui-style-guide.md` 全文。**涉及交易机会/事件合约/手册抽屉/官网登录的 UI 时，还必须先打开 V1 设计稿对照**（路径与视觉签名见规范 §0.1，本机 `~/Documents/duckstrat/原型-交易机会/` 下两个 HTML；无限画布含设计系统一屏与全部 10 屏）。禁止只凭文字描述实现 UI。
2. 实现：颜色只用 `web/src/styles/tokens.css` 变量；间距只用 `--sp-1..8`；视图切换用 segmented tab、平行过滤用 chips；弹层按 §7（分隔线、Escape、焦点归还）；空态按 §8（人话 + CTA）。
3. 硬性禁令（§10）：硬编码色值、魔法数、`href="#"` 死链、网格纹理背景、数据动画、JSX 中文字面量、`setInterval`、缺 aria。
4. 提交前跑 §11 命令：`pnpm typecheck && pnpm check:i18n && pnpm mobile:check`；改机会页加 `opportunities:ui-check`，改结构预警加 `structure:ui-check`，改官网/登录加 `website:check && pnpm login:regression`。
5. `pnpm timer:check` 必须保持 0 处 `setInterval`。

## 编排时的强制约束

派发涉及 UI 的 worker 任务时，任务书必须包含：

- 「先读 `docs/ui-style-guide.md`；涉及交易机会模块的页面，动手前用浏览器打开 §0.1 列出的 V1 原型 HTML 对照对应画面，实现以原型为准」
- 「报告前完成 §11 自查清单并附各命令结果，附实现截图」
- 「违反 §10 禁止清单任何一条 = 打回」

规范与现状冲突时（如旧页面未遵守）：不要静默偏离——在报告中列出冲突点，按用户裁决处理。规范 §0.1 的「用户已拍板」清单优先级最高，任何早期文档/截图与之冲突时以拍板为准。
