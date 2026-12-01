# Trading API (`trading-api`)

Production-ready **NestJS 12 (ESM)** backend gateway for the **Crypto AI Futures Platform**.

`trading-api` owns user authentication (**Better Auth** with Argon2id, Google OAuth, TOTP 2FA, Bearer & HTTP-only cookie sessions), RBAC (`trader`, `admin`), user trading risk settings, AES-256-GCM exchange API key vault, watchlists, **read-only** queries over `quant.*` PostgreSQL/TimescaleDB tables, Redis hot-cache reads, **Socket.IO** real-time fan-out (`< 300 ms`), rate-limited 5-gate AI audits (`5/hour/user`), deduplicated Telegram & Web Push alerts, and Admin governance.

---

## 1. Non-Negotiable Architecture Guardrails

1. **Dual PostgreSQL Schema Isolation (ADR-002):**
   - `app.*` schema: Owned and migrated exclusively by `trading-api` via **Drizzle ORM** (`drizzle/`).
   - `quant.*` schema: Owned exclusively by Python (`trading-quant-ai`). `trading-api` connects via a dedicated read-only pool (`default_transaction_read_only=on` + `SELECT`-only DB role `api_app_rw`).
2. **Exact Decimal Money Math:**
   - PostgreSQL `numeric(38,18)`, TypeScript `decimal.js`, and **decimal strings** in all JSON/WebSocket payloads. Native float arithmetic on prices, quantities, CVD USD, or PnL is strictly forbidden.
3. **No LLM Price Hallucinations:**
   - Incoming Redis events from `quant-ai` are validated against strict Zod schemas (`src/contracts/index.ts`). Invalid payloads are dropped and counted (`contractViolationTotal`).
4. **Fail-Closed Resilience:**
   - Internal HTTP calls to `quant-ai` FastAPI enforce `X-Internal-Token`, request timeouts, and a circuit breaker (`CLOSED -> OPEN -> HALF_OPEN`). Strategy version approvals require verified positive out-of-sample expectancy (`net_expectancy_r > 0`).

---

## 2. Module Map (`src/`)

```text
src/
├── main.ts                         # Bootstrap, keep-alive tuning, JSON structured logger
├── app.module.ts                   # Root module & global pipe/filter/interceptor wiring
├── app.setup.ts                    # Shared HTTP setup (Helmet, CORS, Request-ID, Better Auth, Swagger)
├── observe.ts                      # NestJS Observe APM instrumentation
├── config/                         # Zod environment validation & AppConfigService
├── contracts/                      # Canonical cross-service Zod schemas & Redis channel constants
├── database/
│   ├── database.module.ts          # Dual Drizzle providers: APP_DB (RW) & QUANT_DB (RO), pg + PGlite
│   ├── db-error.util.ts            # PostgreSQL constraint code mapper (23505 -> 409 Conflict)
│   ├── schema-bootstrap.sql.ts     # Canonical DDL for PGlite tests & zero-Docker local dev
│   └── schema/
│       ├── app.schema.ts           # 14 `app.*` tables (Better Auth + trading user/admin tables)
│       └── quant.schema.ts         # Typed read-only projection over `quant.*` tables
├── redis/                          # Dual-client RedisService (`ioredis` + `memory` driver)
├── common/
│   ├── decimal.util.ts             # decimal.js position sizing, Track A/B caps, tick/step rounding
│   ├── crypto.util.ts              # AES-256-GCM API key vault encryption & SHA-256 fingerprinting
│   ├── request-context.service.ts  # AsyncLocalStorage request/user context (zero Scope.REQUEST)
│   ├── rate-limit.module.ts        # User-aware @nestjs/throttler (`user:{id}` / `ip:{ip}`)
│   └── http/                       # ApiExceptionFilter & ResponseEnvelopeInterceptor
├── audit-log/                      # Immutable `app.audit_logs` service & @Audited() interceptor
├── auth/                           # Better Auth (Argon2id, Google OAuth, TOTP 2FA, Bearer, Revocation)
├── users/                          # Profile, trading risk settings, encrypted exchange API key vault
├── watchlists/                     # Owner-scoped custom watchlists CRUD
├── inflows/                        # Money Inflow Radar, sector rotation, anomaly alerts
├── market/                         # Live filtered watchlist, Regime banner, OHLCV candles, CVD/OI/Funding
├── signals/                        # Cursor-paginated A/A+ signals, extended check, dossier, position sizing
├── performance/                    # Honest performance ledger (incl. expired/invalidated), equity curve
├── ai-client/                      # Resilient QuantAiClientService (`X-Internal-Token` + circuit breaker)
├── audits/                         # 5/hour/user On-Demand 5-Gate AI Audit proxy & async job tracking
├── notifications/                  # Telegram & Web Push alert rules, dedupe log, scheduled retry/cleanup
├── realtime/                       # Authenticated Socket.IO gateway & contract-validating RedisBridgeService
├── admin/                          # @Roles('admin') telemetry, playbook pause, Post-Mortem proposal review
└── health/                         # /health liveness & /ready Terminus readiness probes
```

---

## 3. Quick Start

### 3.1 Configure Environment
Copy `.env.example` to `.env` and adjust credentials:
- For **PostgreSQL 16 + Redis 7 (Production / Docker):** set `DATABASE_DRIVER=pg` and `REDIS_DRIVER=ioredis`, run `sql/00_roles_and_schemas.sql` once as superuser, then run `pnpm run db:migrate`.
- For **Zero-Docker Local Development:** set `DATABASE_DRIVER=pglite` and `REDIS_DRIVER=memory`—embedded PostgreSQL 16 WASM (`./data/pglite`) and in-memory Pub/Sub start automatically.

### 3.2 Commands
```bash
pnpm run build        # Compile TypeScript via Nest CLI
pnpm run lint         # Type-aware oxlint check
pnpm test             # Run Vitest unit suite
pnpm run test:e2e     # Run full Vitest E2E suite (HTTP + Better Auth + PGlite + Socket.IO)
pnpm run db:generate  # Generate Drizzle SQL migrations for `app.*`
pnpm run db:migrate   # Apply Drizzle SQL migrations
pnpm run start:dev    # Start NestJS in watch mode (Swagger UI at http://localhost:3000/docs)
```

---

## 4. Key API Endpoints

| Domain | Endpoints |
| :--- | :--- |
| **Better Auth** | `POST /api/auth/sign-up/email`, `POST /api/auth/sign-in/email`, `POST /api/auth/sign-out`, `GET /api/auth/get-session`, `POST /api/auth/two-factor/*` |
| **Auth & Sessions** | `GET /api/v1/auth/me`, `GET /api/v1/auth/sessions`, `DELETE /api/v1/auth/sessions/:id`, `POST /api/v1/auth/sessions/revoke-others` |
| **Users & Vault** | `GET\|PATCH /api/v1/users/me`, `GET /api/v1/users/me/audit-logs`, `GET\|PUT /api/v1/settings`, `GET\|POST /api/v1/settings/api-keys`, `DELETE /api/v1/settings/api-keys/:id` |
| **Watchlists** | `GET\|POST /api/v1/watchlists`, `PATCH\|DELETE /api/v1/watchlists/:id`, `GET /api/v1/market/watchlist` |
| **Market & Inflows** | `GET /api/v1/market/regime`, `GET /api/v1/market/coins`, `GET /api/v1/market/coins/:symbol`, `GET /api/v1/market/coins/:symbol/candles`, `GET /api/v1/market/coins/:symbol/derivatives`, `GET /api/v1/inflows/radar`, `GET /api/v1/inflows/sectors`, `GET /api/v1/inflows/alerts` |
| **Signals & Sizing** | `GET /api/v1/signals`, `GET /api/v1/signals/:id`, `POST /api/v1/signals/:id/position-size` |
| **AI Audits** | `POST /api/v1/audits` (`202`, alias `POST /api/v1/signals/audit`), `GET /api/v1/audits`, `GET /api/v1/audits/:jobId` |
| **Performance** | `GET /api/v1/performance/summary`, `GET /api/v1/performance/breakdown`, `GET /api/v1/performance/equity-curve` |
| **Notifications** | `GET\|POST /api/v1/notifications/rules`, `PATCH\|DELETE /api/v1/notifications/rules/:id`, `POST /api/v1/notifications/rules/:id/test` |
| **Admin (`admin`)** | `GET /api/v1/admin/system/health`, `GET /api/v1/admin/playbooks`, `PUT /api/v1/admin/playbooks/:playbookId/pause`, `GET\|POST /api/v1/admin/proposals`, `POST /api/v1/admin/proposals/:id/review`, `GET /api/v1/admin/audit-logs` |
| **Health & Docs** | `GET /health`, `GET /ready`, `GET /docs`, `GET /docs-json` |

### Socket.IO Rooms
Connect with `io(API_URL, { auth: { token } })` (or session cookie) and emit `join` / `leave` for:
- `signals:long`, `signals:short`, `signal:{id}`, `ticker:{symbol}`, `inflows`, `regime`
- Automatic private rooms: `user:{userId}` (`audit.completed` push) and `admin:system` (`system.health` push for admins).
