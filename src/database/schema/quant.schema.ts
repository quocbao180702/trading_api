import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type {
  CommitteeConsensus,
  LadderRung,
  SignalInflowContext,
  TakeProfitLevel,
} from '../../contracts/index.js';

/**
 * ADR-002: `quant` PostgreSQL schema is owned exclusively by Python (`trading-quant-ai`).
 * NestJS (`trading-api`) accesses `quant.*` with SELECT-only privileges.
 * Never execute INSERT / UPDATE / DELETE against `quant.*` from application services.
 */
export const quantSchema = pgSchema('quant');

export const quantCoins = quantSchema.table(
  'coins',
  {
    symbol: text('symbol').primaryKey(),
    baseAsset: text('base_asset').notNull(),
    exchanges: text('exchanges')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    hasBinanceSpot: boolean('has_binance_spot').notNull().default(false),
    primarySpotVenue: text('primary_spot_venue').notNull().default('BINANCE'),
    dexPoolAddress: text('dex_pool_address'),
    chain: text('chain'),
    tokenContract: text('token_contract'),
    circulatingSupply: numeric('circulating_supply', { precision: 38, scale: 18 }).notNull(),
    mcapUsd: numeric('mcap_usd', { precision: 38, scale: 18 }).notNull(),
    fdvUsd: numeric('fdv_usd', { precision: 38, scale: 18 }).notNull(),
    sector: text('sector').notNull(),
    track: text('track').notNull(), // 'A' | 'B'
    tickSize: numeric('tick_size', { precision: 38, scale: 18 }).notNull(),
    stepSize: numeric('step_size', { precision: 38, scale: 18 }).notNull(),
    fundingIntervalH: integer('funding_interval_h').notNull().default(8),
    isBlacklisted: boolean('is_blacklisted').notNull().default(false),
    listedAt: timestamp('listed_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('quant_coins_track_sector_idx').on(t.track, t.sector),
    index('quant_coins_blacklisted_idx').on(t.isBlacklisted),
  ],
);

export const quantUnlocks = quantSchema.table(
  'unlocks',
  {
    id: text('id').primaryKey(),
    symbol: text('symbol').notNull(),
    unlockAt: timestamp('unlock_at', { withTimezone: true }).notNull(),
    amount: numeric('amount', { precision: 38, scale: 18 }).notNull(),
    pctCirc: numeric('pct_circ', { precision: 10, scale: 4 }).notNull(),
    category: text('category').notNull(),
  },
  (t) => [index('quant_unlocks_symbol_at_idx').on(t.symbol, t.unlockAt)],
);

export const quantSignals = quantSchema.table(
  'signals',
  {
    id: text('id').primaryKey(), // ULID (lexicographically time-ordered for cursor pagination)
    symbol: text('symbol').notNull(),
    side: text('side').notNull(), // 'LONG' | 'SHORT'
    track: text('track').notNull(), // 'A' | 'B'
    playbook: text('playbook').notNull(),
    score: integer('score').notNull(),
    grade: text('grade').notNull(), // 'A+' | 'A'
    state: text('state').notNull(), // SignalState
    ladder: jsonb('ladder').$type<LadderRung[]>().notNull(),
    sl: numeric('sl', { precision: 38, scale: 18 }).notNull(),
    tps: jsonb('tps').$type<TakeProfitLevel[]>().notNull(),
    rr: numeric('rr', { precision: 38, scale: 18 }).notNull(),
    maxLeverage: integer('max_leverage').notNull(),
    depth2PctUsd: numeric('depth_2pct_usd', { precision: 38, scale: 18 }).notNull(),
    inflow: jsonb('inflow').$type<SignalInflowContext>().notNull(),
    committee: jsonb('committee').$type<CommitteeConsensus>().notNull(),
    invalidation: jsonb('invalidation').$type<string[]>().notNull(),
    gatePayload: jsonb('gate_payload').$type<Record<string, unknown>>().notNull().default({}),
    strategyVersion: text('strategy_version').notNull(),
    promptVersions: jsonb('prompt_versions').$type<Record<string, string>>().notNull().default({}),
    publishedAt: timestamp('published_at', { withTimezone: true }).notNull(),
    ttlUntil: timestamp('ttl_until', { withTimezone: true }).notNull(),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    realizedR: numeric('realized_r', { precision: 38, scale: 18 }),
  },
  (t) => [
    index('quant_signals_side_state_id_idx').on(t.side, t.state, t.id),
    index('quant_signals_symbol_pub_idx').on(t.symbol, t.publishedAt),
    index('quant_signals_track_playbook_idx').on(t.track, t.playbook),
  ],
);

export const quantSignalEvents = quantSchema.table(
  'signal_events',
  {
    id: text('id').primaryKey(),
    signalId: text('signal_id').notNull(),
    fromState: text('from_state').notNull(),
    toState: text('to_state').notNull(),
    markPrice: numeric('mark_price', { precision: 38, scale: 18 }).notNull(),
    at: timestamp('at', { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex('quant_signal_events_sig_to_uidx').on(t.signalId, t.toState),
    index('quant_signal_events_signal_at_idx').on(t.signalId, t.at),
  ],
);

export const quantLlmCommitteeLogs = quantSchema.table(
  'llm_committee_logs',
  {
    id: text('id').primaryKey(),
    signalId: text('signal_id'),
    candidateId: text('candidate_id'),
    agent: text('agent').notNull(),
    model: text('model').notNull(),
    promptVersion: text('prompt_version').notNull(),
    inputHash: text('input_hash').notNull(),
    output: jsonb('output').$type<Record<string, unknown>>().notNull(),
    tokensIn: integer('tokens_in').notNull(),
    tokensOut: integer('tokens_out').notNull(),
    costUsd: numeric('cost_usd', { precision: 38, scale: 18 }).notNull(),
    latencyMs: integer('latency_ms').notNull(),
    error: text('error'),
    at: timestamp('at', { withTimezone: true }).notNull(),
  },
  (t) => [
    index('quant_llm_logs_signal_idx').on(t.signalId),
    index('quant_llm_logs_at_idx').on(t.at),
  ],
);

export const quantPaperTrades = quantSchema.table('paper_trades', {
  signalId: text('signal_id').primaryKey(),
  avgEntry: numeric('avg_entry', { precision: 38, scale: 18 }).notNull(),
  filledQty: numeric('filled_qty', { precision: 38, scale: 18 }).notNull(),
  fills: jsonb('fills').$type<Array<Record<string, unknown>>>().notNull().default([]),
  feesUsd: numeric('fees_usd', { precision: 38, scale: 18 }).notNull().default('0'),
  fundingUsd: numeric('funding_usd', { precision: 38, scale: 18 }).notNull().default('0'),
  pnlUsd: numeric('pnl_usd', { precision: 38, scale: 18 }).notNull().default('0'),
  realizedR: numeric('realized_r', { precision: 38, scale: 18 }).notNull().default('0'),
});

export const quantCandidates = quantSchema.table(
  'candidates',
  {
    id: text('id').primaryKey(),
    symbol: text('symbol').notNull(),
    side: text('side').notNull(),
    track: text('track').notNull(),
    playbook: text('playbook').notNull(),
    score: integer('score').notNull(),
    gatePayload: jsonb('gate_payload').$type<Record<string, unknown>>().notNull(),
    committeeDecision: text('committee_decision').notNull(), // 'APPROVE' | 'REJECT' | 'SKIPPED'
    outcomeRShadow: numeric('outcome_r_shadow', { precision: 38, scale: 18 }),
    at: timestamp('at', { withTimezone: true }).notNull(),
  },
  (t) => [index('quant_candidates_at_idx').on(t.at)],
);

export const quantCandles1m = quantSchema.table(
  'candles_1m',
  {
    symbol: text('symbol').notNull(),
    market: text('market').notNull(), // 'SPOT' | 'PERP'
    ts: timestamp('ts', { withTimezone: true }).notNull(),
    o: numeric('o', { precision: 38, scale: 18 }).notNull(),
    h: numeric('h', { precision: 38, scale: 18 }).notNull(),
    l: numeric('l', { precision: 38, scale: 18 }).notNull(),
    c: numeric('c', { precision: 38, scale: 18 }).notNull(),
    v: numeric('v', { precision: 38, scale: 18 }).notNull(),
    quoteV: numeric('quote_v', { precision: 38, scale: 18 }).notNull(),
    takerBuyV: numeric('taker_buy_v', { precision: 38, scale: 18 }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.symbol, t.market, t.ts] })],
);

export const quantOrderflow1m = quantSchema.table(
  'orderflow_1m',
  {
    symbol: text('symbol').notNull(),
    market: text('market').notNull(), // 'SPOT' | 'PERP'
    ts: timestamp('ts', { withTimezone: true }).notNull(),
    buyUsd: numeric('buy_usd', { precision: 38, scale: 18 }).notNull(),
    sellUsd: numeric('sell_usd', { precision: 38, scale: 18 }).notNull(),
    cvdDeltaUsd: numeric('cvd_delta_usd', { precision: 38, scale: 18 }).notNull(),
    whaleBuyUsd: numeric('whale_buy_usd', { precision: 38, scale: 18 }).notNull(),
    whaleSellUsd: numeric('whale_sell_usd', { precision: 38, scale: 18 }).notNull(),
    trades: integer('trades').notNull(),
  },
  (t) => [primaryKey({ columns: [t.symbol, t.market, t.ts] })],
);

export const quantFunding = quantSchema.table(
  'funding',
  {
    symbol: text('symbol').notNull(),
    exchange: text('exchange').notNull(),
    ts: timestamp('ts', { withTimezone: true }).notNull(),
    rate: numeric('rate', { precision: 38, scale: 18 }).notNull(),
    intervalH: integer('interval_h').notNull(),
    mark: numeric('mark', { precision: 38, scale: 18 }).notNull(),
    index: numeric('index', { precision: 38, scale: 18 }).notNull(),
    nextFundingAt: timestamp('next_funding_at', { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.symbol, t.exchange, t.ts] })],
);

export const quantOpenInterest = quantSchema.table(
  'open_interest',
  {
    symbol: text('symbol').notNull(),
    exchange: text('exchange').notNull(),
    ts: timestamp('ts', { withTimezone: true }).notNull(),
    oiContracts: numeric('oi_contracts', { precision: 38, scale: 18 }).notNull(),
    oiUsd: numeric('oi_usd', { precision: 38, scale: 18 }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.symbol, t.exchange, t.ts] })],
);

export const quantBookMetrics = quantSchema.table(
  'book_metrics',
  {
    symbol: text('symbol').notNull(),
    ts: timestamp('ts', { withTimezone: true }).notNull(),
    depth2PctBidUsd: numeric('depth_2pct_bid_usd', { precision: 38, scale: 18 }).notNull(),
    depth2PctAskUsd: numeric('depth_2pct_ask_usd', { precision: 38, scale: 18 }).notNull(),
    imbalance: numeric('imbalance', { precision: 10, scale: 6 }).notNull(),
    spoofBid: boolean('spoof_bid').notNull().default(false),
    spoofAsk: boolean('spoof_ask').notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.symbol, t.ts] })],
);

export const quantOnchainFlows = quantSchema.table(
  'onchain_flows',
  {
    symbol: text('symbol').notNull(),
    ts: timestamp('ts', { withTimezone: true }).notNull(),
    direction: text('direction').notNull(), // 'IN' | 'OUT'
    exchange: text('exchange').notNull(),
    amount: numeric('amount', { precision: 38, scale: 18 }).notNull(),
    usd: numeric('usd', { precision: 38, scale: 18 }).notNull(),
    pctFloat: numeric('pct_float', { precision: 10, scale: 4 }).notNull(),
    txHash: text('tx_hash').notNull(),
  },
  (t) => [primaryKey({ columns: [t.symbol, t.txHash] })],
);

export type QuantCoinRow = typeof quantCoins.$inferSelect;
export type QuantUnlockRow = typeof quantUnlocks.$inferSelect;
export type QuantSignalRow = typeof quantSignals.$inferSelect;
export type QuantSignalEventRow = typeof quantSignalEvents.$inferSelect;
export type QuantLlmLogRow = typeof quantLlmCommitteeLogs.$inferSelect;
export type QuantPaperTradeRow = typeof quantPaperTrades.$inferSelect;
export type QuantCandidateRow = typeof quantCandidates.$inferSelect;
