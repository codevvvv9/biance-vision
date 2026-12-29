import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { OPPORTUNITY_PATH, PLAYBOOKS } from 'biance-vision-brooks'
import type { Opportunity } from 'biance-vision-brooks'
import { api } from '../api'
import PlaybookDrawer from './PlaybookDrawer'
import { useMarket } from '../market/MarketContext'
import { useTicker } from '../hooks/useTicker'
import { fmtDateTime } from '../utils'
import './opportunities.css'
import type { OpportunityLadderTier, OpportunityListResponse } from '../types'

const EVENT_PLAYBOOK = PLAYBOOKS['event-contract']

/** 对照表行数据：完全从 PLAYBOOKS['event-contract'].rules 派生，不手写第二份 */
function mappingRows(): { interval: string; kinds: string; higher: string; horizon: string; key: string }[] {
  return EVENT_PLAYBOOK.rules.map((rule) => ({
    interval: rule.interval,
    kinds: rule.kinds.join(' · '),
    higher: rule.higher,
    horizon: rule.horizon,
    key: rule.id,
  }))
}

function triggerText(t: (k: string, o?: Record<string, unknown>) => string, horizon: string): string {
  switch (horizon) {
    case '10m': return t('opportunities:eventPage.kindsEvent5m')
    case '30m': return t('opportunities:eventPage.kindsEvent15m')
    case '1h': return t('opportunities:eventPage.kindsEvent1hMtr') + ' · ' + t('opportunities:eventPage.kindsEvent1hHl')
    default: return t('opportunities:eventPage.kindsEvent4h')
  }
}

interface QuoteFormProps {
  opportunity: Opportunity
  onDone: () => void
  onError: (code: number) => void
  onCancel: () => void
}

/** 可选 POST /:id/quote：补录 App 报价，复用现有事件报价的到期结算能力（§2.5） */
function QuoteForm({ opportunity, onDone, onError, onCancel }: QuoteFormProps): JSX.Element {
  const { t } = useTranslation()
  const [strikePrice, setStrikePrice] = useState('')
  const [expiryAt, setExpiryAt] = useState('')
  const [direction, setDirection] = useState<'above' | 'below'>('above')
  const [stake, setStake] = useState('')
  const [totalPayout, setTotalPayout] = useState('')
  const [errors, setErrors] = useState<Record<string, string | null>>({})

  const validate = (field: string, v: string): boolean => {
    const n = Number(v)
    const bad = v.trim() === '' || !Number.isFinite(n) || n <= 0
    setErrors((e) => ({ ...e, [field]: bad ? t('opportunities:invalidPositive') : null }))
    return !bad
  }

  const submit = async (): Promise<void> => {
    const ok = ['strikePrice', 'expiryAt', 'stake', 'totalPayout'].map((f) => {
      const v = f === 'strikePrice' ? strikePrice : f === 'expiryAt' ? expiryAt : f === 'stake' ? stake : totalPayout
      return validate(f, v)
    }).every(Boolean)
    if (!ok) return
    try {
      await api(OPPORTUNITY_PATH + '/' + encodeURIComponent(opportunity.id) + '/quote', {
        method: 'POST',
        body: JSON.stringify({
          strikePrice: Number(strikePrice), expiryAt: Number(expiryAt),
          direction, stake: Number(stake), totalPayout: Number(totalPayout),
        }),
      })
      onDone()
    } catch (e) {
      onError((e as { code?: number }).code ?? 500)
    }
  }

  const field = (name: 'strikePrice' | 'expiryAt' | 'stake' | 'totalPayout', label: string, value: string, set: (v: string) => void, type = 'text') => (
    <label>
      <span>{label} <span aria-hidden="true" className="req">*</span></span>
      <input type={type} value={value} inputMode={type === 'number' ? 'decimal' : undefined}
        aria-required="true" aria-invalid={errors[name] != null}
        onBlur={() => validate(name, value)}
        onChange={(e) => set(e.target.value)} />
      {errors[name] && <span role="alert" className="opp-gate-warn">{errors[name]}</span>}
    </label>
  )

  return (
    <div className="opp-quote-form" data-testid="quote-form">
      <p>{t('opportunities:eventPage.quoteForm')}</p>
      {field('strikePrice', t('opportunities:eventPage.strikePrice'), strikePrice, setStrikePrice, 'number')}
      {field('expiryAt', t('opportunities:eventPage.expiryAt'), expiryAt, setExpiryAt, 'number')}
      <label>
        <span>{t('opportunities:eventPage.direction')}</span>
        <select value={direction} onChange={(e) => setDirection(e.target.value as 'above' | 'below')}>
          <option value="above">{t('opportunities:eventPage.directionAbove')}</option>
          <option value="below">{t('opportunities:eventPage.directionBelow')}</option>
        </select>
      </label>
      {field('stake', t('opportunities:gates.stake'), stake, setStake, 'number')}
      {field('totalPayout', t('opportunities:gates.payout'), totalPayout, setTotalPayout, 'number')}
      <div className="opp-card-actions">
        <button type="button" className="btn btn-primary" onClick={() => void submit()}>{t('opportunities:eventPage.submitQuote')}</button>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>{t('opportunities:eventPage.skipQuote')}</button>
      </div>
    </div>
  )
}

/** T13（§2.5）：事件合约四档页。梯子数据 GET /ladder；对照表从 PLAYBOOKS 渲染（唯一来源）。 */
export default function EventContractsPage(): JSX.Element {
  const { t } = useTranslation()
  const { lastOpportunity } = useMarket()
  const [symbol, setSymbol] = useState('BTCUSDT')
  const [tiers, setTiers] = useState<OpportunityLadderTier[]>([])
  const [today, setToday] = useState<Opportunity[]>([])
  const [error, setError] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [quoteFor, setQuoteFor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [drawerOpen, setDrawerOpen] = useState(false)

  const reload = useCallback(async (): Promise<void> => {
    try {
      const ladder = await api<{ tiers: OpportunityLadderTier[] }>(OPPORTUNITY_PATH + '/ladder?symbol=' + encodeURIComponent(symbol))
      const list = await api<OpportunityListResponse>(OPPORTUNITY_PATH + '?playbook=event-contract&limit=100')
      setTiers(ladder.tiers)
      setToday(list.opportunities.filter((o) => o.status === 'taken' && o.symbol === symbol))
      setError(null)
    } catch (e) {
      setError((e as { code?: number }).code ?? 500)
    } finally {
      setLoading(false)
    }
  }, [symbol])

  useEffect(() => { void reload() }, [reload])
  // WS 推送与 40s 兜底刷新
  useEffect(() => { if (lastOpportunity) void reload() }, [lastOpportunity, reload])
  useTicker(() => { void reload() }, 40_000)

  const takeOrder = async (tier: OpportunityLadderTier): Promise<void> => {
    if (!tier.opportunity) return
    setBusy(true)
    try {
      await api(OPPORTUNITY_PATH + '/' + encodeURIComponent(tier.opportunity.id) + '/actions', {
        method: 'POST', body: JSON.stringify({ action: 'taken' }),
      })
      setQuoteFor(tier.opportunity.id)
      await reload()
    } catch (e) {
      setError((e as { code?: number }).code ?? 500)
    } finally {
      setBusy(false)
    }
  }

  const rows = mappingRows()

  return (
    <section className="page opp-page opp-event-page">
      <header className="opp-header">
        <div>
          <h1>{t('opportunities:eventPage.title')}</h1>
          <p className="opp-status-line">{EVENT_PLAYBOOK.marketTypes[0] === 'usdm_perp' ? t('opportunities:eventPage.marketUsdm') : t('opportunities:eventPage.marketSpot')} · 标准·{EVENT_PLAYBOOK.swingK} · {t('opportunities:eventPage.footer')}</p>
        </div>
        <label className="opp-symbol-select">
          {t('opportunities:eventPage.symbol')}
          <select value={symbol} onChange={(e) => setSymbol(e.target.value)} data-testid="event-symbol-select">
            {['BTCUSDT', 'ETHUSDT', 'SOLUSDT'].map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
      </header>

      {error !== null && <p role="alert" className="opp-gate-warn">{t('opportunities:actionFailed', { code: error })}</p>}

      <div className="opp-ladder" data-testid="opp-ladder">
        {loading && tiers.length === 0 && <p role="status" className="muted">{t('opportunities:states.loading')}</p>}
        {tiers.map((tier) => {
          const candidate = tier.opportunity
          const locked = tier.takenToday > 0
          return (
            <article key={tier.horizon} className={`opp-tier ${candidate ? 'candidate' : 'watch'}`} data-testid={`opp-tier-${tier.horizon}`} data-status={tier.status}>
              <header>
                <strong>{tier.horizon}</strong>
                <span className={`opp-tier-state ${candidate ? 'up' : ''}`}>{candidate ? t('opportunities:eventPage.candidate') : t('opportunities:eventPage.watch')}</span>
              </header>
              <p className="opp-tier-trigger muted">{t('opportunities:eventPage.tierTrigger', { source: triggerText(t, tier.horizon) })}</p>
              {candidate ? (
                <div className="opp-tier-body">
                  <p><span className={`opp-side ${candidate.report.outcome?.side === 'Higher' ? 'up' : 'down'}`}>{candidate.report.outcome?.side}</span> · {candidate.symbol} · {candidate.interval} {candidate.kind}</p>
                  <p className="mono">{fmtDateTime(candidate.closeTime)}</p>
                  {locked || candidate.status === 'taken'
                    ? <p className="opp-card-taken" data-testid={`tier-locked-${tier.horizon}`}>{t('opportunities:eventPage.locked')}</p>
                    : <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void takeOrder(tier)}>{t('opportunities:eventPage.placeOrder')}</button>}
                  {quoteFor === candidate.id && candidate.status === 'taken' && (
                    <QuoteForm opportunity={candidate} onDone={() => { setQuoteFor(null); void reload() }} onError={setError} onCancel={() => setQuoteFor(null)} />
                  )}
                </div>
              ) : (
                <div className="opp-tier-body">
                  {tier.horizon === '1d'
                    ? <p>{t('opportunities:eventPage.stateNotHold', { bars: EVENT_PLAYBOOK.holdBars })}</p>
                    : (
                      <>
                        <p className="muted">{t('opportunities:eventPage.watchNextClose', { interval: tier.horizon, time: '—' })}</p>
                        {tier.lastRejected && <p className="opp-reject-reason">{t('opportunities:eventPage.watchLastRejected', { kind: tier.lastRejected.kind })}</p>}
                      </>
                    )}
                </div>
              )}
              <p className="opp-tier-taken mono">{t('opportunities:eventPage.takenToday', { count: tier.takenToday })}</p>
            </article>
          )
        })}
      </div>

      <section className="opp-mapping" aria-label={t('opportunities:eventPage.table')}>
        <h2>
          {t('opportunities:eventPage.table')}{' '}
          <button type="button" className="opp-manual-link" onClick={() => setDrawerOpen(true)}>
            {t('opportunities:eventPage.tableInManual')}
          </button>
        </h2>
        <table className="opp-history-table" data-testid="opp-mapping-table">
          <thead><tr><th>{t('opportunities:eventPage.tableInterval')}</th><th>{t('opportunities:eventPage.tableKinds')}</th><th>{t('opportunities:eventPage.tableHigher')}</th><th>{t('opportunities:eventPage.tableHorizon')}</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <td className="mono">{row.interval}</td>
                <td>{row.kinds}</td>
                <td className="mono">{row.higher}</td>
                <td className="mono">{row.horizon}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {drawerOpen && <PlaybookDrawer open playbookId="event-contract" onClose={() => setDrawerOpen(false)} />}

      <section className="opp-today" aria-label={t('opportunities:eventPage.today')}>
        <h2>{t('opportunities:eventPage.today')}</h2>
        <table className="opp-history-table" data-testid="opp-today-table">
          <thead><tr><th>{t('opportunities:history.time')}</th><th>{t('opportunities:eventPage.tableHorizon')}</th><th>{t('opportunities:history.signal')}</th><th>{t('opportunities:history.result')}</th></tr></thead>
          <tbody>
            {today.length === 0 && <tr><td colSpan={4} className="muted">{t('opportunities:eventPage.todayEmpty')}</td></tr>}
            {today.map((o) => (
              <tr key={o.id}>
                <td className="mono">{fmtDateTime(o.closeTime)}</td>
                <td className="mono">{o.report.outcome?.horizon ?? '—'}</td>
                <td>{o.interval} {o.kind}</td>
                <td>{t('opportunities:eventPage.quoteLinked')} · {o.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="opp-card-disclaimer">{t('opportunities:eventPage.footer')}</p>
      </section>
    </section>
  )
}
