/** W3-S1 兼容 shim：类型与数据结构已下沉 @biance/shared-ui */
export * from '@biance/shared-ui'

import type { Opportunity } from 'biance-vision-brooks'
import type { ServerMessage as SharedServerMessage } from '@biance/shared-ui'

/**
 * T12（docs/trading-opportunities-plan.md §3.9）：WS 新增 opportunity 分支。
 * ServerMessage 在 shared-ui 是单点定义，但 packages/** 本任务禁改；
 * 此处求并集导出，MarketContext 统一从 '../types' 引用。
 */
export type ServerMessage = SharedServerMessage | { type: 'opportunity'; opportunity: Opportunity }

/** GET /api/opportunities 响应（server/src/opportunities/store.ts 同形；契约缺 list/ladder schema，web 侧镜像，已上报协调者） */
export interface OpportunityDisciplineCount {
  takenToday: number
  maxPerDay: number
  tiers: Partial<Record<string, number>>
}

export interface OpportunityMonitorSeries {
  playbookId: string
  marketType: string
  symbol: string
  interval: string
  status: 'waiting_close' | 'monitoring' | 'waiting_gap' | 'insufficient_data' | 'paused'
  openTime: number | null
  evaluatedAt: number | null
}

export interface OpportunityListResponse {
  opportunities: Opportunity[]
  next: string | null
  meta: {
    discipline: Record<string, OpportunityDisciplineCount>
    monitor: { checkedAt: number; series: OpportunityMonitorSeries[] }
  }
}

/** GET /api/opportunities/ladder 响应（server ladder() 同形） */
export interface OpportunityLadderTier {
  horizon: '10m' | '30m' | '1h' | '1d' | 'perp'
  status: 'candidate' | 'watch'
  opportunity: Opportunity | null
  takenToday: number
  lastRejected: { id: string; kind: string; createdAt: number } | null
}
