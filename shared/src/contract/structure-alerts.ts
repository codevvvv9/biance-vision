import { z } from 'zod'
import type { Direction, SignalKind } from '../types.js'

export const STRUCTURE_ALERT_PATH = '/alerts/structure'
export const STRUCTURE_ALERT_INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'] as const
export const STRUCTURE_ALERT_DIRECTIONS = ['bull', 'bear'] as const
export const STRUCTURE_ALERT_MARKETS = ['spot', 'usdm_perp'] as const
export const STRUCTURE_ALERT_SIGNALS = ['wedge_top', 'wedge_bottom', 'double_top', 'double_bottom', 'mtr', 'spike'] as const
export const STRUCTURE_ALERT_PROVIDERS = ['ftqq', 'wecom', 'feishu'] as const
export const STRUCTURE_ALERT_WINDOW = 500
export const STRUCTURE_ALERT_MIN_BARS = 30

export type StructureAlertInterval = (typeof STRUCTURE_ALERT_INTERVALS)[number]
export type StructureAlertSignal = (typeof STRUCTURE_ALERT_SIGNALS)[number]
export type StructureAlertProvider = (typeof STRUCTURE_ALERT_PROVIDERS)[number]

export const STRUCTURE_SIGNAL_KINDS = {
  wedge_top: ['WEDGE_TOP'],
  wedge_bottom: ['WEDGE_BOTTOM'],
  double_top: ['DOUBLE_TOP'],
  double_bottom: ['DOUBLE_BOTTOM'],
  mtr: ['MTR_BULL', 'MTR_BEAR'],
  spike: ['SPIKE_UP', 'SPIKE_DOWN'],
} as const satisfies Record<StructureAlertSignal, readonly SignalKind[]>

export const StructureAlertInputSchema = z.object({
  name: z.string().trim().max(80).default(''),
  symbol: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{4,20}$/),
  marketType: z.enum(STRUCTURE_ALERT_MARKETS),
  intervals: z.array(z.enum(STRUCTURE_ALERT_INTERVALS)).min(1).max(6),
  alwaysIn: z.array(z.enum(STRUCTURE_ALERT_DIRECTIONS)).max(2),
  structure: z.array(z.enum(STRUCTURE_ALERT_DIRECTIONS)).max(2),
  signals: z.array(z.enum(STRUCTURE_ALERT_SIGNALS)).max(6),
}).strict().refine((input) => input.alwaysIn.length + input.structure.length + input.signals.length > 0)

export type StructureAlertInput = z.infer<typeof StructureAlertInputSchema>
export type StructureAlertStatus = 'waiting_close' | 'waiting_gap' | 'insufficient_data' | 'monitoring'
export type StructureAlertDelivery = 'unconfigured' | 'pending' | 'sent' | 'failed' | 'cancelled'

export interface StructureAlertRule extends StructureAlertInput {
  id: string
  enabled: boolean
  updatedAt: number
  periods: { interval: StructureAlertInterval; status: StructureAlertStatus; evaluatedAt: number | null }[]
}

export interface StructureAlertEvent {
  id: string
  ruleId: string
  rule: StructureAlertInput
  interval: StructureAlertInterval
  openTime: number
  knownAt: number
  triggeredAt: number
  close: string
  alwaysIn: Direction
  structure: Direction
  matchedSignals: SignalKind[]
  engineVersion: string
  delivery: StructureAlertDelivery
}

export interface StructureAlertSettings {
  provider: StructureAlertProvider | null
  status: 'unconfigured' | 'untested' | 'connected' | 'failed' | 'unavailable'
}

export function structureAlertEventPath(id: string): string {
  return `/alerts?tab=structure&event=${encodeURIComponent(id)}`
}
