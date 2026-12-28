'use client'

import { brand } from '@biance/brand/identity'

import { useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { Arrow } from './Icons'
import { localeMeta, locales, loginUrl, text, type Locale } from '@/lib/site'

const LANG_LABELS: Record<Locale, string> = { en: 'English', zh: '简体中文', 'zh-TW': '繁體中文' }

export function Header({ locale }: { locale: Locale }) {
  const [open, setOpen] = useState(false)
  const headerRef = useRef<HTMLElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const languageRef = useRef<HTMLDetailsElement>(null)
  const pathname = usePathname()
  useEffect(() => {
    const media = window.matchMedia('(min-width: 900px)')
    const closeAtDesktop = (event: MediaQueryListEvent) => { if (event.matches) setOpen(false) }
    media.addEventListener('change', closeAtDesktop)
    return () => media.removeEventListener('change', closeAtDesktop)
  }, [])
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || languageRef.current?.open) return
      setOpen(false)
      toggleRef.current?.focus()
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (!headerRef.current?.contains(target)) setOpen(false)
      if (languageRef.current?.open && !languageRef.current.contains(target)) languageRef.current.open = false
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !languageRef.current?.open) return
      languageRef.current.open = false
      languageRef.current.querySelector('summary')?.focus()
    }
    const onPointerDown = (event: PointerEvent) => {
      if (languageRef.current?.open && !languageRef.current.contains(event.target as Node)) languageRef.current.open = false
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [])
  const swapLocale = (target: Locale) => pathname.replace(/^\/(?:en|zh(?:-TW)?)(?=\/|$)/, `/${target}`)
  // T17 导航精简：会员套餐 / 研究方法 / 研究演示移出顶部导航（页面与路由保留，站内入口在页脚与首页）
  const nav = [['guides', text(locale, 'Field notes', '使用指南', '使用指南')]]
  return <header className="site-header" ref={headerRef}>
    <div className="header-inner">
      <a className="brand-link" href={`/${locale}`} aria-label={brand.name}>
        <span className="brand">
          <img src="/site-assets/mark.svg" width="38" height="38" alt="" />
          <span className="brand-name">{brand.name}<span>{text(locale, 'Price action & strategy research community', '价格行为与策略研究社区', '價格行為與策略研究社區')}</span></span>
        </span>
      </a>
      <button ref={toggleRef} className="menu-toggle" style={{ flexShrink: 0 }} aria-expanded={open} aria-controls="main-navigation" onClick={() => setOpen(!open)} aria-label={text(locale, 'Toggle navigation', '展开或收起导航', '展開或收起導航')}><span /><span /></button>
      <nav id="main-navigation" className={`navigation ${open ? 'is-open' : ''}`} aria-label={text(locale, 'Main navigation', '主导航', '主導航')}>
        <div className="nav-links">{nav.map(([path, label]) => <a key={path} href={`/${locale}/${path}`} aria-current={pathname.startsWith(`/${locale}/${path}`) ? 'page' : undefined} onClick={() => setOpen(false)}>{label}</a>)}</div>
        <div className="nav-actions">
          <details className="lang-menu" ref={languageRef}>
            <summary className="language-switch" aria-label={text(locale, 'Switch language', '切换语言', '切換語言')}>{LANG_LABELS[locale]}<span className="lang-caret" aria-hidden="true">▾</span></summary>
            <div className="lang-options">{locales.filter(item => item !== locale).map(item => <a key={item} href={swapLocale(item)} lang={localeMeta[item].htmlLang} hrefLang={localeMeta[item].htmlLang}>{LANG_LABELS[item]}</a>)}</div>
          </details>
          <a className="login-link" href={loginUrl(locale)}>{text(locale, 'Log in', '已有账号登录', '已有帳號登入')} <Arrow diagonal /></a>
          <a className="button button-small button-outline" href={`/${locale}/contact`}>{text(locale, 'Request access', '申请开通', '申請開通')}</a>
        </div>
      </nav>
    </div>
  </header>
}
