import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  PlaybookParamsSchema, PlaybookSettingsSchema,
  type PlaybookId, type PlaybookSettings,
} from 'biance-vision-brooks'
import { MiniMarkdown } from '@biance/shared-ui'
import { useLayerFocus } from '../hooks/useLayerFocus'
import { IconBook, IconCheck, IconClose, IconRefresh } from '../components/Icons'
import { usePlaybookSettings, isSaved, type StoredSettings } from './usePlaybookSettings'
import './playbook-drawer.css'

/**
 * T14 交易手册抽屉（两页共用）：`<PlaybookDrawer open playbookId onClose />` 自包含。
 * - 只读区全部从 GET /opportunities/playbooks 返回的手册定义渲染（= shared PLAYBOOKS 单一来源），不手写第二份数值。
 * - 可编辑区以契约 PlaybookSettingsSchema 为最终校验（提交前 safeParse，与 server 同源）；
 *   表单红线（必填红星/失焦校验/人话提示/提交汇总并聚焦第一错）在 UI 层收窄：
 *   腿阈值 50–200%、保本上限 50–70%、单档投入 0.5–1%（契约层更宽，见 docs/trading-opportunities-plan.md T14）。
 * - Escape 关闭 / 焦点约束 / 返回焦点沿用工作台抽屉的 useLayerFocus。
 */

/** UI 收窄范围（T14 验收值），契约层 PlaybookSettingsSchema 仍是保存的最终闸门 */
const LEG_PCT_RANGE = { min: 50, max: 200 }
const BE_PCT_RANGE = { min: 50, max: 70 }
const STAKE_PCT_RANGE = { min: 0.5, max: 1 }

/** V1 候选交易对（原型固定四只主流对；选择 ≥1） */
const SYMBOL_CHOICES = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT'] as const

type FieldKey = 'symbols' | 'leg' | 'hold' | 'maxPerDay' | 'breakeven' | 'funds' | 'stakeMin' | 'stakeMax'

/** 表单草稿：数字输入一律字符串（失焦时才解析校验），百分比字段以「%」为单位显示、保存时折算回契约单位 */
interface Draft {
  enabled: boolean
  symbols: string[]
  leg: string
  hold: string
  maxPerDay: string
  breakeven: string
  funds: string
  stakeMin: string
  stakeMax: string
}

const pctOf = (fraction: number): string => String(Number((fraction * 100).toFixed(4)))

function draftOf(row: StoredSettings): Draft {
  return {
    enabled: row.enabled,
    symbols: [...row.symbols],
    leg: String(row.params.legMaxPct),
    hold: String(row.params.holdBars),
    maxPerDay: String(row.params.maxPerDay),
    breakeven: pctOf(row.params.maxBreakevenRate),
    funds: String(row.params.funds),
    stakeMin: pctOf(row.params.stakePct[0]),
    stakeMax: pctOf(row.params.stakePct[1]),
  }
}

/** 草稿 → 契约设置；riskPct/stepSize/timezone 不在抽屉表单内，按服务端现值透传 */
function buildSettings(id: PlaybookId, base: StoredSettings, draft: Draft): PlaybookSettings {
  return {
    playbookId: id,
    enabled: draft.enabled,
    marketType: base.marketType,
    symbols: draft.symbols,
    params: {
      legMaxPct: Number(draft.leg),
      maxPerDay: Number(draft.maxPerDay),
      funds: Number(draft.funds),
      riskPct: base.params.riskPct,
      stakePct: [Number(draft.stakeMin) / 100, Number(draft.stakeMax) / 100],
      stepSize: base.params.stepSize,
      holdBars: Number(draft.hold),
      maxBreakevenRate: Number(draft.breakeven) / 100,
      timezone: base.params.timezone,
    },
  }
}

/** 契约层整数边界（以 schema 为准：holdBars 1–6 / maxPerDay 1–10 从 schema 读出） */
const HOLD_RANGE = {
  min: PlaybookParamsSchema.shape.holdBars.minValue ?? 1,
  max: PlaybookParamsSchema.shape.holdBars.maxValue ?? 6,
}
const MAX_PER_DAY_RANGE = {
  min: PlaybookParamsSchema.shape.maxPerDay.minValue ?? 1,
  max: PlaybookParamsSchema.shape.maxPerDay.maxValue ?? 10,
}

export interface PlaybookDrawerProps {
  open: boolean
  /** 打开时定位的手册 tab；缺省为事件合约 */
  playbookId?: PlaybookId
  onClose: () => void
  /** 任一本手册保存成功后回调（抽屉设置与页面级 usePlaybookSettings 是两个实例，页面靠它同步状态行/纪律栏） */
  onSaved?: () => void
}

export default function PlaybookDrawer({ open, playbookId, onClose, onSaved }: PlaybookDrawerProps): JSX.Element | null {
  const { t } = useTranslation()
  const { bookIds, definitions, settings, loadError, save, reset } = usePlaybookSettings(open)
  const rootRef = useRef<HTMLElement>(null)
  const inputRefs = useRef<Partial<Record<FieldKey, HTMLInputElement | null>>>({})
  const chipsRef = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState<PlaybookId>(playbookId ?? 'event-contract')
  const [drafts, setDrafts] = useState<Partial<Record<PlaybookId, Draft>>>({})
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({})
  const [notice, setNotice] = useState('')
  /** 保存成功后另一本仍未保存的提示（存另一本 id；一键切换后清除） */
  const [otherHint, setOtherHint] = useState<PlaybookId | null>(null)
  const [summary, setSummary] = useState('')
  const [saving, setSaving] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [docOpen, setDocOpen] = useState(false)

  useLayerFocus(rootRef, open, true, onClose)

  useEffect(() => {
    if (open && playbookId) setActive(playbookId)
  }, [open, playbookId])

  // 手册列表是动态的：定位的 tab 不在已发布列表里时落到第一本
  useEffect(() => {
    if (open && bookIds.length > 0 && !bookIds.includes(active)) setActive(bookIds[0]!)
  }, [open, bookIds, active])

  // 首次拿到设置时按手册回填草稿（保存/恢复默认后的服务端回值单独覆写）
  useEffect(() => {
    if (!open) return
    setDrafts((prev) => {
      const next = { ...prev }
      for (const id of bookIds) {
        const row = settings[id]
        if (row && !next[id]) next[id] = draftOf(row)
      }
      return next
    })
  }, [open, bookIds, settings])

  /** tab 标题：内置两本走词典；动态手册用手册名（admin 发布时命名） */
  const tabLabel = (id: PlaybookId): string =>
    id === 'event-contract'
      ? t('opportunities:drawer.tabEvent')
      : id === 'perpetual'
        ? t('opportunities:drawer.tabPerp')
        : definitions[id]?.name ?? id

  const def = definitions[active]
  const row = settings[active]
  const draft = drafts[active]
  const busy = saving || resetting

  const visibleFields = useMemo((): FieldKey[] => {
    const fields: FieldKey[] = ['symbols', 'leg']
    if (def?.rules.some((rule) => rule.grade === 'state')) fields.push('hold')
    fields.push('maxPerDay')
    if (def?.breakevenMaxRate !== null && def?.breakevenMaxRate !== undefined) fields.push('breakeven')
    fields.push('funds', 'stakeMin', 'stakeMax')
    return fields
  }, [def])

  const parseNum = (raw: string): number | null => {
    const text = raw.trim()
    if (!text) return null
    const n = Number(text)
    return Number.isFinite(n) ? n : Number.NaN
  }

  const checkRange = (raw: string, min: number, max: number, key: string, integer = false): string | null => {
    const n = parseNum(raw)
    if (n === null) return t('opportunities:drawer.error.required')
    if (Number.isNaN(n)) return t('opportunities:drawer.error.notNumber')
    if (integer && !Number.isInteger(n)) return t('opportunities:drawer.error.notInteger')
    return n >= min && n <= max ? null : t(key, { min, max })
  }

  const fieldError = (field: FieldKey, d: Draft): string | null => {
    switch (field) {
      case 'symbols':
        return d.symbols.length > 0 ? null : t('opportunities:drawer.error.symbols')
      case 'leg':
        return checkRange(d.leg, LEG_PCT_RANGE.min, LEG_PCT_RANGE.max, 'opportunities:drawer.error.legRange')
      case 'hold':
        return checkRange(d.hold, HOLD_RANGE.min, HOLD_RANGE.max, 'opportunities:drawer.error.holdRange', true)
      case 'maxPerDay':
        return checkRange(d.maxPerDay, MAX_PER_DAY_RANGE.min, MAX_PER_DAY_RANGE.max, 'opportunities:drawer.error.maxPerDayRange', true)
      case 'breakeven':
        return checkRange(d.breakeven, BE_PCT_RANGE.min, BE_PCT_RANGE.max, 'opportunities:drawer.error.beRange')
      case 'funds': {
        const n = parseNum(d.funds)
        if (n === null) return t('opportunities:drawer.error.required')
        if (Number.isNaN(n)) return t('opportunities:drawer.error.notNumber')
        return n > 0 ? null : t('opportunities:drawer.error.funds')
      }
      case 'stakeMin':
        return checkRange(d.stakeMin, STAKE_PCT_RANGE.min, STAKE_PCT_RANGE.max, 'opportunities:drawer.error.stakeRange')
      case 'stakeMax': {
        const base = checkRange(d.stakeMax, STAKE_PCT_RANGE.min, STAKE_PCT_RANGE.max, 'opportunities:drawer.error.stakeRange')
        if (base) return base
        const min = parseNum(d.stakeMin)
        const max = parseNum(d.stakeMax)
        return min !== null && !Number.isNaN(min) && max !== null && !Number.isNaN(max) && max < min
          ? t('opportunities:drawer.error.stakeOrder')
          : null
      }
    }
  }

  const setDraftField = (field: Exclude<FieldKey, 'symbols'>, value: string): void => {
    setDrafts((prev) => ({ ...prev, [active]: { ...prev[active]!, [field]: value } }))
    setErrors((prev) => ({ ...prev, [field]: undefined }))
    setNotice('')
    setSummary('')
  }

  const toggleSymbol = (symbol: string): void => {
    setDrafts((prev) => {
      const current = prev[active]!
      const symbols = current.symbols.includes(symbol)
        ? current.symbols.filter((s) => s !== symbol)
        : [...current.symbols, symbol]
      return { ...prev, [active]: { ...current, symbols } }
    })
    setErrors((prev) => ({ ...prev, symbols: undefined }))
    setNotice('')
    setSummary('')
  }

  /** 失焦校验：单个字段 + 投入上下限的顺序检查 */
  const validateField = (field: FieldKey): void => {
    if (!draft) return
    const message = fieldError(field, draft)
    setErrors((prev) => ({ ...prev, [field]: message ?? undefined }))
    if ((field === 'stakeMin' || field === 'stakeMax') && !message) {
      const order = fieldError('stakeMax', draft)
      setErrors((prev) => ({ ...prev, stakeMax: order ?? undefined }))
    }
  }

  const validateAll = (d: Draft): Partial<Record<FieldKey, string>> => {
    const found: Partial<Record<FieldKey, string>> = {}
    for (const field of visibleFields) {
      const message = fieldError(field, d)
      if (message) found[field] = message
    }
    return found
  }

  /** 向导分步：Step1 是交易对与持仓 K 线数（渲染在信号区），Step2 是其余可编辑字段，Step3 摘要+保存 */
  const stepFields = (s: 1 | 2 | 3): FieldKey[] =>
    s === 1
      ? visibleFields.filter((field) => field === 'symbols' || field === 'hold')
      : s === 2
        ? visibleFields.filter((field) => field !== 'symbols' && field !== 'hold')
        : []

  const goNext = (): void => {
    if (!draft) return
    const found: Partial<Record<FieldKey, string>> = {}
    for (const field of stepFields(step)) {
      const message = fieldError(field, draft)
      if (message) found[field] = message
    }
    if (Object.keys(found).length > 0) {
      setErrors((prev) => ({ ...prev, ...found }))
      setSummary(t('opportunities:drawer.error.summary', { count: Object.keys(found).length }))
      focusFirstError(found)
      return
    }
    setSummary('')
    setNotice('')
    setStep((s) => (s === 2 ? 3 : 2))
  }

  const goBack = (): void => {
    setSummary('')
    setNotice('')
    setStep((s) => (s === 3 ? 2 : 1))
  }

  const focusFirstError = (found: Partial<Record<FieldKey, string>>): void => {
    const first = visibleFields.find((field) => found[field])
    if (!first) return
    if (first === 'symbols') chipsRef.current?.focus()
    else inputRefs.current[first]?.focus()
  }

  const switchTab = (id: PlaybookId): void => {
    if (id === active) return
    setActive(id)
    setErrors({})
    setNotice('')
    setOtherHint(null)
    setSummary('')
    setStep(1)
  }

  const onSave = async (): Promise<void> => {
    if (!draft || !row || !def || busy) return
    const found = validateAll(draft)
    if (Object.keys(found).length > 0) {
      setErrors(found)
      setSummary(t('opportunities:drawer.error.summary', { count: Object.keys(found).length }))
      focusFirstError(found)
      return
    }
    const payload = buildSettings(active, row, draft)
    const gate = PlaybookSettingsSchema.safeParse(payload)
    if (!gate.success) {
      setSummary(t('opportunities:drawer.error.contract'))
      return
    }
    setSaving(true)
    setNotice('')
    setSummary('')
    try {
      const saved = await save(active, gate.data)
      setDrafts((prev) => ({ ...prev, [active]: draftOf(saved) }))
      setNotice(t('opportunities:drawer.saved'))
      // 其余手册未保存 = 还未开始监控（worker 只评估已保存的手册），如实提示并可一键切过去
      const otherId = bookIds.find((id) => id !== active && !isSaved(settings[id])) ?? null
      setOtherHint(otherId)
      onSaved?.()
    } catch {
      setSummary(t('opportunities:drawer.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  const onReset = async (): Promise<void> => {
    if (!row || busy) return
    setResetting(true)
    setNotice('')
    setSummary('')
    try {
      const defaults = await reset(active)
      setDrafts((prev) => ({ ...prev, [active]: draftOf(defaults) }))
      setErrors({})
      setNotice(t('opportunities:drawer.resetDone'))
    } catch {
      setSummary(t('opportunities:drawer.saveFailed'))
    } finally {
      setResetting(false)
    }
  }

  // ---- 只读区全部由手册定义派生（无第二份字面量） ----
  const signalRows = useMemo(() => {
    if (!def) return []
    const rows: { interval: string; signals: string[]; targets: string[]; state: boolean }[] = []
    for (const rule of def.rules) {
      let bucket = rows.find((r) => r.interval === rule.interval)
      if (!bucket) {
        bucket = { interval: rule.interval, signals: [], targets: [], state: false }
        rows.push(bucket)
      }
      if (rule.grade === 'state') {
        bucket.state = true
        if (!bucket.targets.includes(rule.horizon)) bucket.targets.push(rule.horizon)
        continue
      }
      const prefix = rule.requiresTrend ? `${t('opportunities:drawer.signalTrendPrefix')} ` : ''
      for (const kind of rule.kinds) {
        const name = prefix + t(`opportunities:drawer.signal.${kind}`)
        if (!bucket.signals.includes(name)) bucket.signals.push(name)
      }
      if (!bucket.targets.includes(rule.horizon)) bucket.targets.push(rule.horizon)
    }
    return rows
  }, [def, t])

  const mappingRows = useMemo(() => {
    if (!def) return []
    const byHigher = new Map<string, string[]>()
    for (const rule of def.rules) {
      if (rule.grade === 'state') continue
      const tiers = byHigher.get(rule.higher) ?? []
      if (!tiers.includes(rule.horizon)) tiers.push(rule.horizon)
      byHigher.set(rule.higher, tiers)
    }
    return [...byHigher.entries()].map(([higher, tiers]) => t('opportunities:drawer.mappingRow', {
      tiers: tiers.map((h) => t(`opportunities:drawer.horizon.${h}`)).join(' / '),
      higher: t(`opportunities:drawer.intervalName.${higher}`),
    }))
  }, [def, t])

  if (!open) return null

  const Row = (props: { label: string; value: string; tone?: 'on' | 'fixed' | 'muted' }): JSX.Element => (
    <li className="pbd-row">
      <span>{props.label}</span>
      <span className={`pbd-value${props.tone ? ` is-${props.tone}` : ''}`}>{props.value}</span>
    </li>
  )

  const numberField = (field: Exclude<FieldKey, 'symbols'>, label: string, hint?: string): JSX.Element => (
    <div className="pbd-field">
      <label className="pbd-label" htmlFor={`pbd-${field}`}>
        {label}
        <span className="pbd-req" aria-hidden="true">*</span>
      </label>
      <input
        id={`pbd-${field}`}
        ref={(el) => { inputRefs.current[field] = el }}
        className={`pbd-input${errors[field] ? ' is-invalid' : ''}`}
        inputMode="decimal"
        autoComplete="off"
        value={draft![field]}
        aria-describedby={hint ? `pbd-${field}-hint` : undefined}
        aria-invalid={errors[field] ? true : undefined}
        onChange={(e) => setDraftField(field, e.target.value)}
        onBlur={() => validateField(field)}
      />
      {hint && <span id={`pbd-${field}-hint`} className="pbd-hint">{hint}</span>}
      {errors[field] && <span className="pbd-err" role="alert">{errors[field]}</span>}
    </div>
  )

  return (
    <div className="pbd-shade" onClick={onClose}>
      <aside
        ref={rootRef}
        tabIndex={-1}
        className="pbd"
        role="dialog"
        aria-modal="true"
        aria-labelledby="pbd-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="pbd-head">
          <div>
            <div className="pbd-titlebar">
              <IconBook className="pbd-ico" />
              <h2 id="pbd-title">{t('opportunities:drawer.title')}</h2>
            </div>
            <p className="pbd-sub" data-testid="pbd-sub">
              {isSaved(row) ? t('opportunities:drawer.subtitleSaved') : t('opportunities:drawer.subtitleUnsaved')}
              {def?.docMd && (
                <>
                  {' · '}
                  <button type="button" className="pbd-link" onClick={() => setDocOpen(true)}>
                    {t('opportunities:drawer.docView')}
                  </button>
                </>
              )}
            </p>
          </div>
          <button type="button" className="pbd-close" aria-label={t('opportunities:drawer.close')} onClick={onClose}><IconClose /></button>
        </header>

        <nav className="pbd-steps" aria-label={t('opportunities:drawer.stepsLabel')}>
          {[1, 2, 3].map((n) => (
            <button
              key={n}
              type="button"
              className={`pbd-step${step === n ? ' is-active' : ''}${step > n ? ' is-done' : ''}`}
              aria-current={step === n ? 'step' : undefined}
              onClick={() => { if (step > n) goBack() }}
              disabled={step < n}
            >
              <span className="pbd-stepnum" aria-hidden="true">{step > n ? <IconCheck /> : n}</span>
              <span className="pbd-steplabel">{t(`opportunities:drawer.step${n}Title`)}</span>
            </button>
          ))}
        </nav>

        <div className="pbd-tabs" role="tablist" aria-label={t('opportunities:drawer.title')}>
          {bookIds.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              className="pbd-tab"
              id={`pbd-tab-${id}`}
              aria-selected={active === id}
              aria-controls={`pbd-panel-${id}`}
              onClick={() => switchTab(id)}
            >
              <span className="pbd-tablabel">{tabLabel(id)}</span>
              {!isSaved(settings[id]) && <span className="pbd-flag">{t('opportunities:drawer.tabUnsaved')}</span>}
            </button>
          ))}
        </div>

        <div className="pbd-body" id={`pbd-panel-${active}`} role="tabpanel" aria-labelledby={`pbd-tab-${active}`}>
          {loadError && <p className="err-text" role="alert">{t('opportunities:drawer.loadFailed')}</p>}
          {!loadError && (!def || !row || !draft) && <p className="pbd-loading">{t('opportunities:drawer.loading')}</p>}
          {!loadError && def && row && draft && step === 1 && (
            <p className="pbd-stepdesc">{t('opportunities:drawer.step1Desc')}</p>
          )}
          {!loadError && def && row && draft && step === 2 && (
            <p className="pbd-stepdesc">{t('opportunities:drawer.step2Desc')}</p>
          )}
          {!loadError && def && row && draft && step === 3 && (
            <p className="pbd-stepdesc">{t('opportunities:drawer.step3Desc')}</p>
          )}
          {!loadError && def && row && draft && step === 1 && (
            <>
              <section className="pbd-sect">
                <h3>{t('opportunities:drawer.sectScope')}</h3>
                <label className="pbd-check">
                  <input
                    type="checkbox"
                    checked={draft.enabled}
                    onChange={(e) => setDrafts((prev) => ({ ...prev, [active]: { ...prev[active]!, enabled: e.target.checked } }))}
                  />
                  {t('opportunities:drawer.enabledLabel')}
                </label>
                <div className="pbd-field">
                  <span className="pbd-label" id="pbd-symbols-label">
                    {t('opportunities:drawer.symbolsLabel')}
                    <span className="pbd-req" aria-hidden="true">*</span>
                  </span>
                  <div
                    ref={chipsRef}
                    tabIndex={-1}
                    className="pbd-chips"
                    role="group"
                    aria-labelledby="pbd-symbols-label"
                  >
                    {SYMBOL_CHOICES.map((symbol) => (
                      <button
                        key={symbol}
                        type="button"
                        className={`pbd-chip${draft.symbols.includes(symbol) ? ' is-on' : ''}`}
                        aria-pressed={draft.symbols.includes(symbol)}
                        onClick={() => toggleSymbol(symbol)}
                      >
                        {symbol}
                      </button>
                    ))}
                  </div>
                  <span className="pbd-hint">{t('opportunities:drawer.symbolsHint')}</span>
                  {errors.symbols && <span className="pbd-err" role="alert">{errors.symbols}</span>}
                </div>
                <ul className="pbd-rows">
                  <Row label={t('opportunities:drawer.swingKLabel')} value={t('opportunities:drawer.swingKValue', { k: def.swingK })} tone="fixed" />
                  <Row label={t('opportunities:drawer.closeOnlyLabel')} value={t('opportunities:drawer.fixedOn')} tone="on" />
                </ul>
              </section>

              <section className="pbd-sect">
                <h3>{t('opportunities:drawer.sectSignals')}</h3>
                <p className="pbd-note">{t('opportunities:drawer.signalsNote')}</p>
                <ul className="pbd-rows">
                  {signalRows.map((bucket) => (
                    <li key={bucket.interval} className="pbd-row">
                      <span className="pbd-mono">{bucket.interval}</span>
                      <span className="pbd-rule">
                        {t('opportunities:drawer.ruleLine', {
                          signals: bucket.state
                            ? t('opportunities:drawer.signalAlwaysIn')
                            : bucket.signals.join(' · '),
                          targets: bucket.targets.map((h) => t(`opportunities:drawer.horizon.${h}`)).join(' / '),
                        })}
                      </span>
                    </li>
                  ))}
                </ul>
                {def.rules.some((rule) => rule.grade === 'state') && numberField(
                  'hold',
                  t('opportunities:drawer.holdLabel'),
                  t('opportunities:drawer.holdHint', { n: def.holdBars }),
                )}
              </section>
            </>
          )}
          {!loadError && def && row && draft && step === 2 && (
            <>
              <section className="pbd-sect">
                <h3>{t('opportunities:drawer.sectVetoes')}</h3>
                <p className="pbd-note">{t('opportunities:drawer.vetoesLead')}</p>
                <ul className="pbd-rows">
                  <Row label={t('opportunities:drawer.vetoBarbwire')} value={t('opportunities:drawer.on')} tone="on" />
                  <Row label={t('opportunities:drawer.vetoWhipsaw')} value={t('opportunities:drawer.on')} tone="on" />
                  <Row label={t('opportunities:drawer.vetoLowQuality')} value={t('opportunities:drawer.on')} tone="on" />
                </ul>
                {numberField(
                  'leg',
                  t('opportunities:drawer.legLabel'),
                  t('opportunities:drawer.legHintGeneric', { n: def.legMaxPct }),
                )}
              </section>

              <section className="pbd-sect">
                <h3>{t('opportunities:drawer.sectAlignment')}</h3>
                <ul className="pbd-rows">
                  <Row label={t('opportunities:drawer.alignLabel')} value={t('opportunities:drawer.on')} tone="on" />
                  {mappingRows.map((line) => (
                    <Row key={line} label={line} value={t('opportunities:drawer.fixedOn')} tone="fixed" />
                  ))}
                </ul>
              </section>

              <section className="pbd-sect">
                <h3>{t('opportunities:drawer.sectWindowGate')}</h3>
                <ul className="pbd-rows">
                  <Row
                    label={t('opportunities:drawer.windowLabel')}
                    value={def.validity.kind === 'window'
                      ? t('opportunities:drawer.windowFixed', { minutes: def.validity.seconds / 60 })
                      : t('opportunities:drawer.noWindow')}
                    tone="fixed"
                  />
                  {def.breakevenMaxRate === null && (
                    <Row label={t('opportunities:drawer.beLabel')} value={t('opportunities:drawer.beNotApplicable')} tone="fixed" />
                  )}
                </ul>
                <div className="pbd-grid2">
                  {def.breakevenMaxRate !== null && numberField(
                    'breakeven',
                    t('opportunities:drawer.beLabel'),
                    t('opportunities:drawer.beHint', { n: pctOf(def.breakevenMaxRate) }),
                  )}
                  {numberField('funds', t('opportunities:drawer.fundsLabel'))}
                </div>
                <div className="pbd-grid2">
                  {numberField('stakeMin', t('opportunities:drawer.stakeMinLabel'), t('opportunities:drawer.stakeHint', { min: STAKE_PCT_RANGE.min, max: STAKE_PCT_RANGE.max }))}
                  {numberField('stakeMax', t('opportunities:drawer.stakeMaxLabel'))}
                </div>
              </section>

              <section className="pbd-sect">
                <h3>{t('opportunities:drawer.sectDiscipline')}</h3>
                {numberField(
                  'maxPerDay',
                  t('opportunities:drawer.maxPerDayLabel'),
                  t('opportunities:drawer.maxPerDayHint', { min: MAX_PER_DAY_RANGE.min, max: MAX_PER_DAY_RANGE.max }),
                )}
                <ul className="pbd-rows">
                  <Row label={t('opportunities:drawer.onePerTier')} value={t('opportunities:drawer.on')} tone="on" />
                  <Row label={t('opportunities:drawer.fiveMOnlyTen')} value={t('opportunities:drawer.fixedOn')} tone="fixed" />
                </ul>
              </section>
            </>
          )}
          {!loadError && def && row && draft && step === 3 && (
            <>
              <section className="pbd-sect pbd-summary">
                <h3>{t('opportunities:drawer.summaryTitle')}</h3>
                <ul className="pbd-rows">
                  <Row label={t('opportunities:drawer.symbolsLabel')} value={draft.symbols.join(' · ') || '—'} />
                  <Row label={t('opportunities:drawer.legLabel')} value={`${draft.leg}%`} />
                  {def.breakevenMaxRate !== null && (
                    <Row label={t('opportunities:drawer.beLabel')} value={`${draft.breakeven}%`} />
                  )}
                  <Row label={t('opportunities:drawer.fundsLabel')} value={draft.funds} />
                  <Row label={t('opportunities:drawer.stakeMinLabel')} value={`${draft.stakeMin}% – ${draft.stakeMax}%`} />
                  <Row label={t('opportunities:drawer.maxPerDayLabel')} value={draft.maxPerDay} />
                  <Row
                    label={t('opportunities:drawer.windowLabel')}
                    value={def.validity.kind === 'window'
                      ? t('opportunities:drawer.windowFixed', { minutes: def.validity.seconds / 60 })
                      : t('opportunities:drawer.noWindow')}
                    tone="fixed"
                  />
                  <Row
                    label={t('opportunities:drawer.enabledLabel')}
                    value={draft.enabled ? t('opportunities:drawer.monitoringOn') : t('opportunities:drawer.monitoringOff')}
                    tone={draft.enabled ? 'on' : 'muted'}
                  />
                </ul>
              </section>

              <section className="pbd-sect">
                <h3>{t('opportunities:drawer.sectReminders')}</h3>
                <ul className="pbd-rows">
                  <Row label={t('opportunities:drawer.remInApp')} value={t('opportunities:drawer.on')} tone="on" />
                  <Row label={t('opportunities:drawer.remWebhook')} value={t('opportunities:drawer.remWebhookOff')} tone="muted" />
                  <Row label={t('opportunities:drawer.remExcluded')} value={t('opportunities:drawer.remExcludedNote')} tone="muted" />
                </ul>
              </section>
            </>
          )}
        </div>

        <footer className="pbd-foot">
          <div className="pbd-status">
            {summary && <p className="pbd-summary" role="alert">{summary}</p>}
            {notice && <p className="pbd-notice" role="status">{notice}</p>}
            {otherHint && (
              <p className="pbd-notice is-hint" role="status" data-testid="pbd-other-hint">
                {t('opportunities:drawer.otherBookUnsaved', { book: tabLabel(otherHint) })}
                <button type="button" className="pbd-link" onClick={() => switchTab(otherHint)}>
                  {t('opportunities:drawer.goSaveOther')}
                </button>
              </p>
            )}
          </div>
          <div className="pbd-actions">
            {step > 1 && (
              <button type="button" className="btn btn-ghost" onClick={goBack}>
                {t('opportunities:drawer.back')}
              </button>
            )}
            {step < 3 && (
              <button type="button" className="btn btn-primary" disabled={!row || busy} onClick={goNext}>
                {t('opportunities:drawer.next')}
              </button>
            )}
            {step === 3 && (
              <>
                <button type="button" className="btn btn-ghost" disabled={!row || busy} onClick={() => void onReset()}>
                  <IconRefresh />{t('opportunities:drawer.reset')}
                </button>
                <button type="button" className="btn btn-primary" disabled={!row || busy} onClick={() => void onSave()}>
                  {saving ? t('opportunities:drawer.saving') : t('opportunities:drawer.save')}
                </button>
              </>
            )}
          </div>
        </footer>
      </aside>

      {docOpen && def?.docMd && (
        <div className="pbd-shade" onClick={() => setDocOpen(false)}>
          <section
            className="pbd-doc"
            role="dialog"
            aria-modal="true"
            aria-labelledby="pbd-doc-title"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="pbd-doc-head">
              <h2 id="pbd-doc-title">
                {t('opportunities:drawer.docModalTitle', { name: def.name })}
              </h2>
              <button type="button" className="pbd-close" aria-label={t('opportunities:drawer.close')} onClick={() => setDocOpen(false)}>
                <IconClose />
              </button>
            </header>
            <div className="pbd-doc-body">
              <MiniMarkdown text={def.docMd} />
            </div>
            <footer className="pbd-doc-foot">{t('opportunities:drawer.docModalNote')}</footer>
          </section>
        </div>
      )}
    </div>
  )
}
