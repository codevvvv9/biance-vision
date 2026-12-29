import { useTranslation } from 'react-i18next'
import { fmtDateTime } from '../../utils'

export function OppSkeleton({ slow }: { slow: boolean }): JSX.Element {
  const { t } = useTranslation()
  return (
    <div role="status" aria-busy="true" data-testid="opp-skeleton">
      {[0, 1, 2].map((i) => (
        <div key={i} className="opp-skeleton-card" aria-hidden="true">
          <div className="sk sk-line w40" /><div className="sk sk-line w60" />
          <div className="sk sk-block" />
        </div>
      ))}
      <p className="muted">{t('opportunities:states.loading')}{slow ? ` · ${t('opportunities:states.slow')}` : ''}</p>
    </div>
  )
}

export function OppEmpty({ onViewRejected, onOpenSettings, nextClose }: { onViewRejected: () => void; onOpenSettings: () => void; nextClose: number | null }): JSX.Element {
  const { t } = useTranslation()
  return (
    <div className="opp-empty" role="status" data-testid="opp-empty">
      <p className="opp-empty-title">{t('opportunities:states.emptyTitle')}</p>
      <p className="muted">{t('opportunities:states.emptyBody')}</p>
      {nextClose !== null && <p className="mono">{fmtDateTime(nextClose)}</p>}
      <button type="button" className="btn btn-primary" onClick={onOpenSettings}>{t('opportunities:states.emptyCta')}</button>
      <button type="button" className="btn btn-ghost" onClick={onViewRejected}>{t('opportunities:states.viewRejected')}</button>
      <p className="opp-card-disclaimer">{t('opportunities:eventPage.footer')}</p>
    </div>
  )
}

export function OppError({ code, lastEvaluatedAt, onRetry }: { code: number; lastEvaluatedAt: number | null; onRetry: () => void }): JSX.Element {
  const { t } = useTranslation()
  return (
    <div className="opp-error" role="alert" data-testid="opp-error">
      <p>{t('opportunities:states.errorTitle')}</p>
      <p className="muted">{t('opportunities:states.errorBody', { time: lastEvaluatedAt ? fmtDateTime(lastEvaluatedAt) : '—' })}</p>
      <p className="mono muted">{t('opportunities:states.errorCode', { code })}</p>
      <button type="button" className="btn btn-primary" onClick={onRetry}>{t('opportunities:states.retry')}</button>
    </div>
  )
}

export function OppFullBanner({ max }: { max: number }): JSX.Element {
  const { t } = useTranslation()
  return <p className="opp-banner" role="status" data-testid="opp-full-banner">{t('opportunities:banner.full', { max })}</p>
}
