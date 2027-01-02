import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { OPPORTUNITY_PATH } from 'biance-vision-brooks'
import type { Opportunity, PlaybookId } from 'biance-vision-brooks'
import { api } from '../api'
import { useMarket } from '../market/MarketContext'
import { useTicker } from '../hooks/useTicker'
import type { OpportunityListResponse } from '../types'

/** 机会列表筛选（docs/trading-opportunities-plan.md §2.3）：手册 × 状态 × 交易对 */
export interface OpportunityFilters {
  playbook: PlaybookId | 'all'
  statusTab: 'actionable' | 'rejected' | 'history'
  symbol: string | null
}

export interface OpportunityListState {
  loading: boolean
  slow: boolean
  error: { code: number; lastEvaluatedAt: number | null } | null
  opportunities: Opportunity[]
  rejected: Opportunity[]
  history: Opportunity[]
  /** 可操作（actionable tab）计数，三态 tab 各自计数 */
  counts: { actionable: number; rejected: number }
  discipline: OpportunityListResponse['meta']['discipline']
  monitor: OpportunityListResponse['meta']['monitor']
  reload: () => void
}

const ACTIONABLE_STATUSES = new Set(['active', 'managing'])
const HISTORY_STATUSES = new Set(['expired', 'taken', 'passed', 'invalidated', 'closed'])

/**
 * T12 数据层：列表 + 三组筛选 + since 断线补拉 + 40s 兜底刷新（useTicker）+ WS 推送接入。
 * 列表一次拉全量（limit 200），可操作/已排除/历史三桶在客户端按状态分（与契约状态枚举同源）。
 */
export function useOpportunities(filters: OpportunityFilters): OpportunityListState {
  const { lastOpportunity } = useMarket()
  const [raw, setRaw] = useState<Opportunity[]>([])
  const [discipline, setDiscipline] = useState<OpportunityListResponse['meta']['discipline']>({})
  const [monitor, setMonitor] = useState<OpportunityListResponse['meta']['monitor']>({ checkedAt: 0, series: [] })
  const [loading, setLoading] = useState(true)
  const [slow, setSlow] = useState(false)
  const [error, setError] = useState<OpportunityListState['error']>(null)
  const [reloadSeq, setReloadSeq] = useState(0)
  const startedAtRef = useRef(0)

  const reload = useCallback(() => setReloadSeq((n) => n + 1), [])

  useEffect(() => {
    const abort = new AbortController()
    startedAtRef.current = Date.now()
    const slowTimer = setTimeout(() => setSlow(true), 15_000)
    setLoading(true)
    void (async () => {
      try {
        const d = await api<OpportunityListResponse>(OPPORTUNITY_PATH + '?limit=200', { signal: abort.signal })
        if (abort.signal.aborted) return
        setRaw(d.opportunities)
        setDiscipline(d.meta.discipline)
        setMonitor(d.meta.monitor)
        setError(null)
        setLoading(false)
        setSlow(false)
      } catch (e) {
        if (abort.signal.aborted) return
        setError({ code: (e as { code?: number }).code ?? 500, lastEvaluatedAt: monitor.checkedAt || null })
        setLoading(false)
        setSlow(false)
      }
    })()
    return () => {
      abort.abort()
      clearTimeout(slowTimer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadSeq, filters.statusTab])

  // WS 推送接入：新机会 / 状态变化直接 upsert 本地列表（MarketContext 已去重）
  useEffect(() => {
    if (!lastOpportunity) return
    const incoming = lastOpportunity
    setRaw((list) => {
      const rest = list.filter((o) => o.id !== incoming.id)
      return [incoming, ...rest]
    })
  }, [lastOpportunity])

  // 40s 兜底刷新（禁 setInterval，useTicker = createTicker 自调度）
  useTicker(reload, 40_000)

  const symbolFiltered = useMemo(
    () => (filters.symbol ? raw.filter((o) => o.symbol === filters.symbol) : raw),
    [raw, filters.symbol],
  )
  const playbookFiltered = useMemo(
    () => (filters.playbook === 'all' ? symbolFiltered : symbolFiltered.filter((o) => o.playbookId === filters.playbook)),
    [symbolFiltered, filters.playbook],
  )
  const now = Date.now()
  // active（含倒计时归零、服务端尚未标记 expired 的）也留在可操作流，卡片自己渲染过期态；
  // 状态机的 expired / invalidated 等终态由服务端 40s 兜底刷新拉平
  const actionable = useMemo(
    () => playbookFiltered.filter((o) => ACTIONABLE_STATUSES.has(o.status)),
    [playbookFiltered],
  )
  const rejected = useMemo(() => playbookFiltered.filter((o) => o.status === 'rejected'), [playbookFiltered])
  const history = useMemo(
    () => playbookFiltered.filter((o) => HISTORY_STATUSES.has(o.status) && o.createdAt >= now - 7 * 24 * 3600_000),
    [playbookFiltered, now],
  )

  return {
    loading,
    slow,
    error,
    opportunities: actionable,
    rejected,
    history,
    counts: { actionable: actionable.length, rejected: rejected.length },
    discipline,
    monitor,
    reload,
  }
}
