/**
 * K 线外壳（ChartFrame）：全站六处 K 线共用的「框」——
 * - 面板头（可选，有面板头的页面放标题与工具）+ 右上角放大按钮
 * - 图例行：交易对 · 周期 · 叠加标签 · 读数（悬停跟随十字线，无悬停显示最新一根）
 * - 图表挂载点：host 节点只创建一次，放大时整个搬进专注浮层（同一 DOM、同一图表实例，不重挂载、不重新取数）
 * - 专注浮层：盖满视口、层叠在弹层/抽屉之上；Esc / 收起按钮退出，焦点归还放大按钮；
 *   桌面浏览器支持时头部多一个「浏览器全屏」（隐藏地址栏）
 * - 加载 / 错误 / 空态由调用方给文案节点，内外同一套
 * 规范：docs/ui-style-guide.md §8.1
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { fmtVol } from '../../utils'
import { IconExpand, IconShrink } from '../Icons'
import { useLayerFocus } from '../../hooks/useLayerFocus'
import { useFullscreen } from '../../hooks/useFullscreen'
import './chart-frame.css'

/** 图例行读数：悬停时跟随十字线，无悬停时显示最新一根 */
export interface ChartReadout {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number
  /** 额外读数（如均线值），跟在量后面 */
  extras?: { label: string; value: string }[]
}

export interface ChartFrameProps {
  /** 图例行：交易对 */
  symbol: ReactNode
  /** 图例行：周期 */
  interval?: ReactNode
  /** 脚注图例里的叠加标签（Always In 等），与参考线图例同一行 */
  tags?: ReactNode
  /** 面板头内容（标题、工具按钮）；不传则图例行是第一行 */
  head?: ReactNode
  /** 脚注图例（参考线、EMA、信号棒） */
  footer?: ReactNode
  /** 放大态头部：标题与副标题 */
  focusTitle: ReactNode
  focusSubtitle?: ReactNode
  readout?: ChartReadout | null
  /** 价格格式化（跟随品种精度） */
  formatPrice?: (v: number) => string
  /** 加载中文案节点；有值即显示加载面 */
  loading?: ReactNode
  /** 出错文案节点（含重试按钮由调用方给）；有值即显示错误面 */
  error?: ReactNode
  /** 无数据文案节点 */
  empty?: ReactNode
  className?: string
  /** 图表内容：拿到稳定的挂载节点与放大态 */
  children: (host: HTMLDivElement, expanded: boolean) => ReactNode
}

const MIN_READOUT_WIDTH = 640

/** 读数时间：日内周期显示 HH:MM，落在零点的（日线等）显示 MM-DD */
function fmtBarTime(ts: number): string {
  const d = new Date(ts)
  if (d.getHours() === 0 && d.getMinutes() === 0) return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function Readout({ readout, formatPrice }: { readout: ChartReadout | null; formatPrice: (v: number) => string }): JSX.Element | null {
  if (!readout) return null
  const tone = readout.close >= readout.open ? 'up' : 'down'
  return (
    <span className="chart-frame-readout" data-testid="chart-readout">
      <span className="t"><i>{fmtBarTime(readout.time)}</i></span>
      <span className="ohl"><i>O</i><b className={tone}>{formatPrice(readout.open)}</b></span>
      <span className="ohl"><i>H</i>{formatPrice(readout.high)}</span>
      <span className="ohl"><i>L</i>{formatPrice(readout.low)}</span>
      <span className="c"><i>C</i><b className={tone}>{formatPrice(readout.close)}</b></span>
      <span className="vol"><i>V</i>{fmtVol(readout.volume)}</span>
      {readout.extras?.map((x) => (
        <span key={x.label} className="extra"><i>{x.label}</i>{x.value}</span>
      ))}
    </span>
  )
}

export default function ChartFrame({
  symbol, interval, tags, head, footer, focusTitle, focusSubtitle, readout = null, formatPrice,
  loading, error, empty, className = '', children,
}: ChartFrameProps): JSX.Element {
  const { t } = useTranslation()
  const price = formatPrice ?? String
  /** 图表挂载节点：只创建一次，放大时在原位与浮层之间搬动 */
  const [host] = useState(() => {
    const el = document.createElement('div')
    el.className = 'chart-host'
    return el
  })
  const [expanded, setExpanded] = useState(false)
  const [nativeFsCapable] = useState(() => typeof document !== 'undefined' && Boolean(document.fullscreenEnabled))
  const inlineBodyRef = useRef<HTMLDivElement | null>(null)
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const overlayBodyRef = useRef<HTMLDivElement | null>(null)
  const expandBtnRef = useRef<HTMLButtonElement | null>(null)
  const fs = useFullscreen<HTMLDivElement>()

  const close = useCallback(() => {
    // 浏览器全屏里按 Esc：先退浏览器全屏，浮层保留（再按一次才退出放大）
    if (document.fullscreenElement) {
      void document.exitFullscreen()
      return
    }
    setExpanded(false)
  }, [])
  useLayerFocus(overlayRef, expanded, true, close)

  // 放大 / 收起：搬动挂载节点。浮层常驻 DOM 且不经过 display:none（只切 visibility），
  // 否则 klinecharts 的 y 轴画布在「隐藏 → 搬回」的同一帧里拿不到新的像素尺寸，轴会被拉伸
  useLayoutEffect(() => {
    const slot = expanded ? overlayBodyRef.current : inlineBodyRef.current
    if (slot && host.parentNode !== slot) slot.appendChild(host)
  }, [expanded, host])

  // 放大期间锁定页面滚动
  useEffect(() => {
    if (!expanded) return undefined
    const root = document.documentElement
    const prev = root.style.overflow
    root.style.overflow = 'hidden'
    return () => {
      root.style.overflow = prev
    }
  }, [expanded])

  const masks = (
    <>
      {loading ? <div className="chart-mask" role="status">{loading}</div> : null}
      {error ? <div className="chart-mask error" role="alert">{error}</div> : null}
      {!loading && !error && empty ? <div className="chart-mask">{empty}</div> : null}
    </>
  )
  const expandButton = (inFocus: boolean): ReactNode => inFocus ? (
    <button
      type="button"
      className="chart-expand chart-expand--close"
      aria-label={t('common:chart.exit')}
      title={t('common:chart.exit')}
      data-testid="chart-collapse"
      onClick={close}
    >
      <IconShrink />
    </button>
  ) : (
    <button
      type="button"
      className="chart-expand"
      aria-label={t('common:chart.expand')}
      title={t('common:chart.expand')}
      data-testid="chart-expand"
      ref={expandBtnRef}
      onClick={() => setExpanded(true)}
    >
      <IconExpand />
    </button>
  )
  const strip = (inFocus: boolean, withExpand: boolean): ReactNode => (
    <div className="chart-frame-strip" data-testid="chart-strip">
      <span className="chart-frame-symbol">{symbol}</span>
      {interval !== undefined && interval !== null && interval !== '' && <span className="chart-frame-interval">{interval}</span>}
      <Readout readout={readout} formatPrice={price} />
      <span className="chart-frame-grow" />
      {inFocus && <span className="chart-frame-hint">{t('common:chart.hint')}<kbd>Esc</kbd>{t('common:chart.hintEsc')}</span>}
      {withExpand && expandButton(false)}
    </div>
  )

  return (
    <>
      <div className={`chart-frame ${className}`} data-expanded={expanded ? 'true' : 'false'} data-testid="chart-frame">
        {head !== undefined && (
          <div className="chart-frame-head">
            {head}
            <div className="chart-frame-actions">{expandButton(false)}</div>
          </div>
        )}
        {strip(false, head === undefined)}
        <div className="chart-frame-body" ref={inlineBodyRef} data-testid="chart-frame-body">
          {children(host, expanded)}
          {masks}
        </div>
        {(footer !== undefined || tags !== undefined) && <div className="chart-frame-foot">{tags}{footer}</div>}
      </div>
      {createPortal(
        <div
          className={`chart-focus${expanded ? ' is-open' : ''}`}
          role="dialog"
          aria-modal="true"
          aria-hidden={!expanded}
          aria-label={typeof focusTitle === 'string' ? focusTitle : t('common:chart.focusLabel')}
          tabIndex={-1}
          ref={(el) => {
            overlayRef.current = el
            fs.ref.current = el
          }}
          data-testid="chart-focus"
        >
          <div className="chart-focus-head">
            <div className="chart-focus-title">
              <strong>{focusTitle}</strong>
              {focusSubtitle !== undefined && focusSubtitle !== null && <span>{focusSubtitle}</span>}
            </div>
            <span className="chart-frame-grow" />
            {nativeFsCapable && (
              <button
                type="button"
                className="chart-expand"
                aria-label={t('common:chart.browserFullscreen')}
                title={t('common:chart.browserFullscreen')}
                data-testid="chart-browser-fullscreen"
                onClick={fs.toggle}
              >
                <IconExpand />
              </button>
            )}
            {expandButton(true)}
          </div>
          {strip(true, false)}
          <div className="chart-focus-body" ref={overlayBodyRef} data-testid="chart-focus-body">
            {masks}
          </div>
          {(footer !== undefined || tags !== undefined) && <div className="chart-frame-foot">{tags}{footer}</div>}
        </div>,
        document.body,
      )}
    </>
  )
}
