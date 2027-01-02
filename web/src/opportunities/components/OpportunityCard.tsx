import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { OPPORTUNITY_PATH, PLAYBOOKS } from 'biance-vision-brooks'
import type { Opportunity, PlaybookParams } from 'biance-vision-brooks'
import { useTicker } from '../../hooks/useTicker'
import { useMarket } from '../../market/MarketContext'
import { api } from '../../api'
import { GateStrip } from './GateStrip'
import {
  IconArrowDownRight, IconArrowUpRight, IconCheck, IconChevronRight, IconCandles, IconClock, IconInfo,
} from '../../components/Icons'
import { dirWord, fmtClock, fmtClockSec, fmtCountdown, fmtInt, fmtPct, fmtPrice, fmtQty, fmtNum, fmtR, horizonWord, kindLabel, kindShort, sideWord } from '../labels'

const EVENT_PLAYBOOK = PLAYBOOKS['event-contract']
const PERP_PLAYBOOK = PLAYBOOKS.perpetual
const EVENT_PLAYBOOK_MAX_PER_DAY = 3

function useNow(enabled: boolean): number {
  const [, setTick] = useState(0)
  useTicker(() => setTick((n) => n + 1), 1000, { enabled: enabled })
  return Date.now()
}

/** 倒计时（右上角 mono 数字 + 时钟图标）；窗口过后不再显示 */
function Countdown({ expiresAt }: { expiresAt: number | null }): JSX.Element | null {
  const { t } = useTranslation()
  useNow(expiresAt !== null)
  if (expiresAt === null) return null
  const remaining = expiresAt - Date.now()
  if (remaining <= 0) return null
  return (
    <span className="opp-countdown" role="timer" aria-label={t('opportunities:countdown.remaining', { time: fmtCountdown(remaining) })}>
      <IconClock />
      <span className="opp-cd-label">{t('opportunities:countdown.remainingWord')}</span>{' '}
      <span>{fmtCountdown(remaining)}</span>
    </span>
  )
}

/** 全宽倒计时条：窗口 120s 线性耗尽（时间进度，不是数据动画） */
function TimerBar({ expiresAt }: { expiresAt: number | null }): JSX.Element | null {
  useNow(expiresAt !== null)
  if (expiresAt === null) return null
  const remaining = expiresAt - Date.now()
  if (remaining <= 0) return <div className="opp-timer still" aria-hidden="true"><i style={{ width: '0%' }} /></div>
  const seconds = (EVENT_PLAYBOOK.validity as { kind: string; seconds?: number }).seconds ?? 120
  const ratio = Math.max(0, Math.min(1, remaining / (seconds * 1000)))
  return <div className="opp-timer" aria-hidden="true"><i style={{ width: `${ratio * 100}%` }} /></div>
}

function DirPill({ long, label }: { long: boolean; label: string }): JSX.Element {
  return (
    <span className={`opp-dir ${long ? 'long' : 'short'}`}>
      {long ? <IconArrowUpRight /> : <IconArrowDownRight />}
      {label}
    </span>
  )
}

export interface OpportunityCardProps {
  opportunity: Opportunity
  onChanged: (o: Opportunity) => void
  onError: (code: number) => void
  onOpenDetail: (id: string) => void
  eventTakenToday?: number
  eventMaxPerDay?: number
  /** 事件合约各档今日已下单数（该档已下单 → 卡上提示已锁） */
  eventTiers?: Partial<Record<string, number>>
  eventParams?: PlaybookParams
  perpTakenToday?: number
  perpMaxPerDay?: number
  perpParams?: PlaybookParams
}

async function postAction(id: string, body: Record<string, unknown>): Promise<Opportunity> {
  const d = await api<{ opportunity: Opportunity }>(`${OPPORTUNITY_PATH}/${encodeURIComponent(id)}/actions`, { method: 'POST', body })
  return d.opportunity
}

/** 事件合约机会卡：类型/方向胶囊 + 倒计时 + 四道闸门条 + 抄录保本 + 动作 */
export function EventOpportunityCard({ opportunity, onChanged, onError, onOpenDetail, eventTakenToday = 0, eventMaxPerDay = EVENT_PLAYBOOK_MAX_PER_DAY, eventTiers, eventParams }: OpportunityCardProps): JSX.Element {
  const { t } = useTranslation()
  const [stake, setStake] = useState<number | null>(null)
  const [payout, setPayout] = useState<number | null>(null)
  const [gatesOpen, setGatesOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const now = useNow(opportunity.status === 'active')
  const expired = opportunity.status === 'active' && opportunity.expiresAt !== null && opportunity.expiresAt <= now
  const locked = opportunity.status === 'taken'
  const report = opportunity.report
  const side = report.outcome?.side ?? 'Higher'
  const horizon = report.outcome?.horizon ?? '10m'
  const maxRate = EVENT_PLAYBOOK.breakevenMaxRate ?? 0.58
  const gatePass = report.steps[3].status === 'pass'
    || (stake !== null && payout !== null && report.steps[3].status !== 'fail' && report.passed && stake / payout <= maxRate)
  const passedCount = report.steps.filter((s) => s.status === 'pass').length
  const tierTaken = eventTiers?.[horizon] ?? 0
  const stakeMin = eventParams ? eventParams.funds * Math.min(...eventParams.stakePct) : null
  const stakeMax = eventParams ? eventParams.funds * Math.max(...eventParams.stakePct) : null

  const act = async (action: 'taken' | 'passed'): Promise<void> => {
    setBusy(true)
    try {
      const body: Record<string, unknown> = { action }
      if (action === 'taken' && stake !== null && payout !== null) { body.stake = stake; body.totalPayout = payout }
      onChanged(await postAction(opportunity.id, body))
    } catch (e) {
      onError((e as { code?: number }).code ?? 500)
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className={`opp-card${expired ? ' is-expired' : ''}${locked ? ' is-taken' : ''}`} data-testid="opportunity-card" data-status={expired ? 'expired' : opportunity.status} data-playbook={opportunity.playbookId}>
      <div className="opp-card-top">
        <span className="opp-tag is-event">{t('opportunities:card.event')} · {horizonWord(t, horizon)}</span>
        <span className="opp-sub-mono opp-meta">{opportunity.symbol} · {t('opportunities:card.perpHorizon')} · {opportunity.interval}</span>
        <DirPill long={side === 'Higher'} label={side} />
        {locked ? null : expired
          ? <span className="opp-countdown still">{t('opportunities:countdown.expired')} {fmtClock(opportunity.expiresAt)}</span>
          : <Countdown expiresAt={opportunity.expiresAt} />}
      </div>
      <h2 className="opp-card-title">
        {kindLabel(t, report.kind)}
        <span className="opp-when"><span className="opp-when-meta">{opportunity.symbol} · {opportunity.interval} · </span>{t('opportunities:card.closedAt', { time: fmtClock(opportunity.closeTime) })} · {t('opportunities:card.swingStandard', { k: EVENT_PLAYBOOK.swingK })}</span>
      </h2>
      {locked ? null : expired
        ? <div className="opp-timer still" aria-hidden="true"><i style={{ width: '0%' }} /></div>
        : <TimerBar expiresAt={opportunity.expiresAt} />}
      <button type="button" className="opp-summary" aria-expanded={gatesOpen} onClick={() => setGatesOpen((v) => !v)}>
        {passedCount === 4
          ? <IconCheck className="up" />
          : <IconInfo className="up" />}
        {passedCount === 4 ? t('opportunities:card.allGatesPassed') : t('opportunities:card.gatesPassedCount', { count: passedCount })}
        {stake !== null && payout !== null && <span className="opp-sub-mono">{fmtPct(stake / payout)}</span>}
        <IconChevronRight className="tail" />
      </button>
      <GateStrip report={report} opportunity={opportunity} stake={stake} payout={payout} onStakeChange={setStake} onPayoutChange={setPayout} mobileHidden={!gatesOpen} />
      <div className="opp-card-foot">
        {locked ? (
          <p className="opp-stamp ok"><IconCheck />{t('opportunities:card.takenRecorded', { time: fmtClockSec(opportunity.createdAt) })}</p>
        ) : expired ? (
          <>
            <span className="opp-note">{t('opportunities:countdown.windowNote')}</span>
            <div className="opp-actions">
              <button type="button" className="btn btn-ghost" onClick={() => onOpenDetail(opportunity.id)}>{t('opportunities:card.viewEvidence')}</button>
            </div>
          </>
        ) : (
          <>
            <span className="opp-note">
              {tierTaken > 0
                ? t('opportunities:card.tierTaken', { tier: horizonWord(t, horizon), count: tierTaken })
                : t('opportunities:card.todayTierFree', { tier: horizonWord(t, horizon) })}
              {' · '}{t('opportunities:card.eventToday', { taken: eventTakenToday, max: eventMaxPerDay })}
              {stakeMin !== null && stakeMax !== null && ` · ${t('opportunities:card.stakeRange', { min: fmtInt(stakeMin), max: fmtInt(stakeMax) })}`}
            </span>
            <div className="opp-actions">
              <button type="button" className="btn btn-long" disabled={busy || !gatePass} onClick={() => void act('taken')}>
                {t('opportunities:card.takeOrder', { side })}
              </button>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void act('passed')}>{t('opportunities:card.giveUp')}</button>
              <button type="button" className="btn" onClick={() => onOpenDetail(opportunity.id)}><IconCandles />{t('opportunities:card.viewChart')}</button>
            </div>
          </>
        )}
      </div>
      {!expired && !locked && !gatePass && <p className="opp-stamp">{t('opportunities:card.gatePending')}</p>}
      {opportunity.muteReason === 'daily_limit' && <p className="opp-stamp warn"><IconInfo />{t('opportunities:card.mutedDailyLimit')}</p>}
      {opportunity.notified && !expired && <p className="opp-stamp ok"><IconCheck />{t('opportunities:card.delivered', { time: fmtClockSec(opportunity.createdAt) })}</p>}
    </article>
  )
}

interface PerpProps extends OpportunityCardProps { perpParams?: PlaybookParams; perpTakenToday?: number; perpMaxPerDay?: number }

/** 永续机会卡：左六项检查（值右对齐）+ 右交易计划表；记录入场走内联表单 */
export function PerpOpportunityCard({ opportunity, onChanged, onError, onOpenDetail, perpParams, perpTakenToday = 0, perpMaxPerDay = 3 }: PerpProps): JSX.Element {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [entryOpen, setEntryOpen] = useState(false)
  const [entryPrice, setEntryPrice] = useState('')
  const [entryError, setEntryError] = useState<string | null>(null)
  const plan = opportunity.report.plan
  const report = opportunity.report
  const align = report.steps[1].evidence as Record<string, unknown>
  const vetoes = report.steps[0]
  const long = report.direction === 'bull'
  const ratio = report.legRatio.ratio ?? null
  const legMax = PERP_PLAYBOOK.legMaxPct
  const secondary = opportunity.grade === 'secondary'
  const riskPct = perpParams ? perpParams.riskPct * (secondary ? 0.5 : 1) : null
  const nearLeg = ratio !== null && ratio <= legMax / 100 && ratio > (legMax / 100) * 0.8
  const qtyUnit = opportunity.symbol.replace(/USDT$/, '')

  const checks: { tone: 'ok' | 'warn' | 'bad'; label: string; value: string }[] = [
    { tone: align.higherDirection === report.direction ? 'ok' : 'bad', label: t('opportunities:card.checkDaily'), value: dirWord(t, align.higherDirection as string) },
    { tone: vetoes.status === 'pass' ? 'ok' : 'bad', label: t('opportunities:card.checkNoChop'), value: vetoes.status === 'pass' ? t('opportunities:gates.pass') : t('opportunities:gates.fail') },
    { tone: 'ok', label: t('opportunities:card.checkSignal'), value: kindShort(t, report.kind) },
    { tone: ratio === null ? 'warn' : ratio > legMax / 100 ? 'bad' : nearLeg ? 'warn' : 'ok', label: t('opportunities:card.checkLeg', { max: legMax }), value: fmtPct(ratio, 0) },
    { tone: plan ? 'ok' : 'bad', label: t('opportunities:card.checkRisk', { pct: riskPct !== null ? fmtPct(riskPct, 1) : '—' }), value: plan ? `${fmtInt(plan.riskAmount)} USDT` : '—' },
    { tone: plan && plan.takeProfits.length > 0 ? 'ok' : 'bad', label: t('opportunities:card.checkTp'), value: '1R / 1.5–2R' },
  ]
  const tps = plan?.takeProfits ?? []
  const tp2 = tps.length >= 3 ? `${fmtPrice(tps[1]!.price)}–${fmtPrice(tps[2]!.price)}` : fmtPrice(tps[1]?.price)

  const act = async (body: Record<string, unknown>): Promise<void> => {
    setBusy(true)
    try {
      onChanged(await postAction(opportunity.id, body))
    } catch (e) {
      onError((e as { code?: number }).code ?? 500)
    } finally {
      setBusy(false)
    }
  }
  const confirmEntry = (): void => {
    const v = Number(entryPrice)
    if (entryPrice.trim() === '' || !Number.isFinite(v) || v <= 0) { setEntryError(t('opportunities:invalidPositive')); return }
    setEntryError(null)
    void act({ action: 'entry', entryPrice: v, qty: plan?.qty ?? 0 })
  }

  return (
    <article className="opp-card" data-testid="opportunity-card" data-status={opportunity.status} data-playbook={opportunity.playbookId}>
      <div className="opp-card-top">
        <span className="opp-tag is-perp">{t('opportunities:card.perp')}</span>
        <span className="opp-sub-mono opp-meta">{opportunity.symbol} · {t('opportunities:card.perpHorizon')} · {opportunity.interval}</span>
        <DirPill long={long} label={sideWord(t, long ? 'long' : 'short')} />
        <span className="opp-tag">{t(secondary ? 'opportunities:card.gradeSecondary' : 'opportunities:card.gradeMain')}</span>
        <span className="opp-countdown still">{t('opportunities:card.validUntil', { stop: fmtPrice(plan?.stop) })}</span>
      </div>
      <h2 className="opp-card-title">
        {kindLabel(t, report.kind)}
        <span className="opp-when"><span className="opp-when-meta">{opportunity.symbol} · {opportunity.interval} · </span>{t('opportunities:card.closedAt', { time: fmtClock(opportunity.closeTime) })} · {t('opportunities:card.swingStandard', { k: PERP_PLAYBOOK.swingK })}</span>
      </h2>
      <div className="opp-timer calm" aria-hidden="true"><i style={{ width: '100%' }} /></div>
      {plan && (
        <div className="opp-plan">
          <ul className="opp-checks" aria-label={t('opportunities:card.checks')}>
            {checks.map((c) => (
              <li key={c.label} className={`opp-check-row ${c.tone}`}>
                {c.tone === 'ok' ? <IconCheck className="up" /> : c.tone === 'warn' ? <IconClock className="warn" /> : <IconInfo className="down" />}
                <span>{c.label}</span>
                <span className="val">{c.value}</span>
              </li>
            ))}
          </ul>
          <table className="opp-table" aria-label={t('opportunities:card.plan')}>
            <tbody>
              <tr><th scope="row">{t('opportunities:card.entryPrice')}</th><td className="num">{fmtPrice(plan.entry)}</td><td className="note">{t(long ? 'opportunities:card.noteSignalHigh' : 'opportunities:card.noteSignalLow')}</td></tr>
              <tr><th scope="row">{t('opportunities:card.initialStop')}</th><td className="num down">{fmtPrice(plan.stop)}</td><td className="note">{t(long ? 'opportunities:card.notePullbackLow' : 'opportunities:card.notePullbackHigh')}</td></tr>
              <tr><th scope="row">{t('opportunities:card.oneR')}</th><td className="num">{fmtNum(plan.oneR)}</td><td className="note">{fmtPct(plan.oneR / plan.entry, 2)}</td></tr>
              <tr><th scope="row">{t('opportunities:card.qty')}</th><td className="num">{fmtQty(plan.qty)} {qtyUnit}</td><td className="note">{t('opportunities:card.noteRisk', { amount: fmtInt(plan.riskAmount) })}</td></tr>
              {tps[0] && <tr><th scope="row">{t('opportunities:card.tp1')}</th><td className="num">{fmtPrice(tps[0].price)}</td><td className="note">{t('opportunities:card.tpNote', { r: 1, pct: tps[0].closePct })}</td></tr>}
              {tps[1] && <tr><th scope="row">{t('opportunities:card.tp2')}</th><td className="num">{tp2}</td><td className="note">{t('opportunities:card.tpNote', { r: '1.5–2', pct: tps[1].closePct })}</td></tr>}
              <tr><th scope="row">{t('opportunities:card.rest')}</th><td className="num">—</td><td className="note">{t('opportunities:card.restNote')}</td></tr>
            </tbody>
          </table>
        </div>
      )}
      <div className="opp-card-foot">
        <span className="opp-note">
          {perpParams ? `${t('opportunities:card.funds', { funds: fmtInt(perpParams.funds) })} · ${t('opportunities:card.riskLine', { pct: fmtPct(riskPct, 1) })} · ` : ''}
          {t('opportunities:card.perpToday', { taken: perpTakenToday, max: perpMaxPerDay })}
        </span>
        <div className="opp-actions">
          <button type="button" className="btn btn-long" disabled={busy || plan === null} onClick={() => { setEntryPrice(String(plan?.entry ?? '')); setEntryOpen(true) }}>{t('opportunities:card.recordEntry')}</button>
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void act({ action: 'passed' })}>{t('opportunities:card.giveUp')}</button>
          <button type="button" className="btn" onClick={() => onOpenDetail(opportunity.id)}><IconCandles />{t('opportunities:card.viewChartTf', { interval: opportunity.interval })}</button>
        </div>
      </div>
      {entryOpen && (
        <div className="opp-inline-form">
          <label className="opp-gate-input" htmlFor={`entry-${opportunity.id}`}>
            {t('opportunities:card.actualEntry')}
            <input id={`entry-${opportunity.id}`} className="opp-input" inputMode="decimal" value={entryPrice} aria-invalid={entryError !== null}
              onChange={(e) => setEntryPrice(e.target.value)} />
          </label>
          <button type="button" className="btn btn-long" disabled={busy} onClick={confirmEntry}>{t('opportunities:card.confirmEntry')}</button>
          <button type="button" className="btn btn-ghost" onClick={() => { setEntryOpen(false); setEntryError(null) }}>{t('opportunities:card.cancel')}</button>
          {entryError && <span role="alert" className="opp-err">{entryError}</span>}
        </div>
      )}
    </article>
  )
}

/** 持仓跟踪卡：R 阶梯 + 接下来的提醒（按计划价位）；分批止盈与离场走内联表单 */
export function ManagingOpportunityCard({ opportunity, onChanged, onError, onOpenDetail, perpTakenToday = 0, perpMaxPerDay = 3 }: OpportunityCardProps): JSX.Element {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [tpOpen, setTpOpen] = useState(false)
  const [exitOpen, setExitOpen] = useState(false)
  const [price, setPrice] = useState('')
  const [pct, setPct] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const plan = opportunity.report.plan
  const long = opportunity.report.direction === 'bull'
  const tps = plan?.takeProfits ?? []
  const remaining = tps.reduce((s, x) => s + x.closePct, 0)
  const restPct = Math.max(0, 100 - remaining)
  // 当前 R = (现价 − 入场) ÷ 1R（空头反过来）。现价来自行情流最新价（与顶栏行情条同源）；没有这个交易对就明确说明，不画假点
  const { tickers } = useMarket()
  const lastPrice = tickers[opportunity.symbol]?.last
  const currentR = plan && Number.isFinite(lastPrice) && (lastPrice ?? 0) > 0 && plan.oneR > 0
    ? ((long ? lastPrice! - plan.entry : plan.entry - lastPrice!) / plan.oneR)
    : null
  const sideText = sideWord(t, long ? 'long' : 'short')

  const act = async (body: Record<string, unknown>): Promise<void> => {
    setBusy(true)
    try {
      onChanged(await postAction(opportunity.id, body))
    } catch (e) {
      onError((e as { code?: number }).code ?? 500)
    } finally {
      setBusy(false)
    }
  }
  const submit = (kind: 'tp' | 'exit'): void => {
    const p = Number(price)
    if (price.trim() === '' || !Number.isFinite(p) || p <= 0) { setFormError(t('opportunities:invalidPositive')); return }
    if (kind === 'tp') {
      const n = Number(pct)
      if (pct.trim() === '' || !Number.isFinite(n) || n <= 0 || n > 100) { setFormError(t('opportunities:manage.pctRange')); return }
      setFormError(null)
      void act({ action: 'partial_tp', price: p, pct: n })
      return
    }
    setFormError(null)
    void act({ action: 'exit', price: p })
  }

  return (
    <article className="opp-card" data-testid="opportunity-card" data-status={opportunity.status} data-playbook={opportunity.playbookId}>
      <div className="opp-card-top">
        <span className="opp-tag is-manage">{t('opportunities:manage.title')}</span>
        <span className="opp-sub-mono opp-meta">{opportunity.symbol} · {t('opportunities:card.perpHorizon')} · {opportunity.interval}</span>
        {currentR !== null && lastPrice !== undefined ? (
          <span className={`opp-r-pill ${currentR >= 0 ? 'pos' : 'neg'}`} data-testid="opp-r-pill">
            {long ? <IconArrowUpRight /> : <IconArrowDownRight />}{sideText}
            <span className="mono">{t('opportunities:card.lastPrice', { price: fmtPrice(lastPrice) })}</span>
            <span className="mono">{fmtR(currentR)}</span>
          </span>
        ) : (
          <DirPill long={long} label={sideText} />
        )}
      </div>
      <h2 className="opp-card-title">
        {opportunity.interval} {kindLabel(t, opportunity.report.kind)}
        <span className="opp-when"><span className="opp-when-meta">{opportunity.symbol} · {opportunity.interval} · </span>{t('opportunities:card.qtyLine', { qty: fmtQty(plan?.qty), unit: opportunity.symbol.replace(/USDT$/, '') })} · {t('opportunities:card.entryStop', { entry: fmtPrice(plan?.entry), stop: fmtPrice(plan?.stop), time: fmtClock(opportunity.createdAt) })}</span>
      </h2>
      <div className="opp-plan">
        <div>
          <div className="opp-r-scale" aria-hidden="true">
            {[0, 25, 50, 75, 100].map((p) => <span key={p} className={`opp-r-tick${p === 50 || p === 75 ? ' tp' : ''}`} style={{ left: `${p}%` }} />)}
            {currentR !== null && (
              <span className={`opp-r-marker${currentR < 0 ? ' neg' : ''}`} style={{ left: `${Math.min(100, Math.max(0, ((currentR + 1) / 4) * 100))}%` }}>
                <span className="opp-r-marker-label">{t('opportunities:card.rNow', { r: fmtR(currentR) })}</span>
              </span>
            )}
          </div>
          <div className="opp-r-ticks" aria-hidden="true">
            <span>−1R</span><span>{t('opportunities:manage.entry')}</span><span className="tp">+1R</span><span className="tp">+2R</span><span>+3R</span>
          </div>
          <p className="opp-r-now">{t('opportunities:manage.rNote', { r: fmtNum(plan?.oneR) })}</p>
          {currentR === null && <p className="opp-note" data-testid="opp-r-missing">{t('opportunities:card.priceMissing')}</p>}
        </div>
        <table className="opp-table" aria-label={t('opportunities:manage.nextReminders')}>
          <tbody>
            {tps[0] && <tr><th scope="row">+1R</th><td className="num">{fmtPrice(tps[0].price)}</td><td className="note">{t('opportunities:manage.reminder1R', { pct: tps[0].closePct })}</td></tr>}
            {tps[1] && <tr><th scope="row">+1.5–2R</th><td className="num">{tps[2] ? `${fmtPrice(tps[1].price)}–${fmtPrice(tps[2].price)}` : fmtPrice(tps[1].price)}</td><td className="note">{t('opportunities:manage.reminder15R', { pct: tps[1].closePct })}</td></tr>}
            <tr><th scope="row">{t('opportunities:manage.exitTitle')}</th><td className="num">—</td><td className="note">{t('opportunities:manage.reminderExit', { interval: opportunity.interval, stop: fmtPrice(plan?.stop) })}</td></tr>
            <tr><th scope="row">{t('opportunities:manage.restTitle')}</th><td className="num">{restPct}%</td><td className="note">{t('opportunities:manage.reminderExitTail')}</td></tr>
          </tbody>
        </table>
      </div>
      <div className="opp-card-foot">
        <span className="opp-note">{t('opportunities:card.perpToday', { taken: perpTakenToday, max: perpMaxPerDay })}</span>
        <div className="opp-actions">
          <button type="button" className="btn" onClick={() => { setTpOpen((v) => !v); setExitOpen(false); setFormError(null) }}>{t('opportunities:manage.recordTp')}</button>
          <button type="button" className="btn btn-ghost" onClick={() => { setExitOpen((v) => !v); setTpOpen(false); setFormError(null) }}>{t('opportunities:manage.exit')}</button>
          <button type="button" className="btn" onClick={() => onOpenDetail(opportunity.id)}><IconCandles />{t('opportunities:card.viewChart')}</button>
        </div>
      </div>
      {(tpOpen || exitOpen) && (
        <div className="opp-inline-form">
          <label className="opp-gate-input" htmlFor={`price-${opportunity.id}`}>
            {tpOpen ? t('opportunities:manage.tpPrice') : t('opportunities:manage.exitPrice')}
            <input id={`price-${opportunity.id}`} className="opp-input" inputMode="decimal" value={price} aria-invalid={formError !== null} onChange={(e) => setPrice(e.target.value)} />
          </label>
          {tpOpen && (
            <label className="opp-gate-input" htmlFor={`pct-${opportunity.id}`}>
              {t('opportunities:manage.tpPct')}
              <input id={`pct-${opportunity.id}`} className="opp-input opp-input-narrow" inputMode="decimal" value={pct} aria-invalid={formError !== null} onChange={(e) => setPct(e.target.value)} />
            </label>
          )}
          <button type="button" className="btn btn-long" disabled={busy} onClick={() => submit(tpOpen ? 'tp' : 'exit')}>{t('opportunities:card.confirm')}</button>
          <button type="button" className="btn btn-ghost" onClick={() => { setTpOpen(false); setExitOpen(false); setFormError(null) }}>{t('opportunities:card.cancel')}</button>
          {formError && <span role="alert" className="opp-err">{formError}</span>}
        </div>
      )}
    </article>
  )
}

/** 按状态分发到具体卡片 */
export function OpportunityCard(props: OpportunityCardProps): JSX.Element {
  const { opportunity } = props
  if (opportunity.status === 'managing') return <ManagingOpportunityCard {...props} />
  if (opportunity.playbookId === 'perpetual') return <PerpOpportunityCard {...props} />
  return <EventOpportunityCard {...props} />
}

