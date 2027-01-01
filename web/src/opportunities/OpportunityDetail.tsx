import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useSearchParams } from 'react-router-dom'
import {
  analyzeBrooks, ENGINE_VERSION, INTERVAL_MS, OPPORTUNITY_PATH, PLAYBOOKS,
} from 'biance-vision-brooks'
import type { CandleRow, Opportunity } from 'biance-vision-brooks'
import { api } from '../api'
import BrooksChart from '../brooks/BrooksChart'
import { useMarket } from '../market/MarketContext'
import { useTicker } from '../hooks/useTicker'
import { useLayerFocus } from '../hooks/useLayerFocus'
import { higherTf } from './labels'
import {
  dirWord, fmtClock, fmtClockSec, fmtCountdown, fmtInt, fmtPrice, fmtPct, fmtQty, horizonWord, kindLabel, kindShort, rejectReason, sideWord,
} from './labels'
import {
  IconArrowDownRight, IconArrowUpRight, IconCheck, IconClock, IconClose, IconCross, IconMinus,
} from '../components/Icons'

const CHART_WINDOW = 120
type Tone = 'pass' | 'fail' | 'wait' | 'skip'

/** `?event=<id>` 深链弹层（设计稿 §2.4）：左 = 十项检查 + K 线；右 = 高一档事实 + 提醒时间线 + 保本输入 */
export default function OpportunityDetail({ id, onClose }: { id: string; onClose: () => void }): JSX.Element {
  const { t } = useTranslation()
  const { upColor } = useMarket()
  const [, setSearchParams] = useSearchParams()
  const rootRef = useRef<HTMLElement>(null)
  const [event, setEvent] = useState<Opportunity | null>(null)
  const [candles, setCandles] = useState<CandleRow[]>([])
  const [error, setError] = useState<'eventError' | 'chartError' | null>(null)
  const [stake, setStake] = useState<number | null>(null)
  const [payout, setPayout] = useState<number | null>(null)
  const [stakeError, setStakeError] = useState<string | null>(null)
  const [payoutError, setPayoutError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [, setTick] = useState(0)
  const live = event?.status === 'active' && event.expiresAt !== null && event.expiresAt > Date.now()
  useTicker(() => setTick((n) => n + 1), 1000, { enabled: live })
  useLayerFocus(rootRef, true, true, () => {
    setSearchParams({}, { replace: true })
    onClose()
  })

  useEffect(() => {
    const abort = new AbortController()
    void (async () => {
      let data: { opportunity: Opportunity }
      try {
        data = await api<{ opportunity: Opportunity }>(`${OPPORTUNITY_PATH}/${encodeURIComponent(id)}`, { signal: abort.signal })
        if (abort.signal.aborted) return
        setEvent(data.opportunity)
      } catch {
        if (!abort.signal.aborted) setError('eventError')
        return
      }
      const { symbol, marketType, interval, closeTime, openTime } = data.opportunity
      const query = new URLSearchParams({
        symbol, marketType, interval, priceType: 'trade',
        asOf: String(closeTime), to: String(openTime), limit: String(CHART_WINDOW),
      })
      try {
        const result = await api<{ candles: CandleRow[] }>(`/market/candles?${query}`, { signal: abort.signal })
        if (abort.signal.aborted) return
        const closed = result.candles.filter((candle) => candle.isClosed && candle.closeTime <= closeTime)
        if (closed.at(-1)?.openTime !== openTime) {
          setError('chartError')
          return
        }
        let start = closed.length - 1
        while (start > 0 && closed[start]!.openTime - closed[start - 1]!.openTime === INTERVAL_MS[interval]) start--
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

  const act = async (body: Record<string, unknown>): Promise<void> => {
    setBusy(true)
    try {
      await api(`${OPPORTUNITY_PATH}/${encodeURIComponent(id)}/actions`, { method: 'POST', body })
      close()
    } catch {
      /* 状态机 409 等：关闭弹层由列表刷新呈现 */
    } finally {
      setBusy(false)
    }
  }
  const take = (): void => {
    if (event?.playbookId === 'perpetual') {
      if (event.report.plan) void act({ action: 'entry', entryPrice: event.report.plan.entry, qty: event.report.plan.qty })
      return
    }
    const s = stake === null || !Number.isFinite(stake) || stake <= 0
    const p = payout === null || !Number.isFinite(payout) || payout <= 0
    setStakeError(s ? t('opportunities:invalidPositive') : null)
    setPayoutError(p ? t('opportunities:invalidPositive') : null)
    if (s || p) return
    void act({ action: 'taken', stake, totalPayout: payout })
  }

  const bars = candles.map((candle) => ({
    time: candle.openTime, closeTime: candle.closeTime,
    open: Number(candle.open), high: Number(candle.high), low: Number(candle.low),
    close: Number(candle.close), volume: Number(candle.volume), quoteVolume: Number(candle.quoteVolume), closed: true,
  }))
  // 详情图必须用该机会手册自己的摆动尺度与 asOf=closeTime 重算，否则图上的结构与证据对不上
  const swingK = event ? PLAYBOOKS[event.playbookId].swingK : 3
  const analysis = event && bars.length > 0 ? analyzeBrooks(bars, { swingK, asOf: event.closeTime }) : null

  if (!event) {
    return (
      <>
        <div className="opp-scrim" onClick={close} />
        <div className="opp-modal" role="dialog" aria-modal="true" aria-label={t('opportunities:detail.title')}>
          <section className="opp-modal-card" ref={rootRef} tabIndex={-1} data-testid="opportunity-detail">
            <p className="opp-note opp-panel-body" role={error ? 'alert' : 'status'}>{error ? t('opportunities:detail.eventError') : t('opportunities:states.loading')}</p>
          </section>
        </div>
      </>
    )
  }

  const report = event.report
  const isPerp = event.playbookId === 'perpetual'
  const def = PLAYBOOKS[event.playbookId]
  const align = report.steps[1]!.evidence as Record<string, unknown>
  const vetoes = report.steps[0]!
  const tf = higherTf(report)
  const side = report.outcome?.side ?? (report.direction === 'bull' ? 'Higher' : 'Lower')
  const maxRate = def.breakevenMaxRate ?? 0.58
  const rate = stake !== null && payout !== null && payout > 0 ? stake / payout : null
  const gatePass = rate !== null && rate <= maxRate
  const windowEnd = event.expiresAt ?? report.expiresAt ?? (report.closeTime + ((def.validity as { seconds?: number }).seconds ?? 120) * 1000)
  const remaining = windowEnd - Date.now()
  const lastClose = candles.at(-1)?.close
  // 参考线取自交易计划（永续）或信号参考价（事件）；都没有就不画、也不显示图例（V2 设计稿 04）
  const ref: { entry?: number; stop?: number } = report.plan ?? report.ref ?? {}
  const chartLevels = [
    ...(ref.entry !== undefined ? [{ price: ref.entry, label: t('opportunities:detail.legendEntry'), tone: 'amber' as const }] : []),
    ...(ref.stop !== undefined ? [{ price: ref.stop, label: t('opportunities:detail.legendStop'), tone: 'down' as const }] : []),
  ]

  const rows: { tone: Tone; label: string; why: string; val: string }[] = isPerp
    ? [
        { tone: align.higherDirection === report.direction ? 'pass' : 'fail', label: t('opportunities:card.checkDaily'), why: t('opportunities:detail.whyDaily', { tf }), val: dirWord(t, align.higherDirection as string) },
        { tone: vetoes.status === 'pass' ? 'pass' : 'fail', label: t('opportunities:card.checkNoChop'), why: t('opportunities:detail.whyClean'), val: vetoes.status === 'pass' ? t('opportunities:gates.pass') : t('opportunities:gates.fail') },
        { tone: 'pass', label: t('opportunities:card.checkSignal'), why: `${event.interval} ${kindLabel(t, report.kind)}`, val: kindShort(t, report.kind) },
        { tone: report.legRatio.ratio !== null && report.legRatio.ratio <= def.legMaxPct / 100 ? 'pass' : 'fail', label: t('opportunities:card.checkLeg', { max: def.legMaxPct }), why: t('opportunities:detail.whyLeg', { recent: fmtQty(report.legRatio.recentLeg), prev: fmtQty(report.legRatio.prevLeg) }), val: fmtPct(report.legRatio.ratio, 0) },
        { tone: report.plan ? 'pass' : 'fail', label: t('opportunities:card.initialStop'), why: t('opportunities:detail.whyStop'), val: fmtPrice(report.plan?.stop) },
        { tone: report.plan && report.plan.takeProfits.length > 0 ? 'pass' : 'fail', label: t('opportunities:card.checkTp'), why: '1R / 1.5–2R', val: fmtPrice(report.plan?.takeProfits[0]?.price) },
      ]
    : [
        { tone: 'pass', label: t('opportunities:detail.c1'), why: `${event.interval} ${fmtClock(event.openTime)}–${fmtClock(event.closeTime)}`, val: lastClose ? `${t('opportunities:detail.close')} ${fmtPrice(Number(lastClose))}` : '—' },
        { tone: vetoes.status === 'pass' ? 'pass' : 'fail', label: t('opportunities:detail.c2'), why: vetoes.status === 'pass' ? t('opportunities:detail.whyClean') : rejectReason(t, event), val: vetoes.status === 'pass' ? t('opportunities:gates.pass') : t('opportunities:gates.fail') },
        { tone: report.steps[1]!.status === 'pass' ? 'pass' : 'fail', label: t('opportunities:detail.c3'), why: `${t('opportunities:gates.aiStructure', { ai: dirWord(t, align.signalAi as string), structure: dirWord(t, align.signalStructure as string) })} · ${tf} ${dirWord(t, align.higherDirection as string)}`, val: dirWord(t, report.direction) },
        { tone: 'pass', label: t('opportunities:detail.c4'), why: t('opportunities:detail.whyKind', { kind: kindLabel(t, report.kind) }), val: kindShort(t, report.kind) },
        { tone: report.legRatio.available && (report.legRatio.ratio ?? 1) <= def.legMaxPct / 100 ? 'pass' : 'fail', label: t('opportunities:detail.c5', { max: def.legMaxPct }), why: t('opportunities:detail.whyLeg', { recent: fmtQty(report.legRatio.recentLeg), prev: fmtQty(report.legRatio.prevLeg) }), val: fmtPct(report.legRatio.ratio, 0) },
        { tone: report.steps[1]!.status === 'pass' ? 'pass' : 'fail', label: t('opportunities:detail.c6'), why: `${tf} Always In ${dirWord(t, align.higherDirection as string)}`, val: dirWord(t, align.higherDirection as string) },
        { tone: 'pass', label: t('opportunities:detail.c7'), why: t('opportunities:detail.whyMap'), val: `${horizonWord(t, report.outcome?.horizon)} · ${side}` },
        { tone: remaining > 0 ? 'wait' : 'fail', label: t('opportunities:detail.c8'), why: t('opportunities:detail.whyWindow', { close: fmtClock(event.closeTime), end: fmtClock(windowEnd) }), val: remaining > 0 ? fmtCountdown(remaining) : t('opportunities:countdown.expired') },
        { tone: rate === null ? 'wait' : gatePass ? 'pass' : 'fail', label: t('opportunities:detail.c9', { pct: Math.round(maxRate * 100) }), why: t('opportunities:detail.whyBreakeven', { stake: stake ?? '—', payout: payout ?? '—' }), val: fmtPct(rate) },
        { tone: 'pass', label: t('opportunities:detail.c10'), why: t('opportunities:detail.whyTier'), val: '0 / 1' },
      ]

  return (
    <>
      <div className="opp-scrim" onClick={close} />
      <div className="opp-modal" role="dialog" aria-modal="true" aria-label={t('opportunities:detail.title')} onClick={(e) => { if (e.target === e.currentTarget) close() }}>
        <section className="opp-modal-card" ref={rootRef} tabIndex={-1} data-testid="opportunity-detail">
          <header className="opp-modal-head">
            <span className={`opp-tag ${isPerp ? 'is-perp' : 'is-event'}`}>{isPerp ? t('opportunities:card.perp') : `${t('opportunities:card.event')} · ${horizonWord(t, report.outcome?.horizon)}`}</span>
            <span className={`opp-dir ${report.direction === 'bull' ? 'long' : 'short'}`}>
              {report.direction === 'bull' ? <IconArrowUpRight /> : <IconArrowDownRight />}
              {isPerp ? sideWord(t, report.direction) : side}
            </span>
            <h2>{event.symbol} · {event.interval} {kindLabel(t, report.kind)}</h2>
            {!isPerp && live && <span className="opp-countdown">{t('opportunities:countdown.remaining', { time: fmtCountdown(remaining) })}</span>}
            <button type="button" className="btn btn-icon opp-push" aria-label={t('opportunities:detail.close')} onClick={close}><IconClose /></button>
          </header>

          <div className="opp-modal-body">
            <div>
              <p className="opp-eyebrow">{isPerp ? t('opportunities:card.checks') : t('opportunities:detail.checks')}</p>
              <ul className="opp-detail-list">
                {rows.map((r) => (
                  <li key={r.label}>
                    {r.tone === 'pass' ? <IconCheck className="up" /> : r.tone === 'fail' ? <IconCross className="down" /> : r.tone === 'wait' ? <IconClock className="warn" /> : <IconMinus />}
                    <span className="lbl">{r.label}</span>
                    <span className="why">{r.why}</span>
                    <span className={`val ${r.tone === 'fail' ? 'down' : r.tone === 'wait' ? 'warn' : r.tone === 'pass' ? 'up' : ''}`}>{r.val}</span>
                  </li>
                ))}
              </ul>
              {isPerp && report.plan && (
                <table className="opp-table" aria-label={t('opportunities:card.plan')}>
                  <tbody>
                    <tr><th scope="row">{t('opportunities:card.entryPrice')}</th><td className="num">{fmtPrice(report.plan.entry)}</td><td className="note">{t('opportunities:card.initialStop')} {fmtPrice(report.plan.stop)}</td></tr>
                    <tr><th scope="row">{t('opportunities:card.qty')}</th><td className="num">{fmtQty(report.plan.qty)} {event.symbol.replace(/USDT$/, '')}</td><td className="note">{t('opportunities:card.noteRisk', { amount: fmtInt(report.plan.riskAmount) })}</td></tr>
                  </tbody>
                </table>
              )}
              <BrooksChart bars={bars} analysis={analysis} upColor={upColor} highlightTime={event.openTime} levels={chartLevels}
                display={{ swings: true, legs: false, ema: true, io: false, signals: true, regime: false }}
                frame={{
                  className: 'opp-chart',
                  symbol: event.symbol,
                  interval: event.interval,
                  focusTitle: `${event.symbol} · ${event.interval} ${kindLabel(t, report.kind)}`,
                  focusSubtitle: isPerp ? t('opportunities:card.checks') : t('opportunities:detail.checks'),
                  loading: bars.length === 0 && error === null ? t('opportunities:detail.chartLoading') : undefined,
                  error: error === 'chartError' ? <span className="opp-err"><IconCross />{t('opportunities:detail.chartError')}</span> : undefined,
                }} />
            </div>

            <aside>
              <p className="opp-eyebrow">{t('opportunities:detail.higherFacts', { tf })}</p>
              <ul className="opp-facts">
                <li className="opp-kv"><span className="k">{tf} Always In</span><span className="v">{dirWord(t, align.higherDirection as string)}</span></li>
                <li className="opp-kv"><span className="k">{t('opportunities:detail.factStructure', { tf })}</span><span className="v">{dirWord(t, align.signalStructure as string)}</span></li>
                <li className="opp-kv"><span className="k">{t('opportunities:detail.factLeg')}</span><span className="v">{report.legRatio.available ? `${fmtQty(report.legRatio.recentLeg)} ÷ ${fmtQty(report.legRatio.prevLeg)} (${fmtPct(report.legRatio.ratio, 0)})` : t('opportunities:gates.legRatioNA')}</span></li>
                {!isPerp && <li className="opp-kv"><span className="k">{t('opportunities:history.side')}</span><span className="v">{side}</span></li>}
                {report.plan && <li className="opp-kv"><span className="k">{t('opportunities:card.entryPrice')} / {t('opportunities:card.initialStop')}</span><span className="v">{fmtPrice(report.plan.entry)} / {fmtPrice(report.plan.stop)}</span></li>}
              </ul>

              <div className="opp-panel opp-panel-gap">
                <div className="opp-panel-head"><h3>{t('opportunities:detail.timeline')}</h3></div>
                <div className="opp-panel-body">
                  <ul className="opp-side-list">
                    <li className="opp-kv"><span className="k">{t('opportunities:detail.timelineClosed')}</span><span className="v">{fmtClockSec(event.closeTime)}</span></li>
                    <li className="opp-kv"><span className="k">{t('opportunities:detail.timelineKnown')}</span><span className="v">{fmtClockSec(event.knownAt)}</span></li>
                    <li className="opp-kv"><span className="k">{t('opportunities:detail.timelineCreated')}</span><span className="v">{fmtClockSec(event.createdAt)}</span></li>
                    <li className="opp-kv"><span className="k">{t('opportunities:detail.timelineNotified')}</span><span className={`v ${event.notified ? 'up' : 'warn'}`}>{event.notified ? t('opportunities:detail.notified') : t('opportunities:detail.notDelivered')}</span></li>
                    <li className="opp-kv"><span className="k">{t('opportunities:detail.engine', { version: ENGINE_VERSION })}</span><span className="v">{t('opportunities:card.swingStandard', { k: swingK })}</span></li>
                  </ul>
                </div>
              </div>

              {!isPerp && (
                <>
                  <p className="opp-eyebrow">{t('opportunities:detail.amountInputs')}</p>
                  <p className="opp-note">{t('opportunities:detail.amountHint')}</p>
                  <div className="opp-row2">
                    <div className="opp-field">
                      <label htmlFor="det-stake">{t('opportunities:gates.stake')}<span className="opp-req" aria-hidden="true">*</span></label>
                      <input id="det-stake" className="opp-input" inputMode="decimal" value={stake === null ? '' : String(stake)} aria-required="true"
                        aria-invalid={stakeError !== null}
                        onBlur={() => { if (stake === null || !Number.isFinite(stake) || stake <= 0) setStakeError(t('opportunities:invalidPositive')); else setStakeError(null) }}
                        onChange={(e) => setStake(e.target.value.trim() === '' ? null : Number(e.target.value))} />
                      {stakeError && <span role="alert" className="opp-err">{stakeError}</span>}
                    </div>
                    <div className="opp-field">
                      <label htmlFor="det-payout">{t('opportunities:gates.payout')}<span className="opp-req" aria-hidden="true">*</span></label>
                      <input id="det-payout" className="opp-input" inputMode="decimal" value={payout === null ? '' : String(payout)} aria-required="true"
                        aria-invalid={payoutError !== null}
                        onBlur={() => { if (payout === null || !Number.isFinite(payout) || payout <= 0) setPayoutError(t('opportunities:invalidPositive')); else setPayoutError(null) }}
                        onChange={(e) => setPayout(e.target.value.trim() === '' ? null : Number(e.target.value))} />
                      {payoutError && <span role="alert" className="opp-err">{payoutError}</span>}
                    </div>
                  </div>
                  <output className="opp-gate-result" aria-live="polite">{fmtPct(rate)}{rate === null ? '' : gatePass ? ` · ${t('opportunities:gates.pass')}` : ` · ${t('opportunities:gates.overLimit', { pct: Math.round(maxRate * 100) })}`}</output>
                </>
              )}
            </aside>
          </div>

          <footer className="opp-modal-foot">
            {event.status === 'active' && (
              <>
                <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void act({ action: 'passed' })}>{t('opportunities:detail.giveUp')}</button>
                <button type="button" className={`btn btn-lg ${report.direction === 'bull' ? 'btn-long' : 'btn-short'}`} disabled={busy || (!isPerp && !gatePass)} onClick={take}>
                  {isPerp ? t('opportunities:card.recordEntry') : t('opportunities:eventPage.placeOrder')}
                </button>
              </>
            )}
            {event.status !== 'active' && <span className="opp-note">{statusNote(t, event)}</span>}
          </footer>
        </section>
      </div>
    </>
  )
}

function statusNote(t: TFunction, o: Opportunity): string {
  if (o.status === 'rejected') return rejectReason(t, o)
  if (o.status === 'taken') return t('opportunities:detail.noteTaken')
  if (o.status === 'expired') return t('opportunities:countdown.windowNote')
  if (o.status === 'passed') return t('opportunities:card.passed')
  return t('opportunities:detail.noteClosed')
}
