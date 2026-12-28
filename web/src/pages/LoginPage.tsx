import { brand } from '@biance/brand/identity'
import duckMark from '@biance/brand/mark.svg'
import '@biance/brand/tokens.css'
import '../styles/auth-split.css'
import { useEffect, useState, type FocusEvent } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { EyeInvisibleOutlined, EyeOutlined } from '@ant-design/icons'
import { useTranslation } from 'react-i18next'
import { apiErrorMessage, websiteLocale as websiteLocaleOf } from '@biance/shared-ui'
import { useAuth } from '../auth/AuthContext'
import AuthFx from '../components/AuthFx'
import LanguageSwitcher from '../components/LanguageSwitcher'
import Magnet from '../components/fx/Magnet'
import SplitText from '../components/fx/SplitText'
import { pendingAuthReturnTo as authReturnTo, rememberAuthReturn, clearAuthReturn, researchUiMode } from '../research/uiMode'

/** 登录页：左 56% 深色品牌面 + 右 44% 浅色表单（T17 双栏改版，样式见 styles/auth-split.css） */
export default function LoginPage(): JSX.Element {
  const { login } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const { t } = useTranslation('auth')
  const websiteLocale = websiteLocaleOf()
  const from = authReturnTo(location.search, location.state as { from?: string } | null)

  const [username, setUsername] = useState('')
  useEffect(() => { document.title = t('login.pageTitle') }, [t])
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // 失焦校验：离开输入框即提示，不等到提交
  const [fieldError, setFieldError] = useState<{ username?: string; password?: string }>({})
  const [agreed, setAgreed] = useState(false)
  const [showPassword, setShowPassword] = useState(false)

  const validateField = (name: 'username' | 'password', value: string): string | undefined =>
    (name === 'username' ? value.trim() : value) === '' ? t(`login.${name}Required`) : undefined
  const blurField = (name: 'username' | 'password') => (e: FocusEvent<HTMLInputElement>): void => {
    setFieldError((prev) => ({ ...prev, [name]: validateField(name, e.target.value) }))
  }

  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    if (busy) return
    const nextErrors = {
      username: validateField('username', username),
      password: validateField('password', password),
    }
    setFieldError(nextErrors)
    if (nextErrors.username || nextErrors.password) return
    if (!agreed) {
      setError(t('login.agreementRequired'))
      return
    }
    setBusy(true)
    setError('')
    try {
      await login(username.trim(), password)
      clearAuthReturn()
      navigate(from, { replace: true })
    } catch (err) {
      setError(apiErrorMessage(err) || t('login.failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="auth-split">
      {/* 左：深色品牌面（星点/行情背景 + 细同心弧线 + 品牌文案与三个真实数字） */}
      <section className="auth-brand-pane">
        <AuthFx />
        <svg className="auth-brand-arcs" viewBox="0 0 806 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
          <g fill="none" stroke="var(--bv-line)" strokeWidth="1">
            {[160, 260, 360, 470, 590].map((r) => <circle key={r} cx="470" cy="420" r={r} />)}
          </g>
          <circle cx="470" cy="420" r="310" fill="none" stroke="var(--bv-cyan)" opacity="0.22" strokeWidth="1" />
        </svg>
        <div className="auth-brand-inner">
          <span className="auth-brand-mark-wrap">
            <img className="auth-brand-mark" src={duckMark} alt="" width="88" height="88" />
          </span>
          <p className="auth-brand-eyebrow">{t('login.brandEyebrow')}</p>
          <h1 className="auth-brand-title">
            <SplitText text={t('login.brandTitle')} delay={0.14} gradient={['#f5cc58', '#f4e3a7']} />
          </h1>
          <p className="auth-brand-promise">{t('login.brandPromise')}</p>
          <dl className="auth-brand-facts">
            <div><dt>16</dt><dd>{t('login.factSignals')}</dd></div>
            <div><dt>6</dt><dd>{t('login.factCycles')}</dd></div>
            <div><dt>2</dt><dd>{t('login.factManuals')}</dd></div>
          </dl>
        </div>
      </section>

      {/* 右：浅色登录表单面 */}
      <section className="auth-form-pane">
        <div className="auth-lang">
          <LanguageSwitcher />
        </div>
        <div className="auth-pane-head">
          <img src={duckMark} alt="" width="34" height="34" />
          <span className="auth-pane-brand-name">{brand.name}<small>{t('login.brandTitle')}</small></span>
        </div>
        <h2 className="auth-pane-title">{t('login.welcomeBack')}</h2>
        <p className="auth-pane-lead">{t('login.landingLead')}</p>

        <form className="auth-form" noValidate onSubmit={(e) => void submit(e)}>
          <label className="auth-field">
            <span>{t('login.username')}<i className="auth-required" aria-hidden="true">*</i></span>
            <input
              autoComplete="username"
              autoFocus
              aria-required="true"
              aria-invalid={fieldError.username ? true : undefined}
              placeholder={t('login.usernamePlaceholder')}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              onBlur={blurField('username')}
            />
            {fieldError.username && <em className="auth-field-error">{fieldError.username}</em>}
          </label>
          <label className="auth-field">
            <span>{t('login.password')}<i className="auth-required" aria-hidden="true">*</i></span>
            <span className="auth-password-box">
              <input
                autoComplete="current-password"
                aria-required="true"
                aria-invalid={fieldError.password ? true : undefined}
                placeholder={t('login.passwordPlaceholder')}
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onBlur={blurField('password')}
              />
              <button
                type="button"
                className="auth-password-toggle"
                aria-label={showPassword ? t('login.hidePassword') : t('login.showPassword')}
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? <EyeInvisibleOutlined /> : <EyeOutlined />}
              </button>
            </span>
            {fieldError.password && <em className="auth-field-error">{fieldError.password}</em>}
            <span className="auth-field-hint">{t('login.passwordHint')}</span>
          </label>

          <label className="auth-agreement">
            <input type="checkbox" checked={agreed} onChange={(e) => { setAgreed(e.target.checked); if (e.target.checked) setError('') }} />
            <span>{t('login.agreementPre')}<a href={`/${websiteLocale}/about`} onClick={() => rememberAuthReturn(from)}>{t('login.agreementTerms')}</a></span>
          </label>

          {error && <p className="auth-error">{error}</p>}

          <Magnet className="auth-submit-wrap">
            <button className="btn btn-primary auth-submit" disabled={busy} type="submit">
              {busy ? t('login.submitting') : t('login.submit')}
            </button>
          </Magnet>
        </form>

        <div className="auth-foot">
          {t('login.noAccount')}
          <a href={`/${websiteLocale}/contact`} onClick={() => rememberAuthReturn(from)}>{t('login.contactAdmin')}</a>
          <a href={`/${websiteLocale}`} onClick={() => rememberAuthReturn(from)}>{t('login.backToSite')}</a>
          {researchUiMode(location.search) === 'dev' && <Link to={from}>{t('login.backToWorkbench')}</Link>}
        </div>
      </section>
    </div>
  )
}
