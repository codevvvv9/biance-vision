import { z } from 'zod'

/**
 * 交易机会契约（docs/specs/trading-opportunities.md）。
 * 本领域是研究工具：机会是用户规则卡的机械化执行结果，不连接交易账户、不自动下单。
 * 所有请求/响应 schema 在此单点定义，server 与 web 同源引用。
 */

export const OPPORTUNITY_PATH = '/opportunities'
export function opportunityEventPath(id: string): string {
  return `${OPPORTUNITY_PATH}?event=${encodeURIComponent(id)}`
}

/** 内置手册 id（播种与兜底）；线上手册以 DB opportunity_playbooks 为准，可由 admin 新增 */
export const BUILTIN_PLAYBOOK_IDS = ['event-contract', 'perpetual'] as const
/** 手册 id：DB 化后放宽为 string（存量两本 id 不变） */
export type PlaybookId = string

/** 手册规则的信号周期闭集（引擎能力包络，配置不得越界） */
export const PLAYBOOK_SIGNAL_INTERVALS = ['5m', '15m', '1h', '4h'] as const
export type PlaybookSignalInterval = (typeof PLAYBOOK_SIGNAL_INTERVALS)[number]
/** 高一档确认周期闭集（闸门②第三处方向） */
export const PLAYBOOK_HIGHER_INTERVALS = ['15m', '1h', '1d'] as const
export type PlaybookHigherInterval = (typeof PLAYBOOK_HIGHER_INTERVALS)[number]

export const OPPORTUNITY_STATUSES = [
  'rejected', 'active', 'expired', 'taken', 'passed', 'invalidated', 'managing', 'closed',
] as const
export type OpportunityStatus = (typeof OPPORTUNITY_STATUSES)[number]

/** 四道闸门：①排雷 ②方向一致 ③周期匹配 ④门槛 */
export const OPPORTUNITY_GATE_IDS = ['vetoes', 'alignment', 'mapping', 'threshold'] as const
export type GateId = (typeof OPPORTUNITY_GATE_IDS)[number]

/** 闸门①排雷的排除项 */
export const OPPORTUNITY_VETO_IDS = ['barbwire', 'whipsaw', 'leg_overshoot', 'low_quality', 'direction_unclear'] as const
export type VetoId = (typeof OPPORTUNITY_VETO_IDS)[number]

/**
 * 机会种类：跟踪清单（会产生活机会）+ 低质量清单（只进排除记录，不提醒）。
 * always_in_hold 是状态型规则（事件合约 4h AI 连续保持 + 日线不相反 → 1 天档）。
 */
export const OPPORTUNITY_KINDS = [
  'H2', 'L2', 'MTR_BULL', 'MTR_BEAR', 'II_BREAKOUT_UP', 'II_BREAKOUT_DOWN', 'OB_REVERSAL_UP', 'OB_REVERSAL_DOWN',
  'always_in_hold',
  'H1', 'H3', 'H4', 'L1', 'L3', 'L4', 'WEDGE_TOP', 'WEDGE_BOTTOM', 'DOUBLE_TOP', 'DOUBLE_BOTTOM',
] as const
export type OpportunityKind = (typeof OPPORTUNITY_KINDS)[number]

export const OPPORTUNITY_GRADES = ['main', 'secondary', 'state'] as const
export type OpportunityGrade = (typeof OPPORTUNITY_GRADES)[number]

/** 事件合约方向（H2 → Higher，L2 → Lower） */
export const OPPORTUNITY_SIDES = ['Higher', 'Lower'] as const
export type OpportunitySide = (typeof OPPORTUNITY_SIDES)[number]

export const OPPORTUNITY_MARKETS = ['spot', 'usdm_perp'] as const
export type OpportunityMarketType = (typeof OPPORTUNITY_MARKETS)[number]

export const OPPORTUNITY_INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'] as const
export type OpportunityInterval = (typeof OPPORTUNITY_INTERVALS)[number]

export const OPPORTUNITY_HORIZONS = ['10m', '30m', '1h', '1d', 'perp'] as const
export type OpportunityHorizon = (typeof OPPORTUNITY_HORIZONS)[number]

/** 单条评估规则（admin 结构化表单编辑；引擎逐字段消费） */
export const PlaybookRuleConfigSchema = z.object({
  id: z.string().regex(/^[A-Z]{1,4}\d{1,3}$/, '规则号形如 R1/P2'),
  interval: z.enum(PLAYBOOK_SIGNAL_INTERVALS),
  kinds: z.array(z.enum(OPPORTUNITY_KINDS)).min(1),
  grade: z.enum(OPPORTUNITY_GRADES),
  requiresTrend: z.boolean(),
  higher: z.enum(PLAYBOOK_HIGHER_INTERVALS),
  horizon: z.enum(OPPORTUNITY_HORIZONS),
  side: z.literal('by_direction'),
  window: z.boolean(),
}).strict()
export type PlaybookRuleConfig = z.infer<typeof PlaybookRuleConfigSchema>

/**
 * 评估配置（admin 编辑、引擎消费；与文档 doc_md 同版本发布）。
 * swingK 锁标准·3 不进配置（排雷与周期映射按 3 调参）。
 */
export const PlaybookConfigSchema = z.object({
  marketTypes: z.array(z.enum(OPPORTUNITY_MARKETS)).min(1),
  legMaxPct: z.number().min(50).max(200),
  requiresDirectionClear: z.boolean(),
  /** 当日已实现亏损 ≥2% 停手（永续手册开、事件手册关） */
  dailyLossStop: z.boolean(),
  /** 闸门④：事件合约保本胜率上限；永续无此门槛（null） */
  breakevenMaxRate: z.number().min(0.5).max(0.7).nullable(),
  /** 状态型规则的 AI 连续保持根数 */
  holdBars: z.number().int().min(1).max(6),
  validity: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('window'), seconds: z.number().int().min(60).max(600) }).strict(),
    z.object({ kind: z.literal('until_invalidated') }).strict(),
  ]),
  rules: z.array(PlaybookRuleConfigSchema).min(1).max(16),
}).strict().superRefine((config, ctx) => {
  const ids = new Set<string>()
  for (const rule of config.rules) {
    if (ids.has(rule.id)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['rules'], message: `规则 id 重复：${rule.id}` })
    }
    ids.add(rule.id)
    if (new Set(rule.kinds).size !== rule.kinds.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['rules'], message: `规则 ${rule.id} 的信号有重复` })
    }
  }
})
export type PlaybookConfig = z.infer<typeof PlaybookConfigSchema>

/** 腿比证据（§3.3.1）：H2/L2 用 ref 量法，其他信号用相邻腿比；无值标「腿比不可用」 */
export const LegRatioEvidenceSchema = z.object({
  method: z.enum(['hl_ref', 'adjacent', 'none']),
  available: z.boolean(),
  recentLeg: z.number().nullable(),
  prevLeg: z.number().nullable(),
  ratio: z.number().nullable(),
  note: z.string().optional(),
}).strict()
export type LegRatioEvidence = z.infer<typeof LegRatioEvidenceSchema>

export const SignalRefSchema = z.object({
  entry: z.number().optional(),
  stop: z.number().optional(),
  target: z.number().optional(),
}).strict()

export const QualifyStepSchema = z.object({
  gate: z.enum(OPPORTUNITY_GATE_IDS),
  status: z.enum(['pass', 'fail', 'skipped', 'pending_input']),
  vetoes: z.array(z.enum(OPPORTUNITY_VETO_IDS)),
  evidence: z.record(z.unknown()),
}).strict()
export type QualifyStep = z.infer<typeof QualifyStepSchema>

export const TradePlanSchema = z.object({
  side: z.enum(['long', 'short']),
  entry: z.number(),
  stop: z.number(),
  oneR: z.number(),
  riskAmount: z.number(),
  qty: z.number(),
  breakevenPrice: z.number(),
  takeProfits: z.array(z.object({
    rMultiple: z.number(),
    price: z.number(),
    closePct: z.number(),
  }).strict()),
}).strict()
export type TradePlan = z.infer<typeof TradePlanSchema>

/** qualify 管线输出：四步结果 + 各周期事实快照（证据，可复现） */
export const QualifyReportSchema = z.object({
  playbookId: z.string().min(1),
  kind: z.enum(OPPORTUNITY_KINDS),
  interval: z.enum(OPPORTUNITY_INTERVALS),
  direction: z.enum(['bull', 'bear']),
  openTime: z.number(),
  closeTime: z.number(),
  ref: SignalRefSchema.optional(),
  legRatio: LegRatioEvidenceSchema,
  steps: z.tuple([QualifyStepSchema, QualifyStepSchema, QualifyStepSchema, QualifyStepSchema]),
  passed: z.boolean(),
  /** 闸门④待输入（事件合约未抄录付出/到账）时 false：机会可列出但不能标记下单 */
  canTake: z.boolean(),
  outcome: z.object({
    horizon: z.enum(OPPORTUNITY_HORIZONS),
    side: z.enum(OPPORTUNITY_SIDES),
  }).strict().nullable(),
  plan: TradePlanSchema.nullable(),
  /** 事件合约 = closeTime + 120s；状态型与永续 = null */
  expiresAt: z.number().nullable(),
}).strict()
export type QualifyReport = z.infer<typeof QualifyReportSchema>

/** 落库/推送的机会行（docs/specs/trading-opportunities.md 数据模型 opportunities 表） */
export const OpportunitySchema = z.object({
  id: z.string().min(1),
  playbookId: z.string().min(1),
  marketType: z.enum(OPPORTUNITY_MARKETS),
  symbol: z.string().min(1),
  interval: z.enum(OPPORTUNITY_INTERVALS),
  openTime: z.number(),
  closeTime: z.number(),
  knownAt: z.number(),
  kind: z.enum(OPPORTUNITY_KINDS),
  grade: z.enum(OPPORTUNITY_GRADES),
  direction: z.enum(['bull', 'bear']),
  status: z.enum(OPPORTUNITY_STATUSES),
  expiresAt: z.number().nullable(),
  notified: z.boolean(),
  muteReason: z.string().nullable(),
  report: QualifyReportSchema,
  createdAt: z.number(),
}).strict()
export type Opportunity = z.infer<typeof OpportunitySchema>

/** 手册参数：阈值全部是手册参数，默认值取自规则卡，用户可在手册抽屉调整 */
export const PlaybookParamsSchema = z.object({
  legMaxPct: z.number().min(10).max(300),
  maxPerDay: z.number().int().min(1).max(10),
  funds: z.number().positive(),
  riskPct: z.number().min(0.001).max(0.05),
  stakePct: z.tuple([z.number().positive(), z.number().positive()]),
  stepSize: z.number().positive(),
  holdBars: z.number().int().min(1).max(6),
  maxBreakevenRate: z.number().min(0.1).max(1),
  timezone: z.string().min(1),
}).strict()
export type PlaybookParams = z.infer<typeof PlaybookParamsSchema>

export const PlaybookSettingsSchema = z.object({
  playbookId: z.string().min(1),
  enabled: z.boolean().default(true),
  marketType: z.enum(OPPORTUNITY_MARKETS).default('usdm_perp'),
  symbols: z.array(z.string().min(1)).min(1),
  params: PlaybookParamsSchema,
}).strict()
export type PlaybookSettings = z.infer<typeof PlaybookSettingsSchema>

/** POST /:id/actions 的动作输入（状态机校验在 server 侧，schema 在此单点） */
export const OpportunityTakenInputSchema = z.object({
  action: z.literal('taken'),
  stake: z.number().positive().optional(),
  totalPayout: z.number().positive().optional(),
}).strict()
export const OpportunityPassedInputSchema = z.object({ action: z.literal('passed') }).strict()
export const OpportunityEntryInputSchema = z.object({
  action: z.literal('entry'),
  entryPrice: z.number().positive(),
  qty: z.number().positive(),
}).strict()
export const OpportunityPartialTpInputSchema = z.object({
  action: z.literal('partial_tp'),
  price: z.number().positive(),
  pct: z.number().min(1).max(100),
}).strict()
export const OpportunityExitInputSchema = z.object({
  action: z.literal('exit'),
  price: z.number().positive(),
}).strict()

export const OpportunityActionInputSchema = z.discriminatedUnion('action', [
  OpportunityTakenInputSchema,
  OpportunityPassedInputSchema,
  OpportunityEntryInputSchema,
  OpportunityPartialTpInputSchema,
  OpportunityExitInputSchema,
])
export type OpportunityActionInput = z.infer<typeof OpportunityActionInputSchema>

export type OpportunityActionKind = OpportunityActionInput['action']
