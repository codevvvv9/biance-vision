import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { judgeBreakeven, PLAYBOOKS } from 'biance-vision-brooks'
import type { Opportunity, QualifyReport } from 'biance-vision-brooks'
import { dirShort, fmtNum, fmtPct, fmtPrice, higherTf, kindLabel, horizonWord, rejectReason } from '../labels'

export type GateStatus = 'pass' | 'fail' | 'skipped' | 'pending_input'

export const GATE_LABELS = ['vetoes', 'alignment', 'mapping', 'threshold'] as const

export { fmtPct, fmtNum }

interface GateStripProps {
  report: QualifyReport
  /** 闸门④输入（受控）：事件合约卡上抄 App 确认页 */
  stake?: number | null
  payout?: number | null
  onStakeChange?: (v: number | null) => void
  onPayoutChange?: (v: number | null) => void
  /** 外层机会（排除原因用） */
  opportunity?: Opportunity
  /** 手机端：折叠在一句话后面，点开才显示 */
  mobileHidden?: boolean
}

/**
 * 四道闸门条（视觉签名）：①排雷 ②方向一致 ③周期匹配 ④保本。
 * 四态一定带文字：通过 / 排除 / 待输入 / 未评估；说明只用用户语言，不出现原始枚举。
 */
export function GateStrip({ report, stake = null, payout = null, onStakeChange, onPayoutChange, opportunity, mobileHidden }: GateStripProps): JSX.Element {
  const { t } = useTranslation()
  const [stakeError, setStakeError] = useState<string | null>(null)
  const thresholdStep = report.steps[3]
  const maxRate = PLAYBOOKS[report.playbookId].breakevenMaxRate ?? 0.58
  const local = judgeBreakeven(stake, payout, maxRate)
  const gate4 = stake !== null && payout !== null
    ? local.status === 'pass' ? 'pass' : 'fail'
    : thresholdStep.status
  const legMaxPct = PLAYBOOKS[report.playbookId].legMaxPct
  const legRatio = report.legRatio
  const opp = opportunity

  const detail = (index: number): JSX.Element => {
    const ev = report.steps[index]!.evidence as Record<string, unknown>
    if (index === 0) {
      if (report.steps[0]!.status === 'fail') return <>{opp ? rejectReason(t, opp) : t('opportunities:gates.fail')}</>
      return (
        <>
          {ev.barbwire === true || ev.whipsaw === true ? t('opportunities:gates.uncleanMarket') : t('opportunities:gates.cleanMarket')}
          {legRatio.available && (
            <>
              <br />
              {t('opportunities:gates.legLine', { ratio: fmtPct(legRatio.ratio, 0), max: legMaxPct })}
            </>
          )}
        </>
      )
    }
    if (index === 1) {
      if (report.steps[1]!.status === 'fail') return <>{opp ? rejectReason(t, opp) : t('opportunities:gates.fail')}</>
      return (
        <>
          {t('opportunities:gates.aiStructure', { ai: dirShort(t, ev.signalAi as string), structure: dirShort(t, ev.signalStructure as string) })}
          <br />
          {t('opportunities:gates.higher', { higher: higherTf(report), direction: dirShort(t, ev.higherDirection as string) })}
        </>
      )
    }
    if (report.outcome) {
      const isPerp = report.outcome.horizon === 'perp'
      return (
        <>
          {isPerp
            ? t('opportunities:gates.planLine', { entry: fmtPrice(report.plan?.entry), stop: fmtPrice(report.plan?.stop) })
            : t('opportunities:gates.mapLine', { interval: report.interval, kind: kindLabel(t, report.kind), horizon: horizonWord(t, report.outcome.horizon) })}
          <br />
          {isPerp ? t('opportunities:gates.planR', { r: fmtNum(report.plan?.oneR) }) : `${kindLabel(t, report.kind)} → ${report.outcome.side}`}
        </>
      )
    }
    return <>{t('opportunities:gates.skipped')}</>
  }

  return (
    <div
      className="opp-gates"
      role="list"
      aria-label={t('opportunities:detail.checks')}
      data-testid="gate-strip"
      data-mobile-hidden={mobileHidden === true ? 'true' : undefined}
    >
      {report.steps.map((step, i) => {
        const status = i === 3 ? gate4 : step.status
        const cls = status === 'pass' ? 'pass' : status === 'fail' ? 'fail' : status === 'pending_input' ? 'wait' : 'skip'
        const label = i === 3
          ? t('opportunities:gates.threshold', { pct: Math.round(maxRate * 100) })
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
                <div className="opp-gate-inputs">
                  <label className="opp-gate-input" htmlFor="opp-stake">
                    {t('opportunities:gates.stake')}
                    <input id="opp-stake" inputMode="decimal" placeholder="—"
                      value={stake === null ? '' : String(stake)}
                      aria-invalid={stakeError !== null}
                      onChange={(e) => {
                        const raw = e.target.value.trim()
                        const v = raw === '' ? null : Number(raw)
                        if (v !== null && (!Number.isFinite(v) || v <= 0)) { setStakeError(t('opportunities:gates.mustPositive')); onStakeChange?.(null); return }
                        setStakeError(null); onStakeChange?.(v)
                      }} />
                  </label>
                  <label className="opp-gate-input" htmlFor="opp-payout">
                    {t('opportunities:gates.payout')}
                    <input id="opp-payout" inputMode="decimal" placeholder="—"
                      value={payout === null ? '' : String(payout)}
                      aria-invalid={stakeError !== null}
                      onChange={(e) => {
                        const raw = e.target.value.trim()
                        const v = raw === '' ? null : Number(raw)
                        if (v !== null && (!Number.isFinite(v) || v <= 0)) { setStakeError(t('opportunities:gates.mustPositive')); onPayoutChange?.(null); return }
                        setStakeError(null); onPayoutChange?.(v)
                      }} />
                  </label>
                  <output className="opp-gate-result" aria-live="polite">{local.rate !== null ? t('opportunities:gates.rate', { rate: fmtPct(local.rate) }) : t('opportunities:gates.waitInput')}</output>
                  {gate4 === 'fail' && <span className="opp-gate-warn">{t('opportunities:gates.overLimit', { pct: Math.round(maxRate * 100) })}</span>}
                  {stakeError && <span role="alert" className="opp-gate-warn">{stakeError}</span>}
                </div>
              ) : detail(i)}
            </div>
          </div>
        )
      })}
    </div>
  )
}
