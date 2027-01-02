import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { judgeBreakeven, OPPORTUNITY_PATH, PLAYBOOKS } from 'biance-vision-brooks'
import type { Opportunity, PlaybookDefinition } from 'biance-vision-brooks'
import { api } from '../api'
import PlaybookDrawer from './PlaybookDrawer'
import { useMarket } from '../market/MarketContext'
import { useTicker } from '../hooks/useTicker'
import { INTERVAL_MS } from 'biance-vision-brooks'
import type { Interval } from 'biance-vision-brooks'
import { dirShort, fmtClock, fmtCountdown, fmtPct, horizonWord, kindLabel, kindShort, rejectReason } from './labels'
import { IconArrowDownRight, IconArrowUpRight, IconCandles, IconSliders } from '../components/Icons'
import './opportunities.css'
import type { OpportunityLadderTier, OpportunityListResponse } from '../types'

/** 兜底定义：DB 里的发布版优先（GET /playbooks），本常量只作请求失败/未发布时的回落 */
const EVENT_PLAYBOOK = PLAYBOOKS['event-contract']
const FALLBACK_MAX_RATE = EVENT_PLAYBOOK.breakevenMaxRate ?? 0.58
const DEFAULT_SYMBOLS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT']
/** 每档的触发源：来自手册规则（不手写第二份） */
const TIER_ORDER = ['10m', '30m', '1h', '1d'] as const
/** 每档盯哪个评估周期（「下一根收盘」倒计时用） */
const TIER_SIGNAL_INTERVAL: Record<string, Interval> = { '10m': '5m', '30m': '15m', '1h': '1h', '1d': '4h' }

function useClock(): number {
  const [, setTick] = useState(0)
  useTicker(() => setTick((n) => n + 1), 1000)
  return Date.now()
}

function TierCountdown({ expiresAt }: { expiresAt: number | null }): JSX.Element | null {
  useClock()
  if (expiresAt === null) return null
  const remaining = expiresAt - Date.now()
  if (remaining <= 0) return null
  return <span className="opp-countdown">{fmtCountdown(remaining)}</span>
}

/** 触发源一行：按周期把规则合并成人话（def = DB 发布版，未发布回落内置常量） */
function triggerText(t: TFunction, def: PlaybookDefinition, horizon: string): string {
  const rules = def.rules.filter((r) => r.horizon === horizon)
  const parts = rules.map((rule) => {
    if (rule.grade === 'state') return t('opportunities:eventPage.signalsAiHold', { bars: def.holdBars })
    const names = [...new Set(rule.kinds.map((k) => kindShort(t, k)))].join(' / ')
    return rule.requiresTrend ? `${t('opportunities:drawer.signalTrendPrefix')} ${names}` : `${rule.interval} ${names}`
  })
  return t('opportunities:eventPage.tierTrigger', { source: parts.join(' · ') })
}

/** 对照表：从手册规则派生，按「周期 + 是否顺势」合并成设计稿里的五行 */
function mappingRows(t: TFunction, def: PlaybookDefinition): { key: string; signal: string; horizon: string; side: string; note: string }[] {
  const groups = new Map<string, PlaybookDefinition['rules']>()
  for (const rule of def.rules) {
    const key = rule.grade === 'state' ? 'state' : `${rule.interval}|${rule.requiresTrend ? 'trend' : 'all'}|${rule.horizon}`
    groups.set(key, [...(groups.get(key) ?? []), rule])
  }
  return [...groups.entries()].map(([key, rules]) => {
    const first = rules[0]!
    if (first.grade === 'state') {
      return { key, signal: t('opportunities:eventPage.mapState', { bars: def.holdBars }), horizon: horizonWord(t, first.horizon), side: t('opportunities:eventPage.mapSame'), note: t('opportunities:eventPage.mapNoteState') }
    }
    const kinds = [...new Set(rules.flatMap((r) => r.kinds))]
    const onlyHl = kinds.every((k) => k === 'H2' || k === 'L2') && kinds.length === 2
    return {
      key,
      signal: [...new Set(kinds.map((k) => `${first.requiresTrend ? `${t('opportunities:drawer.signalTrendPrefix')} ` : ''}${kindShort(t, k)}`))].join(` ${t('opportunities:eventPage.mapOr')} `),
      horizon: horizonWord(t, first.horizon),
      side: onlyHl ? t('opportunities:eventPage.mapHlSide') : t('opportunities:eventPage.mapSame'),
      note: first.interval === '5m'
        ? t('opportunities:eventPage.mapNote5m', { max: def.legMaxPct, higher: first.higher })
        : t('opportunities:eventPage.mapNote', { higher: first.higher }),
    }
  })
}

interface GateBoxProps { stake: number | null; payout: number | null; onStake: (v: number | null) => void; onPayout: (v: number | null) => void; testId: string; disabled?: boolean; maxRate: number }
/** 候选档保本门槛框（设计稿 gatebox）：付出 / 到账 就地输入，judgeBreakeven 唯一公式实时出结果 */
function TierGateBox({ stake, payout, onStake, onPayout, testId, disabled, maxRate }: GateBoxProps): JSX.Element {
  const { t } = useTranslation()
  const result = judgeBreakeven(stake, payout, maxRate)
  const status = result.status === 'pass' ? 'pass' : result.status === 'fail' ? 'fail' : 'wait'
  return (
    <div className={`opp-gate ${status}`} data-testid={testId} data-gate="threshold" data-status={result.status}>
      <div className="opp-gate-top">
        <span className="opp-gate-num">4</span>
        <span>{t('opportunities:gates.threshold', { pct: Math.round(maxRate * 100) })}</span>
        <span className="st">{status === 'pass' ? t('opportunities:gates.pass') : status === 'fail' ? t('opportunities:gates.overLimitShort') : t('opportunities:gates.pendingInput')}</span>
      </div>
      <div className="opp-gate-inputs">
        <label className="opp-gate-input">{t('opportunities:gates.stake')}
          <input inputMode="decimal" placeholder="—" value={stake === null ? '' : String(stake)} disabled={disabled}
            aria-label={t('opportunities:gates.stake')}
            onChange={(e) => onStake(e.target.value.trim() === '' ? null : Number(e.target.value))} />
        </label>
        <label className="opp-gate-input">{t('opportunities:gates.payout')}
          <input inputMode="decimal" placeholder="—" value={payout === null ? '' : String(payout)} disabled={disabled}
            aria-label={t('opportunities:gates.payout')}
            onChange={(e) => onPayout(e.target.value.trim() === '' ? null : Number(e.target.value))} />
        </label>
        <output className="opp-gate-result" aria-live="polite">{result.rate !== null ? fmtPct(result.rate) : t('opportunities:gates.waitInput')}</output>
      </div>
    </div>
  )
}

interface QuoteFormProps { opportunity: Opportunity; onDone: () => void; onError: (code: number) => void; onCancel: () => void }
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
    const values = { strikePrice, expiryAt, stake, totalPayout }
    const ok = (Object.keys(values) as (keyof typeof values)[]).map((f) => validate(f, values[f])).every(Boolean)
    if (!ok) return
    try {
      await api(`${OPPORTUNITY_PATH}/${encodeURIComponent(opportunity.id)}/quote`, {
        method: 'POST',
        body: { strikePrice: Number(strikePrice), expiryAt: Number(expiryAt), direction, stake: Number(stake), totalPayout: Number(totalPayout) },
      })
      onDone()
    } catch (e) {
      onError((e as { code?: number }).code ?? 500)
    }
  }
  const field = (name: 'strikePrice' | 'expiryAt' | 'stake' | 'totalPayout', label: string, value: string, set: (v: string) => void): JSX.Element => (
    <div className="opp-field">
      <label htmlFor={`quote-${name}`}>{label}<span className="opp-req" aria-hidden="true">*</span></label>
      <input id={`quote-${name}`} className="opp-input" inputMode="decimal" value={value} aria-required="true" aria-invalid={errors[name] != null}
        onBlur={() => validate(name, value)} onChange={(e) => set(e.target.value)} />
      {errors[name] && <span role="alert" className="opp-err">{errors[name]}</span>}
    </div>
  )

  return (
    <div className="opp-quote-form" data-testid="quote-form">
      <p className="opp-note">{t('opportunities:eventPage.quoteForm')}</p>
      <div className="opp-row2">
        {field('strikePrice', t('opportunities:eventPage.strikePrice'), strikePrice, setStrikePrice)}
        {field('expiryAt', t('opportunities:eventPage.expiryAt'), expiryAt, setExpiryAt)}
      </div>
      <div className="opp-row2">
        {field('stake', t('opportunities:gates.stake'), stake, setStake)}
        {field('totalPayout', t('opportunities:gates.payout'), totalPayout, setTotalPayout)}
      </div>
      <div className="opp-field">
        <label htmlFor="quote-direction">{t('opportunities:eventPage.direction')}</label>
        <select id="quote-direction" className="opp-select" value={direction} onChange={(e) => setDirection(e.target.value as 'above' | 'below')}>
          <option value="above">{t('opportunities:eventPage.directionAbove')}</option>
          <option value="below">{t('opportunities:eventPage.directionBelow')}</option>
        </select>
      </div>
      <div className="opp-actions">
        <button type="button" className="btn btn-primary" onClick={() => void submit()}>{t('opportunities:eventPage.submitQuote')}</button>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>{t('opportunities:eventPage.skipQuote')}</button>
      </div>
    </div>
  )
}

/** 事件合约页（设计稿 §2.5）：四档梯子 + 对照表 + 今日下单与结算 */
export default function EventContractsPage(): JSX.Element {
  const { t } = useTranslation()
  const { lastOpportunity } = useMarket()
  const [symbol, setSymbol] = useState(DEFAULT_SYMBOLS[0]!)
  const [symbols, setSymbols] = useState<string[]>(DEFAULT_SYMBOLS)
  const [tiers, setTiers] = useState<OpportunityLadderTier[]>([])
  const [today, setToday] = useState<Opportunity[]>([])
  const [rejected, setRejected] = useState<Opportunity[]>([])
  const [series, setSeries] = useState<OpportunityListResponse['meta']['monitor']['series']>([])
  const [error, setError] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [quoteFor, setQuoteFor] = useState<string | null>(null)
  const [recordFor, setRecordFor] = useState<string | null>(null)
  const [tierStake, setTierStake] = useState<Record<string, number | null>>({})
  const [tierPayout, setTierPayout] = useState<Record<string, number | null>>({})
  const [loading, setLoading] = useState(true)
  const [drawerOpen, setDrawerOpen] = useState(false)
  /** 手册定义：DB 发布版优先（≤30 秒跟随 admin 发布），未发布/失败回落内置常量 */
  const [eventDef, setEventDef] = useState<PlaybookDefinition>(EVENT_PLAYBOOK)
  const now = useClock()

  const reload = useCallback(async (): Promise<void> => {
    try {
      const ladder = await api<{ tiers: OpportunityLadderTier[] }>(`${OPPORTUNITY_PATH}/ladder?symbol=${encodeURIComponent(symbol)}`)
      const list = await api<OpportunityListResponse>(`${OPPORTUNITY_PATH}?playbook=event-contract&limit=100`)
      const book = await api<{ playbooks: PlaybookDefinition[]; settings: { playbookId: string; symbols: string[] }[] }>('/opportunities/playbooks')
      setTiers([...ladder.tiers].sort((a, b) => TIER_ORDER.indexOf(a.horizon as (typeof TIER_ORDER)[number]) - TIER_ORDER.indexOf(b.horizon as (typeof TIER_ORDER)[number])))
      setToday(list.opportunities.filter((o) => o.status === 'taken' && o.symbol === symbol))
      setRejected(list.opportunities.filter((o) => o.status === 'rejected' && o.symbol === symbol))
      setSeries(list.meta.monitor.series)
      setEventDef(book.playbooks.find((p) => p.id === 'event-contract') ?? EVENT_PLAYBOOK)
      const tracked = book.settings.find((s) => s.playbookId === 'event-contract')?.symbols
      if (tracked && tracked.length > 0) setSymbols(tracked)
      setError(null)
    } catch (e) {
      setError((e as { code?: number }).code ?? 500)
    } finally {
      setLoading(false)
    }
  }, [symbol])

  useEffect(() => { void reload() }, [reload])
  useEffect(() => { if (lastOpportunity) void reload() }, [lastOpportunity, reload])
  useTicker(() => { void reload() }, 40_000)

  const act = async (tier: OpportunityLadderTier, action: 'taken' | 'passed'): Promise<void> => {
    if (!tier.opportunity) return
    setBusy(true)
    try {
      const body: Record<string, unknown> = { action }
      const stake = tierStake[tier.opportunity.id] ?? null
      const payout = tierPayout[tier.opportunity.id] ?? null
      if (action === 'taken' && stake !== null && payout !== null) { body.stake = stake; body.totalPayout = payout }
      await api(`${OPPORTUNITY_PATH}/${encodeURIComponent(tier.opportunity.id)}/actions`, { method: 'POST', body })
      if (action === 'taken') setQuoteFor(tier.opportunity.id)
      await reload()
    } catch (e) {
      setError(typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'number' ? e.code : 500)
    } finally {
      setBusy(false)
    }
  }

  const rows = useMemo(() => mappingRows(t, eventDef), [t, eventDef])
  const maxRate = eventDef.breakevenMaxRate ?? FALLBACK_MAX_RATE
  const nextCloseOf = (horizon: string): string => {
    const interval = TIER_SIGNAL_INTERVAL[horizon]
    const row = series.find((s) => s.interval === interval && s.openTime !== null)
    // openTime = 最新已收盘那根的开盘时间 → 下一根收盘 = openTime + 2 × 周期
    return row?.openTime != null ? fmtCountdown(row.openTime + 2 * (INTERVAL_MS[interval] ?? 0) - now) : '—'
  }
  const dataAt = series.length > 0 ? Math.max(...series.map((s) => s.evaluatedAt ?? 0)) : 0

  return (
    <section className="page opp-page opp-event-page">
      <header className="opp-page-head">
        <div>
          <h1 className="opp-title">{t('opportunities:eventPage.title')}</h1>
          <p className="opp-sub"><span className="opp-dot" aria-hidden="true" />{symbol} · {t('opportunities:eventPage.marketUsdm')} · {t('opportunities:eventPage.watchAll')} · {t('opportunities:eventPage.dataAt', { time: dataAt ? fmtClock(dataAt) : '—' })}</p>
        </div>
        <div className="opp-head-actions">
          <div className="opp-chips" role="group" aria-label={t('opportunities:eventPage.symbol')}>
            {symbols.map((s) => (
              <button key={s} type="button" className="opp-chip" aria-pressed={symbol === s} onClick={() => setSymbol(s)}>{s}</button>
            ))}
          </div>
          <button type="button" className="btn" onClick={() => setDrawerOpen(true)}><IconSliders />{t('opportunities:eventPage.manual')}</button>
        </div>
      </header>

      {error !== null && <p role="alert" className="opp-banner red">{t('opportunities:actionFailed', { code: error })}</p>}

      <div className="opp-ladder" data-testid="opp-ladder">
        {loading && tiers.length === 0 && (
          [0, 1, 2, 3].map((i) => <div key={i} className="opp-tier" aria-hidden="true"><div className="opp-skel" style={{ height: 24, width: '50%' }} /><div className="opp-skel" style={{ height: 16, width: '80%', marginTop: 'var(--sp-3)' }} /></div>)
        )}
        {tiers.map((tier) => {
          const candidate = tier.opportunity
          const locked = tier.takenToday > 0 || candidate?.status === 'taken'
          const isState = tier.horizon === '1d'
          const lastRejected = tier.lastRejected ? rejected.find((o) => o.id === tier.lastRejected!.id) ?? null : null
          const side = candidate?.report.outcome?.side ?? (candidate?.report.direction === 'bear' ? 'Lower' : 'Higher')
          const stakeOk = tierStake[candidate?.id ?? ''] != null && tierPayout[candidate?.id ?? ''] != null
            && (tierStake[candidate!.id]! / tierPayout[candidate!.id]!) <= maxRate
          return (
            <article key={tier.horizon} className={`opp-tier${candidate && !locked ? ' cand' : ''}${candidate && isState && !locked ? ' hold' : ''}`}
              data-testid={`opp-tier-${tier.horizon}`} data-status={candidate ? 'candidate' : 'watch'}>
              <h2>
                {horizonWord(t, tier.horizon)}
                {candidate && !locked && <TierCountdown expiresAt={candidate.expiresAt} />}
                {isState && <span className="opp-tag">{t('opportunities:eventPage.stateTag')}</span>}
              </h2>
              <p className="src">{triggerText(t, eventDef, tier.horizon)}</p>
              {candidate && !locked ? (
                <>
                  <div className="opp-stance">
                    <span className={`opp-dir ${side === 'Higher' ? 'long' : 'short'}`}>{side === 'Higher' ? <IconArrowUpRight /> : <IconArrowDownRight />}{side}</span>
                    <span className="opp-note">{isState ? t('opportunities:eventPage.stateHold') : t('opportunities:eventPage.candidate')}</span>
                  </div>
                  <p className="ev">
                    {candidate.interval} {kindLabel(t, candidate.report.kind)} · {t('opportunities:card.closedAt', { time: fmtClock(candidate.closeTime) })}<br />
                    {t('opportunities:gates.aiStructure', { ai: dirShort(t, (candidate.report.steps[1]!.evidence as Record<string, unknown>).signalAi as string), structure: dirShort(t, (candidate.report.steps[1]!.evidence as Record<string, unknown>).signalStructure as string) })}
                    {' · '}{t('opportunities:gates.higher', { higher: candidate.interval === '5m' ? '15m' : candidate.interval === '15m' || candidate.interval === '1h' ? '1h' : '1d', direction: dirShort(t, (candidate.report.steps[1]!.evidence as Record<string, unknown>).higherDirection as string) })}
                    <br />
                    {t('opportunities:card.stakeRangeShort', { ratio: fmtPct(candidate.report.legRatio.ratio, 0) })}
                  </p>
                  <div className="gatebox">
                    <TierGateBox testId={`tier-gatebox-${tier.horizon}`} maxRate={maxRate} stake={tierStake[candidate.id] ?? null} payout={tierPayout[candidate.id] ?? null}
                      onStake={(v) => setTierStake((m) => ({ ...m, [candidate.id]: v }))} onPayout={(v) => setTierPayout((m) => ({ ...m, [candidate.id]: v }))} />
                    <button type="button" className={`btn btn-lg btn-wide ${side === 'Higher' ? 'btn-long' : 'btn-short'}`} disabled={busy || !stakeOk} data-testid={`tier-order-${tier.horizon}`} onClick={() => void act(tier, 'taken')}>
                      {t('opportunities:eventPage.placeOrder')} {side}
                    </button>
                    {!stakeOk && <p className="opp-note">{t('opportunities:eventPage.gateHint')}</p>}
                    <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void act(tier, 'passed')}>{t('opportunities:card.giveUp')}</button>
                  </div>
                </>
              ) : locked ? (
                <div className="opp-stance"><span className="opp-dir flat">{t('opportunities:eventPage.lockedShort')}</span></div>
              ) : (
                <>
                  <div className="opp-stance"><span className="opp-dir flat">{t('opportunities:eventPage.watch')}</span></div>
                  <p className="ev">
                    {isState
                      ? t('opportunities:eventPage.stateNotHold', { bars: eventDef.holdBars })
                      : t('opportunities:eventPage.watchNextClose', { interval: TIER_SIGNAL_INTERVAL[tier.horizon], time: nextCloseOf(tier.horizon) })}
                    {lastRejected && <><br />{t('opportunities:eventPage.watchLastRejected', { time: fmtClock(lastRejected.closeTime), signal: `${lastRejected.interval} ${kindLabel(t, lastRejected.report.kind)}`, reason: rejectReason(t, lastRejected) })}</>}
                    {tier.lastRejected && !lastRejected && <><br />{t('opportunities:eventPage.watchLastRejectedKind', { kind: kindLabel(t, tier.lastRejected.kind as Opportunity['kind']) })}</>}
                  </p>
                  <div className="gatebox">
                    <div className="opp-gate skip" data-gate="threshold" data-status="skipped">
                      <div className="opp-gate-top"><span className="opp-gate-num">4</span><span>{t('opportunities:gates.threshold', { pct: Math.round(maxRate * 100) })}</span><span className="st">{t('opportunities:eventPage.noCandidate')}</span></div>
                      <div className="opp-gate-detail">{t('opportunities:eventPage.gatePlaceholder')}</div>
                    </div>
                  </div>
                </>
              )}
              <div className="today" data-testid={`tier-today-${tier.horizon}`}>
                <span>{t('opportunities:eventPage.todayLabel')}</span>
                <span className="opp-sub-mono">{t('opportunities:eventPage.todayCount', { count: tier.takenToday })}</span>
              </div>
              {candidate && quoteFor === candidate.id && candidate.status === 'taken' && (
                <QuoteForm opportunity={candidate} onDone={() => { setQuoteFor(null); void reload() }} onError={setError} onCancel={() => setQuoteFor(null)} />
              )}
            </article>
          )
        })}
      </div>

      <div className="opp-two-col">
        <section className="opp-panel" aria-labelledby="opp-mapping-title">
          <div className="opp-panel-head">
            <h2 id="opp-mapping-title">{t('opportunities:eventPage.table')}</h2>
            <button type="button" className="btn btn-ghost" onClick={() => setDrawerOpen(true)}>{t('opportunities:eventPage.tableInManual')}</button>
          </div>
          <table className="opp-table is-ref" data-testid="opp-mapping-table">
            <thead><tr><th>{t('opportunities:eventPage.tableSignal')}</th><th>{t('opportunities:eventPage.tableHorizon')}</th><th>{t('opportunities:history.side')}</th><th>{t('opportunities:eventPage.tableNote')}</th></tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key}><td>{row.signal}</td><td className="num">{row.horizon}</td><td>{row.side}</td><td className="note">{row.note}</td></tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="opp-panel" aria-labelledby="opp-today-title">
          <div className="opp-panel-head">
            <h2 id="opp-today-title">{t('opportunities:eventPage.today')}</h2>
            <span className="opp-panel-meta">{t('opportunities:eventPage.todayMeta')}</span>
          </div>
          <table className="opp-table is-ref" data-testid="opp-today-table">
            <thead><tr><th>{t('opportunities:history.time')}</th><th>{t('opportunities:eventPage.todayColOrder')}</th><th>{t('opportunities:history.result')}</th></tr></thead>
            <tbody>
              {today.length === 0 && <tr><td colSpan={3} className="opp-note">{t('opportunities:eventPage.todayEmpty')}</td></tr>}
              {today.map((o) => (
                <tr key={o.id}>
                  <td className="num">{fmtClock(o.closeTime)}</td>
                  <td>{horizonWord(t, o.report.outcome?.horizon)} · {o.interval} {kindLabel(t, o.report.kind)} → {o.report.outcome?.side}</td>
                  <td><span className="opp-stamp ok">{t('opportunities:eventPage.quoteLinked')}</span><br />
                    <button type="button" className="btn btn-ghost" onClick={() => setRecordFor(o.id)}>{t('opportunities:eventPage.confirmSettle')}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="opp-panel-body">
            <button type="button" className="btn btn-wide" onClick={() => { const first = today[0]; if (first) setRecordFor(first.id) }}>
              <IconCandles />{t('opportunities:eventPage.settleManual')}</button>
          </div>
          {recordFor !== null && (() => {
            const target = today.find((o) => o.id === recordFor)
            if (!target) return null
            return <div className="opp-panel-body"><QuoteForm opportunity={target} onDone={() => { setRecordFor(null); void reload() }} onError={setError} onCancel={() => setRecordFor(null)} /></div>
          })()}
        </section>
      </div>

      {drawerOpen && <PlaybookDrawer open playbookId="event-contract" onClose={() => setDrawerOpen(false)} />}
    </section>
  )
}
