import type { TFunction } from 'i18next'
import { structureAlertSwingK } from 'biance-vision-brooks'
import type { SignalKind, StructureAlertEvent, StructureAlertSignalKind } from 'biance-vision-brooks'

/** 可预警的引擎信号种类 → 词典键；Record 类型保证契约新增可预警信号时这里必须同步 */
const SIGNAL_LABELS: Record<StructureAlertSignalKind, string> = {
  WEDGE_TOP: 'wedge_top', WEDGE_BOTTOM: 'wedge_bottom', DOUBLE_TOP: 'double_top', DOUBLE_BOTTOM: 'double_bottom',
  MTR_BULL: 'mtr_bull', MTR_BEAR: 'mtr_bear', SPIKE_UP: 'spike_up', SPIKE_DOWN: 'spike_down',
  H2: 'h2', L2: 'l2',
  II_BREAKOUT_UP: 'ii_breakout_up', II_BREAKOUT_DOWN: 'ii_breakout_down',
  OB_REVERSAL_UP: 'ob_reversal_up', OB_REVERSAL_DOWN: 'ob_reversal_down',
  TLB_BULL: 'tlb_up', TLB_BEAR: 'tlb_down', TR_BREAKOUT_UP: 'tr_breakout_up', TR_BREAKOUT_DOWN: 'tr_breakout_down',
}

function signalLabelKey(signal: SignalKind): string {
  return (SIGNAL_LABELS as Record<string, string | undefined>)[signal] ?? signal
}

/** 摆动尺度名称与「价格行为」页共用同一组词典（brooks:scales），不在预警页重复定义 */
export function structureAlertScaleLabel(t: TFunction, swingK: number): string {
  return t(`brooks:scales.${structureAlertSwingK(swingK)}.t`)
}

export function formatStructureAlert(t: TFunction, event: StructureAlertEvent): string {
  const matches = event.matchedSignals.map((signal) => t(`alerts:structure.signal.${signalLabelKey(signal)}`))
  const detail = matches.length > 0
    ? matches.join(' · ')
    : t('alerts:structure.directions', {
        alwaysIn: t(`alerts:structure.direction.${event.alwaysIn}`),
        structure: t(`alerts:structure.direction.${event.structure}`),
      })
  const scale = t('alerts:structure.scaleSummary', { scale: structureAlertScaleLabel(t, event.swingK) })
  return `${t(`alerts:structure.market.${event.rule.marketType}`)} · ${t(`alerts:structure.interval.${event.interval}`)} · ${scale} · ${detail}`
}
