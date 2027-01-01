import { useTranslation } from 'react-i18next'
import { fmtClock } from '../labels'
import { IconChevronRight, IconLock, IconOff, IconSliders } from '../../components/Icons'

/** 加载态：骨架形状贴近真实卡片（标题条 + 四格闸门）；超过 15 秒提示比平时慢 */
export function OppSkeleton({ slow }: { slow: boolean }): JSX.Element {
  const { t } = useTranslation()
  return (
    <div role="status" aria-busy="true" data-testid="opp-skeleton">
      {[0, 1].map((i) => (
        <div key={i} className="opp-card" aria-hidden="true">
          <div className="opp-skel" style={{ height: 24, width: '46%' }} />
          <div className="opp-skel" style={{ height: 16, width: '64%', marginTop: 'var(--sp-3)' }} />
          <div className="opp-gates" style={{ marginTop: 'var(--sp-4)' }}>
            <div className="opp-skel" style={{ height: 64 }} /><div className="opp-skel" style={{ height: 64 }} /><div className="opp-skel" style={{ height: 64 }} /><div className="opp-skel" style={{ height: 64 }} />
          </div>
        </div>
      ))}
      <p className="opp-note">{t('opportunities:states.loading')}{slow ? ` · ${t('opportunities:states.slow')}` : ''}</p>
    </div>
  )
}

/**
 * 空态：一句人话 + 下一步（主 CTA 进手册）+ 次操作（看已排除）。
 * 保存状态如实呈现：0 本保存 = 监控还没开始（标题/正文/按钮都是「去保存」话术）；
 * 已保存过 = 现空态文案，主按钮是中性的「打开手册设置」。
 */
export function OppEmpty({ savedCount, onViewRejected, onOpenSettings, nextClose }: { savedCount: number; onViewRejected: () => void; onOpenSettings: () => void; nextClose: number | null }): JSX.Element {
  const { t } = useTranslation()
  const notStarted = savedCount === 0
  return (
    <div className="opp-panel opp-empty" role="status" data-testid="opp-empty" data-saved-count={savedCount}>
      <h2>{t(notStarted ? 'opportunities:states.notStartedTitle' : 'opportunities:states.emptyTitle')}</h2>
      <p>{t(notStarted ? 'opportunities:states.notStartedBody' : 'opportunities:states.emptyBody')}</p>
      <p className="opp-note" style={{ marginBottom: 'var(--sp-4)' }}>
        {!notStarted && nextClose !== null ? t('opportunities:states.emptyNext', { time: fmtClock(nextClose) }) : ''}
      </p>
      <div className="opp-actions" style={{ justifyContent: 'center', margin: 0 }}>
        <button type="button" className="btn btn-primary" onClick={onOpenSettings} data-testid="opp-empty-cta">
          <IconSliders />{t(notStarted ? 'opportunities:states.emptyCtaNone' : 'opportunities:states.emptyCtaSome')}
        </button>
        <button type="button" className="btn" onClick={onViewRejected}>{t('opportunities:states.viewRejected')}<IconChevronRight /></button>
      </div>
    </div>
  )
}

/** 错误态：原因 + 能重试 + 错误编号 + 最后评估时间 */
export function OppError({ code, lastEvaluatedAt, onRetry }: { code: number; lastEvaluatedAt: number | null; onRetry: () => void }): JSX.Element {
  const { t } = useTranslation()
  return (
    <div className="opp-panel opp-error" role="alert" data-testid="opp-error">
      <IconOff />
      <h2>{t('opportunities:states.errorTitle')}</h2>
      <p>{t('opportunities:states.errorBody', { time: lastEvaluatedAt ? fmtClock(lastEvaluatedAt) : '—' })}</p>
      <div className="opp-actions" style={{ justifyContent: 'center', margin: 0 }}>
        <button type="button" className="btn" onClick={onRetry}>{t('opportunities:states.retry')}</button>
      </div>
      <p className="opp-note" style={{ marginTop: 'var(--sp-3)' }}>{t('opportunities:states.errorCode', { code })}</p>
    </div>
  )
}

/** 满额：新机会只记录、不提醒 */
export function OppFullBanner({ max }: { max: number }): JSX.Element {
  const { t } = useTranslation()
  return <p className="opp-banner" role="status" data-testid="opp-full-banner"><IconLock />{t('opportunities:banner.full', { max })}</p>
}
