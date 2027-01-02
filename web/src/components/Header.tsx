import mark from '@biance/brand/mark.svg'
import { brand } from '@biance/brand/identity'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../auth/AuthContext'
import { useMarket } from '../market/MarketContext'
import { useAi } from '../ai/AiContext'
import { useResearchAccess } from '../membership/access'
import { fmtPct, fmtPrice } from '../utils'
import { currentLocale, websiteLocale } from '../i18n'
import { useTicker } from '../hooks/useTicker'
import { NAV_ITEMS, mainNavItems, type NavItem } from '../nav/registry'
import LanguageSwitcher from './LanguageSwitcher'
import NotificationButton from './NotificationButton'

const QUICK = ['BTCUSDT', 'ETHUSDT', 'BNBUSDT']

export function Logo(): JSX.Element {
  return <img src={mark} width="32" height="32" alt="" aria-hidden="true" />
}

function SoundIcon({ off }: { off: boolean }): JSX.Element {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      {off ? (
        <>
          <line x1="22" y1="9" x2="16" y2="15" />
          <line x1="16" y1="9" x2="22" y2="15" />
        </>
      ) : (
        <>
          <path d="M15.5 8.5a5 5 0 0 1 0 7" />
          <path d="M19 5a10 10 0 0 1 0 14" />
        </>
      )}
    </svg>
  )
}

/** 涨跌配色切换图标：左右两个箭头直接使用当前 --up/--down，所见即当前含义 */
function PaletteIcon(): JSX.Element {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M7 20V6.5M7 6.5 3.8 9.7M7 6.5l3.2 3.2" stroke="var(--up)" />
      <path d="M17 4v13.5m0 0 3.2-3.2M17 17.5l-3.2-3.2" stroke="var(--down)" />
    </svg>
  )
}

function RobotIcon(): JSX.Element {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="4" y="10" width="16" height="10" rx="2.5" />
      <circle cx="9" cy="15" r="1" fill="currentColor" stroke="none" />
      <circle cx="15" cy="15" r="1" fill="currentColor" stroke="none" />
      <path d="M12 10V7" />
      <circle cx="12" cy="5" r="2" />
    </svg>
  )
}

function QuickQuote({ symbol }: { symbol: string }): JSX.Element {
  const { tickers } = useMarket()
  const t = tickers[symbol]
  if (!t) return <span className="quick-quote muted">{symbol.replace('USDT', '')} --</span>
  const up = t.changePct >= 0
  return (
    <span className="quick-quote">
      <span className="qq-sym">{symbol.replace('USDT', '')}</span>
      <span className="mono qq-price">{fmtPrice(t.last)}</span>
      <span className={`qq-chg ${up ? 'up' : 'down'}`}>{fmtPct(t.changePct)}</span>
    </span>
  )
}

const STATUS_LABEL_KEYS: Record<string, string> = {
  connected: 'status.connected',
  connecting: 'status.connecting',
  offline: 'status.offline',
}

function ResearchIcon(): JSX.Element {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="11" cy="11" r="6" />
      <path d="m20 20-4.8-4.8" />
    </svg>
  )
}

function LogoutIcon(): JSX.Element {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <polyline points="16 17 21 12 16 7" />
      <line x1="21" y1="12" x2="9" y2="12" />
    </svg>
  )
}

export default function Header(): JSX.Element {
  const { status, soundOn, toggleSound, upColor, toggleUpColor } = useMarket()
  const ai = useAi()
  const { user, logout } = useAuth()
  const researchAccess = useResearchAccess()
  const navigate = useNavigate()
  const { t, i18n } = useTranslation()
  const navEntries = useMemo(() => mainNavItems(researchAccess), [researchAccess])
  const [now, setNow] = useState<Date>(() => new Date())
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [navMoreOpen, setNavMoreOpen] = useState(false)
  const navMoreRef = useRef<HTMLDivElement | null>(null)
  // 折叠测量：放得下几个 tab 就显示几个，其余收进下拉（按钮用首个被收起的标签名）
  const headerRef = useRef<HTMLElement | null>(null)
  const brandRef = useRef<HTMLDivElement | null>(null)
  const rightRef = useRef<HTMLDivElement | null>(null)
  const navItemRefs = useRef<(HTMLAnchorElement | null)[]>([])
  const navItemWidths = useRef<Map<string, number>>(new Map())
  const [fitCount, setFitCount] = useState<number>(Number.POSITIVE_INFINITY)

  // 顶栏时钟（每秒）：useTicker 自调度，卸载即 stop()
  useTicker(() => setNow(new Date()), 1000)

  // 下拉菜单：点击外部 / Escape 关闭
  useEffect(() => {
    if (!menuOpen) return undefined
    const onDoc = (e: MouseEvent): void => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  // 导航折叠下拉：与用户菜单同款交互（点击外部 / Escape 关闭）
  useEffect(() => {
    if (!navMoreOpen) return undefined
    const onDoc = (e: MouseEvent): void => {
      if (!navMoreRef.current?.contains(e.target as Node)) setNavMoreOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setNavMoreOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [navMoreOpen])

  // 折叠测量：宽度缓存只取自然宽（offsetWidth>0 时采样），隐藏项不污染缓存
  const measureNav = (): void => {
    const header = headerRef.current
    if (!header) return
    navEntries.forEach((item, i) => {
      const el = navItemRefs.current[i]
      if (el && el.offsetWidth > 0) navItemWidths.current.set(item.id, el.offsetWidth)
    })
    const brand = brandRef.current?.offsetWidth ?? 0
    const right = rightRef.current?.offsetWidth ?? 0
    const avail = header.clientWidth - brand - right - 96 // flex gap + 滚动条往返滞回余量
    const MORE_W = 96 // 折叠按钮（首个隐藏标签名 + caret）估宽
    const total = navEntries.length
    let acc = 0
    let fit = 0
    for (let i = 0; i < total; i += 1) {
      const w = navItemWidths.current.get(navEntries[i].id) ?? 0
      const reserve = i < total - 1 ? MORE_W : 0 // 还有剩余项就需要按钮
      if (acc + w + reserve <= avail) {
        acc += w
        fit = i + 1
      } else {
        break
      }
    }
    // 一项都放不下也至少保住第一项（按钮贴邻，header ≤980 有横向滚动兜底）
    setFitCount(Math.max(fit, total > 0 ? 1 : 0))
  }
  useLayoutEffect(() => {
    measureNav()
    const header = headerRef.current
    if (!header) return undefined
    const ro = new ResizeObserver(() => measureNav())
    ro.observe(header)
    window.addEventListener('resize', measureNav)
    void document.fonts?.ready.then(() => measureNav())
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', measureNav)
    }
  })

  // 官网外链：官网独立部署于线上域名（2026-12-29 用户拍板），按语言指向对应路径
  const websiteHref = `https://duckstrat.com/${websiteLocale()}`

  // 折叠结果：fitCount 之前的内联显示，之后的进下拉（按钮文字 = 首个被收起的标签名）
  const visibleCount = Math.min(fitCount, navEntries.length)
  const overflowItems = navEntries.slice(visibleCount)
  const i18nLang = i18n.language
  useEffect(() => {
    measureNav()
    // 语言切换后标签宽度变化，需要重测（measureNav 闭包取当前 navEntries）
  }, [i18nLang])

  const statusLabel = STATUS_LABEL_KEYS[status] ? t(STATUS_LABEL_KEYS[status]) : status

  return (
      <header className="header" ref={headerRef}>
        <div className="brand" ref={brandRef}>
        <Logo />
        <div className="brand-text">
          <span className="brand-name">{brand.name}</span>
          <span className="brand-sub">{t('brand.sub')}</span>
        </div>
      </div>

      {/* 主导航：放得下几个显示几个（registry 顺序即重要度），放不下的收进下拉；
          下拉按钮文字直接用首个被收起的功能名，单一数据源 web/src/nav/registry.ts */}
      <nav className="nav" ref={navMoreRef}>
        {navEntries.map((item: NavItem, index: number) => {
          const cut = index >= visibleCount
          const cls = `nav-item${cut ? ' nav-cut' : ''}`
          return item.external ? (
            <a
              key={item.id}
              ref={(el) => { navItemRefs.current[index] = el }}
              className={cls}
              href={websiteHref}
            >
              {t(item.labelKey)}
            </a>
          ) : (
            <NavLink
              key={item.id}
              ref={(el) => { navItemRefs.current[index] = el }}
              to={item.to}
              end={item.id === 'dashboard'}
              className={({ isActive }) => `${cls}${isActive ? ' on' : ''}`}
            >
              {t(item.labelKey)}
            </NavLink>
          )
        })}
        {overflowItems.length > 0 && (
          <div className={`nav-more ${navMoreOpen ? 'open' : ''}`}>
            <button
              className="nav-more-btn"
              aria-haspopup="menu"
              aria-expanded={navMoreOpen}
              onClick={() => setNavMoreOpen((v) => !v)}
            >
              {t(overflowItems[0].labelKey)}
              <span className="nav-more-caret" aria-hidden="true" />
            </button>
            <div className="nav-more-panel" role="menu">
              {overflowItems.map((item: NavItem) =>
                item.external ? (
                  <a key={item.id} className="menu-item" role="menuitem" href={websiteHref} onClick={() => setNavMoreOpen(false)}>
                    {t(item.labelKey)}
                  </a>
                ) : (
                  <NavLink
                    key={item.id}
                    to={item.to}
                    end={item.id === 'dashboard'}
                    className={({ isActive }) => `menu-item${isActive ? ' on' : ''}`}
                    role="menuitem"
                    onClick={() => setNavMoreOpen(false)}
                  >
                    {t(item.labelKey)}
                  </NavLink>
                ),
              )}
            </div>
          </div>
        )}
      </nav>

      <div className="header-right" ref={rightRef}>
        <div className="quick-quotes">
          {QUICK.map((s) => (
            <QuickQuote key={s} symbol={s} />
          ))}
        </div>
        <span className={`conn ${status}`} title={statusLabel}>
          <i className="conn-dot" />
          {statusLabel}
        </span>
        <NotificationButton />
        <button
          className={`icon-btn ${soundOn ? 'active' : ''}`}
          title={soundOn ? t('header.soundOn') : t('header.soundOff')}
          aria-label={soundOn ? t('header.soundOn') : t('header.soundOff')}
          onClick={toggleSound}
        >
          <SoundIcon off={!soundOn} />
        </button>
        <LanguageSwitcher />
        {user && (
          <div className={`user-menu ${menuOpen ? 'open' : ''}`} ref={menuRef}>
            <button
              className="user-chip"
              title={user.role === 'superadmin' ? t('header.roleSuper') : t('header.roleUser')}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
            >
              <i className={`user-role-dot ${user.role}`} />
              <span className="user-name">{user.username}</span>
              {user.role === 'superadmin' && <em className="user-role-tag">{t('header.superTag')}</em>}
              <svg
                className="caret"
                width="10"
                height="10"
                viewBox="0 0 12 12"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d="M2.5 4.5 6 8l3.5-3.5" />
              </svg>
            </button>
            {menuOpen && (
              <div className="user-menu-panel" role="menu">
                {/* 研究终端不在主导航（终端导航决策），入口收敛到用户菜单；会员能力，未开通不显示 */}
                {NAV_ITEMS.filter((item) => item.id === 'research' && item.visible!(researchAccess)).map((item) => (
                  <button
                    key={item.id}
                    className="menu-item"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false)
                      navigate(item.to)
                    }}
                  >
                    <ResearchIcon />
                    <span>{t(item.labelKey)}</span>
                  </button>
                ))}
                {/* 管理入口已随 admin 域名隔离全部移入 admin.duckstrat.com 独立域名（主域名 /admin 双层 404） */}
                {ai.status.configured && (
                  <button
                    className="menu-item"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false)
                      ai.showRobot()
                      ai.setChatOpen(true)
                    }}
                  >
                    <RobotIcon />
                    <span>{t('header.aiAssistant')}</span>
                    <em className="menu-hint">{ai.robotVisible ? t('header.aiChatting') : t('header.aiSummon')}</em>
                  </button>
                )}
                <div className="menu-sep" />
                <button className="menu-item" role="menuitem" onClick={toggleUpColor}>
                  <PaletteIcon />
                  <span>{t('header.upColor')}</span>
                  <em className="menu-hint">{upColor === 'green' ? t('header.upColorGreen') : t('header.upColorRed')}</em>
                </button>
                <button
                  className="menu-item danger"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false)
                    void logout().then(() => navigate('/login', { replace: true }))
                  }}
                >
                  <LogoutIcon />
                  <span>{t('header.logout')}</span>
                </button>
              </div>
            )}
          </div>
        )}
        <span className="clock mono">{now.toLocaleTimeString(currentLocale(), { hour12: false })}</span>
      </div>
    </header>
  )
}
