import type { ResearchHorizon, StructureAlertInterval } from 'biance-vision-brooks'

export const RESEARCH_CHART_INTERVAL = {
  '10m': '1m', '30m': '5m', '1h': '15m', '1d': '1h', '1w': '4h',
} as const satisfies Record<ResearchHorizon, StructureAlertInterval>
