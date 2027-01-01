import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { notificationState, openNotificationSettings, requestNotifications } from '../notify'
import type { NotificationPermissionState } from '../notify'
import { IconClose } from './Icons'

function BellIcon({ off }: { off: boolean }): JSX.Element {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
      <path d="M13.7 21a2 2 0 0 1-3.4 0" />
      {off && <line x1="2" y1="2" x2="22" y2="22" />}
    </svg>
  )
}

export default function NotificationButton(): JSX.Element {
  const { t } = useTranslation()
  const [perm, setPerm] = useState<NotificationPermissionState>(notificationState())
  const [busy, setBusy] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)

  useEffect(() => {
    const sync = (): void => setPerm(notificationState())
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('focus', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('focus', sync)
    }
  }, [])

  const label = busy
    ? t('header.notifyBusy')
    : perm === 'granted'
      ? t('header.notifyOn')
      : perm === 'default'
        ? t('header.notifyEnable')
        : perm === 'denied'
          ? t('header.notifyBlocked')
          : t('header.notifyUnsupported')

  return (
    <div className="notification-control">
      <button
        className={`icon-btn ${perm === 'granted' ? 'active' : ''}`}
        title={label}
        aria-label={label}
        disabled={busy || perm === 'unsupported'}
        onClick={() => {
          if (perm === 'denied') {
            void openNotificationSettings().then((opened) => {
              if (!opened) setGuideOpen(true)
            })
            return
          }
          setBusy(true)
          void requestNotifications()
            .then(setPerm)
            .finally(() => setBusy(false))
        }}
      >
        <BellIcon off={perm !== 'granted'} />
      </button>
      {guideOpen && (
        <div className="notification-guide" role="status">
          <span>{t('header.notifyBrowserGuide')}</span>
          <button type="button" className="notification-guide-close" aria-label={t('common:toast.close')} onClick={() => setGuideOpen(false)}><IconClose /></button>
        </div>
      )}
    </div>
  )
}
