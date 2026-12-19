import { z } from 'zod'
import type { Direction, SignalKind } from '../types.js'

export const STRUCTURE_ALERT_PATH = '/alerts/structure'
export const STRUCTURE_ALERT_INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'] as const
export const STRUCTURE_ALERT_DIRECTIONS = ['bull', 'bear'] as const
export const STRUCTURE_ALERT_MARKETS = ['spot', 'usdm_perp'] as const
/** 常用研究信号：规则表单直接列出 */
export const STRUCTURE_ALERT_COMMON_SIGNALS = ['wedge_top', 'wedge_bottom', 'double_top', 'double_bottom', 'mtr', 'spike'] as const
/**
 * 进阶研究信号：表单里折叠在「更多信号」里。都是结构引擎已产出的确认信号，
 * 进场计数只取 Brooks 体系里最常引用的二次进场（H2 / L2），不含 H1/H3/H4、L1/L3/L4。
 */
export const STRUCTURE_ALERT_ADVANCED_SIGNALS = [
  'h2', 'l2',
  'ii_breakout_up', 'ii_breakout_down', 'tr_breakout_up', 'tr_breakout_down',
  'ob_reversal_up', 'ob_reversal_down',
  'tlb_up', 'tlb_down',
] as const
export const STRUCTURE_ALERT_SIGNALS = [...STRUCTURE_ALERT_COMMON_SIGNALS, ...STRUCTURE_ALERT_ADVANCED_SIGNALS] as const
export const STRUCTURE_ALERT_PROVIDERS = ['ftqq', 'wecom', 'feishu'] as const
export const STRUCTURE_ALERT_WINDOW = 500
export const STRUCTURE_ALERT_MIN_BARS = 30
/** 摆动尺度（左右各 k 根 K 线确认摆动点），与 /brooks 页的尺度选项一致 */
export const STRUCTURE_ALERT_SWING_K = [1, 2, 3, 5] as const
/** 摆动尺度上线前保存的规则与命中一律按标准尺度评估 */
export const DEFAULT_STRUCTURE_ALERT_SWING_K = 3

export type StructureAlertInterval = (typeof STRUCTURE_ALERT_INTERVALS)[number]
export type StructureAlertSignal = (typeof STRUCTURE_ALERT_SIGNALS)[number]
export type StructureAlertProvider = (typeof STRUCTURE_ALERT_PROVIDERS)[number]
export type StructureAlertSwingK = (typeof STRUCTURE_ALERT_SWING_K)[number]

export const STRUCTURE_SIGNAL_KINDS = {
  wedge_top: ['WEDGE_TOP'],
  wedge_bottom: ['WEDGE_BOTTOM'],
  double_top: ['DOUBLE_TOP'],
  double_bottom: ['DOUBLE_BOTTOM'],
  mtr: ['MTR_BULL', 'MTR_BEAR'],
  spike: ['SPIKE_UP', 'SPIKE_DOWN'],
  h2: ['H2'],
  l2: ['L2'],
  ii_breakout_up: ['II_BREAKOUT_UP'],
  ii_breakout_down: ['II_BREAKOUT_DOWN'],
  tr_breakout_up: ['TR_BREAKOUT_UP'],
  tr_breakout_down: ['TR_BREAKOUT_DOWN'],
  ob_reversal_up: ['OB_REVERSAL_UP'],
  ob_reversal_down: ['OB_REVERSAL_DOWN'],
  // 引擎的 TLB_BULL = 空头趋势线被收盘上穿（看多方向的破线）；TLB_BEAR = 多头趋势线被收盘跌穿
  tlb_up: ['TLB_BULL'],
  tlb_down: ['TLB_BEAR'],
} as const satisfies Record<StructureAlertSignal, readonly SignalKind[]>

/** 可作为预警条件、因而可能出现在命中证据里的引擎信号种类（由上表派生） */
export type StructureAlertSignalKind = (typeof STRUCTURE_SIGNAL_KINDS)[keyof typeof STRUCTURE_SIGNAL_KINDS][number]

export const StructureAlertInputSchema = z.object({
  name: z.string().trim().max(80).default(''),
  symbol: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{4,20}$/),
  marketType: z.enum(STRUCTURE_ALERT_MARKETS),
  intervals: z.array(z.enum(STRUCTURE_ALERT_INTERVALS)).min(1).max(STRUCTURE_ALERT_INTERVALS.length),
  alwaysIn: z.array(z.enum(STRUCTURE_ALERT_DIRECTIONS)).max(STRUCTURE_ALERT_DIRECTIONS.length),
  structure: z.array(z.enum(STRUCTURE_ALERT_DIRECTIONS)).max(STRUCTURE_ALERT_DIRECTIONS.length),
  signals: z.array(z.enum(STRUCTURE_ALERT_SIGNALS)).max(STRUCTURE_ALERT_SIGNALS.length),
  swingK: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(5)]).default(DEFAULT_STRUCTURE_ALERT_SWING_K),
}).strict().refine((input) => input.alwaysIn.length + input.structure.length + input.signals.length > 0)

export type StructureAlertInput = z.infer<typeof StructureAlertInputSchema>
/** 落库的规则条件：摆动尺度上线前写入的行没有 swingK，读出时须经 toStructureAlertInput 归一 */
export type StoredStructureAlertInput = Omit<StructureAlertInput, 'swingK'> & { swingK?: StructureAlertSwingK }

export function structureAlertSwingK(value: unknown): StructureAlertSwingK {
  return (STRUCTURE_ALERT_SWING_K as readonly unknown[]).includes(value) ? value as StructureAlertSwingK : DEFAULT_STRUCTURE_ALERT_SWING_K
}

export function toStructureAlertInput(conditions: StoredStructureAlertInput): StructureAlertInput {
  return { ...conditions, swingK: structureAlertSwingK(conditions.swingK) }
}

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
  /** 该条命中评估时所用的摆动尺度；上线前的历史记录读出为标准 */
  swingK: StructureAlertSwingK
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
