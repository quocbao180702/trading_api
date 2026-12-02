CREATE SCHEMA IF NOT EXISTS "app";
--> statement-breakpoint
CREATE TABLE "app"."accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"exchange" text NOT NULL,
	"label" text NOT NULL,
	"key_masked" text NOT NULL,
	"key_enc" text NOT NULL,
	"secret_enc" text NOT NULL,
	"key_fingerprint" text NOT NULL,
	"permissions" text[] DEFAULT ARRAY['READ', 'TRADE']::text[] NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text,
	"actor_role" text,
	"action" text NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" text,
	"ip_address" text,
	"user_agent" text,
	"request_id" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."notification_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"channel" text NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."notification_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"channel" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"min_grade" text DEFAULT 'A' NOT NULL,
	"sides" text[] DEFAULT ARRAY['LONG', 'SHORT']::text[] NOT NULL,
	"tracks" text[] DEFAULT ARRAY['A', 'B']::text[] NOT NULL,
	"inflow_alerts" boolean DEFAULT true NOT NULL,
	"telegram_chat_id" text,
	"webpush_subscription" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."on_demand_audits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" text NOT NULL,
	"user_id" text NOT NULL,
	"symbol" text NOT NULL,
	"side" text,
	"status" text DEFAULT 'QUEUED' NOT NULL,
	"result" jsonb,
	"error_message" text,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "app"."playbook_overrides" (
	"playbook_id" text PRIMARY KEY NOT NULL,
	"is_paused" boolean DEFAULT false NOT NULL,
	"reason" text,
	"updated_by" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"impersonated_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."strategy_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"report_period" text NOT NULL,
	"current_version" text NOT NULL,
	"proposed_version" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"report_payload" jsonb NOT NULL,
	"backtest_summary" jsonb,
	"reviewed_by" text,
	"review_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "app"."two_factors" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"secret" text NOT NULL,
	"backup_codes" text NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"failed_verification_count" integer DEFAULT 0 NOT NULL,
	"locked_until" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "app"."user_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"equity_usd" numeric(38, 18) DEFAULT '10000.000000000000000000' NOT NULL,
	"risk_pct" numeric(10, 4) DEFAULT '1.0000' NOT NULL,
	"default_track_filter" text DEFAULT 'ALL' NOT NULL,
	"default_side" text DEFAULT 'LONG' NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."users" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"role" text DEFAULT 'trader' NOT NULL,
	"two_factor_enabled" boolean DEFAULT false NOT NULL,
	"banned" boolean DEFAULT false NOT NULL,
	"ban_reason" text,
	"ban_expires" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."verifications" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app"."watchlists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"symbols" text[] DEFAULT '{}'::text[] NOT NULL,
	"filter_preset" text DEFAULT 'ALL' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app"."accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."api_keys" ADD CONSTRAINT "api_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."audit_logs" ADD CONSTRAINT "audit_logs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."notification_deliveries" ADD CONSTRAINT "notification_deliveries_rule_id_notification_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "app"."notification_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."notification_deliveries" ADD CONSTRAINT "notification_deliveries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."notification_rules" ADD CONSTRAINT "notification_rules_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."on_demand_audits" ADD CONSTRAINT "on_demand_audits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."playbook_overrides" ADD CONSTRAINT "playbook_overrides_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."strategy_proposals" ADD CONSTRAINT "strategy_proposals_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "app"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."two_factors" ADD CONSTRAINT "two_factors_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."user_settings" ADD CONSTRAINT "user_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app"."watchlists" ADD CONSTRAINT "watchlists_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "app"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "app_accounts_provider_account_uidx" ON "app"."accounts" USING btree ("provider_id","account_id");--> statement-breakpoint
CREATE INDEX "app_accounts_user_id_idx" ON "app"."accounts" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "app_api_keys_fingerprint_uidx" ON "app"."api_keys" USING btree ("key_fingerprint");--> statement-breakpoint
CREATE INDEX "app_api_keys_user_id_idx" ON "app"."api_keys" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "app_audit_logs_user_created_idx" ON "app"."audit_logs" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "app_audit_logs_action_idx" ON "app"."audit_logs" USING btree ("action");--> statement-breakpoint
CREATE UNIQUE INDEX "app_notif_deliveries_dedupe_uidx" ON "app"."notification_deliveries" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "app_notif_deliveries_status_created_idx" ON "app"."notification_deliveries" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "app_notif_rules_user_enabled_idx" ON "app"."notification_rules" USING btree ("user_id","enabled");--> statement-breakpoint
CREATE INDEX "app_notif_rules_enabled_idx" ON "app"."notification_rules" USING btree ("enabled");--> statement-breakpoint
CREATE UNIQUE INDEX "app_on_demand_audits_job_uidx" ON "app"."on_demand_audits" USING btree ("job_id");--> statement-breakpoint
CREATE INDEX "app_on_demand_audits_user_req_idx" ON "app"."on_demand_audits" USING btree ("user_id","requested_at");--> statement-breakpoint
CREATE UNIQUE INDEX "app_sessions_token_uidx" ON "app"."sessions" USING btree ("token");--> statement-breakpoint
CREATE INDEX "app_sessions_user_id_idx" ON "app"."sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "app_sessions_expires_at_idx" ON "app"."sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "app_strategy_proposals_status_idx" ON "app"."strategy_proposals" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "app_two_factors_user_id_idx" ON "app"."two_factors" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "app_users_email_uidx" ON "app"."users" USING btree ("email");--> statement-breakpoint
CREATE INDEX "app_users_role_idx" ON "app"."users" USING btree ("role");--> statement-breakpoint
CREATE INDEX "app_verifications_identifier_idx" ON "app"."verifications" USING btree ("identifier");--> statement-breakpoint
CREATE INDEX "app_verifications_expires_at_idx" ON "app"."verifications" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "app_watchlists_user_name_uidx" ON "app"."watchlists" USING btree ("user_id","name");--> statement-breakpoint
CREATE INDEX "app_watchlists_user_id_idx" ON "app"."watchlists" USING btree ("user_id");