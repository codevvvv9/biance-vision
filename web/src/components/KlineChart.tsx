import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import type { Chart, Crosshair, DeepPartial, KLineData, Styles } from 'klinecharts'
import { ActionType, dispose, init, registerStyles, TooltipShowRule } from 'klinecharts'
import { useTranslation } from 'react-i18next'
import { api } from '../api'
import { useMarket } from '../market/MarketContext'
import { fmtPct, fmtPrice, precisionFor } from '../utils'
import { klinechartsLocale, default as i18n } from '../i18n'
import { registerLocale } from 'klinecharts'
import { KLINECHARTS_ZH_TW } from '@biance/shared-ui'
registerLocale('zh-TW', KLINECHARTS_ZH_TW)
import { CHART_INTERVALS } from 'biance-vision-brooks'
import type { UpColorMode } from '../utils'
import type { KlineBar } from '../types'
import ChartFrame from './chart/ChartFrame'
import type { ChartReadout } from './chart/ChartFrame'
import { ensureChartCanvasSizing } from './chart/chartCanvasSizing'

interface IntervalOption {
  v: string
  t: string
}

/** 周期按钮组：清单单一数据源（shared CHART_INTERVALS），加周期不再改本组件 */
const INTERVALS: IntervalOption[] = CHART_INTERVALS.map((v) => ({ v, t: `dashboard:kline.intervals.${v}` }))

/** klinecharts 默认均线周期（与内置 MA 指标一致），图例行读数按同一周期算 */
const MA_PERIODS = [5, 10, 20, 60]

let stylesRegistered = false
/**
 * 全站 klinecharts 主题 'bv-dark'：
 * - 关掉默认的多行读数块（图例行读数由 ChartFrame 画，画布里不再有压字）
 * - 网格只留横向；坐标轴文字 13px、用可读的 --text-2 色
 */
export function ensureStyles(): void {
  if (stylesRegistered) return
  stylesRegistered = true
  ensureChartCanvasSizing()
  registerStyles('bv-dark', {
    grid: {
      horizontal: { color: 'rgba(36, 48, 74, 0.55)' },
      vertical: { show: false, color: 'rgba(36, 48, 74, 0.4)' },
    },
    candle: {
      bar: {
        upColor: '#00d68f',
        downColor: '#ff4d6a',
        upBorderColor: '#00d68f',
        downBorderColor: '#ff4d6a',
        upWickColor: '#00d68f',
        downWickColor: '#ff4d6a',
        noChangeColor: '#5a6b8c',
      },
      priceMark: {
        high: { color: '#8ea0c2' },
        low: { color: '#8ea0c2' },
        last: { upColor: '#00d68f', downColor: '#ff4d6a' },
      },
      tooltip: {
        showRule: TooltipShowRule.None,
        rect: { color: 'rgba(19, 27, 43, 0.92)', borderColor: '#3a4f75' },
        text: { color: '#8ea0c2' },
      },
    },
    indicator: {
      bars: [{ upColor: '#00d68f', downColor: '#ff4d6a', noChangeColor: '#3a4a6a' }],
      tooltip: { showRule: TooltipShowRule.None, text: { color: '#8ea0c2' } },
    },
    xAxis: {
      axisLine: { color: '#3a4f75' },
      tickText: { color: '#8ea0c2', size: 13 },
      tickLine: { color: '#3a4f75' },
    },
    yAxis: {
      axisLine: { color: '#3a4f75' },
      tickText: { color: '#8ea0c2', size: 13 },
      tickLine: { color: '#3a4f75' },
    },
    separator: { color: '#2a3a58' },
    crosshair: {
      horizontal: {
        line: { color: '#3d5a8a' },
        text: { borderColor: '#00e5ff', backgroundColor: '#16203a', color: '#e8eefc' },
      },
      vertical: {
        line: { color: '#3d5a8a' },
        text: { borderColor: '#00e5ff', backgroundColor: '#16203a', color: '#e8eefc' },
      },
    },
  })
}

/** 涨跌配色覆写：跟随用户配色习惯（绿涨红跌 / 红涨绿跌）同步蜡烛、最新价线、成交量柱 */
export function upDownOverrides(mode: UpColorMode): DeepPartial<Styles> {
  const up = mode === 'red' ? '#ff4d6a' : '#00d68f'
  const down = mode === 'red' ? '#00d68f' : '#ff4d6a'
  return {
    candle: {
      bar: {
        upColor: up,
        downColor: down,
        upBorderColor: up,
        downBorderColor: down,
        upWickColor: up,
        downWickColor: down,
      },
      priceMark: { last: { upColor: up, downColor: down } },
    },
    indicator: { bars: [{ upColor: up, downColor: down }] },
  }
}

/** ResizeObserver 的安全包装：挂载点被隐藏（0 尺寸）时不动图表，回到可见尺寸再 resize */
export function observeChartResize(el: HTMLElement, onResize: (w: number, h: number) => void): () => void {
  const ro = new ResizeObserver(() => {
    const w = el.clientWidth
    const h = el.clientHeight
    if (w > 0 && h > 0) onResize(w, h)
  })
  ro.observe(el)
  return () => ro.disconnect()
}

interface CanvasProps {
  host: HTMLElement
  upColor: UpColorMode
  onReadout: (r: ChartReadout | null) => void
}

export interface KlineCanvasHandle {
  applyData: (data: KLineData[]) => void
  updateData: (bar: KLineData) => void
}

/** 大盘 K 线画布：MA + 成交量副图；读数跟随十字线（悬停），离开时回到最新一根 */
const KlineCanvas = forwardRef<KlineCanvasHandle, CanvasProps>(function KlineCanvas({ host, upColor, onReadout }, ref) {
  const { i18n } = useTranslation()
  const chartRef = useRef<Chart | null>(null)
  const cbRef = useRef(onReadout)
  cbRef.current = onReadout
  const upColorRef = useRef(upColor)
  upColorRef.current = upColor
  /** 灌数后下一帧补一次 resize（见挂载效果里的 settle） */
  const settleRef = useRef((): void => {})

  const report = (chart: Chart, data?: KLineData): void => {
    const list0 = chart.getDataList()
    const bar = data ?? list0[list0.length - 1]
    if (!bar) {
      cbRef.current(null)
      return
    }
    const list = chart.getDataList()
    const i = data ? list.findIndex((k) => k.timestamp === data.timestamp) : list.length - 1
    const extras = MA_PERIODS.map((n) => {
      let sum = 0
      let count = 0
      for (let k = i; k >= 0 && k > i - n; k--) {
        sum += list[k].close
        count++
      }
      return { label: `MA${n}`, value: count === n ? fmtPrice(sum / n) : '--' }
    })
    cbRef.current({
      time: bar.timestamp,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume ?? 0,
      extras,
    })
  }

  useEffect(() => {
    ensureStyles()
    const chart = init(host, { locale: klinechartsLocale(), styles: 'bv-dark' })
    chartRef.current = chart
    if (chart) {
      chart.createIndicator('MA', false, { id: 'candle_pane' })
      chart.createIndicator('VOL')
      chart.setStyles(upDownOverrides(upColorRef.current))
    }
    const onCrosshair = (d: Crosshair): void => {
      if (!chart) return
      if (d?.kLineData) report(chart, d.kLineData)
      else report(chart)
    }
    chart?.subscribeAction(ActionType.OnCrosshairChange, onCrosshair)
    const offResize = observeChartResize(host, () => chart?.resize())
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

  // UI 语言切换时同步图表内置文案（klinecharts 支持 setLocale 热切换）
  useEffect(() => {
    chartRef.current?.setLocale(klinechartsLocale())
  }, [i18n.language])

  // 配色习惯切换时同步重绘蜡烛/最新价/成交量颜色
  useEffect(() => {
    chartRef.current?.setStyles(upDownOverrides(upColor))
  }, [upColor])

  useImperativeHandle(
    ref,
    () => ({
      applyData: (data) => {
        const chart = chartRef.current
        if (!chart) return
        settleRef.current()
        chart.applyNewData(data)
        const lastClose = data.length ? data[data.length - 1].close : 0
        chart.setPriceVolumePrecision(precisionFor(lastClose), 2)
        report(chart)
      },
      updateData: (bar) => {
        const chart = chartRef.current
        if (!chart) return
        chart.updateData(bar)
        const list = chart.getDataList()
        if (bar.timestamp >= (list[list.length - 1]?.timestamp ?? 0)) report(chart, bar)
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )

  return null
})

interface Props {
  symbol: string
  interval: string
  onIntervalChange?: (v: string) => void
}

export default function KlineChart({ symbol, interval, onIntervalChange }: Props): JSX.Element {
  const { tickers, subscribeKline, upColor } = useMarket()
  const { t } = useTranslation()
  const canvasRef = useRef<KlineCanvasHandle | null>(null)
  const lastBarRef = useRef(0)
  const [readout, setReadout] = useState<ChartReadout | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let cancelled = false
    const canvas = canvasRef.current
    if (!canvas) return undefined
    setLoading(true)
    setError('')

    void api<{ klines: KlineBar[] }>(`/klines?symbol=${symbol}&interval=${interval}&limit=300`)
      .then((d) => {
        if (cancelled || !canvasRef.current) return
        // klinecharts 9.8 的 KLineData 字段为 timestamp（毫秒）
        const data = d.klines.map((k) => ({
          timestamp: k.time,
          open: k.open,
          high: k.high,
          low: k.low,
          close: k.close,
          volume: k.volume,
        }))
        lastBarRef.current = data.length ? data[data.length - 1].timestamp : 0
        canvasRef.current.applyData(data)
        setLoading(false)
      })
      .catch((e: Error) => {
        if (!cancelled) {
          setError(e.message || i18n.t('dashboard:kline.loadFailed'))
          setLoading(false)
        }
      })

    const off = subscribeKline(symbol, interval, (k: KlineBar) => {
      if (k.time < lastBarRef.current) return
      lastBarRef.current = k.time
      canvasRef.current?.updateData({
        timestamp: k.time,
        open: k.open,
        high: k.high,
        low: k.low,
        close: k.close,
        volume: k.volume,
      })
    })

    return () => {
      cancelled = true
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, interval, subscribeKline, reload])

  const ticker = tickers[symbol]
  const up = (ticker?.changePct ?? 0) >= 0

  return (
    <section className="panel chart-panel">
      <ChartFrame
        className="chart-frame--bare dash-kline-frame"
        symbol={symbol.replace('USDT', '')}
        interval={t(`dashboard:kline.intervals.${interval}`)}
        focusTitle={`${symbol.replace('USDT', '')}/USDT · ${t(`dashboard:kline.intervals.${interval}`)}`}
        readout={readout}
        formatPrice={fmtPrice}
        loading={loading ? t('dashboard:kline.loading', { symbol }) : undefined}
        error={error ? (
          <>
            <span>{error}</span>
            <button className="btn btn-ghost btn-sm" onClick={() => setReload((n) => n + 1)}>
              {t('dashboard:kline.retry')}
            </button>
          </>
        ) : undefined}
        head={(
          <>
            <div className="chart-title">
              <h2>
                {symbol.replace('USDT', '')}
                <em className="pair-quote">/USDT</em>
              </h2>
              {ticker && (
                <>
                  <span className="mono price-lg">{fmtPrice(ticker.last)}</span>
                  <span className={`chg ${up ? 'up' : 'down'}`}>{fmtPct(ticker.changePct)}</span>
                </>
              )}
            </div>
            <div className="interval-group" role="tablist">
              {INTERVALS.map((iv) => (
                <button
                  key={iv.v}
                  className={iv.v === interval ? 'on' : ''}
                  onClick={() => onIntervalChange?.(iv.v)}
                >
                  {t(iv.t)}
                </button>
              ))}
            </div>
          </>
        )}
      >
        {(host) => <KlineCanvas ref={canvasRef} host={host} upColor={upColor} onReadout={setReadout} />}
      </ChartFrame>
    </section>
  )
}
