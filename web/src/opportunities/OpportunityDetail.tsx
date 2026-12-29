import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'
import {
  analyzeBrooks, INTERVAL_MS, OPPORTUNITY_PATH, PLAYBOOKS,
} from 'biance-vision-brooks'
import type { CandleRow, Opportunity } from 'biance-vision-brooks'
import { api } from '../api'
import BrooksChart from '../brooks/BrooksChart'
import { useMarket } from '../market/MarketContext'
import { fmtDateTime } from '../utils'
import { GateStrip, fmtPct } from './components/GateStrip'

const STRUCTURE_ALERT_WINDOW = 120

/** T12（§2.4）：`?event=<id>` 深链弹层。K 线按机会自己的 swingK 与 asOf=closeTime 重算（复用结构预警详情取数方式）。 */
export default function OpportunityDetail({ id, onClose }: { id: string; onClose: () => void }): JSX.Element {
  const { t } = useTranslation()
  const { upColor } = useMarket()
  const [, setSearchParams] = useSearchParams()
  const [event, setEvent] = useState<Opportunity | null>(null)
  const [candles, setCandles] = useState<CandleRow[]>([])
  const [error, setError] = useState<'eventError' | 'chartError' | null>(null)
  const [stake, setStake] = useState<number | null>(null)
  const [payout, setPayout] = useState<number | null>(null)
  const [stakeError, setStakeError] = useState<string | null>(null)
  const [payoutError, setPayoutError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const abort = new AbortController()
    void (async () => {
      let data: { opportunity: Opportunity }
      try {
        data = await api<{ opportunity: Opportunity }>(OPPORTUNITY_PATH + '/' + encodeURIComponent(id), { signal: abort.signal })
        if (abort.signal.aborted) return
        setEvent(data.opportunity)
      } catch {
        if (!abort.signal.aborted) setError('eventError')
        return
      }
      const { symbol, marketType, interval, closeTime, openTime } = data.opportunity
      const query = new URLSearchParams({
        symbol, marketType, interval, priceType: 'trade',
        asOf: String(closeTime), to: String(openTime), limit: String(STRUCTURE_ALERT_WINDOW),
      })
      try {
        const result = await api<{ candles: CandleRow[] }>('/market/candles?' + query, { signal: abort.signal })
        if (abort.signal.aborted) return
        const closed = result.candles.filter((candle) => candle.isClosed && candle.closeTime <= closeTime)
        if (closed.at(-1)?.openTime !== openTime) {
          setError('chartError')
          return
        }
        let start = closed.length - 1
        while (start > 0 && closed[start].openTime - closed[start - 1].openTime === INTERVAL_MS[interval]) start--
        setCandles(closed.slice(start))
      } catch {
        if (!abort.signal.aborted) setError('chartError')
      }
    })()
    return () => abort.abort()
  }, [id])

  const close = (): void => {
    setSearchParams({}, { replace: true })
    onClose()
  }

  const act = async (action: 'taken' | 'passed'): Promise<void> => {
    if (action === 'taken') {
      const s = stake === null || !Number.isFinite(stake) || stake <= 0
      const p = payout === null || !Number.isFinite(payout) || payout <= 0
      setStakeError(s ? t('opportunities:invalidPositive') : null)
      setPayoutError(p ? t('opportunities:invalidPositive') : null)
      if (s || p) return
    }
    setBusy(true)
    try {
      const body: Record<string, unknown> = { action }
      if (action === 'taken') { body.stake = stake; body.totalPayout = payout }
      await api(OPPORTUNITY_PATH + '/' + encodeURIComponent(id) + '/actions', { method: 'POST', body })
      close()
    } catch {
      /* 状态机 409 等错误：关闭弹层由列表刷新呈现 */
    } finally {
      setBusy(false)
    }
  }

  const bars = candles.map((candle) => ({
    time: candle.openTime, closeTime: candle.closeTime,
    open: Number(candle.open), high: Number(candle.high), low: Number(candle.low),
    close: Number(candle.close), volume: Number(candle.volume), quoteVolume: Number(candle.quoteVolume), closed: true,
  }))
  // 详情图必须用该机会手册自己的摆动尺度与 asOf=closeTime 重算，否则图上的结构与证据对不上
  const swingK = event ? PLAYBOOKS[event.playbookId].swingK : 3
  const analysis = event && bars.length > 0
    ? analyzeBrooks(bars, { swingK, asOf: event.closeTime })
    : null

  const notified = event?.notified ?? false

  return (
    <div className="opp-detail-overlay" role="dialog" aria-modal="true" aria-label={t('opportunities:detail.title')}>
      <section className="opp-detail" data-testid="opportunity-detail">
        <header className="opp-detail-head">
          <h2>{event ? `${event.symbol} · ${event.interval} ${event.kind}` : t('opportunities:detail.title')}</h2>
          <button type="button" className="btn btn-ghost" onClick={close}>{t('opportunities:detail.back')}</button>
        </header>
        {event && (
          <>
            <h3 className="opp-detail-checks-title">{t('opportunities:detail.checks')}</h3>
            <GateStrip report={event.report} stake={stake} payout={payout} onStakeChange={setStake} onPayoutChange={setPayout} />
            <div className="opp-detail-body">
            <div className="opp-detail-left">
              {bars.length > 0 && (
                <div className="opp-detail-chart">
                  <BrooksChart bars={bars} analysis={analysis} upColor={upColor} highlightTime={event.openTime}
                    display={{ swings: true, legs: false, ema: false, io: false, signals: true, regime: false }} />
                </div>
              )}
              {error === 'chartError' && <p role="alert">{t('opportunities:detail.chartError')}</p>}
              {bars.length === 0 && error === null && <p role="status">{t('opportunities:detail.chartLoading')}</p>}
            </div>
            <div className="opp-detail-right">
              <h3>{t('opportunities:detail.higherFacts')}</h3>
              <dl className="opp-detail-facts">
                <div><dt>Always In / {t('opportunities:detail.higherFacts')}</dt><dd>{String((event.report.steps[1].evidence as Record<string, unknown>).higherDirection ?? '—')}</dd></div>
                <div><dt>{t('opportunities:history.side')}</dt><dd>{event.report.outcome?.side ?? '—'}</dd></div>
                <div><dt>{t('opportunities:card.entryPrice')}</dt><dd className="mono">{event.report.plan?.entry ?? fmtPct(event.report.legRatio.ratio)}</dd></div>
                <div><dt>{t('opportunities:card.initialStop')}</dt><dd className="mono">{event.report.plan?.stop ?? '—'}</dd></div>
              </dl>
              <h3>{t('opportunities:detail.timeline')}</h3>
              <ol className="opp-timeline">
                <li>{t('opportunities:detail.timelineClosed')} <span className="mono">{fmtDateTime(event.closeTime)}</span></li>
                <li>{t('opportunities:detail.timelineKnown')} <span className="mono">{fmtDateTime(event.knownAt)}</span></li>
                <li>{t('opportunities:detail.timelineCreated')} <span className="mono">{fmtDateTime(event.createdAt)}</span></li>
                <li>{notified ? t('opportunities:detail.notified') : t('opportunities:detail.notDelivered')}</li>
              </ol>
              <h3>{t('opportunities:detail.amountInputs')}</h3>
              <div className="opp-amount-inputs">
                <label><span className="opp-req-line">{t('opportunities:gates.stake')}<span aria-hidden="true" className="req">*</span></span>
                  <input inputMode="decimal" value={stake === null ? '' : String(stake)} aria-required="true"
                    aria-invalid={stakeError !== null} onBlur={() => { if (stake === null || !Number.isFinite(stake) || stake <= 0) setStakeError(t('opportunities:invalidPositive')); else setStakeError(null) }}
                    onChange={(e) => setStake(e.target.value.trim() === '' ? null : Number(e.target.value))} />
                  {stakeError && <span role="alert" className="opp-gate-warn">{stakeError}</span>}
                </label>
                <label><span className="opp-req-line">{t('opportunities:gates.payout')}<span aria-hidden="true" className="req">*</span></span>
                  <input inputMode="decimal" value={payout === null ? '' : String(payout)} aria-required="true"
                    aria-invalid={payoutError !== null} onBlur={() => { if (payout === null || !Number.isFinite(payout) || payout <= 0) setPayoutError(t('opportunities:invalidPositive')); else setPayoutError(null) }}
                    onChange={(e) => setPayout(e.target.value.trim() === '' ? null : Number(e.target.value))} />
                  {payoutError && <span role="alert" className="opp-gate-warn">{payoutError}</span>}
                </label>
              </div>
              <footer className="opp-detail-actions">
                <button type="button" className="btn btn-ghost" disabled={busy || event.status !== 'active'} onClick={() => void act('passed')}>{t('opportunities:card.giveUp')}</button>
                <button type="button" className="btn btn-primary" disabled={busy || event.status !== 'active'} onClick={() => void act('taken')}>{t('opportunities:eventPage.placeOrder')}</button>
              </footer>
              <p className="opp-card-disclaimer">{t('opportunities:eventPage.footer')}</p>
            </div>
            </div>
          </>
        )}
        {error === 'eventError' && <p role="alert">{t('opportunities:detail.eventError')}</p>}
      </section>
    </div>
  )
}
