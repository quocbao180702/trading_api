import { z } from 'zod';

/**
 * Non-negotiable monetary/price policy:
 * All prices, quantities, USD amounts, R-multiples, and rates are serialized as exact decimal strings.
 * Native float arithmetic on prices/quantities/PnL is strictly forbidden.
 */
export const DecimalStringSchema = z
  .string()
  .regex(/^-?\d+(\.\d+)?$/, 'Must be an exact decimal string');

export const PositiveDecimalStringSchema = z
  .string()
  .regex(/^\d+(\.\d+)?$/, 'Must be a non-negative decimal string');

export const SideSchema = z.enum(['LONG', 'SHORT']);
export type Side = z.infer<typeof SideSchema>;

export const TrackSchema = z.enum(['A', 'B']);
export type Track = z.infer<typeof TrackSchema>;

export const GradeSchema = z.enum(['A+', 'A']);
export type Grade = z.infer<typeof GradeSchema>;

export const SectorSchema = z.enum([
  'L1',
  'L2',
  'DeFi',
  'AI',
  'Meme',
  'Gaming',
  'RWA',
  'DePIN',
  'Infra',
  'Exchange',
  'Other',
]);
export type Sector = z.infer<typeof SectorSchema>;

export const SignalStateSchema = z.enum([
  'PENDING_COMMITTEE',
  'REJECTED',
  'ACTIVE_WAITING',
  'TRIGGERED',
  'TP1_BE',
  'TP2',
  'STOPPED',
  'BREAKEVEN',
  'CLOSED',
  'EXPIRED',
  'INVALIDATED',
]);
export type SignalState = z.infer<typeof SignalStateSchema>;

export const ACTIVE_SIGNAL_STATES: readonly SignalState[] = [
  'ACTIVE_WAITING',
  'TRIGGERED',
  'TP1_BE',
  'TP2',
] as const;

export const TERMINAL_SIGNAL_STATES: readonly SignalState[] = [
  'STOPPED',
  'BREAKEVEN',
  'CLOSED',
  'EXPIRED',
  'INVALIDATED',
] as const;

export const PlaybookIdSchema = z.enum([
  'PB_MTF_TREND_PULLBACK',
  'PB_SWEEP_RECLAIM',
  'PB_NEG_FUNDING_SQUEEZE',
  'PB_BLOWOFF_OI_FLUSH',
  'PB_PERP_ONLY_DEX_LEADLAG',
  'PB_PRE_UNLOCK_TRAP',
]);
export type PlaybookId = z.infer<typeof PlaybookIdSchema>;

export const LadderRungSchema = z.object({
  price: PositiveDecimalStringSchema,
  pct: z.number().int().min(1).max(100),
});
export type LadderRung = z.infer<typeof LadderRungSchema>;

export const TakeProfitLevelSchema = z.object({
  level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  price: PositiveDecimalStringSchema,
  close_pct: z.number().int().min(1).max(100),
});
export type TakeProfitLevel = z.infer<typeof TakeProfitLevelSchema>;

export const SignalInflowContextSchema = z.object({
  spot_cvd_4h: DecimalStringSchema,
  perp_cvd_4h: DecimalStringSchema,
  oi_mcap_delta_pct: DecimalStringSchema,
  cex_netflow_usd: DecimalStringSchema,
  funding_rate: DecimalStringSchema,
  funding_interval_h: z.number().int().positive(),
  next_funding_at: z.string().datetime(),
});
export type SignalInflowContext = z.infer<typeof SignalInflowContextSchema>;

export const CommitteeConsensusSchema = z.object({
  catalyst: z.string().max(300),
  trap: z.string().max(300),
  cro_summary: z.string().max(300),
});
export type CommitteeConsensus = z.infer<typeof CommitteeConsensusSchema>;

export const SignalContractSchema = z.object({
  id: z.string().min(10).max(36),
  symbol: z.string().regex(/^[A-Z0-9]{2,20}$/),
  side: SideSchema,
  track: TrackSchema,
  playbook: z.string().min(2).max(64),
  grade: GradeSchema,
  score: z.number().min(0).max(100),
  state: SignalStateSchema.default('ACTIVE_WAITING'),
  ladder: z.array(LadderRungSchema).min(1).max(5),
  sl: PositiveDecimalStringSchema,
  tp: z.array(TakeProfitLevelSchema).min(1).max(3),
  rr: PositiveDecimalStringSchema,
  max_leverage: z.number().int().min(1).max(20),
  depth_2pct_usd: PositiveDecimalStringSchema,
  inflow: SignalInflowContextSchema,
  committee: CommitteeConsensusSchema,
  invalidation: z.array(z.string().max(240)),
  ttl_until: z.string().datetime(),
  published_at: z.string().datetime(),
  strategy_version: z.string().min(1),
  prompt_versions: z.record(z.string(), z.string()).default({}),
});
export type SignalContract = z.infer<typeof SignalContractSchema>;

export const SignalUpdateSchema = z.object({
  id: z.string().min(10).max(36),
  symbol: z.string().regex(/^[A-Z0-9]{2,20}$/),
  side: SideSchema,
  from: SignalStateSchema,
  to: SignalStateSchema,
  mark_price: PositiveDecimalStringSchema,
  realized_r: DecimalStringSchema.optional(),
  at: z.string().datetime(),
});
export type SignalUpdate = z.infer<typeof SignalUpdateSchema>;

export const InflowSnapshotSchema = z.object({
  symbol: z.string().regex(/^[A-Z0-9]{2,20}$/),
  track: TrackSchema,
  sector: SectorSchema,
  mark_price: PositiveDecimalStringSchema,
  price_change_24h_pct: DecimalStringSchema,
  volume_24h_usd: PositiveDecimalStringSchema,
  mcap_usd: PositiveDecimalStringSchema,
  spot_cvd_4h_usd: DecimalStringSchema,
  perp_cvd_4h_usd: DecimalStringSchema,
  whale_net_4h_usd: DecimalStringSchema,
  whale_z_score: DecimalStringSchema,
  oi_usd: PositiveDecimalStringSchema,
  oi_delta_4h_pct: DecimalStringSchema,
  oi_mcap_pct: DecimalStringSchema,
  cex_netflow_24h_usd: DecimalStringSchema,
  funding_rate: DecimalStringSchema,
  funding_interval_h: z.number().int().positive(),
  next_funding_at: z.string().datetime(),
  basis_pct: DecimalStringSchema,
  stealth_accumulation: z.boolean().default(false),
  funding_squeeze_candidate: z.boolean().default(false),
  whale_deposit_alert: z.boolean().default(false),
  ts: z.string().datetime(),
});
export type InflowSnapshot = z.infer<typeof InflowSnapshotSchema>;

export const InflowAlertTypeSchema = z.enum([
  'WHALE_ACCUMULATION',
  'WHALE_DISTRIBUTION',
  'STEALTH_OI_BUILD',
  'CEX_FLOAT_DEPOSIT',
  'NEGATIVE_FUNDING_SQUEEZE',
]);
export type InflowAlertType = z.infer<typeof InflowAlertTypeSchema>;

export const InflowAlertSchema = z.object({
  id: z.string().min(8).max(36),
  symbol: z.string().regex(/^[A-Z0-9]{2,20}$/),
  track: TrackSchema,
  sector: SectorSchema,
  alert_type: InflowAlertTypeSchema,
  direction_bias: z.enum(['BULLISH', 'BEARISH', 'NEUTRAL']),
  summary: z.string().max(280),
  whale_z_score: DecimalStringSchema.optional(),
  oi_delta_4h_pct: DecimalStringSchema.optional(),
  cex_deposit_pct_float: DecimalStringSchema.optional(),
  mark_price: PositiveDecimalStringSchema,
  ts: z.string().datetime(),
});
export type InflowAlert = z.infer<typeof InflowAlertSchema>;

export const RegimeStanceSchema = z.enum([
  'RISK_ON_BULLISH',
  'SELECTIVE_LONG',
  'NEUTRAL_ROTATION',
  'SELECTIVE_SHORT',
  'RISK_OFF_BEARISH',
  'MACRO_LOCKOUT',
  'KILL_SWITCH_PAUSED',
]);
export type RegimeStance = z.infer<typeof RegimeStanceSchema>;

export const MacroEventCountdownSchema = z.object({
  title: z.string().max(120),
  scheduled_at: z.string().datetime(),
  lockout_active: z.boolean(),
});

export const RegimeStateSchema = z.object({
  stance: RegimeStanceSchema,
  btc_price: PositiveDecimalStringSchema,
  btc_change_24h_pct: DecimalStringSchema,
  btcd_pct: DecimalStringSchema,
  btcd_trend_4h: z.enum(['RISING', 'FALLING', 'FLAT']),
  top_inflow_sectors: z.array(
    z.object({
      sector: SectorSchema,
      net_inflow_4h_usd: DecimalStringSchema,
      strength_score: z.number().min(0).max(100),
    }),
  ),
  next_macro_event: MacroEventCountdownSchema.nullable(),
  narrator_summary: z.string().max(400),
  prompt_version: z.string().default('v1'),
  kill_switch_active: z.boolean().default(false),
  kill_switch_reason: z.string().nullable().default(null),
  updated_at: z.string().datetime(),
});
export type RegimeState = z.infer<typeof RegimeStateSchema>;

export const TickerSchema = z.object({
  symbol: z.string().regex(/^[A-Z0-9]{2,20}$/),
  mark_price: PositiveDecimalStringSchema,
  index_price: PositiveDecimalStringSchema.optional(),
  funding_rate: DecimalStringSchema.optional(),
  next_funding_at: z.string().datetime().optional(),
  change_24h_pct: DecimalStringSchema.optional(),
  ts: z.string().datetime(),
});
export type Ticker = z.infer<typeof TickerSchema>;

export const GateVerdictSchema = z.object({
  gate: z.enum(['GATE_1_REGIME', 'GATE_2_INFLOW', 'GATE_3_STRUCTURE', 'GATE_4_DERIVATIVES', 'GATE_5_AI_COMMITTEE']),
  passed: z.boolean(),
  score: z.number().min(0).max(100),
  max_score: z.number().min(0).max(100),
  reason_code: z.string(),
  summary: z.string().max(300),
});

export const AuditResultSchema = z.object({
  job_id: z.string(),
  symbol: z.string().regex(/^[A-Z0-9]{2,20}$/),
  side: SideSchema.nullable(),
  requested_by: z.string(),
  verdict: z.enum(['APPROVE', 'REJECT', 'NO_SETUP']),
  total_score: z.number().min(0).max(100),
  gates: z.array(GateVerdictSchema),
  committee_notes: z.array(z.string().max(200)).default([]),
  completed_at: z.string().datetime(),
});
export type AuditResult = z.infer<typeof AuditResultSchema>;

export const HealthEventSchema = z.object({
  service: z.string(),
  status: z.enum(['OK', 'DEGRADED', 'CRITICAL']),
  data_lag_s: z.number().nonnegative(),
  kill_switch_active: z.boolean(),
  reason: z.string().nullable().default(null),
  ts: z.string().datetime(),
});
export type HealthEvent = z.infer<typeof HealthEventSchema>;

export const BacktestSummarySchema = z.object({
  strategy_version: z.string(),
  period_start: z.string(),
  period_end: z.string(),
  total_trades: z.number().int().nonnegative(),
  tp1_hit_rate_pct: DecimalStringSchema,
  win_rate_pct: DecimalStringSchema,
  profit_factor: DecimalStringSchema,
  net_expectancy_r: DecimalStringSchema,
  max_drawdown_r: DecimalStringSchema,
  oos_passed: z.boolean(),
});
export type BacktestSummary = z.infer<typeof BacktestSummarySchema>;

export const EventEnvelopeSchema = z.object({
  event: z.string().min(1),
  version: z.number().int().positive(),
  id: z.string().min(8),
  ts: z.string().datetime(),
  producer: z.string().min(1),
  data: z.unknown(),
});
export type EventEnvelope<T = unknown> = Omit<z.infer<typeof EventEnvelopeSchema>, 'data'> & {
  data: T;
};

export const REDIS_CHANNELS = {
  SIGNALS_NEW: 'signals.new',
  SIGNALS_UPDATED: 'signals.updated',
  INFLOWS_SNAPSHOT: 'inflows.snapshot',
  INFLOWS_ALERT: 'inflows.alert',
  REGIME_CHANGED: 'regime.changed',
  AUDIT_COMPLETED: 'audit.completed',
  SYSTEM_HEALTH: 'system.health',
  ADMIN_PLAYBOOK_UPDATED: 'admin.playbook_updated',
} as const;
