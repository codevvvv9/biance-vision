import type { TFunction } from 'i18next'
import type { SignalKind, StructureAlertEvent } from 'biance-vision-brooks'

const SIGNAL_LABELS: Partial<Record<SignalKind, string>> = {
  WEDGE_TOP: 'wedge_top', WEDGE_BOTTOM: 'wedge_bottom', DOUBLE_TOP: 'double_top', DOUBLE_BOTTOM: 'double_bottom',
  MTR_BULL: 'mtr_bull', MTR_BEAR: 'mtr_bear', SPIKE_UP: 'spike_up', SPIKE_DOWN: 'spike_down',
}

export function formatStructureAlert(t: TFunction, event: StructureAlertEvent): string {
  const matches = event.matchedSignals.map((signal) => t(`alerts:structure.signal.${SIGNAL_LABELS[signal] ?? signal}`))
  const detail = matches.length > 0
    ? matches.join(' · ')
    : t('alerts:structure.directions', {
        alwaysIn: t(`alerts:structure.direction.${event.alwaysIn}`),
        structure: t(`alerts:structure.direction.${event.structure}`),
      })
  return `${t(`alerts:structure.market.${event.rule.marketType}`)} · ${t(`alerts:structure.interval.${event.interval}`)} · ${detail}`
}
