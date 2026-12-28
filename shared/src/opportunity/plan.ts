/**
 * 永续交易计划（纯函数）：入场 = ref.entry（信号棒高/低点），止损 = ref.stop（本段回调极值），
 * 1R = |entry − stop|，数量 =（资金 × 风险比例）÷ 止损距离并按步长向下取整
 * （次做信号风险减半），止盈 +1R 平 45%、+1.5R/+2R 再平 30%，+1R 后止损移到入场价。
 */

export interface PlanInput {
  side: 'long' | 'short'
  entry: number
  stop: number
  funds: number
  riskPct: number
  stepSize: number
  grade: 'main' | 'secondary' | 'state'
}

export interface TakeProfitLevel {
  rMultiple: number
  price: number
  closePct: number
}

export interface TradePlan {
  side: 'long' | 'short'
  entry: number
  stop: number
  oneR: number
  riskAmount: number
  qty: number
  breakevenPrice: number
  takeProfits: TakeProfitLevel[]
}

function roundToStep(value: number, stepSize: number): number {
  const decimals = Math.max(0, -Math.floor(Math.log10(stepSize)))
  return Number((Math.floor(value / stepSize + 1e-9) * stepSize).toFixed(decimals))
}

export function buildPlan(input: PlanInput): TradePlan {
  const oneR = Math.abs(input.entry - input.stop)
  const riskAmount = input.funds * input.riskPct * (input.grade === 'secondary' ? 0.5 : 1)
  const qty = roundToStep(riskAmount / oneR, input.stepSize)
  const dir = input.side === 'long' ? 1 : -1
  return {
    side: input.side,
    entry: input.entry,
    stop: input.stop,
    oneR,
    riskAmount,
    qty,
    breakevenPrice: input.entry,
    takeProfits: [
      { rMultiple: 1, price: input.entry + dir * oneR, closePct: 45 },
      { rMultiple: 1.5, price: input.entry + dir * 1.5 * oneR, closePct: 30 },
      { rMultiple: 2, price: input.entry + dir * 2 * oneR, closePct: 30 },
    ],
  }
}

/** R 倍数：多头 (price−entry)/1R，空头 (entry−price)/1R（由同一式给出符号） */
export function rMultiple(entry: number, stop: number, price: number): number {
  const oneR = entry - stop
  if (oneR === 0) return NaN
  return (price - entry) / oneR
}

export interface ReminderLevel {
  level: number
  label: string
}

const REMINDER_LEVELS: readonly ReminderLevel[] = [
  { level: 1, label: '+1R 移保本并平 45%' },
  { level: 1.5, label: '+1.5R 再平 30%' },
  { level: 2, label: '+2R 再平 30%，余仓跟随 4h 结构' },
]

/** 持仓跟踪：下一个未跨越的提醒档（全部跨越后 null） */
export function nextReminder(r: number): ReminderLevel | null {
  return REMINDER_LEVELS.find((l) => r < l.level) ?? null
}
