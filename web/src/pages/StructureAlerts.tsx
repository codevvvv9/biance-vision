import { Fragment, lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import {
  DEFAULT_STRUCTURE_ALERT_SWING_K, STRUCTURE_ALERT_ADVANCED_SIGNALS, STRUCTURE_ALERT_COMMON_SIGNALS,
  STRUCTURE_ALERT_DIRECTIONS, STRUCTURE_ALERT_INTERVALS, STRUCTURE_ALERT_MARKETS, STRUCTURE_ALERT_PATH,
  STRUCTURE_ALERT_SWING_K, StructureAlertInputSchema, structureAlertEventPath, structureAlertSwingK,
} from 'biance-vision-brooks'
import type {
  StructureAlertEvent, StructureAlertInput, StructureAlertRule, StructureAlertSettings, StructureAlertSignal,
} from 'biance-vision-brooks'
import { createTicker } from 'biance-vision-brooks'
import { api } from '../api'
import NotificationButton from '../components/NotificationButton'
import { useMarket } from '../market/MarketContext'
import { beep, sysNotify } from '../notify'
import { fmtDateTime } from '../utils'
import { formatStructureAlert, structureAlertScaleLabel } from '../market/structureAlertLabels'
import './structure-alerts.css'

const StructureAlertDetail = lazy(() => import('./StructureAlertDetail'))
const BASE = STRUCTURE_ALERT_PATH
type Series = Pick<StructureAlertInput, 'marketType' | 'symbol'> & { interval: StructureAlertInput['intervals'][number] }
type HistoryPage = { history: StructureAlertEvent[]; next: string | null }
type History = HistoryPage & { filter: string | null }

function emptyRule(query: URLSearchParams): StructureAlertInput {
  const market = query.get('marketType')
  const period = query.get('interval')
  return {
    name: '', symbol: query.get('symbol') ?? '',
    marketType: market === 'usdm_perp' ? 'usdm_perp' : 'spot',
    intervals: STRUCTURE_ALERT_INTERVALS.filter((interval) => interval === period),
    alwaysIn: [], structure: [], signals: [], swingK: DEFAULT_STRUCTURE_ALERT_SWING_K,
  }
}

function Choices<T extends string>({ title, items, selected, set, label, disabled = [] }: {
  title: string
  items: readonly T[]
  selected: T[]
  set: (next: T[]) => void
  label: (item: T) => string
  disabled?: T[]
}): JSX.Element {
  return (
    <fieldset className="structure-alert-choices">
      <legend>{title}</legend>
      <div>
        {items.map((item) => (
          <label key={item}>
            <input type="checkbox" checked={selected.includes(item)} disabled={disabled.includes(item)}
              onChange={(change) => set(change.target.checked ? [...selected, item] : selected.filter((old) => old !== item))} />
            {label(item)}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

/** 进阶信号在表单里的类别分组（纯展示顺序，不参与命中判定） */
const ADVANCED_SIGNAL_GROUPS: readonly {
  id: 'entry' | 'breakout' | 'reversal' | 'trendline'
  signals: readonly StructureAlertSignal[]
}[] = [
  { id: 'entry', signals: ['h2', 'l2'] },
  { id: 'breakout', signals: ['ii_breakout_up', 'ii_breakout_down', 'tr_breakout_up', 'tr_breakout_down'] },
  { id: 'reversal', signals: ['ob_reversal_up', 'ob_reversal_down'] },
  { id: 'trendline', signals: ['tlb_up', 'tlb_down'] },
]

function isAdvancedSignal(signal: StructureAlertSignal): boolean {
  return (STRUCTURE_ALERT_ADVANCED_SIGNALS as readonly StructureAlertSignal[]).includes(signal)
}

/**
 * 研究信号：常用 6 项直接列出；进阶 10 项默认折叠在「更多信号」里（手机上表单不至于过长），
 * 展开后按类别分行。两组同属一组条件：组内任一命中即触发。
 */
function SignalChoices({ t, selected, set }: {
  t: TFunction
  selected: StructureAlertInput['signals']
  set: (next: StructureAlertInput['signals']) => void
}): JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const chosen = selected.filter(isAdvancedSignal).length
  // 规则里已勾选进阶信号时自动展开，避免已勾选项藏在折叠区里
  useEffect(() => { if (chosen > 0) setExpanded(true) }, [chosen])
  const toggle = (signal: StructureAlertSignal, on: boolean): void =>
    set(on ? [...selected, signal] : selected.filter((old) => old !== signal))
  const option = (signal: StructureAlertSignal, tip?: string) => (
    <label key={signal} title={tip}>
      <input type="checkbox" checked={selected.includes(signal)} onChange={(change) => toggle(signal, change.target.checked)} />
      {t(`structure.signal.${signal}`)}
    </label>
  )
  return (
    <fieldset className="structure-alert-choices">
      <legend>{t('structure.signals')}</legend>
      <div>{STRUCTURE_ALERT_COMMON_SIGNALS.map((signal) => option(signal))}</div>
      <button type="button" className="btn btn-ghost btn-sm structure-alert-more" aria-expanded={expanded}
        aria-controls="structure-alert-advanced" onClick={() => setExpanded((old) => !old)}>
        {t('structure.moreSignals', { count: STRUCTURE_ALERT_ADVANCED_SIGNALS.length })}
        {chosen > 0 && <span className="structure-alert-more-count">{t('structure.moreSignalsSelected', { count: chosen })}</span>}
        <svg className="structure-alert-more-icon" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div className="structure-alert-new" id="structure-alert-advanced" hidden={!expanded}>
        <div className="structure-alert-advanced">
          <p className="structure-alert-advanced-title">{t('structure.advancedSignals')}</p>
          {ADVANCED_SIGNAL_GROUPS.map((group) => (
            <Fragment key={group.id}>
              <span>{t(`structure.signalGroup.${group.id}`)}</span>
              <div>{group.signals.map((signal) => option(signal, t(`structure.signalTip.${signal}`)))}</div>
            </Fragment>
          ))}
        </div>
        <p className="structure-alert-advanced-hint dim">{t('structure.advancedHint')}</p>
      </div>
    </fieldset>
  )
}

const errorKeys = new Set([
  'structure_alert_invalid', 'structure_series_unavailable', 'structure_webhook_invalid',
  'structure_webhook_unavailable', 'structure_webhook_test_unavailable', 'structure_alert_not_found',
])

function errorKey(error: unknown): string {
  return error instanceof Error && errorKeys.has(error.message) ? error.message : 'requestFailed'
}

export default function StructureAlerts(): JSX.Element {
  const { t } = useTranslation('alerts')
  const [query, setQuery] = useSearchParams()
  const eventId = query.get('event')
  const filter = query.get('symbol')
  const { lastStructureAlert, soundOn, toggleSound } = useMarket()
  const [series, setSeries] = useState<Series[] | null>(null)
  const [rules, setRules] = useState<StructureAlertRule[] | null>(null)
  const [history, setHistory] = useState<History | null>(null)
  const [settings, setSettings] = useState<StructureAlertSettings | null>(null)
  const [form, setForm] = useState(() => emptyRule(query))
  const [editing, setEditing] = useState<string | null>(null)
  const [webhookUrl, setWebhookUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [noticeError, setNoticeError] = useState<string | null>(null)
  const [noticeFeedback, setNoticeFeedback] = useState<string | null>(null)

  const loadHistory = useCallback(async (signal?: AbortSignal, before?: string) => {
    const params = new URLSearchParams()
    if (filter) params.set('symbol', filter)
    if (before) params.set('before', before)
    const data = await api<HistoryPage>(BASE + '/history?' + params, { signal })
    if (signal?.aborted) return
    setHistory((current) => {
      if (current?.filter !== filter) return { ...data, filter }
      const first = before ? current.history : data.history
      const second = before ? data.history : current.history
      const moreLoaded = !before && current.history.length > 30
      const merged = [...new Map([...second, ...first].map((event) => [event.id, event])).values()]
        .sort((a, b) => b.triggeredAt - a.triggeredAt || b.id.localeCompare(a.id))
      return { history: moreLoaded || before ? merged : data.history, next: moreLoaded ? current.next : data.next, filter }
    })
  }, [filter])

  const reloadRules = useCallback(async (signal?: AbortSignal) => {
    const data = await api<{ rules: StructureAlertRule[] }>(BASE, { signal })
    if (!signal?.aborted) setRules(data.rules)
  }, [])

  useEffect(() => {
    if (eventId) return
    const abort = new AbortController()
    const refresh = () => {
      if (document.visibilityState !== 'visible') return
      void Promise.all([reloadRules(abort.signal), loadHistory(abort.signal)])
        .then(() => { if (!abort.signal.aborted) setLoadError(false) })
        .catch(() => { if (!abort.signal.aborted) setLoadError(true) })
    }
    refresh()
    // 可见页面 15s 轮询：createTicker 自调度，卸载/依赖变化即 stop()
    const ticker = createTicker(refresh, 15_000)
    ticker.start()
    return () => { abort.abort(); ticker.stop() }
  }, [eventId, loadHistory, reloadRules, lastStructureAlert?.id])

  useEffect(() => {
    if (eventId) return
    const abort = new AbortController()
    void api<{ series: Series[] }>(BASE + '/options', { signal: abort.signal }).then(({ series }) => {
      if (abort.signal.aborted) return
      setSeries(series)
      setForm((old) => {
        if (old.symbol && series.some((row) => row.marketType === old.marketType && row.symbol === old.symbol)) return old
        const symbol = series.find((row) => row.marketType === old.marketType)?.symbol ?? ''
        return { ...old, symbol }
      })
    }).catch(() => { if (!abort.signal.aborted) setLoadError(true) })
    void api<{ settings: StructureAlertSettings }>(BASE + '/settings', { signal: abort.signal })
      .then(({ settings }) => { if (!abort.signal.aborted) setSettings(settings) })
      .catch(() => { if (!abort.signal.aborted) setLoadError(true) })
    return () => abort.abort()
  }, [eventId])

  const act = async (operation: () => Promise<void>, success?: string, notices = false) => {
    setBusy(true)
    const showError = notices ? setNoticeError : setError
    const showFeedback = notices ? setNoticeFeedback : setFeedback
    showError(null)
    showFeedback(null)
    try {
      await operation()
      if (success) showFeedback(success)
    } catch (cause) {
      showError(errorKey(cause))
    } finally {
      setBusy(false)
    }
  }

  const updateRule = (rule: StructureAlertRule) => {
    setRules((current) => [rule, ...(current ?? []).filter((item) => item.id !== rule.id)])
  }

  const submitRule = (event: React.FormEvent) => {
    event.preventDefault()
    if (!StructureAlertInputSchema.safeParse(form).success) {
      setFeedback(null)
      setError('structure_alert_invalid')
      return
    }
    void act(async () => {
      const { rule } = await api<{ rule: StructureAlertRule }>(editing ? BASE + '/' + editing : BASE, {
        method: editing ? 'PATCH' : 'POST',
        body: editing ? { conditions: form } : form,
      })
      updateRule(rule)
      setForm({ ...emptyRule(query), symbol: form.symbol, marketType: form.marketType })
      setEditing(null)
    }, 'saved')
  }

  const edit = ({ id, name, symbol, marketType, intervals, alwaysIn, structure, signals, swingK }: StructureAlertRule) => {
    setEditing(id)
    setForm({ name, symbol, marketType, intervals, alwaysIn, structure, signals, swingK: structureAlertSwingK(swingK) })
    setFeedback(null)
    setError(null)
    document.querySelector<HTMLInputElement>('#structure-rule-name')?.focus()
  }

  const saveWebhook = (url: string) => act(async () => {
    const result = await api<{ settings: StructureAlertSettings }>(BASE + '/settings', {
      method: 'PUT', body: { webhookUrl: url },
    })
    setSettings(result.settings)
    setWebhookUrl('')
  }, url ? 'webhookSaved' : 'webhookRemoved', true)

  if (eventId) {
    return <div className="structure-alerts">
      <Suspense fallback={<p role="status">{t('structure.loading')}</p>}>
        <StructureAlertDetail key={eventId} id={eventId} onClose={() => {
          const next = new URLSearchParams(query)
          next.delete('event')
          setQuery(next)
        }} />
      </Suspense>
    </div>
  }

  const symbols = [...new Set(series?.filter((row) => row.marketType === form.marketType).map((row) => row.symbol))]
  const availableIntervals = series?.filter((row) => row.marketType === form.marketType && row.symbol === form.symbol).map((row) => row.interval) ?? []
  const visibleHistory = history?.filter === filter ? history : null

  function changeSeries(marketType: StructureAlertInput['marketType'], symbol: string) {
    const available = series?.filter((row) => row.marketType === marketType && row.symbol === symbol).map((row) => row.interval) ?? []
    setForm((old) => ({ ...old, marketType, symbol, intervals: old.intervals.filter((period) => available.includes(period)) }))
  }

  return (
    <div className="structure-alerts">
      <section className="panel structure-alert-panel" aria-labelledby="structure-rule-title">
        <h2 id="structure-rule-title">{t(editing ? 'structure.editRule' : 'structure.newRule')}</h2>
        <p className="muted">{t('structure.logic')}</p>
        <form className="structure-alert-form" onSubmit={submitRule}>
          <div className="structure-alert-fields">
            <label><span id="structure-alert-market-label">{t('structure.marketLabel')}</span>
              <select aria-labelledby="structure-alert-market-label" value={form.marketType} onChange={(event) => {
                const marketType = event.target.value as StructureAlertInput['marketType']
                const candidates = series?.filter((row) => row.marketType === marketType) ?? []
                const symbol = candidates.some((row) => row.symbol === form.symbol) ? form.symbol : candidates[0]?.symbol ?? ''
                changeSeries(marketType, symbol)
              }}>
                {STRUCTURE_ALERT_MARKETS.map((market) => <option key={market} value={market}>{t(`structure.market.${market}`)}</option>)}
              </select>
            </label>
            <label><span id="structure-alert-symbol-label">{t('form.symbol')}</span>
              <select aria-labelledby="structure-alert-symbol-label" required value={form.symbol} onChange={(event) => changeSeries(form.marketType, event.target.value)}>
                <option value="">{t('structure.selectSymbol')}</option>
                {symbols.map((symbol) => <option key={symbol}>{symbol}</option>)}
              </select>
            </label>
            <label>{t('structure.name')}
              <input id="structure-rule-name" maxLength={80} value={form.name}
                onChange={(event) => setForm((old) => ({ ...old, name: event.target.value }))} />
            </label>
          </div>
          <Choices title={t('structure.timeframes')} items={STRUCTURE_ALERT_INTERVALS} selected={form.intervals}
            set={(intervals) => setForm((old) => ({ ...old, intervals }))} label={(value) => t(`structure.interval.${value}`)}
            disabled={STRUCTURE_ALERT_INTERVALS.filter((interval) => !availableIntervals.includes(interval))} />
          <fieldset className="structure-alert-choices structure-alert-scale">
            <legend>{t('brooks:swingScale')}</legend>
            <div className="interval-group">
              {STRUCTURE_ALERT_SWING_K.map((value) => (
                <button key={value} type="button" className={value === form.swingK ? 'on' : ''}
                  aria-pressed={value === form.swingK} title={t(`brooks:scales.${value}.hint`)}
                  onClick={() => setForm((old) => ({ ...old, swingK: value }))}>
                  {t(`brooks:scales.${value}.t`)}·{value}
                </button>
              ))}
            </div>
            <p className="structure-alert-scale-hint dim">{t('structure.scaleHint')}</p>
          </fieldset>
          <Choices title="Always In" items={STRUCTURE_ALERT_DIRECTIONS} selected={form.alwaysIn}
            set={(alwaysIn) => setForm((old) => ({ ...old, alwaysIn }))} label={(value) => t(`structure.direction.${value}`)} />
          <Choices title={t('structure.structure')} items={STRUCTURE_ALERT_DIRECTIONS} selected={form.structure}
            set={(structure) => setForm((old) => ({ ...old, structure }))} label={(value) => t(`structure.direction.${value}`)} />
          <SignalChoices t={t} selected={form.signals} set={(signals) => setForm((old) => ({ ...old, signals }))} />
          <div className="structure-alert-actions">
            <button type="submit" className="btn btn-primary" disabled={busy || !series?.length}>{t('structure.saveRule')}</button>
            {editing && <button type="button" className="btn btn-ghost" onClick={() => { setEditing(null); setForm(emptyRule(query)) }}>
              {t('structure.cancel')}
            </button>}
          </div>
        </form>
        {error && <p role="alert" className="structure-alert-error">{t(`structure.error.${error}`)}</p>}
        {feedback && <p role="status">{t(`structure.${feedback}`)}</p>}
        {loadError && <p role="alert" className="structure-alert-error">{t('structure.error.requestFailed')}</p>}
      </section>

      <section className="panel structure-alert-panel" aria-labelledby="structure-rules-title">
        <h2 id="structure-rules-title">{t('structure.rules')}</h2>
        {rules === null ? <p role="status">{t('structure.loading')}</p> : rules.length === 0 && <p>{t('structure.emptyRules')}</p>}
        <ul className="structure-alert-list">
          {rules?.map((rule) => (
            <li key={rule.id}>
              <div>
                <strong>{rule.name || rule.symbol}</strong>
                <p className="muted">{rule.name && `${rule.symbol} · `}{t(`structure.market.${rule.marketType}`)}</p>
                <p>{[
                  t('structure.scaleSummary', { scale: structureAlertScaleLabel(t, rule.swingK) }),
                  rule.alwaysIn.length && `Always In ${rule.alwaysIn.map((dir) => t(`structure.direction.${dir}`)).join(' / ')}`,
                  rule.structure.length && `${t('structure.structure')} ${rule.structure.map((dir) => t(`structure.direction.${dir}`)).join(' / ')}`,
                  rule.signals.map((signal) => t(`structure.signal.${signal}`)).join(' / '),
                ].filter(Boolean).join(' · ')}</p>
                <div className="structure-alert-periods">
                  {rule.periods.map((period) => <span key={period.interval} title={period.evaluatedAt ? fmtDateTime(period.evaluatedAt) : undefined}>
                    {t(`structure.interval.${period.interval}`)} · {t(`structure.period.${rule.enabled ? period.status : 'disabled'}`)}
                  </span>)}
                </div>
              </div>
              <div className="structure-alert-actions">
                <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => edit(rule)}>{t('structure.edit')}</button>
                <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void act(async () => {
                  const response = await api<{ rule: StructureAlertRule }>(BASE + '/' + rule.id, { method: 'PATCH', body: { enabled: !rule.enabled } })
                  updateRule(response.rule)
                })}>{t(rule.enabled ? 'structure.disable' : 'structure.enable')}</button>
                <button type="button" className="btn btn-ghost danger" disabled={busy} onClick={() => {
                  if (!window.confirm(t('structure.confirmDelete', { rule: rule.name || rule.symbol }))) return
                  void act(async () => {
                    await api(BASE + '/' + rule.id, { method: 'DELETE' })
                    setRules((current) => current?.filter((item) => item.id !== rule.id) ?? [])
                    if (editing === rule.id) { setEditing(null); setForm(emptyRule(query)) }
                  }, 'removed')
                }}>{t('rules.remove')}</button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel structure-alert-panel" aria-labelledby="structure-history-title">
        <div className="structure-alert-heading">
          <h2 id="structure-history-title">{t('structure.history')}</h2>
          {filter && <Link className="btn btn-ghost" to="/alerts?tab=structure">{t('structure.allSymbols')}</Link>}
        </div>
        {!visibleHistory ? <p role="status">{t('structure.loading')}</p>
          : visibleHistory.history.length === 0 && <p>{t('structure.emptyHistory')}{filter ? ` · ${filter}` : ''}</p>}
        <ul className="structure-alert-list">
          {visibleHistory?.history.map((event) => (
            <li key={event.id}>
              <div>
                <strong>{event.rule.symbol}</strong> <span className="muted">{fmtDateTime(event.knownAt)}</span>
                <p>{formatStructureAlert(t, event)}</p>
                <p className="muted">{t(`structure.delivery.${event.delivery}`)}</p>
              </div>
              <Link className="btn btn-ghost" to={structureAlertEventPath(event.id)}>{t('structure.viewChart')}</Link>
            </li>
          ))}
        </ul>
        {visibleHistory?.next && <button type="button" className="btn btn-ghost" disabled={loadingMore} onClick={() => {
          setLoadingMore(true)
          void loadHistory(undefined, visibleHistory.next ?? undefined)
            .catch(() => setLoadError(true)).finally(() => setLoadingMore(false))
        }}>{t('structure.more')}</button>}
      </section>

      <section className="panel structure-alert-panel" aria-labelledby="structure-settings-title">
        <h2 id="structure-settings-title">{t('structure.notifications')}</h2>
        <div className="structure-alert-actions">
          <NotificationButton />
          <label><input type="checkbox" checked={soundOn} onChange={toggleSound} /> {t('structure.sound')}</label>
          <button type="button" className="btn btn-ghost" onClick={() => {
            if (soundOn) beep()
            sysNotify({ id: 'structure-local-test', symbol: 'TEST', message: t('structure.localTestMessage') },
              { title: t('structure.title'), href: '/alerts?tab=structure' })
            setNoticeError(null)
            setNoticeFeedback('localTestMessage')
          }}>{t('structure.testLocal')}</button>
        </div>
        <form className="structure-webhook-form" onSubmit={(event) => { event.preventDefault(); void saveWebhook(webhookUrl.trim()) }}>
          <label htmlFor="structure-webhook">Webhook</label>
          <p className="muted">{t('structure.webhookHelp')}</p>
          {settings && <p role="status">
            {settings.provider && `${t(`structure.provider.${settings.provider}`)} · `}{t(`structure.setting.${settings.status}`)}
          </p>}
          <input id="structure-webhook" type="password" autoComplete="off" value={webhookUrl}
            onChange={(event) => setWebhookUrl(event.target.value)} placeholder="https://" maxLength={500} />
          <div className="structure-alert-actions">
            <button className="btn btn-primary" disabled={busy || !webhookUrl.trim() || settings?.status === 'unavailable'}>{t('structure.saveWebhook')}</button>
            <button type="button" className="btn btn-ghost" disabled={busy || !settings?.provider} onClick={() => void saveWebhook('')}>
              {t('structure.clearWebhook')}
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy || !settings?.provider || settings.status === 'unavailable'}
              onClick={() => void act(async () => {
                const result = await api<{ settings: StructureAlertSettings }>(BASE + '/settings/test', { method: 'POST' })
                setSettings(result.settings)
              }, undefined, true)}>{t('structure.testWebhook')}</button>
          </div>
        </form>
        {noticeError && <p role="alert" className="structure-alert-error">{t(`structure.error.${noticeError}`)}</p>}
        {noticeFeedback && <p role="status">{t(`structure.${noticeFeedback}`)}</p>}
      </section>
    </div>
  )
}
