import type { TFunction } from 'i18next'
import { structureAlertSwingK } from 'biance-vision-brooks'
import type { SignalKind, StructureAlertEvent } from 'biance-vision-brooks'

const SIGNAL_LABELS: Partial<Record<SignalKind, string>> = {
  WEDGE_TOP: 'wedge_top', WEDGE_BOTTOM: 'wedge_bottom', DOUBLE_TOP: 'double_top', DOUBLE_BOTTOM: 'double_bottom',
  MTR_BULL: 'mtr_bull', MTR_BEAR: 'mtr_bear', SPIKE_UP: 'spike_up', SPIKE_DOWN: 'spike_down',
}

/** 摆动尺度名称与「价格行为」页共用同一组词典（brooks:scales），不在预警页重复定义 */
export function structureAlertScaleLabel(t: TFunction, swingK: number): string {
  return t(`brooks:scales.${structureAlertSwingK(swingK)}.t`)
}

export function formatStructureAlert(t: TFunction, event: StructureAlertEvent): string {
  const matches = event.matchedSignals.map((signal) => t(`alerts:structure.signal.${SIGNAL_LABELS[signal] ?? signal}`))
  const detail = matches.length > 0
    ? matches.join(' · ')
    : t('alerts:structure.directions', {
        alwaysIn: t(`alerts:structure.direction.${event.alwaysIn}`),
        structure: t(`alerts:structure.direction.${event.structure}`),
      })
  const scale = t('alerts:structure.scaleSummary', { scale: structureAlertScaleLabel(t, event.swingK) })
  return `${t(`alerts:structure.market.${event.rule.marketType}`)} · ${t(`alerts:structure.interval.${event.interval}`)} · ${scale} · ${detail}`
}
