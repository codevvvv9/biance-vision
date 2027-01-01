/**
 * Brooks 复盘图表：klinecharts 主图 + BROOKS 自定义指标（结构标注），外面包全站共用的 K 线外壳（ChartFrame）。
 * 页面负责取数与分析重算；本组件只做渲染与增量更新（WS tick 直接进图表，
 * 收盘K线通过 bars 属性替换触发重算），保证复盘滚动流畅。
 * 研究工作台复用时通过 highlightTime / levels 叠加证据高亮与关键价位。
 * 外壳负责：图例行读数（跟随十字线）、Always In 标签、参考线图例、右上角放大（专注浮层）。
 * 放大时图表挂载节点整个搬进浮层——同一实例、同一滚动位置、不重新取数；K 线宽度按宽度比例放大，
 * 看的还是同一段行情（klinecharts 的右侧留白按「根数」记，缩放后信号棒位置自然不变）。
 */

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { Chart, Crosshair, KLineData } from 'klinecharts'
import { ActionType, dispose, init, registerLocale } from 'klinecharts'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ensureStyles, observeChartResize, upDownOverrides } from '../components/KlineChart'
import type { UpColorMode } from '../utils'
import { precisionFor } from '../utils'
import { klinechartsLocale } from '../i18n'
import { KLINECHARTS_ZH_TW } from '@biance/shared-ui'
registerLocale('zh-TW', KLINECHARTS_ZH_TW)
import type { KlineBar } from '../types'
import { ensureBrooksIndicator } from './indicator'
import type { BrooksChartLevel } from './indicator'
import type { BrooksAnalysis, BrooksDisplay } from 'biance-vision-brooks'
import ChartFrame from '../components/chart/ChartFrame'
import type { ChartReadout } from '../components/chart/ChartFrame'

export type { BrooksChartLevel }

/** 内嵌时每根 K 线的像素宽：千根K线不至于全部挤成一团（用户仍可滚轮缩放，缩小时标注按像素宽自动降密度） */
const BAR_SPACE_INLINE = 9
/** 放大态 K 线宽度按宽度比例放大，上限 */
const BAR_SPACE_MAX = 18

export interface BrooksChartHandle {
  /** WS tick：直接更新图表最后一根（不影响分析） */
  updateBar: (b: KlineBar) => void
  /** 信号面板点击后定位到对应K线 */
  scrollTo: (index: number) => void
  /** 证据联动：按 openTime 定位到对应K线（找不到则不动） */
  scrollToTime: (time: number) => void
}

/** 外壳数据：页面只传内容，图例行读数 / 标签 / 图例由图表组件自己补齐 */
export interface BrooksFrameProps {
  symbol: ReactNode
  interval?: ReactNode
  /** 面板头（标题、工具按钮）；不传则图例行是第一行 */
  head?: ReactNode
  /** 放大态头部标题 / 副标题 */
  focusTitle: ReactNode
  focusSubtitle?: ReactNode
  /** 加载中文案节点（有值即显示加载面） */
  loading?: ReactNode
  /** 出错文案节点，含重试按钮（有值即显示错误面） */
  error?: ReactNode
  /** 无数据文案节点 */
  empty?: ReactNode
  className?: string
}

interface Props {
  bars: KlineBar[]
  analysis: BrooksAnalysis | null
  display: BrooksDisplay
  upColor: UpColorMode
  /** 证据联动：高亮 bar 的 openTime（琥珀色竖带，并自动滚动定位） */
  highlightTime?: number | null
  /** 关键价位水平线（止损/强平/执行价；超出可视价格区间的跳过），名字进脚注图例 */
  levels?: BrooksChartLevel[]
  frame: BrooksFrameProps
}

interface CanvasProps {
  host: HTMLElement
  expanded: boolean
  bars: KlineBar[]
  analysis: BrooksAnalysis | null
  display: BrooksDisplay
  upColor: UpColorMode
  highlightTime: number | null
  levels: BrooksChartLevel[] | undefined
  onReadout: (r: ChartReadout | null) => void
}

const toKline = (k: KlineBar): KLineData => ({
  timestamp: k.time,
  open: k.open,
  high: k.high,
  low: k.low,
  close: k.close,
  volume: k.volume,
})

const BrooksCanvas = forwardRef<BrooksChartHandle, CanvasProps>(function BrooksCanvas(
  { host, expanded, bars, analysis, display, upColor, highlightTime, levels, onReadout },
  ref,
) {
  const { i18n } = useTranslation()
  const chartRef = useRef<Chart | null>(null)
  const extRef = useRef({ analysis, display, upColor, highlightTime, levels })
  /** scrollToTime 需要最新 bars（时间→下标），不纳入 handle 依赖 */
  const barsRef = useRef(bars)
  barsRef.current = bars
  const expandedRef = useRef(expanded)
  expandedRef.current = expanded
  const cbRef = useRef(onReadout)
  cbRef.current = onReadout
  /** 灌数后下一帧补一次 resize（见挂载效果里的 settle） */
  const settleRef = useRef((): void => {})

  const report = (chart: Chart, data?: KLineData): void => {
    const list = chart.getDataList()
    const bar = data ?? list[list.length - 1]
    cbRef.current(bar ? { time: bar.timestamp, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume ?? 0 } : null)
  }

  useEffect(() => {
    ensureStyles()
    ensureBrooksIndicator()
    const chart = init(host, { locale: klinechartsLocale(), styles: 'bv-dark' })
    chartRef.current = chart
    chart?.setStyles(upDownOverrides(upColor))
    chart?.createIndicator({ name: 'BROOKS', extendData: extRef.current }, false, { id: 'candle_pane' })
    const onCrosshair = (d: Crosshair): void => {
      if (!chart) return
      if (d?.kLineData) report(chart, d.kLineData)
      else report(chart)
    }
    chart?.subscribeAction(ActionType.OnCrosshairChange, onCrosshair)
    // 放大 / 收起：挂载节点换地方、宽度变了 → K 线宽度按宽度比例缩放（内嵌 9px ↔ 放大最多 18px）
    let lastW = host.clientWidth
    let lastExpanded = expandedRef.current
    const offResize = observeChartResize(host, (w) => {
      if (!chart) return
      // 先 resize 再改 K 线宽度：klinecharts 的 _executeListener 在同一帧里只保留第一个排队的回调，
      // 若先 setBarSpace（轴尺寸未变 → 只排了重绘监听），随后 resize 触发的轴画布尺寸重算会被丢弃
      chart.resize()
      if (lastW > 0 && expandedRef.current !== lastExpanded) {
        const prev = chart.getBarSpace()
        const scaled = prev * (w / lastW)
        chart.setBarSpace(expandedRef.current ? Math.min(BAR_SPACE_MAX, Math.max(prev, scaled)) : Math.min(prev, Math.max(BAR_SPACE_INLINE, scaled)))
      }
      lastW = w
      lastExpanded = expandedRef.current
    })
    // 灌数后 y 轴才量出真实宽度（刻度文字取决于价格精度），主画布随之变窄，背衬要下一帧再 resize 一次才对齐
    //（否则横向被拉伸、轴标签被裁）
    let settleRaf = 0
    const settle = (): void => {
      cancelAnimationFrame(settleRaf)
      settleRaf = requestAnimationFrame(() => chart?.resize())
    }
    settleRef.current = settle
    settle()
    return () => {
      cancelAnimationFrame(settleRaf)
      offResize()
      chart?.unsubscribeAction(ActionType.OnCrosshairChange, onCrosshair)
      try {
        dispose(host)
      } catch {
        /* noop */
      }
      chartRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host])

  // 分析结果 / 绘制开关 / 配色 / 证据高亮与关键价位变化 → 注入指标重绘
  useEffect(() => {
    extRef.current = { analysis, display, upColor, highlightTime, levels }
    chartRef.current?.overrideIndicator({ name: 'BROOKS', extendData: extRef.current })
    chartRef.current?.setStyles(upDownOverrides(upColor))
  }, [analysis, display, upColor, highlightTime, levels])

  // UI 语言切换时同步图表内置文案（klinecharts 支持 setLocale 热切换）
  useEffect(() => {
    chartRef.current?.setLocale(klinechartsLocale())
  }, [i18n.language])

  // 收盘K线集合变化 → 整体替换（K 线宽度只在首次灌数时定，之后不覆盖用户的缩放）
  const loadedRef = useRef(false)
  useEffect(() => {
    const chart = chartRef.current
    if (!chart || bars.length === 0) return
    settleRef.current()
    chart.applyNewData(bars.map(toKline))
    chart.setPriceVolumePrecision(precisionFor(bars[bars.length - 1].close), 2)
    if (!loadedRef.current) {
      loadedRef.current = true
      chart.setBarSpace(BAR_SPACE_INLINE)
    }
    report(chart)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bars])

  // 证据高亮变化（或数据刷新后高亮仍存在）→ 滚动定位到对应K线
  useEffect(() => {
    if (highlightTime === null) return
    const i = bars.findIndex((b) => b.time === highlightTime)
    if (i === bars.length - 1 && i >= 0) chartRef.current?.scrollToRealTime()
    else if (i >= 0) chartRef.current?.scrollToDataIndex(Math.max(0, i - 30))
  }, [highlightTime, bars])

  useImperativeHandle(
    ref,
    () => ({
      updateBar: (b) => {
        chartRef.current?.updateData(toKline(b))
        const chart = chartRef.current
        if (chart) {
          const list = chart.getDataList()
          const last = list[list.length - 1]
          if (last && last.timestamp === b.time) report(chart, last)
        }
      },
      scrollTo: (i) => chartRef.current?.scrollToDataIndex(Math.max(0, i - 30)),
      scrollToTime: (t) => {
        const i = barsRef.current.findIndex((b) => b.time === t)
        if (i >= 0) chartRef.current?.scrollToDataIndex(Math.max(0, i - 30))
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  return null
})

const BrooksChart = forwardRef<BrooksChartHandle, Props>(function BrooksChart(
  { bars, analysis, display, upColor, highlightTime = null, levels, frame },
  ref,
) {
  const { t } = useTranslation()
  const canvasRef = useRef<BrooksChartHandle | null>(null)
  const [readout, setReadout] = useState<ChartReadout | null>(null)
  const precisionRef = useRef(2)
  precisionRef.current = bars.length > 0 ? precisionFor(bars[bars.length - 1].close) : precisionRef.current

  useImperativeHandle(ref, () => ({
    updateBar: (b) => canvasRef.current?.updateBar(b),
    scrollTo: (i) => canvasRef.current?.scrollTo(i),
    scrollToTime: (tm) => canvasRef.current?.scrollToTime(tm),
  }), [])

  const ai = analysis?.alwaysIn
  const tags = ai && ai.direction !== 'neutral' ? (
    <span className={ai.direction === 'bull' ? 'chart-frame-tag bull' : 'chart-frame-tag bear'} data-testid="chart-always-in">
      {t('common:chart.alwaysIn', { dir: t(ai.direction === 'bull' ? 'common:chart.bull' : 'common:chart.bear'), n: ai.sinceIndex + 1 })}
    </span>
  ) : null

  // 脚注只在有需要解释的线（参考线 / 信号棒）时出现；单独一条 EMA20 不占一行
  const hasLevels = levels !== undefined && levels.length > 0
  const footer = hasLevels || highlightTime !== null ? (
    <>
      {levels?.map((lv) => (
        <span key={`${lv.tone ?? 'cyan'}-${lv.label}`} className={`chart-legend tone-${lv.tone ?? 'cyan'}`} data-tone={lv.tone ?? 'cyan'}>
          <i />{lv.label} <span className="mono">{lv.price.toLocaleString('en-US', { minimumFractionDigits: precisionRef.current, maximumFractionDigits: precisionRef.current })}</span>
        </span>
      ))}
      {display.ema && <span className="chart-legend tone-ema"><i />EMA20</span>}
      {highlightTime !== null && <span className="chart-legend tone-sig"><i />{t('common:chart.signalBar')}</span>}
    </>
  ) : undefined

  const formatPrice = (v: number): string => v.toLocaleString('en-US', { minimumFractionDigits: precisionRef.current, maximumFractionDigits: precisionRef.current })

  return (
    <ChartFrame
      className={frame.className}
      symbol={frame.symbol}
      interval={frame.interval}
      tags={tags}
      head={frame.head}
      footer={footer}
      focusTitle={frame.focusTitle}
      focusSubtitle={frame.focusSubtitle}
      readout={readout}
      formatPrice={formatPrice}
      loading={frame.loading}
      error={frame.error}
      empty={frame.empty}
    >
      {(host, expanded) => (
        <BrooksCanvas
          ref={canvasRef}
          host={host}
          expanded={expanded}
          bars={bars}
          analysis={analysis}
          display={display}
          upColor={upColor}
          highlightTime={highlightTime}
          levels={levels}
          onReadout={setReadout}
        />
      )}
    </ChartFrame>
  )
})

export default BrooksChart
