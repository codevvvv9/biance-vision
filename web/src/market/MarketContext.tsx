import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ReactNode } from 'react'
import { STRUCTURE_ALERT_PATH, structureAlertEventPath, opportunityEventPath, OPPORTUNITY_PATH } from 'biance-vision-brooks'
import type { StructureAlertEvent, Opportunity } from 'biance-vision-brooks'
import { createTicker } from 'biance-vision-brooks'
import { api } from '../api'
import { formatStructureAlert } from './structureAlertLabels'
import { useAuth } from '../auth/AuthContext'
import { AlertDeliveryTracker } from '../alertDelivery'
import { beep, sysNotify } from '../notify'
import { lsGet, lsSet, readUpColor, writeUpColor } from '../utils'
import type { UpColorMode } from '../utils'
import type { AlertEntry, ConnStatus, KlineBar, MarketStats, ServerMessage, ToastItem, Ticker } from '../types'

interface ToastInput {
  kind?: 'alert' | 'info'
  title: string
  body?: string
  href?: string
}

interface MarketContextValue {
  tickers: Record<string, Ticker>
  order: string[]
  stats: MarketStats | null
  status: ConnStatus
  alertsHistory: AlertEntry[]
  lastStructureAlert: StructureAlertEvent | null
  lastOpportunity: Opportunity | null
  toasts: ToastItem[]
  pushToast: (toast: ToastInput) => number
  dismissToast: (id: number) => void
  subscribeKline: (symbol: string, interval: string, cb: (k: KlineBar) => void) => () => void
  soundOn: boolean
  toggleSound: () => void
  upColor: UpColorMode
  toggleUpColor: () => void
}

const Ctx = createContext<MarketContextValue | null>(null)

export function MarketProvider({ children }: { children: ReactNode }): JSX.Element {
  const { user } = useAuth()
  const { t } = useTranslation('alerts')
  const delivery = useMemo(() => new AlertDeliveryTracker(user?.username ?? 'guest'), [user?.username])
  const structureDelivery = useMemo(() => new AlertDeliveryTracker(user?.username ?? 'guest', undefined, 'structure'), [user?.username])
  // T12：机会推送同 id 去重（新 topic 'opportunity'，独立 storage key）
  const opportunityDelivery = useMemo(() => new AlertDeliveryTracker(user?.username ?? 'guest', undefined, 'opportunity'), [user?.username])
  const [lastStructureAlert, setLastStructureAlert] = useState<StructureAlertEvent | null>(null)
  const [lastOpportunity, setLastOpportunity] = useState<Opportunity | null>(null)
  const opportunitySinceRef = useRef(0)
  const [tickers, setTickers] = useState<Record<string, Ticker>>({})
  const [order, setOrder] = useState<string[]>([])
  const [stats, setStats] = useState<MarketStats | null>(null)
  const [status, setStatus] = useState<ConnStatus>('connecting')
  const [alertsHistory, setAlertsHistory] = useState<AlertEntry[]>([])
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const [soundOn, setSoundOn] = useState<boolean>(() => lsGet<boolean>('bv.sound', true))
  const [upColor, setUpColor] = useState<UpColorMode>(() => readUpColor())

  const wsRef = useRef<WebSocket | null>(null)
  const backoffRef = useRef(1000)
  const klineSubs = useRef(new Map<string, Set<(k: KlineBar) => void>>())
  const toastIdRef = useRef(0)
  const soundRef = useRef(soundOn)
  soundRef.current = soundOn

  const pushToast = useCallback((toast: ToastInput): number => {
    const id = ++toastIdRef.current
    const t: ToastItem = { id, kind: toast.kind ?? 'info', title: toast.title, body: toast.body, href: toast.href }
    setToasts((list) => [...list.slice(-5), t])
    const ttl = t.kind === 'alert' ? 14000 : 5000
    setTimeout(() => {
      setToasts((list) => list.filter((x) => x.id !== id))
    }, ttl)
    return id
  }, [])

  const dismissToast = useCallback((id: number): void => {
    setToasts((list) => list.filter((x) => x.id !== id))
  }, [])

  const handleAlert = useCallback(
    (entry: AlertEntry, presentation: { silent?: boolean } = {}): void => {
      if (!delivery.accept(entry)) return
      setAlertsHistory((h) => [entry, ...h.filter((item) => item.id !== entry.id)].slice(0, 100))
      if (!presentation.silent) {
        pushToast({ kind: 'alert', title: `${entry.symbol} · 预警触发`, body: entry.message })
        if (soundRef.current) beep()
      }
      sysNotify(entry)
    },
    [delivery, pushToast],
  )

  const handleStructureAlert = useCallback((event: StructureAlertEvent, playSound = true): boolean => {
    if (!structureDelivery.accept(event)) return false
    setLastStructureAlert(event)
    const href = structureAlertEventPath(event.id)
    const title = `${event.rule.symbol} · ${t('alerts:structure.title')}`
    const message = formatStructureAlert(t, event)
    pushToast({ kind: 'alert', title, body: message, href })
    if (playSound && soundRef.current && document.visibilityState === 'visible') beep()
    sysNotify({ id: event.id, symbol: event.rule.symbol, message }, { title, href })
    return true
  }, [structureDelivery, pushToast, t])

  const handleOpportunity = useCallback((event: Opportunity, playSound = true): boolean => {
    if (!opportunityDelivery.accept({ id: event.id, triggeredAt: event.knownAt })) return false
    setLastOpportunity(event)
    opportunitySinceRef.current = Math.max(opportunitySinceRef.current, event.knownAt)
    const href = opportunityEventPath(event.id)
    const title = `${event.symbol} · ${t('opportunities:push.title', { defaultValue: '交易机会' })}`
    const message = t('opportunities:push.body', {
      defaultValue: '{{kind}} {{interval}} 收盘确认，四道闸门通过，下单窗口 2 分钟',
      kind: event.kind,
      interval: event.interval,
    })
    pushToast({ kind: 'alert', title, body: message, href })
    if (playSound && soundRef.current && document.visibilityState === 'visible') beep()
    sysNotify({ id: event.id, symbol: event.symbol, message }, { title, href })
    return true
  }, [opportunityDelivery, pushToast, t])

  /** 断线补拉：按 since 游标拉 active 机会，tracker 去重后补提醒 */
  const refreshOpportunityHistory = useCallback(async (): Promise<void> => {
    if (!user?.username) return
    try {
      const query = new URLSearchParams({ status: 'active', limit: '100' })
      if (opportunitySinceRef.current > 0) query.set('since', String(opportunitySinceRef.current))
      const d = await api<{ opportunities: Opportunity[] }>(OPPORTUNITY_PATH + '?' + query)
      let alerted = false
      for (const event of d.opportunities) alerted = handleOpportunity(event, false) || alerted
      if (alerted && soundRef.current && document.visibilityState === 'visible') beep()
    } catch {
      /* 补拉失败不阻塞实时行情与重连 */
    }
  }, [user?.username, handleOpportunity])

  const handleMessage = useCallback(
    (msg: ServerMessage): void => {
      if (msg.type === 'market') {
        const map: Record<string, Ticker> = {}
        for (const t of msg.tickers) {
          map[t.s] = {
            symbol: t.s,
            last: +t.c,
            changePct: +t.P,
            high: +t.h,
            low: +t.l,
            quoteVolume: +t.q,
          }
        }
        setTickers(map)
        setOrder(Object.keys(map).sort((a, b) => map[b].quoteVolume - map[a].quoteVolume))
        setStats(msg.stats)
      } else if (msg.type === 'alert') {
        handleAlert(msg.alert)
      } else if (msg.type === 'structure_alert') {
        handleStructureAlert(msg.event)
      } else if (msg.type === 'opportunity') {
        handleOpportunity(msg.opportunity)
      } else if (msg.type === 'kline') {
        const cbs = klineSubs.current.get(`${msg.symbol}|${msg.interval}`)
        if (cbs) for (const cb of cbs) cb(msg.kline)
      }
    },
    [handleAlert, handleStructureAlert, handleOpportunity],
  )

  const refreshAlertHistory = useCallback(async (): Promise<void> => {
    try {
      const d = await api<{ history: AlertEntry[] }>('/alerts/history?limit=50')
      const missed = delivery.historyCandidates(d.history)
      setAlertsHistory((current) => {
        const byId = new Map([...current, ...d.history].map((entry) => [entry.id, entry]))
        return [...byId.values()].sort((a, b) => b.triggeredAt - a.triggeredAt).slice(0, 100)
      })
      for (const entry of missed) handleAlert(entry, { silent: true })
      if (missed.length > 0) {
        pushToast({
          kind: 'alert',
          title: t('alerts:toast.catchUpTitle', { count: missed.length }),
          body: t('alerts:toast.catchUpBody', { count: missed.length, symbol: missed[0].symbol }),
        })
        if (soundRef.current) beep()
      }
    } catch {
      /* 历史补拉失败不阻塞实时行情与重连 */
    }
  }, [delivery, handleAlert, pushToast, t])

  useEffect(() => {
    let alive = true
    let ws: WebSocket | null = null
    let timer: ReturnType<typeof setTimeout> | undefined
    const abort = new AbortController()
    let catchingUp = false
    const refreshStructureHistory = async () => {
      if (!user?.username || catchingUp || abort.signal.aborted) return
      catchingUp = true
      try {
        let before: string | null = null
        const since = structureDelivery.historySince
        const events: StructureAlertEvent[] = []
        do {
          const query = new URLSearchParams({ limit: '100' })
          if (since !== undefined) query.set('since', String(since))
          if (before) query.set('before', before)
          const page: { history: StructureAlertEvent[]; next: string | null } = await api(
            STRUCTURE_ALERT_PATH + '/history?' + query, { signal: abort.signal },
          )
          events.push(...page.history)
          before = page.next
        } while (since !== undefined && before && !abort.signal.aborted)
        if (abort.signal.aborted) return
        const missed = structureDelivery.historyCandidates(events)
        let alerted = false
        for (const event of missed) alerted = handleStructureAlert(event, false) || alerted
        structureDelivery.completeHistory(events)
        if (alerted && soundRef.current && document.visibilityState === 'visible') beep()
      } catch {
        // Visible clients retry even if only the PostgreSQL listener disconnected.
      } finally {
        catchingUp = false
      }
    }
    const sendSub = (obj: unknown): void => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj))
    }
    const connect = (): void => {
      if (!alive) return
      setStatus('connecting')
      const proto = location.protocol === 'https:' ? 'wss' : 'ws'
      ws = new WebSocket(`${proto}://${location.host}/ws`)
      wsRef.current = ws
      ws.onopen = () => {
        backoffRef.current = 1000
        setStatus('connected')
        void refreshAlertHistory()
        void refreshStructureHistory()
        void refreshOpportunityHistory()
        sendSub({ type: 'subscribe', channel: 'market' })
        for (const key of klineSubs.current.keys()) {
          const [symbol, interval] = key.split('|')
          sendSub({ type: 'subscribe', channel: 'kline', symbol, interval })
        }
      }
      ws.onmessage = (e: MessageEvent) => {
        try {
          handleMessage(JSON.parse(e.data as string) as ServerMessage)
        } catch {
          /* noop */
        }
      }
      ws.onclose = () => {
        if (!alive) return
        setStatus('offline')
        timer = setTimeout(connect, backoffRef.current)
        backoffRef.current = Math.min(backoffRef.current * 2, 10000)
      }
      ws.onerror = () => {
        try {
          ws?.close()
        } catch {
          /* noop */
        }
      }
    }
    connect()

    void refreshAlertHistory()
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') {
        void refreshAlertHistory()
        void refreshStructureHistory()
        void refreshOpportunityHistory()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    // 可见时拉平结构历史：createTicker 自调度（旧 setInterval 行为等价），卸载 stop()
    const catchupTicker = createTicker(() => {
      if (document.visibilityState === 'visible') void refreshStructureHistory()
    }, 30_000)
    catchupTicker.start()

    return () => {
      alive = false
      abort.abort()
      clearTimeout(timer)
      catchupTicker.stop()
      document.removeEventListener('visibilitychange', onVisibility)
      try {
        ws?.close()
      } catch {
        /* noop */
      }
    }
  }, [handleMessage, refreshAlertHistory, handleStructureAlert, refreshOpportunityHistory, structureDelivery, user?.username])

  /** 订阅某交易对某周期的实时 K 线推送，返回取消函数（引用计数，多组件共享连接） */
  const subscribeKline = useCallback((symbol: string, interval: string, cb: (k: KlineBar) => void): (() => void) => {
    const key = `${symbol}|${interval}`
    let set = klineSubs.current.get(key)
    const fresh = !set
    if (!set) {
      set = new Set()
      klineSubs.current.set(key, set)
    }
    set.add(cb)
    if (fresh && wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'subscribe', channel: 'kline', symbol, interval }))
    }
    return () => {
      const s = klineSubs.current.get(key)
      if (!s) return
      s.delete(cb)
      if (s.size === 0) {
        klineSubs.current.delete(key)
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(
            JSON.stringify({ type: 'unsubscribe', channel: 'kline', symbol, interval }),
          )
        }
      }
    }
  }, [])

  const toggleSound = useCallback((): void => {
    setSoundOn((v) => {
      lsSet('bv.sound', !v)
      return !v
    })
  }, [])

  const toggleUpColor = useCallback((): void => {
    setUpColor((m) => {
      const next: UpColorMode = m === 'green' ? 'red' : 'green'
      writeUpColor(next)
      return next
    })
  }, [])

  const value = useMemo<MarketContextValue>(
    () => ({
      tickers,
      order,
      stats,
      status,
      alertsHistory,
      lastStructureAlert,
      lastOpportunity,
      toasts,
      pushToast,
      dismissToast,
      subscribeKline,
      soundOn,
      toggleSound,
      upColor,
      toggleUpColor,
    }),
    [tickers, order, stats, status, alertsHistory, lastStructureAlert, lastOpportunity, toasts, pushToast, dismissToast, subscribeKline, soundOn, toggleSound, upColor, toggleUpColor],
  )

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useMarket(): MarketContextValue {
  const v = useContext(Ctx)
  if (!v) throw new Error('useMarket 必须在 MarketProvider 内使用')
  return v
}
