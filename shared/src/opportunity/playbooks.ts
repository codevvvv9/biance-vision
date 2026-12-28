/**
 * 两本内置手册（docs/specs/trading-opportunities.md「已确定决策」）。
 * 手册是数据：加新手册 = 加一个注册项，不改评估引擎（qualify.ts）。
 * 阈值默认值取自规则卡；用户可调参数走 PlaybookSettings（contract/opportunities.ts）。
 */

import type { OpportunityKind, OpportunityHorizon, PlaybookId } from '../contract/opportunities.js'

export type PlaybookSignalInterval = '5m' | '15m' | '1h' | '4h'
export type PlaybookHigherInterval = '15m' | '1h' | '1d'

export interface PlaybookRule {
  id: string
  /** 信号周期（状态型规则 = 状态观察周期） */
  interval: PlaybookSignalInterval
  /** 跟踪的信号种类；状态型规则固定 ['always_in_hold'] */
  kinds: readonly OpportunityKind[]
  grade: 'main' | 'secondary' | 'state'
  /** 顺势规则：信号方向必须与同周期 Always In 同向（闸门②本就要求；此处进证据） */
  requiresTrend: boolean
  /** 高一档周期（闸门②第三处方向） */
  higher: PlaybookHigherInterval
  /** 事件合约档位 / 永续为 'perp' */
  horizon: OpportunityHorizon
  /** 事件合约方向映射：H2 → Higher，L2 → Lower；其余同信号方向 */
  side: 'by_direction'
  /** 下单窗口（120 秒）；状态型规则不设窗口 */
  window: boolean
}

export interface PlaybookDefinition {
  id: PlaybookId
  name: string
  marketTypes: readonly ('spot' | 'usdm_perp')[]
  /** 规则卡「标准-3」，只读、不可调 */
  swingK: 3
  /** 闸门①腿比上限（百分比）：事件 100 / 永续 120 */
  legMaxPct: number
  /** 永续另加「Always In 方向不明」排雷 */
  requiresDirectionClear: boolean
  /** 闸门④：事件合约保本胜率上限；永续无此门槛 */
  breakevenMaxRate: number | null
  /** 状态型规则的 AI 连续保持根数 */
  holdBars: number
  validity: { kind: 'window'; seconds: number } | { kind: 'until_invalidated' }
  rules: readonly PlaybookRule[]
}

const EVENT_RULES: readonly PlaybookRule[] = [
  { id: 'R1', interval: '5m', kinds: ['H2', 'L2'], grade: 'main', requiresTrend: false, higher: '15m', horizon: '10m', side: 'by_direction', window: true },
  { id: 'R2', interval: '5m', kinds: ['II_BREAKOUT_UP', 'II_BREAKOUT_DOWN', 'OB_REVERSAL_UP', 'OB_REVERSAL_DOWN'], grade: 'main', requiresTrend: true, higher: '15m', horizon: '10m', side: 'by_direction', window: true },
  { id: 'R3', interval: '15m', kinds: ['H2', 'L2', 'MTR_BULL', 'MTR_BEAR'], grade: 'main', requiresTrend: false, higher: '1h', horizon: '30m', side: 'by_direction', window: true },
  { id: 'R4', interval: '1h', kinds: ['MTR_BULL', 'MTR_BEAR'], grade: 'main', requiresTrend: false, higher: '1h', horizon: '1h', side: 'by_direction', window: true },
  { id: 'R5', interval: '1h', kinds: ['H2', 'L2'], grade: 'main', requiresTrend: true, higher: '1h', horizon: '1h', side: 'by_direction', window: true },
  { id: 'R6', interval: '4h', kinds: ['always_in_hold'], grade: 'state', requiresTrend: false, higher: '1d', horizon: '1d', side: 'by_direction', window: false },
]

const PERP_RULES: readonly PlaybookRule[] = [
  { id: 'P1', interval: '4h', kinds: ['H2', 'L2'], grade: 'main', requiresTrend: false, higher: '1d', horizon: 'perp', side: 'by_direction', window: false },
  { id: 'P2', interval: '4h', kinds: ['II_BREAKOUT_UP', 'II_BREAKOUT_DOWN', 'OB_REVERSAL_UP', 'OB_REVERSAL_DOWN'], grade: 'secondary', requiresTrend: true, higher: '1d', horizon: 'perp', side: 'by_direction', window: false },
]

export const EVENT_CONTRACT_PLAYBOOK: PlaybookDefinition = {
  id: 'event-contract',
  name: '事件合约手册',
  marketTypes: ['usdm_perp', 'spot'],
  swingK: 3,
  legMaxPct: 100,
  requiresDirectionClear: false,
  breakevenMaxRate: 0.58,
  holdBars: 2,
  validity: { kind: 'window', seconds: 120 },
  rules: EVENT_RULES,
}

export const PERPETUAL_PLAYBOOK: PlaybookDefinition = {
  id: 'perpetual',
  name: '永续合约手册',
  marketTypes: ['usdm_perp'],
  swingK: 3,
  legMaxPct: 120,
  requiresDirectionClear: true,
  breakevenMaxRate: null,
  holdBars: 2,
  validity: { kind: 'until_invalidated' },
  rules: PERP_RULES,
}

export const PLAYBOOKS: Record<PlaybookId, PlaybookDefinition> = {
  'event-contract': EVENT_CONTRACT_PLAYBOOK,
  perpetual: PERPETUAL_PLAYBOOK,
}
