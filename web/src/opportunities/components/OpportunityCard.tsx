import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { OPPORTUNITY_PATH, PLAYBOOKS } from 'biance-vision-brooks'
import type { Opportunity } from 'biance-vision-brooks'
import { useTicker } from '../../hooks/useTicker'
import { api } from '../../api'
import { fmtDateTime } from '../../utils'
import { GateStrip, fmtNum } from './GateStrip'

const EVENT_PLAYBOOK = PLAYBOOKS['event-contract']
// 事件合约每日上限默认 3（手册参数；页面以 meta.discipline 传入为准）
const EVENT_PLAYBOOK_MAX_PER_DAY = 3

function fmtDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
}

function sideWord(t: (k: string) => string, side: string | null | undefined): string {
  if (side === 'Higher') return t('opportunities:card.directionHigher')
  if (side === 'Lower') return t('opportunities:card.directionLower')
  return side ?? '—'
}

function Countdown({ expiresAt }: { expiresAt: number | null }): JSX.Element | null {
  const { t } = useTranslation()
  const [, setTick] = useState(0)
  useTicker(() => setTick((n) => n + 1), 1000, { enabled: expiresAt !== null })
  if (expiresAt === null) return null
  const remaining = expiresAt - Date.now()
  if (remaining <= 0) {
    return <span className="opp-countdown still">{t('opportunities:countdown.expired')}</span>
  }
  return (
    <span className="opp-countdown">
      {t('opportunities:countdown.remaining', { time: fmtDuration(remaining) })}
    </span>
  )
}

/** 原型签名：卡片标题下的全宽倒计时条（时间进度，非数据动画；窗口 120s 线性耗尽） */
function TimerBar({ expiresAt }: { expiresAt: number | null }): JSX.Element | null {
  const [, setTick] = useState(0)
  useTicker(() => setTick((n) => n + 1), 1000, { enabled: expiresAt !== null })
  if (expiresAt === null) return null
  const remaining = expiresAt - Date.now()
  if (remaining <= 0) return null
  const ratio = Math.max(0, Math.min(1, remaining / 120_000))
  return <div className="opp-timer" aria-hidden="true"><i style={{ width: `${ratio * 100}%` }} /></div>
}

/** 原型签名：方向胶囊（↗/↘ + 涨跌色 soft 底），文字不只靠颜色 */
function DirPill({ dir, label }: { dir: 'up' | 'down'; label: string }): JSX.Element {
  return (
    <span className={`opp-dir ${dir}`}>
      <span aria-hidden="true">{dir === 'up' ? '↗' : '↘'}</span>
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
}

/** 事件合约机会卡（效果图卡 A）：四道闸门条 + 120s 倒计时条 + 保本输入 + 动作 */
export function EventOpportunityCard({ opportunity, onChanged, onError, onOpenDetail, eventTakenToday = 0, eventMaxPerDay = EVENT_PLAYBOOK_MAX_PER_DAY }: OpportunityCardProps): JSX.Element {
  const { t } = useTranslation()
  const [stake, setStake] = useState<number | null>(null)
  const [payout, setPayout] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const expired = opportunity.expiresAt !== null && opportunity.expiresAt <= Date.now()
  const gatePass = opportunity.report.steps[3].status === 'pass'
    || (stake !== null && payout !== null && opportunity.report.steps[3].status !== 'fail' && opportunity.report.passed)
  const locked = opportunity.status === 'taken'

  const act = async (action: 'taken' | 'passed'): Promise<void> => {
    setBusy(true)
    try {
      const body: Record<string, unknown> = { action }
      if (action === 'taken' && stake !== null && payout !== null) { body.stake = stake; body.totalPayout = payout }
      const d = await api<{ opportunity: Opportunity }>(`${OPPORTUNITY_PATH}/${encodeURIComponent(opportunity.id)}/actions`, { method: 'POST', body })
      onChanged(d.opportunity)
    } catch (e) {
      onError((e as { code?: number }).code ?? 500)
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className={`opp-card ${expired ? 'opp-card-expired' : ''}`} data-testid="opportunity-card" data-status={opportunity.status}>
      <header className="opp-card-head">
        <div className="opp-card-id">
          <span className="opp-tag is-event">
            {t('opportunities:card.event')}
            {opportunity.report.outcome?.horizon ? ` · ${t(`opportunities:drawer.horizon.${opportunity.report.outcome.horizon}`)}` : ''}
          </span>
          <span className="opp-card-sub">{opportunity.symbol} · {t('opportunities:card.perpHorizon')} · {opportunity.interval}</span>
          <DirPill dir={opportunity.report.outcome?.side === 'Higher' ? 'up' : 'down'} label={sideWord(t, opportunity.report.outcome?.side)} />
        </div>
        {!locked && <Countdown expiresAt={opportunity.expiresAt} />}
      </header>
      <h3 className="opp-card-title">
        {opportunity.kind} {sideWord(t, opportunity.report.outcome?.side)}
        <span className="opp-title-when">{t('opportunities:card.closedAt', { time: fmtDateTime(opportunity.closeTime) })} · {t('opportunities:card.swingStandard', { k: EVENT_PLAYBOOK.swingK })}</span>
      </h3>
      <TimerBar expiresAt={expired ? null : opportunity.expiresAt} />
      {expired
        ? <div className="opp-gates opp-gates-expired" data-testid="gate-strip"><GateStrip report={opportunity.report} compact /></div>
        : <GateStrip report={opportunity.report} stake={stake} payout={payout} onStakeChange={setStake} onPayoutChange={setPayout} compact />}
      {!expired && (
        <footer className="opp-card-foot">
          {locked ? (
            <span className="opp-card-taken">{t('opportunities:card.takenRecorded', { time: fmtDateTime(opportunity.createdAt) })}</span>
          ) : (
            <>
              <span className="opp-card-disc">
                {t('opportunities:card.eventToday', { taken: eventTakenToday, max: eventMaxPerDay })}
                {opportunity.muteReason === 'daily_limit' && <em className="opp-muted-note">{t('opportunities:banner.muted')}</em>}
              </span>
              <div className="opp-card-actions">
                <button type="button" className="btn btn-primary" disabled={busy || !gatePass} onClick={() => void act('taken')}>
                  {t('opportunities:card.takeOrder', { side: sideWord(t, opportunity.report.outcome?.side) })}
                </button>
                <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void act('passed')}>{t('opportunities:card.giveUp')}</button>
                <button type="button" className="btn btn-ghost" onClick={() => onOpenDetail(opportunity.id)}>{t('opportunities:card.viewChart')}</button>
              </div>
            </>
          )}
        </footer>
      )}
      {expired && (
        <footer className="opp-card-foot">
          <span className="opp-card-taken">{t('opportunities:countdown.expired')} · {t('opportunities:countdown.windowNote')}</span>
          <div className="opp-card-actions">
            <button type="button" className="btn btn-ghost" onClick={() => onOpenDetail(opportunity.id)}>{t('opportunities:card.viewEvidence')}</button>
          </div>
        </footer>
      )}
      <p className="opp-card-delivered">{t('opportunities:card.delivered', { time: fmtDateTime(opportunity.createdAt) })}</p>
      <p className="opp-card-disclaimer">{t('opportunities:eventPage.footer')}</p>
    </article>
  )
}

/** 永续机会卡（效果图卡 B）：左六项检查 + 右交易计划表与 R 阶梯 */
export function PerpOpportunityCard({ opportunity, onChanged, onError, onOpenDetail }: OpportunityCardProps): JSX.Element {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const plan = opportunity.report.plan
  const perp = PLAYBOOKS.perpetual
  const checks: { ok: boolean; label: string }[] = [
    { ok: opportunity.report.steps[1].status === 'pass', label: t('opportunities:gates.aiStructure', { ai: String((opportunity.report.steps[1].evidence as Record<string, unknown>).signalAi ?? '—'), structure: String((opportunity.report.steps[1].evidence as Record<string, unknown>).signalStructure ?? '—') }) },
    { ok: opportunity.report.steps[0].status === 'pass', label: t('opportunities:gates.vetoes') },
    { ok: opportunity.report.passed, label: `${opportunity.interval} ${opportunity.kind}` },
    { ok: opportunity.report.legRatio.available && (opportunity.report.legRatio.ratio ?? 0) <= perp.legMaxPct / 100, label: t('opportunities:gates.legRatio', { recent: fmtNum(opportunity.report.legRatio.recentLeg), prev: fmtNum(opportunity.report.legRatio.prevLeg), ratio: `${((opportunity.report.legRatio.ratio ?? 0) * 100).toFixed(0)}%` }) },
    { ok: plan !== null, label: t('opportunities:card.initialStop') },
    { ok: plan !== null && plan.takeProfits.length > 0, label: t('opportunities:card.tp1', { pct: plan?.takeProfits[0]?.closePct ?? 45 }) },
  ]

  const act = async (action: 'entry' | 'passed'): Promise<void> => {
    setBusy(true)
    try {
      const body: Record<string, unknown> = { action }
      if (action === 'entry' && plan) { body.entryPrice = plan.entry; body.qty = plan.qty }
      const d = await api<{ opportunity: Opportunity }>(`${OPPORTUNITY_PATH}/${encodeURIComponent(opportunity.id)}/actions`, { method: 'POST', body })
      onChanged(d.opportunity)
    } catch (e) {
      onError((e as { code?: number }).code ?? 500)
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="opp-card opp-card-perp" data-testid="opportunity-card" data-status={opportunity.status}>
      <header className="opp-card-head">
        <div className="opp-card-id">
          <span className="opp-tag is-perp">{t('opportunities:card.perp')}</span>
          <span className="opp-card-sub">{opportunity.symbol} · {opportunity.interval}</span>
          <DirPill dir={opportunity.report.direction === 'bull' ? 'up' : 'down'} label={opportunity.report.direction === 'bull' ? t('opportunities:card.long') : t('opportunities:card.short')} />
        </div>
      </header>
      <div className="opp-perp-body">
        <ul className="opp-checks" aria-label={t('opportunities:card.checks')}>
          {checks.map((c, i) => (
            <li key={i} className={c.ok ? 'ok' : 'ng'}>{c.ok ? '✓' : '✗'} {c.label}</li>
          ))}
        </ul>
        {plan && (
          <div className="opp-plan">
            <table className="opp-plan-table">
              <tbody>
                <tr><th>{t('opportunities:card.entryPrice')}</th><td className="mono">{plan.entry}</td></tr>
                <tr><th>{t('opportunities:card.initialStop')}</th><td className="mono">{plan.stop}</td></tr>
                <tr><th>{t('opportunities:card.oneR')}</th><td className="mono">{plan.oneR}</td></tr>
                <tr><th>{t('opportunities:card.qty')}</th><td className="mono">{plan.qty}</td></tr>
                {plan.takeProfits.map((tp) => (
                  <tr key={tp.rMultiple}><th>{t('opportunities:card.tp1', { pct: tp.closePct }).replace(/^[^+]*/, `+${tp.rMultiple}R`)}</th><td className="mono">{tp.price}</td></tr>
                ))}
                <tr><th>{t('opportunities:card.rest')}</th><td>—</td></tr>
                <tr><th>{t('opportunities:card.breakeven')}</th><td className="mono">{plan.breakevenPrice}</td></tr>
              </tbody>
            </table>
            <div className="opp-r-ladder" aria-label={t('opportunities:card.rLadder')}>
              {[-1, 0, 1, 1.5, 2, 3].map((r) => (
                <span key={r} className={`opp-r-step ${r === 0 ? 'now' : r > 0 ? 'gain' : 'risk'}`}>{r > 0 ? `+${r}R` : `${r}R`}</span>
              ))}
            </div>
          </div>
        )}
      </div>
      <footer className="opp-card-foot">
        <div className="opp-card-actions">
          <button type="button" className="btn btn-primary" disabled={busy || plan === null} onClick={() => void act('entry')}>{t('opportunities:card.recordEntry')}</button>
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void act('passed')}>{t('opportunities:card.giveUp')}</button>
          <button type="button" className="btn btn-ghost" onClick={() => onOpenDetail(opportunity.id)}>{t('opportunities:card.viewChart')}</button>
        </div>
      </footer>
      <p className="opp-card-disclaimer">{t('opportunities:eventPage.footer')}</p>
    </article>
  )
}

/** 持仓跟踪卡（效果图卡 C）：R 阶梯 + 接下来的提醒 */
export function ManagingOpportunityCard({ opportunity, onChanged, onError, onOpenDetail }: OpportunityCardProps): JSX.Element {
  const { t } = useTranslation()
  const [busy, setBusy] = useState(false)
  const plan = opportunity.report.plan

  const act = async (action: 'exit'): Promise<void> => {
    setBusy(true)
    try {
      const d = await api<{ opportunity: Opportunity }>(`${OPPORTUNITY_PATH}/${encodeURIComponent(opportunity.id)}/actions`, {
        method: 'POST', body: JSON.stringify({ action, price: plan?.entry ?? 0 }),
      })
      onChanged(d.opportunity)
    } catch (e) {
      onError((e as { code?: number }).code ?? 500)
    } finally {
      setBusy(false)
    }
  }

  return (
    <article className="opp-card opp-card-managing" data-testid="opportunity-card" data-status={opportunity.status}>
      <header className="opp-card-head">
        <div><strong>{t('opportunities:manage.title')}</strong><span className="opp-card-sub">{opportunity.symbol}</span></div>
        <span className={`opp-side ${opportunity.report.direction === 'bull' ? 'up' : 'down'}`}>
          {opportunity.report.direction === 'bull' ? t('opportunities:card.long') : t('opportunities:card.short')}
        </span>
      </header>
      <div className="opp-r-ladder" aria-label={t('opportunities:card.rLadder')}>
        {[-1, 0, 1, 1.5, 2, 3].map((r) => (
          <span key={r} className={`opp-r-step ${r === 0 ? 'now' : r > 0 ? 'gain' : 'risk'}`}>{r > 0 ? `+${r}R` : `${r}R`}</span>
        ))}
      </div>
      <ul className="opp-reminders">
        <li>{t('opportunities:manage.reminder1R')}</li>
        <li>{t('opportunities:manage.reminder15R')}</li>
        <li>{t('opportunities:manage.reminderExit')}</li>
      </ul>
      <footer className="opp-card-foot">
        <div className="opp-card-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void act('exit')}>{t('opportunities:manage.exit')}</button>
          <button type="button" className="btn btn-ghost" onClick={() => onOpenDetail(opportunity.id)}>{t('opportunities:card.viewChart')}</button>
        </div>
      </footer>
      <p className="opp-card-disclaimer">{t('opportunities:eventPage.footer')}</p>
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
