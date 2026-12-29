import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'
import { PLAYBOOKS } from 'biance-vision-brooks'
import type { PlaybookId } from 'biance-vision-brooks'
import OpportunityDetail from './OpportunityDetail'
import { useOpportunities } from './useOpportunities'
import type { OpportunityFilters } from './useOpportunities'
import { OpportunityCard } from './components/OpportunityCard'
import { DisciplinePanel } from './components/DisciplinePanel'
import { OppSkeleton, OppEmpty, OppError, OppFullBanner } from './components/StatePanels'
import { fmtDateTime } from '../utils'
import PlaybookDrawer from './PlaybookDrawer'
import './opportunities.css'

const PLAYBOOK_LIST: { id: PlaybookId | 'all'; labelKey: string }[] = [
  { id: 'all', labelKey: 'opportunities:filters.all' },
  { id: 'event-contract', labelKey: 'opportunities:filters.eventContract' },
  { id: 'perpetual', labelKey: 'opportunities:filters.perpetual' },
]

/** T12（§2.3）：交易机会页。桌面左机会流 + 右纪律栏；手机 390 单列 + 底部两颗大按钮。 */
export default function OpportunitiesPage(): JSX.Element {
  const { t } = useTranslation()
  const [searchParams, setSearchParams] = useSearchParams()
  const [filters, setFilters] = useState<OpportunityFilters>({ playbook: 'all', statusTab: 'actionable', symbol: null })
  const state = useOpportunities(filters)
  const [actionError, setActionError] = useState<number | null>(null)
  const [drawerOpen, setDrawerOpen] = useState(false)

  const eventId = searchParams.get('event')
  const eventPlaybook = PLAYBOOKS['event-contract']
  const eventDiscipline = state.discipline['event-contract']
  const perpDiscipline = state.discipline.perpetual
  const full = (eventDiscipline?.takenToday ?? 0) >= (eventDiscipline?.maxPerDay ?? 3)
  const paused = (perpDiscipline?.takenToday ?? 0) >= (perpDiscipline?.maxPerDay ?? 3)
  const symbols = useMemo(
    () => [...new Set(state.monitor.series.map((s) => s.symbol))],
    [state.monitor.series],
  )
  const dataAt = state.monitor.checkedAt ? fmtDateTime(state.monitor.checkedAt) : '—'

  const list = filters.statusTab === 'actionable' ? state.opportunities
    : filters.statusTab === 'rejected' ? state.rejected
      : state.history
  const nextClose5m = (() => {
    const row = state.monitor.series.find((s) => s.interval === '5m' && s.openTime !== null)
    return row?.openTime != null ? row.openTime + 300_000 : null
  })()

  const openDetail = (id: string): void => {
    setSearchParams(`?event=${encodeURIComponent(id)}`, { replace: false })
  }

  return (
    <section className="page opp-page">
      <header className="opp-header">
        <div>
          <h1>{t('opportunities:title')}</h1>
          <p className="opp-status-line" data-testid="opp-status-line">
            ● {t('opportunities:statusLine', { playbooks: 2, symbols: symbols.length || '—', time: dataAt })}
          </p>
        </div>
        <button type="button" className="btn btn-ghost" onClick={() => setDrawerOpen(true)}>
          {t('opportunities:manualSettings')}
        </button>
      </header>

      {drawerOpen && <PlaybookDrawer open onClose={() => setDrawerOpen(false)} />}

      {full && <OppFullBanner max={eventDiscipline?.maxPerDay ?? 3} />}

      <div className="opp-filters" data-testid="opp-filters">
        <div className="opp-filter-row">
          <div className="opp-tabs" role="tablist" aria-label={t('opportunities:filters.playbook')}>
            {PLAYBOOK_LIST.map((p) => (
              <button key={p.id} type="button" role="tab"
                aria-selected={filters.playbook === p.id}
                onClick={() => setFilters((f) => ({ ...f, playbook: p.id }))}>
                {t(p.labelKey)}
              </button>
            ))}
          </div>
          <div className="opp-tabs" role="tablist" aria-label={t('opportunities:filters.actionable')}>
            {(['actionable', 'rejected', 'history'] as const).map((tab) => (
              <button key={tab} type="button" role="tab"
                aria-selected={filters.statusTab === tab}
                onClick={() => setFilters((f) => ({ ...f, statusTab: tab }))}>
                {t(`opportunities:filters.${tab}`)}
                {tab === 'actionable' && ` ${state.counts.actionable}`}
                {tab === 'rejected' && ` ${state.counts.rejected}`}
              </button>
            ))}
          </div>
        </div>
        {symbols.length > 0 && (
          <div className="opp-filter-row opp-symbols-row">
            <span className="opp-symbols-label">{t('opportunities:filters.symbols')}</span>
            <div className="opp-filter-group" role="group" aria-label={t('opportunities:filters.symbols')}>
              {symbols.map((s) => (
                <button key={s} type="button"
                  className={`chip ${filters.symbol === s ? 'active' : ''}`}
                  aria-pressed={filters.symbol === s}
                  onClick={() => setFilters((f) => ({ ...f, symbol: f.symbol === s ? null : s }))}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="opp-layout">
        <div className="opp-main" data-testid="opp-main">
          {actionError !== null && <p role="alert" className="opp-gate-warn">{t('opportunities:actionFailed', { code: actionError })}</p>}
          {state.error !== null
            ? <OppError code={state.error.code} lastEvaluatedAt={state.error.lastEvaluatedAt} onRetry={state.reload} />
            : state.loading
              ? <OppSkeleton slow={state.slow} />
              : list.length === 0 && filters.statusTab === 'actionable'
                ? <OppEmpty
                    onViewRejected={() => setFilters((f) => ({ ...f, statusTab: 'rejected' }))}
                    onOpenSettings={() => setDrawerOpen(true)}
                    nextClose={nextClose5m}
                  />
                : filters.statusTab === 'rejected'
                  ? (
                    <ul className="opp-rejected-list" data-testid="opp-rejected-list">
                      {list.length === 0 && <li className="muted">{t('opportunities:rejected.empty')}</li>}
                      {list.map((o) => (
                        <li key={o.id} className="opp-reject-row">
                          <span className="mono opp-reject-time">{fmtDateTime(o.closeTime)}</span>
                          <span className="opp-reject-sig mono">{o.symbol}·{o.interval}</span>
                          <span>{o.kind}</span>
                          <span className="opp-reject-reason">{t(`opportunities:gates.${o.report.steps.find((s) => s.status === 'fail')?.gate ?? 'vetoes'}`)}</span>
                          <button type="button" className="btn btn-ghost opp-reject-evidence" onClick={() => openDetail(o.id)}>{t('opportunities:rejected.evidence')}</button>
                        </li>
                      ))}
                    </ul>
                  )
                  : filters.statusTab === 'history'
                    ? (
                      <table className="opp-history-table" data-testid="opp-history-table">
                        <thead><tr><th>{t('opportunities:history.time')}</th><th>{t('opportunities:history.playbook')}</th><th>{t('opportunities:history.signal')}</th><th>{t('opportunities:history.side')}</th><th>{t('opportunities:history.result')}</th></tr></thead>
                        <tbody>
                          {list.length === 0 && <tr><td colSpan={5} className="muted">{t('opportunities:history.empty')}</td></tr>}
                          {list.map((o) => (
                            <tr key={o.id}>
                              <td className="mono">{fmtDateTime(o.closeTime)}</td>
                              <td>{o.playbookId === 'event-contract' ? t('opportunities:card.event') : t('opportunities:card.perp')}</td>
                              <td>{o.interval} {o.kind}</td>
                              <td>{o.report.outcome?.side ?? '—'}</td>
                              <td className="mono">{o.status}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )
                    : (
                      <div className="opp-stream" data-testid="opp-stream">
                        {list.map((o) => (
                          <OpportunityCard key={o.id}
                            opportunity={o}
                            eventTakenToday={eventDiscipline?.takenToday ?? 0}
                            eventMaxPerDay={eventDiscipline?.maxPerDay ?? 3}
                            onChanged={(next) => { void next; state.reload() }}
                            onError={(code) => { setActionError(code); state.reload() }}
                            onOpenDetail={openDetail} />
                        ))}
                      </div>
                    )}
        </div>
        <DisciplinePanel discipline={state.discipline} monitor={state.monitor} paused={paused} symbol={filters.symbol} />
      </div>

      {eventId && <OpportunityDetail id={eventId} onClose={() => setSearchParams({}, { replace: true })} />}

      {/* 手机底部两颗大按钮（44px 触达）：可操作 / 已排除 */}
      <nav className="opp-mobile-actions" aria-label={t('opportunities:filters.actionable')}>
        <button type="button" className="opp-mobile-btn"
          onClick={() => setFilters((f) => ({ ...f, statusTab: 'actionable' }))}>
          {t('opportunities:filters.actionable')} {state.counts.actionable}
        </button>
        <button type="button" className="opp-mobile-btn secondary"
          onClick={() => setFilters((f) => ({ ...f, statusTab: 'rejected' }))}>
          {t('opportunities:filters.rejected')} {state.counts.rejected}
        </button>
      </nav>
    </section>
  )
}
