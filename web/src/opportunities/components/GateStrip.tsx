import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { judgeBreakeven, PLAYBOOKS } from 'biance-vision-brooks'
import type { QualifyReport } from 'biance-vision-brooks'

export type GateStatus = 'pass' | 'fail' | 'skipped' | 'pending_input'

export const GATE_LABELS = ['vetoes', 'alignment', 'mapping', 'threshold'] as const

const MAX_BREAKEVEN_RATE = PLAYBOOKS['event-contract'].breakevenMaxRate ?? 0.58

export function fmtPct(n: number | null | undefined, digits = 1): string {
  return n === null || n === undefined || !Number.isFinite(n) ? '—' : `${(n * 100).toFixed(digits)}%`
}

export function fmtNum(n: number | null | undefined): string {
  return n === null || n === undefined || !Number.isFinite(n) ? '—' : String(Math.round(n * 100) / 100)
}

function directionWord(t: (k: string, o?: Record<string, unknown>) => string, d: string): string {
  if (d === 'bull') return t('opportunities:card.long')
  if (d === 'bear') return t('opportunities:card.short')
  return d
}

/** 闸门①–③的证据行（文本来自报告证据字段，前端只拼接不计算） */
function gateEvidence(
  t: (k: string, o?: Record<string, unknown>) => string,
  index: number,
  step: QualifyReport['steps'][number],
  report: QualifyReport,
): string {
  const ev = step.evidence as Record<string, unknown>
  if (index === 0) {
    const parts: string[] = []
    if (ev.barbwire === true) parts.push(t('opportunities:gates.vetoes') + '·barbwire')
    if (ev.whipsaw === true) parts.push('whipsaw')
    if (typeof ev.ratio === 'number') parts.push(t('opportunities:gates.legRatio', { recent: fmtNum(ev.recentLeg as number), prev: fmtNum(ev.prevLeg as number), ratio: fmtPct(ev.ratio as number, 0) }))
    else parts.push(t('opportunities:gates.legRatioNA'))
    return parts.join(' · ')
  }
  if (index === 1) {
    return [
      t('opportunities:gates.aiStructure', { ai: String(ev.signalAi ?? '—'), structure: String(ev.signalStructure ?? '—') }),
      t('opportunities:gates.higher', { higher: String(report.interval === '5m' ? '15m' : report.interval === '15m' ? '1h' : report.interval === '4h' ? '1d' : '1h'), direction: String(ev.higherDirection ?? '—') }),
    ].join(' · ')
  }
  if (index === 2) {
    return report.outcome ? `${report.interval} ${report.kind} → ${report.outcome.horizon} ${report.outcome.side}` : '—'
  }
  return String(ev.note ?? '')
}

interface GateStripProps {
  report: QualifyReport
  /** 闸门④输入（受控）：事件合约卡上抄 App 确认页 */
  stake?: number | null
  payout?: number | null
  onStakeChange?: (v: number | null) => void
  onPayoutChange?: (v: number | null) => void
  compact?: boolean
}

/**
 * 四道闸门条（效果图视觉签名）：①排雷 ②方向一致 ③周期匹配 ④保本。
 * 状态四态：通过 / 排除 / 待定（待输入）/ 未评估（skipped），一定带文字，不能只靠颜色。
 */
export function GateStrip({ report, stake = null, payout = null, onStakeChange, onPayoutChange, compact }: GateStripProps): JSX.Element {
  const { t } = useTranslation()
  const [stakeError, setStakeError] = useState<string | null>(null)
  // 闸门④：服务端已有结果就用服务端的；pending_input 时用 shared judgeBreakeven（唯一公式）本地呈现
  const thresholdStep = report.steps[3]
  const local = judgeBreakeven(stake, payout, MAX_BREAKEVEN_RATE)
  const gate4 = stake !== null && payout !== null
    ? local.status === 'pass' ? 'pass' : 'fail'
    : thresholdStep.status

  return (
    <div className="opp-gates" role="list" aria-label={t('opportunities:detail.checks')}>
      {report.steps.map((step, i) => {
        const status = i === 3 ? gate4 : step.status
        const cls = status === 'pass' ? 'pass' : status === 'fail' ? 'fail' : status === 'pending_input' ? 'wait' : 'skip'
        const label = i === 3
          ? t('opportunities:gates.threshold', { pct: Math.round(MAX_BREAKEVEN_RATE * 100) })
          : t(`opportunities:gates.${GATE_LABELS[i]}`)
        const statusText = status === 'pass'
          ? t('opportunities:gates.pass')
          : status === 'fail'
            ? t('opportunities:gates.fail')
            : status === 'pending_input'
              ? t('opportunities:gates.pendingInput')
              : t('opportunities:gates.skipped')
        return (
          <div key={step.gate} role="listitem" className={`opp-gate ${cls}`} data-gate={step.gate} data-status={status}>
            <div className="opp-gate-top"><span className="opp-gate-num">{i + 1}</span><span>{label}</span><span className="st">{statusText}</span></div>
            <div className="opp-gate-detail">
              {i === 3 ? (
                <>
                  <span className="opp-gate-input">
                    <label className="sr-only" htmlFor={`opp-stake-${compact ? 'c' : 'd'}`}>{t('opportunities:gates.stake')}</label>
                    <input id={`opp-stake-${compact ? 'c' : 'd'}`} inputMode="decimal" placeholder={t('opportunities:gates.stake')}
                      value={stake === null ? '' : String(stake)}
                      aria-invalid={stakeError !== null}
                      onChange={(e) => {
                        const v = e.target.value.trim() === '' ? null : Number(e.target.value)
                        if (v !== null && (!Number.isFinite(v) || v <= 0)) { setStakeError(t('opportunities:gates.mustPositive')); onStakeChange?.(null); return }
                        setStakeError(null); onStakeChange?.(v)
                      }} />
                    <span aria-hidden="true">/</span>
                    <label className="sr-only" htmlFor={`opp-payout-${compact ? 'c' : 'd'}`}>{t('opportunities:gates.payout')}</label>
                    <input id={`opp-payout-${compact ? 'c' : 'd'}`} inputMode="decimal" placeholder={t('opportunities:gates.payout')}
                      value={payout === null ? '' : String(payout)}
                      aria-invalid={stakeError !== null}
                      onChange={(e) => {
                        const v = e.target.value.trim() === '' ? null : Number(e.target.value)
                        if (v !== null && (!Number.isFinite(v) || v <= 0)) { setStakeError(t('opportunities:gates.mustPositive')); onPayoutChange?.(null); return }
                        setStakeError(null); onPayoutChange?.(v)
                      }} />
                  </span>
                  <output className="opp-gate-result">{local.rate !== null ? t('opportunities:gates.rate', { rate: fmtPct(local.rate) }) : '—'}</output>
                  {gate4 === 'fail' && <span className="opp-gate-warn">{t('opportunities:gates.overLimit', { pct: Math.round(MAX_BREAKEVEN_RATE * 100) })}</span>}
                  {stakeError && <span role="alert" className="opp-gate-warn">{stakeError}</span>}
                </>
              ) : (
                gateEvidence(t, i, step, report)
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
