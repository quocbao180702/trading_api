/**
 * Canonical DDL for `app.*` (owned by NestJS) and `quant.*` (reference/test projection for PGlite).
 * In production PostgreSQL, `drizzle-kit migrate` manages `app.*` and Python Alembic manages `quant.*`.
 */
export const APP_SCHEMA_DDL = `
CREATE SCHEMA IF NOT EXISTS app;

CREATE TABLE IF NOT EXISTS app.users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  image TEXT,
  role TEXT NOT NULL DEFAULT 'trader',
  two_factor_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  banned BOOLEAN NOT NULL DEFAULT FALSE,
  ban_reason TEXT,
  ban_expires TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS app_users_email_uidx ON app.users(email);
CREATE INDEX IF NOT EXISTS app_users_role_idx ON app.users(role);

CREATE TABLE IF NOT EXISTS app.sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  token TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  impersonated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS app_sessions_token_uidx ON app.sessions(token);
CREATE INDEX IF NOT EXISTS app_sessions_user_id_idx ON app.sessions(user_id);
CREATE INDEX IF NOT EXISTS app_sessions_expires_at_idx ON app.sessions(expires_at);

CREATE TABLE IF NOT EXISTS app.accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  access_token TEXT,
  refresh_token TEXT,
  id_token TEXT,
  access_token_expires_at TIMESTAMPTZ,
  refresh_token_expires_at TIMESTAMPTZ,
  scope TEXT,
  password TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS app_accounts_provider_account_uidx ON app.accounts(provider_id, account_id);
CREATE INDEX IF NOT EXISTS app_accounts_user_id_idx ON app.accounts(user_id);

CREATE TABLE IF NOT EXISTS app.verifications (
  id TEXT PRIMARY KEY,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS app_verifications_identifier_idx ON app.verifications(identifier);
CREATE INDEX IF NOT EXISTS app_verifications_expires_at_idx ON app.verifications(expires_at);

CREATE TABLE IF NOT EXISTS app.two_factors (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  secret TEXT NOT NULL,
  backup_codes TEXT NOT NULL,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  failed_verification_count INTEGER NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS app_two_factors_user_id_idx ON app.two_factors(user_id);

CREATE TABLE IF NOT EXISTS app.user_settings (
  user_id TEXT PRIMARY KEY REFERENCES app.users(id) ON DELETE CASCADE,
  equity_usd NUMERIC(38, 18) NOT NULL DEFAULT 10000,
  risk_pct NUMERIC(10, 4) NOT NULL DEFAULT 1.0000,
  default_track_filter TEXT NOT NULL DEFAULT 'ALL',
  default_side TEXT NOT NULL DEFAULT 'LONG',
  timezone TEXT NOT NULL DEFAULT 'UTC',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS app.watchlists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  symbols TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  filter_preset TEXT NOT NULL DEFAULT 'ALL',
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS app_watchlists_user_name_uidx ON app.watchlists(user_id, name);
CREATE INDEX IF NOT EXISTS app_watchlists_user_id_idx ON app.watchlists(user_id);

CREATE TABLE IF NOT EXISTS app.notification_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  channel TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  min_grade TEXT NOT NULL DEFAULT 'A',
  sides TEXT[] NOT NULL DEFAULT ARRAY['LONG', 'SHORT']::TEXT[],
  tracks TEXT[] NOT NULL DEFAULT ARRAY['A', 'B']::TEXT[],
  inflow_alerts BOOLEAN NOT NULL DEFAULT TRUE,
  telegram_chat_id TEXT,
  webpush_subscription JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS app_notif_rules_user_enabled_idx ON app.notification_rules(user_id, enabled);
CREATE INDEX IF NOT EXISTS app_notif_rules_enabled_idx ON app.notification_rules(enabled);

CREATE TABLE IF NOT EXISTS app.notification_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_id UUID NOT NULL REFERENCES app.notification_rules(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  dedupe_key TEXT NOT NULL,
  channel TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS app_notif_deliveries_dedupe_uidx ON app.notification_deliveries(dedupe_key);
CREATE INDEX IF NOT EXISTS app_notif_deliveries_status_created_idx ON app.notification_deliveries(status, created_at);

CREATE TABLE IF NOT EXISTS app.api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  exchange TEXT NOT NULL,
  label TEXT NOT NULL,
  key_masked TEXT NOT NULL,
  key_enc TEXT NOT NULL,
  secret_enc TEXT NOT NULL,
  key_fingerprint TEXT NOT NULL,
  permissions TEXT[] NOT NULL DEFAULT ARRAY['READ', 'TRADE']::TEXT[],
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS app_api_keys_fingerprint_uidx ON app.api_keys(key_fingerprint);
CREATE INDEX IF NOT EXISTS app_api_keys_user_id_idx ON app.api_keys(user_id);

CREATE TABLE IF NOT EXISTS app.on_demand_audits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES app.users(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  side TEXT,
  status TEXT NOT NULL DEFAULT 'QUEUED',
  result JSONB,
  error_message TEXT,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS app_on_demand_audits_job_uidx ON app.on_demand_audits(job_id);
CREATE INDEX IF NOT EXISTS app_on_demand_audits_user_req_idx ON app.on_demand_audits(user_id, requested_at);

CREATE TABLE IF NOT EXISTS app.playbook_overrides (
  playbook_id TEXT PRIMARY KEY,
  is_paused BOOLEAN NOT NULL DEFAULT FALSE,
  reason TEXT,
  updated_by TEXT REFERENCES app.users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS app.strategy_proposals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  report_period TEXT NOT NULL,
  current_version TEXT NOT NULL,
  proposed_version TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  report_payload JSONB NOT NULL,
  backtest_summary JSONB,
  reviewed_by TEXT REFERENCES app.users(id) ON DELETE SET NULL,
  review_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS app_strategy_proposals_status_idx ON app.strategy_proposals(status, created_at);

CREATE TABLE IF NOT EXISTS app.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id TEXT REFERENCES app.users(id) ON DELETE SET NULL,
  actor_role TEXT,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  ip_address TEXT,
  user_agent TEXT,
  request_id TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS app_audit_logs_user_created_idx ON app.audit_logs(user_id, created_at);
CREATE INDEX IF NOT EXISTS app_audit_logs_action_idx ON app.audit_logs(action);
`;

export const QUANT_SCHEMA_DDL = `
CREATE SCHEMA IF NOT EXISTS quant;

CREATE TABLE IF NOT EXISTS quant.coins (
  symbol TEXT PRIMARY KEY,
  base_asset TEXT NOT NULL,
  exchanges TEXT[] NOT NULL DEFAULT '{}'::TEXT[],
  has_binance_spot BOOLEAN NOT NULL DEFAULT FALSE,
  primary_spot_venue TEXT NOT NULL DEFAULT 'BINANCE',
  dex_pool_address TEXT,
  chain TEXT,
  token_contract TEXT,
  circulating_supply NUMERIC(38, 18) NOT NULL,
  mcap_usd NUMERIC(38, 18) NOT NULL,
  fdv_usd NUMERIC(38, 18) NOT NULL,
  sector TEXT NOT NULL,
  track TEXT NOT NULL,
  tick_size NUMERIC(38, 18) NOT NULL,
  step_size NUMERIC(38, 18) NOT NULL,
  funding_interval_h INTEGER NOT NULL DEFAULT 8,
  is_blacklisted BOOLEAN NOT NULL DEFAULT FALSE,
  listed_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS quant_coins_track_sector_idx ON quant.coins(track, sector);
CREATE INDEX IF NOT EXISTS quant_coins_blacklisted_idx ON quant.coins(is_blacklisted);

CREATE TABLE IF NOT EXISTS quant.unlocks (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  unlock_at TIMESTAMPTZ NOT NULL,
  amount NUMERIC(38, 18) NOT NULL,
  pct_circ NUMERIC(10, 4) NOT NULL,
  category TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS quant_unlocks_symbol_at_idx ON quant.unlocks(symbol, unlock_at);

CREATE TABLE IF NOT EXISTS quant.signals (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  track TEXT NOT NULL,
  playbook TEXT NOT NULL,
  score INTEGER NOT NULL,
  grade TEXT NOT NULL,
  state TEXT NOT NULL,
  ladder JSONB NOT NULL,
  sl NUMERIC(38, 18) NOT NULL,
  tps JSONB NOT NULL,
  rr NUMERIC(38, 18) NOT NULL,
  max_leverage INTEGER NOT NULL,
  depth_2pct_usd NUMERIC(38, 18) NOT NULL,
  inflow JSONB NOT NULL,
  committee JSONB NOT NULL,
  invalidation JSONB NOT NULL,
  gate_payload JSONB NOT NULL DEFAULT '{}'::JSONB,
  strategy_version TEXT NOT NULL,
  prompt_versions JSONB NOT NULL DEFAULT '{}'::JSONB,
  published_at TIMESTAMPTZ NOT NULL,
  ttl_until TIMESTAMPTZ NOT NULL,
  closed_at TIMESTAMPTZ,
  realized_r NUMERIC(38, 18)
);
CREATE INDEX IF NOT EXISTS quant_signals_side_state_id_idx ON quant.signals(side, state, id);
CREATE INDEX IF NOT EXISTS quant_signals_symbol_pub_idx ON quant.signals(symbol, published_at);
CREATE INDEX IF NOT EXISTS quant_signals_track_playbook_idx ON quant.signals(track, playbook);

CREATE TABLE IF NOT EXISTS quant.signal_events (
  id TEXT PRIMARY KEY,
  signal_id TEXT NOT NULL,
  from_state TEXT NOT NULL,
  to_state TEXT NOT NULL,
  mark_price NUMERIC(38, 18) NOT NULL,
  at TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS quant_signal_events_sig_to_uidx ON quant.signal_events(signal_id, to_state);
CREATE INDEX IF NOT EXISTS quant_signal_events_signal_at_idx ON quant.signal_events(signal_id, at);

CREATE TABLE IF NOT EXISTS quant.llm_committee_logs (
  id TEXT PRIMARY KEY,
  signal_id TEXT,
  candidate_id TEXT,
  agent TEXT NOT NULL,
  model TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  output JSONB NOT NULL,
  tokens_in INTEGER NOT NULL,
  tokens_out INTEGER NOT NULL,
  cost_usd NUMERIC(38, 18) NOT NULL,
  latency_ms INTEGER NOT NULL,
  error TEXT,
  at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS quant_llm_logs_signal_idx ON quant.llm_committee_logs(signal_id);
CREATE INDEX IF NOT EXISTS quant_llm_logs_at_idx ON quant.llm_committee_logs(at);

CREATE TABLE IF NOT EXISTS quant.paper_trades (
  signal_id TEXT PRIMARY KEY,
  avg_entry NUMERIC(38, 18) NOT NULL,
  filled_qty NUMERIC(38, 18) NOT NULL,
  fills JSONB NOT NULL DEFAULT '[]'::JSONB,
  fees_usd NUMERIC(38, 18) NOT NULL DEFAULT 0,
  funding_usd NUMERIC(38, 18) NOT NULL DEFAULT 0,
  pnl_usd NUMERIC(38, 18) NOT NULL DEFAULT 0,
  realized_r NUMERIC(38, 18) NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS quant.candidates (
  id TEXT PRIMARY KEY,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL,
  track TEXT NOT NULL,
  playbook TEXT NOT NULL,
  score INTEGER NOT NULL,
  gate_payload JSONB NOT NULL,
  committee_decision TEXT NOT NULL,
  outcome_r_shadow NUMERIC(38, 18),
  at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS quant_candidates_at_idx ON quant.candidates(at);

CREATE TABLE IF NOT EXISTS quant.candles_1m (
  symbol TEXT NOT NULL,
  market TEXT NOT NULL,
  ts TIMESTAMPTZ NOT NULL,
  o NUMERIC(38, 18) NOT NULL,
  h NUMERIC(38, 18) NOT NULL,
  l NUMERIC(38, 18) NOT NULL,
  c NUMERIC(38, 18) NOT NULL,
  v NUMERIC(38, 18) NOT NULL,
  quote_v NUMERIC(38, 18) NOT NULL,
  taker_buy_v NUMERIC(38, 18) NOT NULL,
  PRIMARY KEY (symbol, market, ts)
);

CREATE TABLE IF NOT EXISTS quant.orderflow_1m (
  symbol TEXT NOT NULL,
  market TEXT NOT NULL,
  ts TIMESTAMPTZ NOT NULL,
  buy_usd NUMERIC(38, 18) NOT NULL,
  sell_usd NUMERIC(38, 18) NOT NULL,
  cvd_delta_usd NUMERIC(38, 18) NOT NULL,
  whale_buy_usd NUMERIC(38, 18) NOT NULL,
  whale_sell_usd NUMERIC(38, 18) NOT NULL,
  trades INTEGER NOT NULL,
  PRIMARY KEY (symbol, market, ts)
);

CREATE TABLE IF NOT EXISTS quant.funding (
  symbol TEXT NOT NULL,
  exchange TEXT NOT NULL,
  ts TIMESTAMPTZ NOT NULL,
  rate NUMERIC(38, 18) NOT NULL,
  interval_h INTEGER NOT NULL,
  mark NUMERIC(38, 18) NOT NULL,
  index NUMERIC(38, 18) NOT NULL,
  next_funding_at TIMESTAMPTZ,
  PRIMARY KEY (symbol, exchange, ts)
);

CREATE TABLE IF NOT EXISTS quant.open_interest (
  symbol TEXT NOT NULL,
  exchange TEXT NOT NULL,
  ts TIMESTAMPTZ NOT NULL,
  oi_contracts NUMERIC(38, 18) NOT NULL,
  oi_usd NUMERIC(38, 18) NOT NULL,
  PRIMARY KEY (symbol, exchange, ts)
);

CREATE TABLE IF NOT EXISTS quant.book_metrics (
  symbol TEXT NOT NULL,
  ts TIMESTAMPTZ NOT NULL,
  depth_2pct_bid_usd NUMERIC(38, 18) NOT NULL,
  depth_2pct_ask_usd NUMERIC(38, 18) NOT NULL,
  imbalance NUMERIC(10, 6) NOT NULL,
  spoof_bid BOOLEAN NOT NULL DEFAULT FALSE,
  spoof_ask BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (symbol, ts)
);

CREATE TABLE IF NOT EXISTS quant.onchain_flows (
  symbol TEXT NOT NULL,
  ts TIMESTAMPTZ NOT NULL,
  direction TEXT NOT NULL,
  exchange TEXT NOT NULL,
  amount NUMERIC(38, 18) NOT NULL,
  usd NUMERIC(38, 18) NOT NULL,
  pct_float NUMERIC(10, 4) NOT NULL,
  tx_hash TEXT NOT NULL,
  PRIMARY KEY (symbol, tx_hash)
);
`;
