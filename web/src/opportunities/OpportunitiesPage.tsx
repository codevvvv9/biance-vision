import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'
import { OPPORTUNITY_PATH } from 'biance-vision-brooks'
import type { PlaybookId } from 'biance-vision-brooks'
import { api } from '../api'
import OpportunityDetail from './OpportunityDetail'
import { useOpportunities } from './useOpportunities'
import type { OpportunityFilters } from './useOpportunities'
import { usePlaybookSettings, isSaved } from './usePlaybookSettings'
import { OpportunityCard } from './components/OpportunityCard'
import { DisciplinePanel } from './components/DisciplinePanel'
import { OppSkeleton, OppEmpty, OppError, OppFullBanner } from './components/StatePanels'
import { IconSliders } from '../components/Icons'
import { fmtClock, fmtStamp, horizonWord, kindLabel, rejectReason, statusWord } from './labels'
import PlaybookDrawer from './PlaybookDrawer'
import './opportunities.css'

const PLAYBOOK_LIST: { id: PlaybookId | 'all'; labelKey: string }[] = [
  { id: 'all', labelKey: 'opportunities:filters.all' },
  { id: 'event-contract', labelKey: 'opportunities:filters.eventContract' },
  { id: 'perpetual', labelKey: 'opportunities:filters.perpetual' },
]
const STATUS_TABS = ['actionable', 'rejected', 'history'] as const

/** 交易机会页（设计稿 §2.3）：桌面 = 机会流 + 右侧纪律栏；手机 = 单列 + 底部两颗大按钮 */
export default function OpportunitiesPage(): JSX.Element {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const [filters, setFilters] = useState<OpportunityFilters>({ playbook: 'all', statusTab: 'actionable', symbol: null })
  const state = useOpportunities(filters)
  const [actionError, setActionError] = useState<number | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  // 手册参数：仓位建议 / 风险比例 / 是否启用（只读展示；编辑走抽屉）
  const book = usePlaybookSettings(true)
  // 「已保存」= 设置行存在（isSaved 单点）：未保存的手册不在监控，状态行/纪律栏/空态必须如实呈现
  // 手册列表动态（admin 发布 ≤30s 跟随），纪律栏手册行与保存计数都从列表派生
  const bookRows = useMemo(() => book.bookIds.map((id) => ({
    id,
    name: book.definitions[id]?.name ?? id,
    enabled: book.settings[id]?.enabled ?? true,
    saved: isSaved(book.settings[id]),
  })), [book.bookIds, book.definitions, book.settings])
  const savedCount = bookRows.filter((row) => row.saved).length

  const eventId = searchParams.get('event')
  const eventDiscipline = state.discipline['event-contract']
  const perpDiscipline = state.discipline.perpetual
  const eventMax = eventDiscipline?.maxPerDay ?? 3
  const perpMax = perpDiscipline?.maxPerDay ?? 3
  const full = (eventDiscipline?.takenToday ?? 0) >= eventMax
  const paused = (perpDiscipline?.takenToday ?? 0) >= perpMax
  const symbols = useMemo(() => [...new Set(state.monitor.series.map((s) => s.symbol))], [state.monitor.series])
  const dataAt = state.monitor.checkedAt ? fmtClock(state.monitor.checkedAt) : '—'
  const loading = state.loading && state.opportunities.length === 0

  const list = filters.statusTab === 'actionable' ? state.opportunities
    : filters.statusTab === 'rejected' ? state.rejected
      : state.history
  const nextClose5m = (() => {
    const row = state.monitor.series.find((s) => s.interval === '5m' && s.openTime !== null)
    // openTime = 最新已收盘那根的开盘时间 → 下一根收盘 = openTime + 2 × 5m
    return row?.openTime != null ? row.openTime + 2 * 300_000 : null
  })()
  // 手机底部操作条作用于最新一条可操作机会
  const primary = filters.statusTab === 'actionable' ? list.find((o) => o.status === 'active' && (o.expiresAt === null || o.expiresAt > Date.now())) ?? null : null

  const openDetail = (id: string): void => {
    setSearchParams(`?event=${encodeURIComponent(id)}`, { replace: false })
  }
  const jumpToCard = (id: string): void => {
    const card = document.querySelector<HTMLElement>(`[data-testid="opportunity-card"][data-id="${CSS.escape(id)}"]`)
    if (!card) return
    card.scrollIntoView({ behavior: 'smooth', block: 'start' })
    const summary = card.querySelector<HTMLButtonElement>('.opp-summary')
    if (summary && summary.getAttribute('aria-expanded') !== 'true') summary.click()
    card.querySelector<HTMLInputElement>('#opp-stake')?.focus({ preventScroll: true })
  }

  return (
    <section className="page opp-page" data-testid="opp-page">
      <header className="opp-page-head">
        <div>
          <h1 className="opp-title">{t('opportunities:title')}</h1>
          <p className="opp-sub" data-testid="opp-status-line">
            <span className={`opp-dot${state.error || book.loadError ? ' wait' : ''}`} aria-hidden="true" />
            {book.loadError
              ? t('opportunities:statusLineUnknown', { time: dataAt })
              : savedCount === 0
                ? t('opportunities:statusLineNotStarted')
                : t('opportunities:statusLine', { playbooks: savedCount, symbols: symbols.length, time: dataAt })}
            {!book.loadError && savedCount === 0 && (
              <button type="button" className="opp-sub-action" data-testid="opp-go-save" onClick={() => setDrawerOpen(true)}>
                {t('opportunities:goSave')}
              </button>
            )}
          </p>
        </div>
        <div className="opp-head-actions">
          <button type="button" className="btn" onClick={() => setDrawerOpen(true)}><IconSliders />{t('opportunities:manualSettings')}</button>
        </div>
      </header>

      {full && <OppFullBanner max={eventMax} />}

      <div className="opp-filters" data-testid="opp-filters">
        <div className="opp-seg is-accent" role="tablist" aria-label={t('opportunities:filters.playbook')}>
          {PLAYBOOK_LIST.map((p) => (
            <button key={p.id} type="button" role="tab" aria-selected={filters.playbook === p.id}
              onClick={() => setFilters((f) => ({ ...f, playbook: p.id }))}>
              {t(p.labelKey)}
            </button>
          ))}
        </div>
        <div className="opp-seg" role="tablist" aria-label={t('opportunities:filters.statusTab')}>
          {STATUS_TABS.map((tab) => (
            <button key={tab} type="button" role="tab" aria-selected={filters.statusTab === tab}
              onClick={() => setFilters((f) => ({ ...f, statusTab: tab }))}>
              {t(`opportunities:filters.${tab}`)}
              {tab === 'actionable' && ` ${state.counts.actionable}`}
              {tab === 'rejected' && ` ${state.counts.rejected}`}
            </button>
          ))}
        </div>
        {symbols.length > 0 && (
          <div className="opp-chips" role="group" aria-label={t('opportunities:filters.symbols')}>
            <button type="button" className="opp-chip" aria-pressed={filters.symbol === null}
              onClick={() => setFilters((f) => ({ ...f, symbol: null }))}>{t('opportunities:filters.allSymbols')}</button>
            {symbols.map((s) => (
              <button key={s} type="button" className="opp-chip" aria-pressed={filters.symbol === s}
                onClick={() => setFilters((f) => ({ ...f, symbol: f.symbol === s ? null : s }))}>
                {s.replace(/USDT$/, '')}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="opp-layout">
        <div className="opp-main" data-testid="opp-main">
          {actionError !== null && <p role="alert" className="opp-banner red">{t('opportunities:actionFailed', { code: actionError })}</p>}
          {state.error !== null
            ? <OppError code={state.error.code} lastEvaluatedAt={state.error.lastEvaluatedAt} onRetry={state.reload} />
            : loading
              ? <OppSkeleton slow={state.slow} />
              : filters.statusTab === 'actionable' && list.length === 0
                ? <OppEmpty savedCount={savedCount} onViewRejected={() => setFilters((f) => ({ ...f, statusTab: 'rejected' }))} onOpenSettings={() => setDrawerOpen(true)} nextClose={nextClose5m} />
                : filters.statusTab === 'rejected'
                  ? (
                    <section className="opp-panel" aria-labelledby="opp-rejected-title" data-testid="opp-rejected-list">
                      <div className="opp-panel-head">
                        <h2 id="opp-rejected-title">{t('opportunities:rejected.titleCount', { count: list.length })}</h2>
                        <span className="opp-panel-meta">{t('opportunities:rejected.meta')}</span>
                      </div>
                      {list.length === 0 && <p className="opp-note opp-panel-body">{t('opportunities:rejected.empty')}</p>}
                      {list.map((o) => (
                        <div key={o.id} className="opp-rej">
                          <span className="time">{fmtClock(o.closeTime)}</span>
                          <span className="opp-sub-mono">{o.symbol} · {o.interval}</span>
                          <span>{kindLabel(t, o.report.kind)}</span>
                          <span className={`why${o.report.steps[0]?.vetoes[0] === 'low_quality' ? ' q' : ''}`}>{rejectReason(t, o)}</span>
                          <button type="button" className="btn btn-ghost" onClick={() => openDetail(o.id)}>{t('opportunities:rejected.evidence')}</button>
                        </div>
                      ))}
                    </section>
                  )
                  : filters.statusTab === 'history'
                    ? (
                      <section className="opp-panel" aria-labelledby="opp-history-title" data-testid="opp-history-table">
                        <div className="opp-panel-head">
                          <h2 id="opp-history-title">{t('opportunities:history.title')}</h2>
                          <span className="opp-panel-meta">{t('opportunities:history.count', { count: list.length })}</span>
                        </div>
                        <table className="opp-table is-ref">
                          <thead><tr><th>{t('opportunities:history.time')}</th><th>{t('opportunities:history.playbook')}</th><th>{t('opportunities:history.signal')}</th><th>{t('opportunities:history.side')}</th><th>{t('opportunities:history.result')}</th></tr></thead>
                          <tbody>
                            {list.length === 0 && <tr><td colSpan={5} className="opp-note">{t('opportunities:history.empty')}</td></tr>}
                            {list.map((o) => (
                              <tr key={o.id}>
                                <td className="num">{fmtStamp(o.closeTime)}</td>
                                <td>{o.playbookId === 'event-contract' ? `${t('opportunities:card.event')} · ${horizonWord(t, o.report.outcome?.horizon)}` : t('opportunities:card.perp')}</td>
                                <td>{o.symbol} {o.interval} {kindLabel(t, o.report.kind)}</td>
                                <td className={o.report.direction === 'bull' ? 'up' : 'down'}>{o.report.outcome?.side ?? '—'}</td>
                                <td className={o.status === 'closed' || o.status === 'taken' ? 'up' : ''}>{statusWord(t, o.status)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </section>
                    )
                    : (
                      <div className="opp-feed" data-testid="opp-stream">
                        {list.map((o) => (
                          <div key={o.id} data-id={o.id}>
                            <OpportunityCard
                              opportunity={o}
                              eventTakenToday={eventDiscipline?.takenToday ?? 0}
                              eventMaxPerDay={eventMax}
                              eventTiers={eventDiscipline?.tiers}
                              eventParams={book.settings['event-contract']?.params}
                              perpTakenToday={perpDiscipline?.takenToday ?? 0}
                              perpMaxPerDay={perpMax}
                              perpParams={book.settings.perpetual?.params}
                              onChanged={() => state.reload()}
                              onError={(code) => { setActionError(code); state.reload() }}
                              onOpenDetail={openDetail} />
                          </div>
                        ))}
                      </div>
                    )}
        </div>
        <DisciplinePanel
          discipline={state.discipline}
          monitor={state.monitor}
          paused={paused}
          symbol={filters.symbol}
          books={bookRows}
          onOpenSettings={() => setDrawerOpen(true)} />
      </div>

      {eventId && <OpportunityDetail id={eventId} onClose={() => setSearchParams({}, { replace: true })} />}
      {drawerOpen && <PlaybookDrawer open onClose={() => setDrawerOpen(false)} onSaved={() => void book.reload()} />}

      {/* 手机底部两颗 44px 大按钮：作用于最新一条可操作机会（跳到卡片抄录保本后下单 / 直接放弃） */}
      {primary && (
        <nav className="opp-mobile-bar" aria-label={t('opportunities:card.actions')}>
          <button type="button" className="btn btn-ghost btn-lg opp-mobile-btn secondary"
            onClick={() => { void postAction(primary.id, { action: 'passed' }).then(() => state.reload()).catch(() => setActionError(500)) }}>
            {t('opportunities:card.giveUp')}
          </button>
          <button type="button" className="btn btn-long btn-lg opp-mobile-btn" onClick={() => jumpToCard(primary.id)}>
            {primary.playbookId === 'event-contract'
              ? t('opportunities:card.takeOrder', { side: primary.report.outcome?.side ?? '' })
              : t('opportunities:card.recordEntry')}
          </button>
        </nav>
      )}
    </section>
  )
}

/** 手机底部「放弃」：直接走状态机；其它动作在卡片内完成 */
async function postAction(id: string, body: Record<string, unknown>): Promise<void> {
  await api(`${OPPORTUNITY_PATH}/${encodeURIComponent(id)}/actions`, { method: 'POST', body })
}
