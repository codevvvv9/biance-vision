import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { INTERVAL_MS } from 'biance-vision-brooks'
import type { Interval } from 'biance-vision-brooks'
import { useTicker } from '../../hooks/useTicker'
import { fmtDateTime } from '../../utils'
import type { OpportunityDisciplineCount, OpportunityMonitorSeries } from '../../types'

/** 距下一根收盘的相对倒计时（原型形态：03:40 / 1:20:05，非绝对时间戳） */
function fmtCountdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0')
  const sec = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${m}:${sec}` : `${m}:${sec}`
}

const EVENT_TIER_LABELS: Record<string, string> = { '10m': '10m', '30m': '30m', '1h': '1h', '1d': '1d' }

function nextClose(series: OpportunityMonitorSeries[], interval: string): number | null {
  const row = series.find((s) => s.interval === interval && s.openTime !== null)
  if (!row || row.openTime === null) return null
  return row.openTime + (INTERVAL_MS[interval as Interval] ?? 0)
}

/** 下一根收盘：每秒自调度刷新相对倒计时（useTicker，页面隐藏时自动暂停） */
function NextClosePanel({ series }: { series: OpportunityMonitorSeries[] }): JSX.Element {
  const { t } = useTranslation()
  const [, setTick] = useState(0)
  useTicker(() => setTick((n) => n + 1), 1000)
  return (
    <section className="opp-side-panel" aria-label={t('opportunities:sidebar.nextClose')}>
      <h2>{t('opportunities:sidebar.nextClose')}</h2>
      <ul className="opp-side-list mono">
        {['5m', '15m', '1h', '4h', '1d'].map((interval) => {
          const ts = nextClose(series, interval)
          const horizonKey = interval === '5m' ? '10m' : interval === '15m' ? '30m' : interval
          return (
            <li key={interval}>
              <span>{interval} · {t(`opportunities:drawer.horizon.${horizonKey}`)}</span>
              <span className="opp-nextclose">{ts ? fmtCountdown(ts - Date.now()) : '—'}</span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export interface DisciplinePanelProps {
  discipline: Record<string, OpportunityDisciplineCount>
  monitor: { checkedAt: number; series: OpportunityMonitorSeries[] }
  paused: boolean
  symbol: string | null
}

/** 右栏：今日纪律 / 下一根收盘 / 监控状态（§2.3） */
export function DisciplinePanel({ discipline, monitor, paused, symbol }: DisciplinePanelProps): JSX.Element {
  const { t } = useTranslation()
  const event = discipline['event-contract']
  const perp = discipline.perpetual
  const series = monitor.series.filter((s) => symbol === null || s.symbol === symbol)

  return (
    <aside className="opp-sidebar">
      <section className="opp-side-panel" aria-label={t('opportunities:sidebar.discipline')} data-testid="discipline-panel">
        <h2>{t('opportunities:sidebar.discipline')}</h2>
        {paused && <p className="opp-banner opp-banner-stop" role="status">{t('opportunities:banner.stopLoss')}</p>}
        <p data-testid="event-discipline">{t('opportunities:sidebar.eventCount', { taken: event?.takenToday ?? 0, max: event?.maxPerDay ?? 3 })}</p>
        <div className="opp-slots" aria-hidden="true">
          {Array.from({ length: event?.maxPerDay ?? 3 }).map((_, i) => (
            <span key={i} className={`opp-slot ${i < (event?.takenToday ?? 0) ? 'filled' : ''}`} />
          ))}
        </div>
        <ul className="opp-side-list">
          {Object.entries(EVENT_TIER_LABELS).map(([tier]) => (
            <li key={tier} className={((event?.tiers?.[tier] ?? 0) > 0) ? 'locked' : ''}>
              {t('opportunities:sidebar.tierLine', { tier, count: event?.tiers?.[tier] ?? 0 })}
              {(event?.tiers?.[tier] ?? 0) > 0 && <span className="opp-lock">🔒 {t('opportunities:sidebar.tierLocked', { count: event?.tiers?.[tier] ?? 0 })}</span>}
            </li>
          ))}
        </ul>
        <p>{t('opportunities:sidebar.perpCount', { taken: perp?.takenToday ?? 0, max: perp?.maxPerDay ?? 3 })}</p>
        <p className="muted">{t('opportunities:sidebar.lossStop', { loss: 0 })}</p>
      </section>

      <NextClosePanel series={monitor.series} />

      <section className="opp-side-panel" aria-label={t('opportunities:sidebar.monitor')}>
        <h2>{t('opportunities:sidebar.monitor')}</h2>
        {series.length === 0 && <p className="muted">{t('opportunities:sidebar.empty')}</p>}
        <ul className="opp-side-list" data-testid="monitor-list">
          {series.map((s) => (
            <li key={`${s.playbookId}|${s.marketType}|${s.symbol}|${s.interval}`} className={s.status === 'monitoring' ? 'ok' : 'warn'}>
              {s.symbol} · {s.interval} · {s.playbookId === 'event-contract' ? t('opportunities:card.event') : t('opportunities:card.perp')} · {s.status}
            </li>
          ))}
        </ul>
        <p className="muted">{t('opportunities:sidebar.channel')}</p>
      </section>
    </aside>
  )
}
