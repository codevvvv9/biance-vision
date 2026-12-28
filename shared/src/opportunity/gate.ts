/**
 * 闸门④门槛公式单一来源：保本胜率 = 付出 ÷ 到账（stake / totalPayout）。
 * 与 docs/specs/event-contracts.md 同一公式；server/src/research/event/calc.ts
 * 引用此处，不再有本地重复定义。
 */

export function breakevenWinRate(stake: number, totalPayout: number): number {
  return totalPayout > 0 ? stake / totalPayout : NaN
}

export type BreakevenGateStatus = 'pass' | 'fail' | 'pending_input'

export interface BreakevenGateResult {
  status: BreakevenGateStatus
  /** 待输入时为 null */
  rate: number | null
  note: string | null
}

/**
 * 事件合约闸门④：上限 58%（手册参数 maxBreakevenRate）。
 * 未录入（null）→ pending_input：机会可列出但不能标记下单。
 */
export function judgeBreakeven(stake: number | null, totalPayout: number | null, maxRate: number): BreakevenGateResult {
  if (stake === null || totalPayout === null) {
    return { status: 'pending_input', rate: null, note: '待输入（在 App 确认页抄录付出/到账）' }
  }
  const rate = breakevenWinRate(stake, totalPayout)
  if (!Number.isFinite(rate)) {
    return { status: 'pending_input', rate: null, note: '到账必须为正数' }
  }
  return rate <= maxRate
    ? { status: 'pass', rate, note: `保本胜率 ${(rate * 100).toFixed(1)}% ≤ 上限 ${(maxRate * 100).toFixed(0)}%` }
    : { status: 'fail', rate, note: `保本胜率 ${(rate * 100).toFixed(1)}% > 上限 ${(maxRate * 100).toFixed(0)}%` }
}
