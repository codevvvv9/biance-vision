import type { TFunction } from 'i18next'
import { PLAYBOOKS } from 'biance-vision-brooks'
import type { Opportunity, OpportunityKind, QualifyReport } from 'biance-vision-brooks'

/**
 * 展示层标签与格式化（docs/ui-style-guide.md §2.1）：
 * 界面上不出现原始枚举——bull / MTR_BULL / waiting_gap 这类代码值一律先映射成用户语言。
 * Brooks 术语（H2、L2、MTR、Higher、Lower、Always In）保留原文。
 */

/** 可预警的引擎信号种类 → 结构预警词典键（与 structureAlertLabels 同一套中文/英文/繁体名） */
const ALERT_SIGNAL_KEYS: Partial<Record<OpportunityKind, string>> = {
  H2: 'h2', L2: 'l2',
  MTR_BULL: 'mtr_bull', MTR_BEAR: 'mtr_bear',
  II_BREAKOUT_UP: 'ii_breakout_up', II_BREAKOUT_DOWN: 'ii_breakout_down',
  OB_REVERSAL_UP: 'ob_reversal_up', OB_REVERSAL_DOWN: 'ob_reversal_down',
  WEDGE_TOP: 'wedge_top', WEDGE_BOTTOM: 'wedge_bottom',
  DOUBLE_TOP: 'double_top', DOUBLE_BOTTOM: 'double_bottom',
}

/** 信号短名（六项检查 / 十项检查的「出现 H2」一列）：只保留 Brooks 术语，不带枚举下划线 */
const KIND_SHORT_KEYS: Record<OpportunityKind, string> = {
  H2: 'H2', L2: 'L2', H1: 'H1', H3: 'H3', H4: 'H4', L1: 'L1', L3: 'L3', L4: 'L4',
  MTR_BULL: 'MTR', MTR_BEAR: 'MTR',
  II_BREAKOUT_UP: 'ii', II_BREAKOUT_DOWN: 'ii',
  OB_REVERSAL_UP: 'ob', OB_REVERSAL_DOWN: 'ob',
  WEDGE_TOP: 'wedge', WEDGE_BOTTOM: 'wedge', DOUBLE_TOP: 'doubleTop', DOUBLE_BOTTOM: 'doubleBottom',
  always_in_hold: 'hold',
}

export function kindShort(t: TFunction, kind: OpportunityKind): string {
  return t(`opportunities:kindShort.${KIND_SHORT_KEYS[kind] ?? kind}`)
}

type Dir = 'bull' | 'bear'

export function kindLabel(t: TFunction, kind: OpportunityKind): string {
  const key = ALERT_SIGNAL_KEYS[kind]
  return key ? t(`alerts:structure.signal.${key}`) : t(`opportunities:kind.${kind}`)
}

/** 方向短字：多 / 空 */
export function dirShort(t: TFunction, dir: Dir | string | undefined): string {
  if (dir === 'bull') return t('opportunities:dir.bullShort')
  if (dir === 'bear') return t('opportunities:dir.bearShort')
  return dir ?? '—'
}

/** 方向全称：多头 / 空头 */
export function dirWord(t: TFunction, dir: Dir | string | undefined): string {
  if (dir === 'bull') return t('opportunities:dir.bull')
  if (dir === 'bear') return t('opportunities:dir.bear')
  return dir ?? '—'
}

/** 永续方向：做多 / 做空 */
export function sideWord(t: TFunction, side: 'long' | 'short' | Dir): string {
  return side === 'long' || side === 'bull' ? t('opportunities:card.long') : t('opportunities:card.short')
}

/** 高一档周期：取手册里同周期规则声明的 higher（事件合约 5m→15m、15m→1h、1h→1h、4h→1d；永续 4h→1d） */
export function higherTf(report: QualifyReport): string {
  const def = PLAYBOOKS[report.playbookId]
  const rule = def.rules.find((r) => r.interval === report.interval && r.grade !== 'state') ?? def.rules.find((r) => r.interval === report.interval)
  return rule?.higher ?? report.interval
}

export function horizonWord(t: TFunction, horizon: string | null | undefined): string {
  if (!horizon) return '—'
  if (horizon === 'perp') return t('opportunities:card.perp')
  return t(`opportunities:drawer.horizon.${horizon}`)
}

/** 监控序列状态 → 人话（附带是否暂停评估） */
export function monitorStatus(t: TFunction, status: string): { text: string; paused: boolean } {
  switch (status) {
    case 'monitoring': return { text: t('opportunities:monitor.monitoring'), paused: false }
    case 'waiting_gap': return { text: t('opportunities:monitor.waitingGap'), paused: true }
    case 'waiting_close': return { text: t('opportunities:monitor.waitingClose'), paused: false }
    case 'insufficient_data': return { text: t('opportunities:monitor.insufficientData'), paused: true }
    default: return { text: t('opportunities:monitor.paused'), paused: true }
  }
}

/** 原始枚举兜底：未知状态不上屏 */
export function statusWord(t: TFunction, status: string): string {
  switch (status) {
    case 'active': return t('opportunities:status.active')
    case 'rejected': return t('opportunities:filters.rejected')
    case 'expired': return t('opportunities:countdown.expired')
    case 'taken': return t('opportunities:status.taken')
    case 'passed': return t('opportunities:card.passed')
    case 'invalidated': return t('opportunities:status.invalidated')
    case 'managing': return t('opportunities:manage.title')
    case 'closed': return t('opportunities:status.closed')
    default: return t('opportunities:status.unknown')
  }
}

export function fmtPct(n: number | null | undefined, digits = 1): string {
  return n === null || n === undefined || !Number.isFinite(n) ? '—' : `${(n * 100).toFixed(digits)}%`
}

/** 价格：≥1000 保留 1 位小数，≥1 保留 2 位，更小保留 4 位；千分位 */
export function fmtPrice(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—'
  const digits = Math.abs(n) >= 1000 ? 1 : Math.abs(n) >= 1 ? 2 : 4
  return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

/** 数量：最多 3 位小数，去掉多余的 0 */
export function fmtQty(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—'
  return String(Number(n.toFixed(3)))
}

export function fmtInt(n: number | null | undefined): string {
  return n === null || n === undefined || !Number.isFinite(n) ? '—' : Math.round(n).toLocaleString('en-US')
}

/** 当前 R：带符号一位小数（+0.6R / −1.2R） */
export function fmtR(n: number): string {
  return `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(1)}R`
}

export function fmtNum(n: number | null | undefined): string {
  return n === null || n === undefined || !Number.isFinite(n) ? '—' : String(Math.round(n * 100) / 100)
}

const pad = (n: number): string => String(n).padStart(2, '0')
/** 14:35（本机时区） */
export function fmtClock(ms: number | null | undefined): string {
  if (!ms) return '—'
  const d = new Date(ms)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
/** 14:35:41 */
export function fmtClockSec(ms: number | null | undefined): string {
  if (!ms) return '—'
  const d = new Date(ms)
  return `${fmtClock(ms)}:${pad(d.getSeconds())}`
}
/** 12-28 14:35 */
export function fmtStamp(ms: number | null | undefined): string {
  if (!ms) return '—'
  const d = new Date(ms)
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${fmtClock(ms)}`
}

/** 倒计时 mm:ss / h:mm:ss */
export function fmtCountdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  return h > 0 ? `${h}:${pad(m)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`
}

export interface VetoText { veto: string; gate: string; evidence: Record<string, unknown> }
/** 排除原因（人话 + 证据数字）。取第一道失败闸门的第一个排除项；没有排除项时按闸门名给方向不一致的说明 */
export function rejectReason(t: TFunction, o: Opportunity): string {
  const failed = o.report.steps.find((s) => s.status === 'fail')
  if (!failed) return t('opportunities:rejected.notPassed')
  const ev = failed.evidence as Record<string, unknown>
  const veto = failed.vetoes[0]
  const kind = kindLabel(t, o.report.kind)
  const legMax = o.playbookId === 'perpetual' ? 120 : 100
  switch (veto) {
    case 'barbwire': return t('opportunities:veto.barbwire')
    case 'whipsaw': return t('opportunities:veto.whipsaw')
    case 'leg_overshoot': return t('opportunities:veto.legOvershoot', { pct: fmtPct(ev.ratio as number, 0), max: legMax })
    case 'low_quality': return t('opportunities:veto.lowQuality', { kind })
    case 'direction_unclear': return t('opportunities:veto.directionUnclear')
    default:
      return failed.gate === 'alignment'
        ? t('opportunities:veto.directionMismatch', { ai: dirShort(t, ev.signalAi as string), structure: dirShort(t, ev.signalStructure as string), higher: dirShort(t, ev.higherDirection as string) })
        : t('opportunities:rejected.notPassed')
  }
}
