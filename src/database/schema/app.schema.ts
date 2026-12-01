import { sql } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/**
 * ADR-002: `app` PostgreSQL schema is owned exclusively by NestJS (`trading-api`).
 * Includes Better Auth core + 2FA plugin tables AND trading user/governance tables.
 */
export const appSchema = pgSchema('app');

// ============================================================================
// Better Auth Core + Two-Factor + Admin Role Tables
// ============================================================================

export const users = appSchema.table(
  'users',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    email: text('email').notNull(),
    emailVerified: boolean('email_verified').notNull().default(false),
    image: text('image'),
    role: text('role').notNull().default('trader'), // 'trader' | 'admin'
    twoFactorEnabled: boolean('two_factor_enabled').notNull().default(false),
    banned: boolean('banned').notNull().default(false),
    banReason: text('ban_reason'),
    banExpires: timestamp('ban_expires', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('app_users_email_uidx').on(t.email),
    index('app_users_role_idx').on(t.role),
  ],
);

export const sessions = appSchema.table(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    token: text('token').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    impersonatedBy: text('impersonated_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('app_sessions_token_uidx').on(t.token),
    index('app_sessions_user_id_idx').on(t.userId),
    index('app_sessions_expires_at_idx').on(t.expiresAt),
  ],
);

export const accounts = appSchema.table(
  'accounts',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('app_accounts_provider_account_uidx').on(t.providerId, t.accountId),
    index('app_accounts_user_id_idx').on(t.userId),
  ],
);

export const verifications = appSchema.table(
  'verifications',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('app_verifications_identifier_idx').on(t.identifier),
    index('app_verifications_expires_at_idx').on(t.expiresAt),
  ],
);

export const twoFactors = appSchema.table(
  'two_factors',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    secret: text('secret').notNull(),
    backupCodes: text('backup_codes').notNull(),
    verified: boolean('verified').notNull().default(false),
    failedVerificationCount: integer('failed_verification_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
  },
  (t) => [index('app_two_factors_user_id_idx').on(t.userId)],
);

// ============================================================================
// Trading Platform Domain Tables (`app` schema)
// ============================================================================

export const userSettings = appSchema.table('user_settings', {
  userId: text('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  equityUsd: numeric('equity_usd', { precision: 38, scale: 18 })
    .notNull()
    .default('10000.000000000000000000'),
  riskPct: numeric('risk_pct', { precision: 10, scale: 4 }).notNull().default('1.0000'),
  defaultTrackFilter: text('default_track_filter').notNull().default('ALL'),
  defaultSide: text('default_side').notNull().default('LONG'),
  timezone: text('timezone').notNull().default('UTC'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const watchlists = appSchema.table(
  'watchlists',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    symbols: text('symbols')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    filterPreset: text('filter_preset').notNull().default('ALL'),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('app_watchlists_user_name_uidx').on(t.userId, t.name),
    index('app_watchlists_user_id_idx').on(t.userId),
  ],
);

export interface WebPushSubscriptionJson {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export const notificationRules = appSchema.table(
  'notification_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    channel: text('channel').notNull(), // 'TELEGRAM' | 'WEBPUSH'
    enabled: boolean('enabled').notNull().default(true),
    minGrade: text('min_grade').notNull().default('A'), // 'A' | 'A+'
    sides: text('sides')
      .array()
      .notNull()
      .default(sql`ARRAY['LONG', 'SHORT']::text[]`),
    tracks: text('tracks')
      .array()
      .notNull()
      .default(sql`ARRAY['A', 'B']::text[]`),
    inflowAlerts: boolean('inflow_alerts').notNull().default(true),
    telegramChatId: text('telegram_chat_id'),
    webpushSubscription: jsonb('webpush_subscription').$type<WebPushSubscriptionJson | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('app_notif_rules_user_enabled_idx').on(t.userId, t.enabled),
    index('app_notif_rules_enabled_idx').on(t.enabled),
  ],
);

export const notificationDeliveries = appSchema.table(
  'notification_deliveries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => notificationRules.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    dedupeKey: text('dedupe_key').notNull(),
    channel: text('channel').notNull(),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: text('status').notNull().default('PENDING'), // 'PENDING' | 'SENT' | 'FAILED'
    attempts: integer('attempts').notNull().default(0),
    error: text('error'),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('app_notif_deliveries_dedupe_uidx').on(t.dedupeKey),
    index('app_notif_deliveries_status_created_idx').on(t.status, t.createdAt),
  ],
);

export const apiKeys = appSchema.table(
  'api_keys',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    exchange: text('exchange').notNull(), // 'BINANCE' | 'BYBIT'
    label: text('label').notNull(),
    keyMasked: text('key_masked').notNull(),
    keyEnc: text('key_enc').notNull(),
    secretEnc: text('secret_enc').notNull(),
    keyFingerprint: text('key_fingerprint').notNull(),
    permissions: text('permissions')
      .array()
      .notNull()
      .default(sql`ARRAY['READ', 'TRADE']::text[]`),
    isActive: boolean('is_active').notNull().default(true),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('app_api_keys_fingerprint_uidx').on(t.keyFingerprint),
    index('app_api_keys_user_id_idx').on(t.userId),
  ],
);

export const onDemandAudits = appSchema.table(
  'on_demand_audits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    jobId: text('job_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    symbol: text('symbol').notNull(),
    side: text('side'),
    status: text('status').notNull().default('QUEUED'), // 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED'
    result: jsonb('result').$type<Record<string, unknown> | null>(),
    errorMessage: text('error_message'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('app_on_demand_audits_job_uidx').on(t.jobId),
    index('app_on_demand_audits_user_req_idx').on(t.userId, t.requestedAt),
  ],
);

export const playbookOverrides = appSchema.table('playbook_overrides', {
  playbookId: text('playbook_id').primaryKey(),
  isPaused: boolean('is_paused').notNull().default(false),
  reason: text('reason'),
  updatedBy: text('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const strategyProposals = appSchema.table(
  'strategy_proposals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reportPeriod: text('report_period').notNull(),
    currentVersion: text('current_version').notNull(),
    proposedVersion: text('proposed_version').notNull(),
    status: text('status').notNull().default('PENDING'), // 'PENDING' | 'APPROVED' | 'REJECTED'
    reportPayload: jsonb('report_payload').$type<Record<string, unknown>>().notNull(),
    backtestSummary: jsonb('backtest_summary').$type<Record<string, unknown> | null>(),
    reviewedBy: text('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewNote: text('review_note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  },
  (t) => [index('app_strategy_proposals_status_idx').on(t.status, t.createdAt)],
);

export const auditLogs = appSchema.table(
  'audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    actorRole: text('actor_role'),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    requestId: text('request_id'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('app_audit_logs_user_created_idx').on(t.userId, t.createdAt),
    index('app_audit_logs_action_idx').on(t.action),
  ],
);

export type UserRow = typeof users.$inferSelect;
export type SessionRow = typeof sessions.$inferSelect;
export type UserSettingsRow = typeof userSettings.$inferSelect;
export type WatchlistRow = typeof watchlists.$inferSelect;
export type NotificationRuleRow = typeof notificationRules.$inferSelect;
export type NotificationDeliveryRow = typeof notificationDeliveries.$inferSelect;
export type ApiKeyRow = typeof apiKeys.$inferSelect;
export type OnDemandAuditRow = typeof onDemandAudits.$inferSelect;
export type PlaybookOverrideRow = typeof playbookOverrides.$inferSelect;
export type StrategyProposalRow = typeof strategyProposals.$inferSelect;
export type AuditLogRow = typeof auditLogs.$inferSelect;
