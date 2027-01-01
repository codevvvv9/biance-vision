/**
 * klinecharts 自定义指标「BROOKS」：在主图蜡烛之上绘制 Brooks 结构标注。
 * - 顶部状态条：市场状态分段着色（冲刺/通道/震荡/铁丝网）
 * - EMA20 参考线（Brooks 判趋势的核心基准）
 * - zigzag 腿连线 + 摆动点标签（HH/HL/LH/LL）
 * - 内包/外包标记（i / O / ii / oo / ioi）
 * - 信号三角标 + 短标签（H2、楔顶、MTR…）
 * - 证据联动高亮竖带（highlightTime）与关键价位线（levels，止损/强平/执行价）：
 *   这两项无需分析结果，供研究工作台叠加使用；价签贴在图表区右缘、彼此与最新价错开，
 *   图里不再出现左对齐长文字（贴边会被裁、会压标注）
 * Always In 方向不画在画布上，由 ChartFrame 图例行以标签显示（可翻译、不压图）
 * 分析结果通过 extendData 注入；只绘制可见范围附近，千根K线无压力。
 */

import { registerIndicator } from 'klinecharts'
import type { Axis, BarSpace, KLineData, VisibleRange } from 'klinecharts'
import type { BrooksAnalysis, BrooksDisplay, RegimeType } from 'biance-vision-brooks'

/** 关键价位（水平虚线 + 标签）：止损/强平/执行价等，全部来自结果 payload 契约字段 */
export interface BrooksChartLevel {
  price: number
  label: string
  /** 线与价签颜色：默认青；amber = 入场参考，down = 失效位 / 初始止损 */
  tone?: 'cyan' | 'amber' | 'down'
}

export interface BrooksExtendData {
  analysis: BrooksAnalysis | null
  display: BrooksDisplay
  upColor: 'green' | 'red'
  /** 证据联动：高亮 bar 的 openTime（琥珀色竖带，无分析数据时也可画） */
  highlightTime?: number | null
  /** 关键价位水平虚线（仅画落在可视价格区间内的，不扩缩价格轴） */
  levels?: BrooksChartLevel[]
}

const C = {
  cyan: '#00e5ff',
  amber: '#ffb020',
  amberTag: '#f0b90b',
  downTag: '#ff4d6a',
  cyanTag: '#00e5ff',
  amberLine: 'rgba(240,185,11,.85)',
  downLine: 'rgba(255,77,106,.85)',
  purple: '#7c5cff',
  gray: '#8ea0c2',
  dim: '#5a6b8c',
}

const REGIME_STRIP: Record<RegimeType, string> = {
  spike_bull: 'rgba(0,214,143,.75)',
  channel_bull: 'rgba(0,214,143,.22)',
  spike_bear: 'rgba(255,77,106,.75)',
  channel_bear: 'rgba(255,77,106,.22)',
  trading_range: 'rgba(255,176,32,.28)',
  tight_range: 'rgba(124,92,255,.4)',
  barbwire: 'rgba(124,92,255,.75)',
}

const FONT = '12px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'
const FONT_LEVEL = 'bold 12px ui-monospace, "SF Mono", Menlo, monospace'
const FONT_LABEL = 'bold 12px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'
/** 价签：高度 / 圆角 / 与相邻价签、最新价的最小间距 */
const TAG_H = 20
const TAG_GAP = 22
const ON_ACCENT = '#06121f'

function drawBrooks(
  ctx: CanvasRenderingContext2D,
  kLineDataList: KLineData[],
  ext: BrooksExtendData,
  visibleRange: VisibleRange,
  bounding: { width: number; height: number },
  barSpace: BarSpace,
  xAxis: Axis,
  yAxis: Axis,
): void {
  const a = ext.analysis
  const barCount = kLineDataList.length
  const x = (i: number): number => xAxis.convertToPixel(i)
  const y = (p: number): number => yAxis.convertToPixel(p)

  // ── 证据联动高亮竖带（按图表数据时间戳定位，无需分析结果） ──────
  if (ext.highlightTime !== undefined && ext.highlightTime !== null) {
    const idx = kLineDataList.findIndex((k) => k.timestamp === ext.highlightTime)
    if (idx >= 0) {
      const bw = barSpace?.bar > 0 ? barSpace.bar : 9
      ctx.save()
      ctx.fillStyle = 'rgba(255,176,32,0.18)'
      ctx.fillRect(x(idx) - bw / 2 - 1, 0, bw + 2, bounding.height)
      ctx.restore()
    }
  }

  // ── 关键价位线 + 右缘价签（止损/强平/执行价；超出可视区间的跳过） ──
  // 价签彼此、与最新价之间至少隔 TAG_GAP：挤在一起时上下错开；最新价那一档是库自己画的，不能动
  if (ext.levels !== undefined && ext.levels.length > 0) {
    const tags: { y: number; text: string; bg: string }[] = []
    for (const lv of ext.levels) {
      if (!Number.isFinite(lv.price)) continue
      const py = y(lv.price)
      if (py < 0 || py > bounding.height) continue
      const tone = lv.tone ?? 'cyan'
      const color = tone === 'amber' ? C.amberLine : tone === 'down' ? C.downLine : 'rgba(0,229,255,0.75)'
      ctx.save()
      ctx.strokeStyle = color
      ctx.lineWidth = 1
      ctx.setLineDash([5, 4])
      ctx.beginPath()
      ctx.moveTo(0, py)
      ctx.lineTo(bounding.width, py)
      ctx.stroke()
      ctx.restore()
      tags.push({ y: py, text: lv.price.toLocaleString('en-US', { maximumFractionDigits: 1 }), bg: tone === 'amber' ? C.amberTag : tone === 'down' ? C.downTag : C.cyanTag })
    }
    if (tags.length > 0) {
      const last = kLineDataList[kLineDataList.length - 1]
      const lastY = last ? y(last.close) : Number.NaN
      if (Number.isFinite(lastY) && lastY >= -TAG_GAP && lastY <= bounding.height + TAG_GAP) {
        for (const tg of tags) if (Math.abs(tg.y - lastY) < TAG_GAP) tg.y = lastY + (tg.y >= lastY ? TAG_GAP : -TAG_GAP)
      }
      tags.sort((m, n) => m.y - n.y)
      for (let i = 1; i < tags.length; i++) if (tags[i].y - tags[i - 1].y < TAG_GAP) tags[i].y = tags[i - 1].y + TAG_GAP
      const maxY = bounding.height - TAG_H / 2 - 2
      for (let i = tags.length - 1; i >= 0; i--) {
        if (tags[i].y > maxY) tags[i].y = maxY
        if (i > 0 && tags[i - 1].y > tags[i].y - TAG_GAP) tags[i - 1].y = tags[i].y - TAG_GAP
      }
      ctx.save()
      ctx.font = FONT_LEVEL
      ctx.textAlign = 'right'
      ctx.textBaseline = 'middle'
      for (const tg of tags) {
        const w = ctx.measureText(tg.text).width + 12
        const x0 = bounding.width - w - 2
        ctx.fillStyle = tg.bg
        ctx.beginPath()
        if (typeof ctx.roundRect === 'function') ctx.roundRect(x0, tg.y - TAG_H / 2, w, TAG_H, 5)
        else ctx.rect(x0, tg.y - TAG_H / 2, w, TAG_H)
        ctx.fill()
        ctx.fillStyle = ON_ACCENT
        ctx.fillText(tg.text, x0 + w - 6, tg.y + 0.5)
      }
      ctx.restore()
    }
  }

  if (!a) return
  const d = ext.display
  // 每根K线的像素宽：决定标注密度分级（缩放/全屏时自动增减细节）
  //   ≥9px 全量标注；5~9px 摆动标签只画 zigzag 主结构节点、内包标记只留 ii/oo；
  //   <5px 只保留腿连线/EMA/状态条/信号三角，文字标签仅高置信信号
  const pxPerBar = barSpace?.bar > 0 ? barSpace.bar : 9
  const up = ext.upColor === 'red' ? '#ff4d6a' : '#00d68f'
  const down = ext.upColor === 'red' ? '#00d68f' : '#ff4d6a'
  const from = Math.max(0, visibleRange.from - 80)
  const to = Math.min(barCount - 1, visibleRange.to + 80)
  // 文字标注先收集、最后统一避让绘制
  const labels: { text: string; x: number; y: number; color: string; priority: number; anchor: number }[] = []

  // ── 顶部市场状态条 ────────────────────────────────────────────
  if (d.regime) {
    for (const seg of a.regimes) {
      if (seg.to < from || seg.from > to) continue
      const x1 = x(seg.from)
      const x2 = x(seg.to)
      if (x2 - x1 < 2) continue
      ctx.fillStyle = REGIME_STRIP[seg.type]
      ctx.fillRect(x1, 0, x2 - x1, 4)
    }
  }

  // ── EMA20 ────────────────────────────────────────────────────
  if (d.ema) {
    ctx.save()
    ctx.strokeStyle = 'rgba(0,229,255,.55)'
    ctx.lineWidth = 1
    ctx.setLineDash([4, 3])
    ctx.beginPath()
    let started = false
    for (let i = from; i <= to; i++) {
      const v = a.ema20[i]
      if (!Number.isFinite(v)) continue
      const px = x(i)
      const py = y(v)
      if (!started) {
        ctx.moveTo(px, py)
        started = true
      } else ctx.lineTo(px, py)
    }
    ctx.stroke()
    ctx.restore()
  }

  // ── zigzag 腿连线 ────────────────────────────────────────────
  if (d.legs) {
    ctx.save()
    ctx.lineWidth = 1.4
    for (const leg of a.legs) {
      if (leg.toIndex < from || leg.fromIndex > to) continue
      // 未完成腿（provisional，knownAtIndex = null）：虚线展示，不代表已确认结构
      if (leg.provisional) ctx.setLineDash([4, 3])
      ctx.strokeStyle = leg.direction === 'up' ? 'rgba(0,214,143,.55)' : 'rgba(255,77,106,.55)'
      ctx.beginPath()
      ctx.moveTo(x(leg.fromIndex), y(leg.fromPrice))
      ctx.lineTo(x(leg.toIndex), y(leg.toPrice))
      ctx.stroke()
      ctx.setLineDash([])
    }
    // 引擎未产出 provisional 腿时（最后摆动点后无新高/新低），补一条到最新收盘的虚线
    // 注意：图表数据可能比分析数据多一根实时未收盘K线，一律以分析数组自身长度为准
    const zig = a.legs.length > 0 ? a.legs[a.legs.length - 1] : null
    const lastAnalysis = a.bars.length - 1
    if (zig && !zig.provisional && lastAnalysis >= 0 && to >= lastAnalysis) {
      const lastBar = a.bars[lastAnalysis]
      ctx.strokeStyle = 'rgba(138,160,194,.4)'
      ctx.setLineDash([3, 3])
      ctx.beginPath()
      ctx.moveTo(x(zig.toIndex), y(zig.toPrice))
      ctx.lineTo(x(lastAnalysis), y(lastBar.close))
      ctx.stroke()
      ctx.setLineDash([])
    }
    ctx.restore()
  }

  // ── 摆动点标签 HH/HL/LH/LL ───────────────────────────────────
  // zigzag 节点 = 腿的端点（主结构）；密集视图只画这些，避免次要摆动淹没画面
  const nodeIdx = new Set<number>()
  if (a.legs.length > 0) {
    nodeIdx.add(a.legs[0].fromIndex)
    for (const l of a.legs) nodeIdx.add(l.toIndex)
  }
  if (d.swings && pxPerBar >= 5) {
    const nodesOnly = pxPerBar < 9
    for (const s of a.swings) {
      if (s.index < from || s.index > to || s.label === '') continue
      if (nodesOnly && !nodeIdx.has(s.index)) continue
      const bullish = s.label === 'HH' || s.label === 'HL'
      labels.push({ text: s.label, x: x(s.index), y: s.kind === 'high' ? y(s.price) - 15 : y(s.price) + 20, color: bullish ? up : down, priority: 2, anchor: s.index })
    }
  }

  // ── 内包/外包标记 ────────────────────────────────────────────
  // 密集视图先丢弃单根 i/O（噪音最多），只保留 ii/oo/iii/ioi 序列形态
  if (d.io && pxPerBar >= 6) {
    const majorOnly = pxPerBar < 9
    for (let i = from; i <= to; i++) {
      const f = a.features[i]
      if (!f) continue
      let tag = ''
      if (f.isIII) tag = 'iii'
      else if (f.isII) tag = 'ii'
      else if (f.isOO) tag = 'oo'
      else if (f.isIOI) tag = 'ioi'
      else if (!majorOnly && f.isOutside) tag = 'O'
      else if (!majorOnly && f.isInside) tag = 'i'
      if (tag === '') continue
      labels.push({ text: tag, x: x(i), y: y(f.high) - 5, color: f.isII || f.isOO ? C.amber : C.dim, priority: 3, anchor: i })
    }
  }

  // ── 信号三角标 + 标签（三角立即画，文字参与避让） ──────────────────
  if (d.signals) {
    ctx.save()
    for (const s of a.signals) {
      if (s.index < from || s.index > to) continue
      const bar = a.bars[s.index]
      if (!bar) continue
      const px = x(s.index)
      const col = s.direction === 'bull' ? up : s.direction === 'bear' ? down : C.amber
      // 密集视图只给高置信信号保留文字标签（三角标记不受影响）
      const withText = pxPerBar >= 6 || s.strength === 'high'
      ctx.fillStyle = col
      ctx.strokeStyle = col
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.lineJoin = 'round'
      if (s.direction === 'bull') {
        const py = y(bar.low) + 10
        ctx.moveTo(px, py - 6)
        ctx.lineTo(px - 5.5, py + 3)
        ctx.lineTo(px + 5.5, py + 3)
        ctx.closePath()
        ctx.fill()
        if (withText) labels.push({ text: s.label, x: px, y: py + 15, color: col, priority: 1, anchor: s.index })
      } else if (s.direction === 'bear') {
        const py = y(bar.high) - 10
        ctx.moveTo(px, py + 6)
        ctx.lineTo(px - 5.5, py - 3)
        ctx.lineTo(px + 5.5, py - 3)
        ctx.closePath()
        ctx.fill()
        if (withText) labels.push({ text: s.label, x: px, y: py - 8, color: col, priority: 1, anchor: s.index })
      } else {
        ctx.arc(px, y(bar.high) - 10, 3, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    ctx.restore()
  }

  // ── 文字标注避让：优先级 信号(1) > 摆动点(2) > 内外包(3)，同级里离关注点（证据高亮 / 可见区最右）近的先画；
  //    与已画标注的包围盒相交的不再画——图里不出现压字 ──
  if (labels.length > 0) {
    let focusIdx = to
    if (ext.highlightTime !== undefined && ext.highlightTime !== null) {
      const hi = kLineDataList.findIndex((k) => k.timestamp === ext.highlightTime)
      if (hi >= 0) focusIdx = hi
    }
    labels.sort((m, n) => m.priority - n.priority || Math.abs(m.anchor - focusIdx) - Math.abs(n.anchor - focusIdx))
    ctx.save()
    ctx.font = FONT_LABEL
    ctx.textAlign = 'center'
    ctx.textBaseline = 'alphabetic'
    ctx.lineJoin = 'round'
    const placed: { x1: number; y1: number; x2: number; y2: number }[] = []
    for (const lb of labels) {
      const half = ctx.measureText(lb.text).width / 2 + 2
      if (lb.x - half < 0 || lb.x + half > bounding.width) continue
      const box = { x1: lb.x - half, y1: lb.y - 12, x2: lb.x + half, y2: lb.y + 4 }
      if (placed.some((b) => box.x1 < b.x2 && box.x2 > b.x1 && box.y1 < b.y2 && box.y2 > b.y1)) continue
      placed.push(box)
      ctx.strokeStyle = 'rgba(6, 12, 26, 0.85)'
      ctx.lineWidth = 3
      ctx.strokeText(lb.text, lb.x, lb.y)
      ctx.fillStyle = lb.color
      ctx.fillText(lb.text, lb.x, lb.y)
    }
    ctx.restore()
  }
}

let registered = false

/** 注册 BROOKS 自定义指标（幂等） */
export function ensureBrooksIndicator(): void {
  if (registered) return
  registered = true
  registerIndicator({
    name: 'BROOKS',
    shortName: 'Brooks 结构',
    calc: (dataList) => dataList.map(() => ({})),
    draw: ({ ctx, kLineDataList, indicator, visibleRange, bounding, barSpace, xAxis, yAxis }) => {
      const ext = indicator.extendData as BrooksExtendData | undefined
      if (!ext) return false
      drawBrooks(ctx, kLineDataList, ext, visibleRange, bounding, barSpace, xAxis, yAxis)
      return false
    },
  })
}
