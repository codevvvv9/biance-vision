import { Fragment, useState } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { INTERVAL_MS } from 'biance-vision-brooks'
import type { Interval } from 'biance-vision-brooks'
import { useTicker } from '../../hooks/useTicker'
import { IconLock, IconSliders } from '../../components/Icons'
import { fmtCountdown, horizonWord, monitorStatus } from '../labels'
import type { OpportunityDisciplineCount, OpportunityMonitorSeries } from '../../types'

const EVENT_TIERS = ['10m', '30m', '1h', '1d'] as const
/** 「下一根收盘」五行：评估周期 → 它对应的档位/用途（文案键 sidebar.nextClose.<interval>） */
const CLOCK_ROWS: Interval[] = ['5m', '15m', '1h', '4h', '1d']

function useClock(): number {
  const [, setTick] = useState(0)
  useTicker(() => setTick((n) => n + 1), 1000)
  return Date.now()
}

/** 序列 openTime = 最新已收盘那根的开盘时间（sweep 游标），所以下一根收盘 = openTime + 2 × 周期 */
function nextClose(series: OpportunityMonitorSeries[], interval: string): number | null {
  const row = series.find((s) => s.interval === interval && s.openTime !== null)
  if (!row || row.openTime === null) return null
  return row.openTime + 2 * (INTERVAL_MS[interval as Interval] ?? 0)
}

function fmtDelay(delay: number | null): string {
  if (delay === null || !Number.isFinite(delay)) return '—'
  const ms = Math.max(0, delay)
  return ms <= 90_000 ? `${Math.round(ms / 1000)}s` : fmtCountdown(ms)
}

interface SymbolHealth { paused: boolean; note: string; delay: number | null }

/** 每秒自调度刷新相对倒计时（useTicker：setTimeout 自调度，页面隐藏时自动暂停） */
function NextClosePanel({ series }: { series: OpportunityMonitorSeries[] }): JSX.Element {
  const { t } = useTranslation()
  const now = useClock()
  const rows = CLOCK_ROWS.map((interval) => ({ interval, ts: nextClose(series, interval) }))
  const soonest = Math.min(...rows.filter((r) => r.ts !== null && r.ts > now).map((r) => r.ts as number))
  return (
    <section className="opp-panel" aria-label={t('opportunities:sidebar.nextCloseTitle')} data-testid="next-close-panel">
      <div className="opp-panel-head">
        <h2>{t('opportunities:sidebar.nextCloseTitle')}</h2>
        <span className="opp-panel-meta">{t('opportunities:sidebar.nextCloseMeta')}</span>
      </div>
      <div className="opp-panel-body">
        <ul className="opp-side-list">
          {rows.map((r) => (
            <li key={r.interval} className="opp-kv">
              <span className="k">{t(`opportunities:sidebar.nextClose.${r.interval}`)}</span>
              <span className={`v${r.ts !== null && r.ts === soonest ? ' soon' : ''}`}>{r.ts === null ? '—' : fmtCountdown(r.ts - now)}</span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}

export interface DisciplinePanelProps {
  discipline: Record<string, OpportunityDisciplineCount>
  monitor: { checkedAt: number; series: OpportunityMonitorSeries[] }
  paused: boolean
  symbol: string | null
  /** 已发布手册的启用与保存状态（来自手册设置，DB 列表动态）：未保存 = 未监控，标「未保存」 */
  books?: { id: string; name: string; enabled: boolean; saved: boolean }[]
  onOpenSettings?: () => void
}

/** 手册行状态词：未保存 → 未保存（琥珀警示）；已保存停用 → 已停用；否则 → 开启 */
function bookStatus(t: TFunction, book: { enabled: boolean; saved: boolean } | undefined): { text: string; warn: boolean } {
  if (!book || !book.saved) return { text: t('opportunities:sidebar.bookUnsaved'), warn: true }
  if (!book.enabled) return { text: t('opportunities:sidebar.bookOff'), warn: true }
  return { text: t('opportunities:sidebar.bookOn'), warn: false }
}

/** 右栏：今日纪律 / 下一根收盘 / 监控状态（设计稿 §2.3） */
export function DisciplinePanel({ discipline, monitor, paused, symbol, books, onOpenSettings }: DisciplinePanelProps): JSX.Element {
  const { t } = useTranslation()
  const now = useClock()
  const event = discipline['event-contract']
  const perp = discipline.perpetual
  const series = monitor.series.filter((s) => symbol === null || s.symbol === symbol)
  const today = new Date(now).toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' }).slice(5)

  // 监控状态按交易对聚合：任一序列暂停 → 该交易对暂停；延迟 = 评估时间 − 收盘时间
  // 档位行：有单的档位独立成行（琥珀锁标），连续没单的档位合并成一行「30 分钟 / 1 小时 / 1 天 → 0 / 0 / 0」（V2 设计稿 02）
  const tierRows: { tiers: string[]; taken: number }[] = []
  for (const tier of EVENT_TIERS) {
    const n = event?.tiers?.[tier] ?? 0
    const lastRow = tierRows[tierRows.length - 1]
    if (n > 0) tierRows.push({ tiers: [tier], taken: n })
    else if (lastRow && lastRow.taken === 0) lastRow.tiers.push(tier)
    else tierRows.push({ tiers: [tier], taken: 0 })
  }

  const bySymbol = new Map<string, SymbolHealth>()
  for (const s of series) {
    const st = monitorStatus(t, s.status)
    const delay = s.openTime !== null && s.evaluatedAt !== null ? s.evaluatedAt - (s.openTime + (INTERVAL_MS[s.interval as Interval] ?? 0)) : null
    const prev = bySymbol.get(s.symbol) ?? { paused: false, note: '', delay: null }
    bySymbol.set(s.symbol, {
      paused: prev.paused || st.paused,
      note: prev.note || (st.paused ? t('opportunities:monitor.seriesPaused', { interval: s.interval, status: st.text }) : ''),
      delay: prev.delay ?? delay,
    })
  }

  return (
    <aside className="opp-rail">
      {paused && <p className="opp-banner opp-banner-stop" role="status"><IconLock />{t('opportunities:banner.stopLoss')}</p>}
      <section className="opp-panel" aria-label={t('opportunities:sidebar.discipline')} data-testid="discipline-panel">
        <div className="opp-panel-head">
          <h2>{t('opportunities:sidebar.discipline')}</h2>
          <span className="opp-panel-meta opp-sub-mono">{today}</span>
        </div>
        <div className="opp-panel-body" data-testid="event-discipline">
          <div className="opp-kv">
            <span className="k">{t('opportunities:sidebar.eventToday')}</span>
            <span className="v">{event?.takenToday ?? 0}/{event?.maxPerDay ?? 3}</span>
            <span className="opp-slots" aria-hidden="true">{Array.from({ length: event?.maxPerDay ?? 3 }, (_, i) => <i key={i} className={i < (event?.takenToday ?? 0) ? 'on' : ''} />)}</span>
          </div>
          <ul className="opp-side-list">
            {tierRows.map((row) => row.taken > 0 ? (
              <li key={row.tiers[0]} className="opp-kv locked">
                <span className="k">{t('opportunities:sidebar.tier', { tier: horizonWord(t, row.tiers[0]!) })}</span>
                <span className="v">{t('opportunities:sidebar.tierTaken', { count: row.taken })}</span>
                <span className="opp-slots" aria-hidden="true"><i className="lock" /></span>
              </li>
            ) : (
              <li key={row.tiers.join('+')} className="opp-kv" data-testid="event-tiers-free">
                <span className="k">{row.tiers.map((tier) => horizonWord(t, tier)).join(' / ')}</span>
                <span className="v">{row.tiers.map(() => '0').join(' / ')}</span>
              </li>
            ))}
          </ul>
          <div className="opp-kv">
            <span className="k">{t('opportunities:sidebar.perpToday')}</span>
            <span className="v">{perp?.takenToday ?? 0}/{perp?.maxPerDay ?? 3}</span>
            <span className="opp-slots" aria-hidden="true">{Array.from({ length: perp?.maxPerDay ?? 3 }, (_, i) => <i key={i} className={i < (perp?.takenToday ?? 0) ? 'on' : ''} />)}</span>
          </div>
          <div className="opp-kv">
            <span className="k">{t('opportunities:sidebar.dailyLoss')}</span>
            <span className="v">{t('opportunities:sidebar.lossUnknown')} <span className="k">/ {t('opportunities:sidebar.lossStop')}</span></span>
          </div>
        </div>
      </section>

      <NextClosePanel series={monitor.series} />

      <section className="opp-panel" aria-label={t('opportunities:sidebar.monitor')}>
        <div className="opp-panel-head">
          <h2>{t('opportunities:sidebar.monitor')}</h2>
          {onOpenSettings && <button type="button" className="btn btn-ghost" onClick={onOpenSettings}><IconSliders />{t('opportunities:sidebar.edit')}</button>}
        </div>
        <div className="opp-panel-body">
          {series.length === 0 && <p className="opp-note" data-testid="monitor-list">{t('opportunities:sidebar.empty')}</p>}
          {series.length > 0 && (
            <div className="opp-watch" data-testid="monitor-list">
              {[...bySymbol.entries()].map(([sym, st]) => (
                <Fragment key={sym}>
                  <span className="sym">{sym}</span>
                  <span className={`st ${st.paused ? 'gap' : 'ok'}`}>
                    {st.paused ? st.note : t('opportunities:monitor.okDelay', { delay: fmtDelay(st.delay) })}
                  </span>
                </Fragment>
              ))}
            </div>
          )}
          {(books ?? []).map((book, index) => (
            <div
              key={book.id}
              className={`opp-kv${index === 0 ? ' opp-kv-gap' : ''}`}
              data-testid={`book-status-${book.id}`}
            >
              <span className="k">{book.name}</span>
              <span className={`v${bookStatus(t, book).warn ? ' warn' : ''}`}>{bookStatus(t, book).text}</span>
            </div>
          ))}
          <div className="opp-kv">
            <span className="k">{t('opportunities:sidebar.channelLabel')}</span>
            <span className="v">{t('opportunities:sidebar.channel')}</span>
          </div>
        </div>
      </section>
    </aside>
  )
}
