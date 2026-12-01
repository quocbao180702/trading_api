import type { AddressInfo } from 'node:net';
import { Test, type TestingModule } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { eq } from 'drizzle-orm';
import { io as createSocketClient, type Socket as ClientSocket } from 'socket.io-client';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { REDIS_CHANNELS, type SignalContract } from '../src/contracts/index.js';
import {
  APP_DB,
  type AppDatabase,
  QUANT_DB,
  type QuantDatabase,
} from '../src/database/database.module.js';
import { notificationDeliveries, users } from '../src/database/schema/app.schema.js';
import {
  quantBookMetrics,
  quantCandles1m,
  quantCandidates,
  quantCoins,
  quantFunding,
  quantLlmCommitteeLogs,
  quantOpenInterest,
  quantOrderflow1m,
  quantPaperTrades,
  quantSignalEvents,
  quantSignals,
  quantUnlocks,
} from '../src/database/schema/quant.schema.js';
import { RedisService } from '../src/redis/redis.module.js';

describe('Trading API — Full Production E2E Suite', () => {
  let app: NestExpressApplication;
  let appDb: AppDatabase;
  let quantDb: QuantDatabase;
  let redis: RedisService;
  let baseUrl: string;

  let traderToken = '';
  let traderUserId = '';
  let adminToken = '';

  const originalFetch = globalThis.fetch;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.DATABASE_DRIVER = 'pglite';
    process.env.PGLITE_DATA_DIR = 'memory://';
    process.env.REDIS_DRIVER = 'memory';
    process.env.BETTER_AUTH_SECRET = 'test-better-auth-secret-with-at-least-32-characters!';
    process.env.BETTER_AUTH_URL = 'http://localhost:3000';
    process.env.QUANT_AI_BASE_URL = 'http://quant-ai.internal:8000';
    process.env.QUANT_AI_INTERNAL_TOKEN = 'test-quant-ai-internal-shared-secret';
    process.env.THROTTLE_LIMIT = '500';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>({
      bodyParser: false,
      forceCloseConnections: true,
      logger: false,
    });
    configureApp(app);
    await app.init();
    await app.listen(0, '127.0.0.1');

    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;

    appDb = app.get<AppDatabase>(APP_DB);
    quantDb = app.get<QuantDatabase>(QUANT_DB);
    redis = app.get<RedisService>(RedisService);

    await seedQuantFixtures(quantDb);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  afterAll(async () => {
    globalThis.fetch = originalFetch;
    if (app) {
      await app.close();
    }
  });

  it('serves /health, /ready, root metadata, and OpenAPI /docs-json', async () => {
    const health = await request(baseUrl).get('/health').expect(200);
    expect(health.body.status).toBe('ok');
    expect(health.headers['x-request-id']).toBeDefined();

    const ready = await request(baseUrl).get('/ready').expect(200);
    expect(ready.body.status).toBe('ok');
    expect(ready.body.info.app_db.status).toBe('up');
    expect(ready.body.info.quant_db.status).toBe('up');
    expect(ready.body.info.redis.status).toBe('up');

    const root = await request(baseUrl).get('/').expect(200);
    expect(root.body.success).toBe(true);
    expect(root.body.data.service).toBe('trading-api');

    const docs = await request(baseUrl).get('/docs-json').expect(200);
    expect(docs.body.openapi).toMatch(/^3\./);
    expect(docs.body.paths['/docs-json']).toBeDefined();
  });

  it('rejects unauthenticated access to protected /api/v1 routes with 401', async () => {
    const res = await request(baseUrl).get('/api/v1/signals').expect(401);
    expect(res.headers['www-authenticate']).toContain('Bearer');
    expect(res.body.success).toBe(false);
  });

  it('registers & signs in users via Better Auth (Argon2id + Bearer token) and blocks role mass-assignment', async () => {
    const signUpRes = await request(baseUrl)
      .post('/api/auth/sign-up/email')
      .send({
        email: 'trader@crypto-ai.io',
        password: 'StrongPassword#2026',
        name: 'Alpha Trader',
        role: 'admin', // Should be ignored by `input: false`
      })
      .expect(200);

    expect(signUpRes.body.user.email).toBe('trader@crypto-ai.io');
    traderUserId = signUpRes.body.user.id;

    const signInRes = await request(baseUrl)
      .post('/api/auth/sign-in/email')
      .send({
        email: 'trader@crypto-ai.io',
        password: 'StrongPassword#2026',
      })
      .expect(200);

    traderToken =
      (signInRes.headers['set-auth-token'] as string | undefined) ?? signInRes.body.token;
    expect(traderToken).toBeTruthy();

    const meRes = await request(baseUrl)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${traderToken}`)
      .expect(200);

    expect(meRes.body.data.user.role).toBe('trader');

    // Verify TOTP 2FA QR enrollment & backup codes via Better Auth twoFactor plugin (US-1.2)
    const twoFactorRes = await request(baseUrl)
      .post('/api/auth/two-factor/enable')
      .set('Authorization', `Bearer ${traderToken}`)
      .send({ password: 'StrongPassword#2026' })
      .expect(200);

    expect(twoFactorRes.body.totpURI).toContain('otpauth://totp/');
    expect(Array.isArray(twoFactorRes.body.backupCodes)).toBe(true);
    expect(twoFactorRes.body.backupCodes.length).toBeGreaterThan(0);

    // Create second user and promote to admin in DB
    const adminSignUp = await request(baseUrl)
      .post('/api/auth/sign-up/email')
      .send({
        email: 'admin@crypto-ai.io',
        password: 'AdminStrongPassword#2026',
        name: 'Risk Operator',
      })
      .expect(200);

    await appDb
      .update(users)
      .set({ role: 'admin' })
      .where(eq(users.id, adminSignUp.body.user.id));

    const adminSignIn = await request(baseUrl)
      .post('/api/auth/sign-in/email')
      .send({
        email: 'admin@crypto-ai.io',
        password: 'AdminStrongPassword#2026',
      })
      .expect(200);

    adminToken =
      (adminSignIn.headers['set-auth-token'] as string | undefined) ?? adminSignIn.body.token;
    expect(adminToken).toBeTruthy();
  });

  it('manages user risk settings, AES-256-GCM API keys, and audit logs', async () => {
    const updatedSettings = await request(baseUrl)
      .put('/api/v1/settings')
      .set('Authorization', `Bearer ${traderToken}`)
      .send({
        equityUsd: '20000',
        riskPct: '1.25',
        defaultTrackFilter: 'LOW_CAP',
        defaultSide: 'LONG',
        timezone: 'Asia/Singapore',
      })
      .expect(200);

    expect(updatedSettings.body.data.equityUsd).toBe('20000');
    expect(updatedSettings.body.data.riskPct).toBe('1.25');

    const createdKey = await request(baseUrl)
      .post('/api/v1/settings/api-keys')
      .set('Authorization', `Bearer ${traderToken}`)
      .send({
        exchange: 'BINANCE',
        label: 'Main Perp Subaccount',
        apiKey: 'BN_LIVE_KEY_1234567890ABCD',
        apiSecret: 'BN_LIVE_SECRET_9876543210ZYXW',
        permissions: ['READ', 'TRADE'],
      })
      .expect(201);

    expect(createdKey.body.data.keyMasked).toBe('BN_L...ABCD');
    expect(createdKey.body.data.keyEnc).toBeUndefined();
    expect(createdKey.body.data.secretEnc).toBeUndefined();

    // Duplicate key fingerprint -> 409 Conflict
    await request(baseUrl)
      .post('/api/v1/settings/api-keys')
      .set('Authorization', `Bearer ${traderToken}`)
      .send({
        exchange: 'BINANCE',
        label: 'Duplicate Key',
        apiKey: 'BN_LIVE_KEY_1234567890ABCD',
        apiSecret: 'OTHER_SECRET_123456789',
      })
      .expect(409);

    const auditLogs = await request(baseUrl)
      .get('/api/v1/users/me/audit-logs')
      .set('Authorization', `Bearer ${traderToken}`)
      .expect(200);

    expect(auditLogs.body.data.length).toBeGreaterThanOrEqual(2);
  });

  it('manages watchlists and serves Regime, Inflow Radar, Sectors, Candles, and Derivatives', async () => {
    const wlRes = await request(baseUrl)
      .post('/api/v1/watchlists')
      .set('Authorization', `Bearer ${traderToken}`)
      .send({
        name: 'AI Squeeze Focus',
        symbols: ['ARKMUSDT', 'BTCUSDT'],
        filterPreset: 'FUNDING_SQUEEZE',
        isDefault: true,
      })
      .expect(201);

    expect(wlRes.body.data.symbols).toEqual(['ARKMUSDT', 'BTCUSDT']);

    // Publish live inflow snapshot & regime change from quant-ai over Redis
    await redis.publish(REDIS_CHANNELS.REGIME_CHANGED, {
      event: REDIS_CHANNELS.REGIME_CHANGED,
      version: 1,
      id: '01JREGIME000001',
      ts: new Date().toISOString(),
      producer: 'quant-ai',
      data: {
        stance: 'SELECTIVE_LONG',
        btc_price: '96500.50',
        btc_change_24h_pct: '2.45',
        btcd_pct: '57.20',
        btcd_trend_4h: 'FALLING',
        top_inflow_sectors: [
          { sector: 'AI', net_inflow_4h_usd: '14200000', strength_score: 88 },
        ],
        next_macro_event: null,
        narrator_summary: 'BTC consolidating above 4H AVWAP while Spot CVD rotates into AI mid-caps.',
        prompt_version: 'v1',
        kill_switch_active: false,
        kill_switch_reason: null,
        updated_at: new Date().toISOString(),
      },
    });

    await redis.publish(REDIS_CHANNELS.INFLOWS_SNAPSHOT, {
      event: REDIS_CHANNELS.INFLOWS_SNAPSHOT,
      version: 1,
      id: '01JINFLOW000001',
      ts: new Date().toISOString(),
      producer: 'quant-ai',
      data: [
        {
          symbol: 'ARKMUSDT',
          track: 'B',
          sector: 'AI',
          mark_price: '1.410',
          price_change_24h_pct: '8.20',
          volume_24h_usd: '64000000',
          mcap_usd: '180000000',
          spot_cvd_4h_usd: '4200000',
          perp_cvd_4h_usd: '300000',
          whale_net_4h_usd: '1150000',
          whale_z_score: '3.45',
          oi_usd: '43200000',
          oi_delta_4h_pct: '24.0',
          oi_mcap_pct: '24.0',
          cex_netflow_24h_usd: '-1100000',
          funding_rate: '-0.0032',
          funding_interval_h: 4,
          next_funding_at: new Date(Date.now() + 3600_000).toISOString(),
          basis_pct: '-0.42',
          stealth_accumulation: true,
          funding_squeeze_candidate: true,
          whale_deposit_alert: false,
          ts: new Date().toISOString(),
        },
      ],
    });

    await new Promise((r) => setTimeout(r, 25));

    const regime = await request(baseUrl)
      .get('/api/v1/market/regime')
      .set('Authorization', `Bearer ${traderToken}`)
      .expect(200);
    expect(regime.body.data.stance).toBe('SELECTIVE_LONG');

    const radar = await request(baseUrl)
      .get('/api/v1/inflows/radar?onlyAnomalies=true')
      .set('Authorization', `Bearer ${traderToken}`)
      .expect(200);
    expect(radar.body.data).toHaveLength(1);
    expect(radar.body.data[0].symbol).toBe('ARKMUSDT');

    const sectors = await request(baseUrl)
      .get('/api/v1/inflows/sectors')
      .set('Authorization', `Bearer ${traderToken}`)
      .expect(200);
    expect(sectors.body.data[0].sector).toBe('AI');

    const squeezeWatchlist = await request(baseUrl)
      .get('/api/v1/market/watchlist?filter=FUNDING_SQUEEZE')
      .set('Authorization', `Bearer ${traderToken}`)
      .expect(200);
    expect(squeezeWatchlist.body.data).toHaveLength(1);
    expect(squeezeWatchlist.body.data[0].symbol).toBe('ARKMUSDT');

    const candles = await request(baseUrl)
      .get('/api/v1/market/coins/ARKMUSDT/candles?tf=1m&limit=10')
      .set('Authorization', `Bearer ${traderToken}`)
      .expect(200);
    expect(candles.body.data.candles.length).toBeGreaterThan(0);

    const derivs = await request(baseUrl)
      .get('/api/v1/market/coins/ARKMUSDT/derivatives?limit=10')
      .set('Authorization', `Bearer ${traderToken}`)
      .expect(200);
    expect(derivs.body.data.spotCvd.length).toBeGreaterThan(0);
    expect(derivs.body.data.orderbook.depth2PctBidUsd).toBe('95000');
  });

  it('serves Signals feed, live extended flag, Deep-Dive Dossier, Position Calculator, and Honest Performance Ledger', async () => {
    const listRes = await request(baseUrl)
      .get('/api/v1/signals?side=LONG&limit=10')
      .set('Authorization', `Bearer ${traderToken}`)
      .expect(200);

    expect(listRes.body.data).toHaveLength(1);
    expect(listRes.body.data[0].id).toBe('01JSIGNALARKM0000000000001');
    expect(listRes.body.data[0].extended).toBe(false);

    // Publish extended mark price (> 1.420 + 0.35 * (1.40 - 1.31) = 1.4515)
    await redis.publish('ticker.ARKMUSDT', {
      event: 'ticker.ARKMUSDT',
      version: 1,
      id: '01JTICK000001',
      ts: new Date().toISOString(),
      producer: 'quant-ai',
      data: {
        symbol: 'ARKMUSDT',
        mark_price: '1.480',
        ts: new Date().toISOString(),
      },
    });
    await new Promise((r) => setTimeout(r, 20));

    const extendedList = await request(baseUrl)
      .get('/api/v1/signals?side=LONG')
      .set('Authorization', `Bearer ${traderToken}`)
      .expect(200);
    expect(extendedList.body.data[0].extended).toBe(true);

    const dossier = await request(baseUrl)
      .get('/api/v1/signals/01JSIGNALARKM0000000000001')
      .set('Authorization', `Bearer ${traderToken}`)
      .expect(200);
    expect(dossier.body.data.committeeDossier).toHaveLength(1);
    expect(dossier.body.data.timeline).toHaveLength(1);

    // Position size calculator uses trader's $20,000 equity, clamps 1.25% -> Track B 0.75% ($150 risk) & 3x max leverage
    const sizeRes = await request(baseUrl)
      .post('/api/v1/signals/01JSIGNALARKM0000000000001/position-size')
      .set('Authorization', `Bearer ${traderToken}`)
      .send({})
      .expect(200);

    expect(sizeRes.body.data.effectiveRiskPct).toBe('0.75');
    expect(sizeRes.body.data.effectiveLeverage).toBe(3);
    expect(sizeRes.body.data.cappedByTrackLimits).toBe(true);

    const perf = await request(baseUrl)
      .get('/api/v1/performance/summary?window=all')
      .set('Authorization', `Bearer ${traderToken}`)
      .expect(200);

    expect(perf.body.data.totalPublished).toBe(4);
    expect(perf.body.data.closedTradesCount).toBe(2);
    expect(perf.body.data.expiredCount).toBe(1);
    expect(perf.body.data.totalR).toBe('1.4'); // +2.4R win and -1.0R loss
    expect(perf.body.data.profitFactor).toBe('2.4');
  });

  it('enforces 5/hour/user rate limit on POST /api/v1/audits and updates on audit.completed', async () => {
    let jobSeq = 0;
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      jobSeq += 1;
      return new Response(JSON.stringify({ job_id: `audit_job_${jobSeq}` }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    // Non-universe ticker rejected before consuming quota
    await request(baseUrl)
      .post('/api/v1/audits')
      .set('Authorization', `Bearer ${traderToken}`)
      .send({ symbol: 'FAKECOINUSDT' })
      .expect(400);

    // 5 valid requests succeed with 202 Accepted
    for (let i = 1; i <= 5; i++) {
      const res = await request(baseUrl)
        .post('/api/v1/audits')
        .set('Authorization', `Bearer ${traderToken}`)
        .send({ symbol: 'BTCUSDT', side: 'LONG' })
        .expect(202);
      expect(res.body.data.remainingQuotaThisHour).toBe(5 - i);
    }

    // 6th request within the hour -> 429 Too Many Requests + Retry-After header
    const throttled = await request(baseUrl)
      .post('/api/v1/audits')
      .set('Authorization', `Bearer ${traderToken}`)
      .send({ symbol: 'BTCUSDT', side: 'LONG' })
      .expect(429);
    expect(throttled.headers['retry-after']).toBeDefined();

    // Complete audit_job_1 via Redis event
    await redis.publish(REDIS_CHANNELS.AUDIT_COMPLETED, {
      event: REDIS_CHANNELS.AUDIT_COMPLETED,
      version: 1,
      id: '01JAUDITDONE01',
      ts: new Date().toISOString(),
      producer: 'quant-ai',
      data: {
        job_id: 'audit_job_1',
        symbol: 'BTCUSDT',
        side: 'LONG',
        requested_by: traderUserId,
        verdict: 'APPROVE',
        total_score: 84,
        gates: [
          {
            gate: 'GATE_1_REGIME',
            passed: true,
            score: 14,
            max_score: 15,
            reason_code: 'ALIGNED',
            summary: 'BTC 1H+4H bullish trend intact.',
          },
        ],
        committee_notes: ['Spot CVD leads Perp CVD with healthy depth.'],
        completed_at: new Date().toISOString(),
      },
    });
    await new Promise((r) => setTimeout(r, 25));

    const completed = await request(baseUrl)
      .get('/api/v1/audits/audit_job_1')
      .set('Authorization', `Bearer ${traderToken}`)
      .expect(200);
    expect(completed.body.data.status).toBe('COMPLETED');
    expect(completed.body.data.result.verdict).toBe('APPROVE');
  });

  it('relays Redis signals.new to Socket.IO room in < 300ms, deduplicates alerts, and disconnects on session revocation', async () => {
    // Create notification rule matching LONG Track A/B signals
    await request(baseUrl)
      .post('/api/v1/notifications/rules')
      .set('Authorization', `Bearer ${traderToken}`)
      .send({
        name: 'Telegram A+ Longs',
        channel: 'TELEGRAM',
        telegramChatId: '99887766',
        minGrade: 'A+',
        sides: ['LONG'],
        tracks: ['A', 'B'],
        inflowAlerts: true,
      })
      .expect(201);

    const client: ClientSocket = createSocketClient(baseUrl, {
      auth: { token: traderToken },
      transports: ['websocket'],
    });

    await new Promise<void>((resolve, reject) => {
      client.once('realtime.ready', () => resolve());
      client.once('connect_error', reject);
    });

    const joinAck = (await client.emitWithAck('join', 'signals:long')) as { ok: boolean };
    expect(joinAck.ok).toBe(true);

    // Forbidden room join attempt blocked server-side
    const badJoin = (await client.emitWithAck('join', 'admin:system')) as { ok: boolean };
    expect(badJoin.ok).toBe(false);

    const newSignalPayload: SignalContract = {
      id: '01JNEWSIGBTC00000000000099',
      symbol: 'BTCUSDT',
      side: 'LONG',
      track: 'A',
      playbook: 'PB_MTF_TREND_PULLBACK',
      grade: 'A+',
      score: 91,
      state: 'ACTIVE_WAITING',
      ladder: [{ price: '95800', pct: 100 }],
      sl: '94600',
      tp: [
        { level: 1, price: '97000', close_pct: 50 },
        { level: 2, price: '98200', close_pct: 35 },
        { level: 3, price: '99500', close_pct: 15 },
      ],
      rr: '2.1',
      max_leverage: 10,
      depth_2pct_usd: '18500000',
      inflow: {
        spot_cvd_4h: '48000000',
        perp_cvd_4h: '19000000',
        oi_mcap_delta_pct: '4.2',
        cex_netflow_usd: '-25000000',
        funding_rate: '0.0001',
        funding_interval_h: 8,
        next_funding_at: new Date(Date.now() + 7200_000).toISOString(),
      },
      committee: {
        catalyst: 'No macro lockout; ETF inflows positive',
        trap: 'Clean orderbook depth without spoof walls',
        cro_summary: 'Approved Track A continuation setup',
      },
      invalidation: ['1H close below 94,600'],
      ttl_until: new Date(Date.now() + 14400_000).toISOString(),
      published_at: new Date().toISOString(),
      strategy_version: 'v1',
      prompt_versions: { cro: 'v1' },
    };

    const startMs = performance.now();
    const receivedPromise = new Promise<SignalContract>((resolve) => {
      client.once(REDIS_CHANNELS.SIGNALS_NEW, (data: SignalContract) => resolve(data));
    });

    const envelope = {
      event: REDIS_CHANNELS.SIGNALS_NEW,
      version: 1,
      id: '01JENVELOPE000099',
      ts: new Date().toISOString(),
      producer: 'quant-ai',
      data: newSignalPayload,
    };

    await redis.publish(REDIS_CHANNELS.SIGNALS_NEW, envelope);
    const received = await receivedPromise;
    const elapsedMs = performance.now() - startMs;

    expect(received.id).toBe('01JNEWSIGBTC00000000000099');
    expect(elapsedMs).toBeLessThan(300); // Phase 7 exit criterion: < 300 ms

    // Duplicate publish with same envelope ID must NOT create duplicate notification delivery
    await redis.publish(REDIS_CHANNELS.SIGNALS_NEW, envelope);
    await new Promise((r) => setTimeout(r, 30));

    const deliveries = await appDb.select().from(notificationDeliveries);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.status).toBe('SENT');

    // Invalid contract event is dropped and counted
    await redis.publish(REDIS_CHANNELS.SIGNALS_NEW, {
      event: REDIS_CHANNELS.SIGNALS_NEW,
      version: 1,
      id: '01JBADPAYLOAD',
      ts: new Date().toISOString(),
      producer: 'quant-ai',
      data: { broken: true },
    });
    await new Promise((r) => setTimeout(r, 20));

    // Revoking the active session immediately disconnects the open WebSocket stream
    const sessionsRes = await request(baseUrl)
      .get('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${traderToken}`)
      .expect(200);
    const currentSessionId = sessionsRes.body.data.find(
      (s: { isCurrent: boolean }) => s.isCurrent,
    ).id as string;

    const disconnectPromise = new Promise<void>((resolve) => {
      client.once('disconnect', () => resolve());
    });

    await request(baseUrl)
      .delete(`/api/v1/auth/sessions/${currentSessionId}`)
      .set('Authorization', `Bearer ${traderToken}`)
      .expect(204);

    await disconnectPromise;
    expect(client.connected).toBe(false);

    // Re-authenticate trader for remaining test assertions
    const reSignIn = await request(baseUrl)
      .post('/api/auth/sign-in/email')
      .send({ email: 'trader@crypto-ai.io', password: 'StrongPassword#2026' })
      .expect(200);
    traderToken =
      (reSignIn.headers['set-auth-token'] as string | undefined) ?? reSignIn.body.token;
  });

  it('enforces @Roles("admin") RBAC, playbook pause controls, and OOS backtest hard gate on strategy proposals', async () => {
    // Trader gets 403 Forbidden on admin routes
    await request(baseUrl)
      .get('/api/v1/admin/system/health')
      .set('Authorization', `Bearer ${traderToken}`)
      .expect(403);

    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 'ok',
          data_lag_s: 0.3,
          last_scan_at: new Date().toISOString(),
          active_strategy_version: 'v1',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ) as unknown as typeof fetch;

    const health = await request(baseUrl)
      .get('/api/v1/admin/system/health')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    expect(health.body.data.quantAi.reachable).toBe(true);
    expect(health.body.data.realtimeBridge.contractViolationTotal).toBeGreaterThanOrEqual(1);
    expect(health.body.data.llmCommittee24h.totalCostUsd).toBe('0.0145');

    // Pause a playbook
    const pauseRes = await request(baseUrl)
      .put('/api/v1/admin/playbooks/PB_NEG_FUNDING_SQUEEZE/pause')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isPaused: true, reason: 'Rolling 50-signal drift review' })
      .expect(200);
    expect(pauseRes.body.data.isPaused).toBe(true);

    // Create proposal with failing OOS expectancy -> approval must be blocked (422)
    const badProposal = await request(baseUrl)
      .post('/api/v1/admin/proposals')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        reportPeriod: '2026-W48',
        currentVersion: 'v1',
        proposedVersion: 'v2-bad',
        reportPayload: { suspected_causes: ['Thin weekend books'] },
        backtestSummary: {
          strategy_version: 'v2-bad',
          period_start: '2026-06-01',
          period_end: '2026-11-30',
          total_trades: 120,
          tp1_hit_rate_pct: '51.0',
          win_rate_pct: '44.0',
          profit_factor: '0.92',
          net_expectancy_r: '-0.08',
          max_drawdown_r: '14.2',
          oos_passed: false,
        },
      })
      .expect(201);

    await request(baseUrl)
      .post(`/api/v1/admin/proposals/${badProposal.body.data.id}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'APPROVED', reviewNote: 'Trying to force bad strategy' })
      .expect(422);

    // Create proposal with positive OOS expectancy -> approval succeeds
    const goodProposal = await request(baseUrl)
      .post('/api/v1/admin/proposals')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        reportPeriod: '2026-W48',
        currentVersion: 'v1',
        proposedVersion: 'v2',
        reportPayload: { suspected_causes: ['Tightened spoof cancel count'] },
        backtestSummary: {
          strategy_version: 'v2',
          period_start: '2026-06-01',
          period_end: '2026-11-30',
          total_trades: 140,
          tp1_hit_rate_pct: '66.4',
          win_rate_pct: '61.2',
          profit_factor: '1.84',
          net_expectancy_r: '0.34',
          max_drawdown_r: '7.5',
          oos_passed: true,
        },
      })
      .expect(201);

    const approved = await request(baseUrl)
      .post(`/api/v1/admin/proposals/${goodProposal.body.data.id}/review`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'APPROVED', reviewNote: 'OOS expectancy +0.34R verified' })
      .expect(200);

    expect(approved.body.data.status).toBe('APPROVED');
  });
});

async function seedQuantFixtures(quantDb: QuantDatabase): Promise<void> {
  const now = Date.now();

  await quantDb.insert(quantCoins).values([
    {
      symbol: 'BTCUSDT',
      baseAsset: 'BTC',
      exchanges: ['BINANCE', 'BYBIT'],
      hasBinanceSpot: true,
      primarySpotVenue: 'BINANCE',
      circulatingSupply: '19800000',
      mcapUsd: '1900000000000',
      fdvUsd: '2020000000000',
      sector: 'L1',
      track: 'A',
      tickSize: '0.1',
      stepSize: '0.001',
      fundingIntervalH: 8,
      isBlacklisted: false,
      listedAt: new Date('2020-01-01T00:00:00Z'),
    },
    {
      symbol: 'ARKMUSDT',
      baseAsset: 'ARKM',
      exchanges: ['BINANCE', 'BYBIT'],
      hasBinanceSpot: true,
      primarySpotVenue: 'BINANCE',
      circulatingSupply: '225000000',
      mcapUsd: '180000000',
      fdvUsd: '1400000000',
      sector: 'AI',
      track: 'B',
      tickSize: '0.001',
      stepSize: '0.1',
      fundingIntervalH: 4,
      isBlacklisted: false,
      listedAt: new Date('2023-08-01T00:00:00Z'),
    },
  ]);

  await quantDb.insert(quantUnlocks).values({
    id: 'unlock_arkm_1',
    symbol: 'ARKMUSDT',
    unlockAt: new Date(now + 10 * 86400_000),
    amount: '5000000',
    pctCirc: '2.2200',
    category: 'ECOSYSTEM',
  });

  await quantDb.insert(quantCandles1m).values([
    {
      symbol: 'ARKMUSDT',
      market: 'PERP',
      ts: new Date(now - 120_000),
      o: '1.390',
      h: '1.405',
      l: '1.388',
      c: '1.400',
      v: '120000',
      quoteV: '168000',
      takerBuyV: '75000',
    },
    {
      symbol: 'ARKMUSDT',
      market: 'PERP',
      ts: new Date(now - 60_000),
      o: '1.400',
      h: '1.415',
      l: '1.398',
      c: '1.410',
      v: '145000',
      quoteV: '204450',
      takerBuyV: '92000',
    },
  ]);

  await quantDb.insert(quantOrderflow1m).values([
    {
      symbol: 'ARKMUSDT',
      market: 'SPOT',
      ts: new Date(now - 60_000),
      buyUsd: '180000',
      sellUsd: '60000',
      cvdDeltaUsd: '120000',
      whaleBuyUsd: '85000',
      whaleSellUsd: '0',
      trades: 410,
    },
    {
      symbol: 'ARKMUSDT',
      market: 'PERP',
      ts: new Date(now - 60_000),
      buyUsd: '210000',
      sellUsd: '190000',
      cvdDeltaUsd: '20000',
      whaleBuyUsd: '30000',
      whaleSellUsd: '25000',
      trades: 620,
    },
  ]);

  await quantDb.insert(quantOpenInterest).values({
    symbol: 'ARKMUSDT',
    exchange: 'BINANCE',
    ts: new Date(now - 60_000),
    oiContracts: '30638297',
    oiUsd: '43200000',
  });

  await quantDb.insert(quantFunding).values({
    symbol: 'ARKMUSDT',
    exchange: 'BINANCE',
    ts: new Date(now - 60_000),
    rate: '-0.0032',
    intervalH: 4,
    mark: '1.410',
    index: '1.416',
    nextFundingAt: new Date(now + 3600_000),
  });

  await quantDb.insert(quantBookMetrics).values({
    symbol: 'ARKMUSDT',
    ts: new Date(now - 30_000),
    depth2PctBidUsd: '95000',
    depth2PctAskUsd: '90000',
    imbalance: '0.027027',
    spoofBid: false,
    spoofAsk: false,
  });

  const baseInflow = {
    spot_cvd_4h: '4200000',
    perp_cvd_4h: '300000',
    oi_mcap_delta_pct: '24',
    cex_netflow_usd: '-1100000',
    funding_rate: '-0.0032',
    funding_interval_h: 4,
    next_funding_at: new Date(now + 3600_000).toISOString(),
  };

  const baseCommittee = {
    catalyst: 'Catalyst clean — no imminent unlock within 72h',
    trap: 'Negative funding squeeze backed by spot accumulation',
    cro_summary: 'Approved Track B 3-rung ladder with 3x isolated cap',
  };

  await quantDb.insert(quantSignals).values([
    {
      id: '01JSIGNALARKM0000000000001',
      symbol: 'ARKMUSDT',
      side: 'LONG',
      track: 'B',
      playbook: 'PB_NEG_FUNDING_SQUEEZE',
      score: 89,
      grade: 'A+',
      state: 'ACTIVE_WAITING',
      ladder: [
        { price: '1.420', pct: 30 },
        { price: '1.400', pct: 40 },
        { price: '1.380', pct: 30 },
      ],
      sl: '1.310',
      tps: [
        { level: 1, price: '1.490', close_pct: 50 },
        { level: 2, price: '1.560', close_pct: 35 },
        { level: 3, price: '1.650', close_pct: 15 },
      ],
      rr: '2.4',
      maxLeverage: 3,
      depth2PctUsd: '185000',
      inflow: baseInflow,
      committee: baseCommittee,
      invalidation: ['15m close below 1.310', 'Funding flips positive > +0.03%'],
      gatePayload: { gate1: 14, gate2: 19, gate3: 32, gate4: 18, rrDepth: 6 },
      strategyVersion: 'v1',
      promptVersions: { catalyst: 'v1', trap: 'v1', cro: 'v1' },
      publishedAt: new Date(now - 1800_000),
      ttlUntil: new Date(now + 12600_000),
    },
    {
      id: '01JSIGNALHIST0000000000002',
      symbol: 'BTCUSDT',
      side: 'LONG',
      track: 'A',
      playbook: 'PB_MTF_TREND_PULLBACK',
      score: 86,
      grade: 'A+',
      state: 'CLOSED',
      ladder: [{ price: '92000', pct: 100 }],
      sl: '91000',
      tps: [{ level: 1, price: '94400', close_pct: 100 }],
      rr: '2.4',
      maxLeverage: 10,
      depth2PctUsd: '15000000',
      inflow: baseInflow,
      committee: baseCommittee,
      invalidation: [],
      gatePayload: {},
      strategyVersion: 'v1',
      promptVersions: {},
      publishedAt: new Date(now - 5 * 86400_000),
      ttlUntil: new Date(now - 5 * 86400_000 + 14400_000),
      closedAt: new Date(now - 4 * 86400_000),
      realizedR: '2.4',
    },
    {
      id: '01JSIGNALHIST0000000000003',
      symbol: 'ARKMUSDT',
      side: 'SHORT',
      track: 'B',
      playbook: 'PB_BLOWOFF_OI_FLUSH',
      score: 80,
      grade: 'A',
      state: 'STOPPED',
      ladder: [{ price: '1.600', pct: 100 }],
      sl: '1.680',
      tps: [{ level: 1, price: '1.420', close_pct: 100 }],
      rr: '2.25',
      maxLeverage: 3,
      depth2PctUsd: '140000',
      inflow: baseInflow,
      committee: baseCommittee,
      invalidation: [],
      gatePayload: {},
      strategyVersion: 'v1',
      promptVersions: {},
      publishedAt: new Date(now - 3 * 86400_000),
      ttlUntil: new Date(now - 3 * 86400_000 + 14400_000),
      closedAt: new Date(now - 2 * 86400_000),
      realizedR: '-1.0',
    },
    {
      id: '01JSIGNALHIST0000000000004',
      symbol: 'BTCUSDT',
      side: 'SHORT',
      track: 'A',
      playbook: 'PB_SWEEP_RECLAIM',
      score: 79,
      grade: 'A',
      state: 'EXPIRED',
      ladder: [{ price: '99000', pct: 100 }],
      sl: '100200',
      tps: [{ level: 1, price: '96600', close_pct: 100 }],
      rr: '2.0',
      maxLeverage: 10,
      depth2PctUsd: '15000000',
      inflow: baseInflow,
      committee: baseCommittee,
      invalidation: [],
      gatePayload: {},
      strategyVersion: 'v1',
      promptVersions: {},
      publishedAt: new Date(now - 2 * 86400_000),
      ttlUntil: new Date(now - 2 * 86400_000 + 14400_000),
      closedAt: new Date(now - 2 * 86400_000 + 14400_000),
    },
  ]);

  await quantDb.insert(quantSignalEvents).values({
    id: 'ev_arkm_1',
    signalId: '01JSIGNALARKM0000000000001',
    fromState: 'PENDING_COMMITTEE',
    toState: 'ACTIVE_WAITING',
    markPrice: '1.410',
    at: new Date(now - 1800_000),
  });

  await quantDb.insert(quantLlmCommitteeLogs).values({
    id: 'llm_log_1',
    signalId: '01JSIGNALARKM0000000000001',
    candidateId: 'cand_1',
    agent: 'chief_risk_officer',
    model: 'gpt-4o',
    promptVersion: 'v1',
    inputHash: 'sha256_abc',
    output: { decision: 'APPROVE', rationale: ['Strong spot absorption'] },
    tokensIn: 3200,
    tokensOut: 410,
    costUsd: '0.0145',
    latencyMs: 4200,
    at: new Date(now - 1805_000),
  });

  await quantDb.insert(quantPaperTrades).values([
    {
      signalId: '01JSIGNALHIST0000000000002',
      avgEntry: '92000',
      filledQty: '0.2',
      fills: [{ price: '92000', qty: '0.2' }],
      feesUsd: '7.36',
      fundingUsd: '-1.20',
      pnlUsd: '471.44',
      realizedR: '2.4',
    },
    {
      signalId: '01JSIGNALHIST0000000000003',
      avgEntry: '1.600',
      filledQty: '1000',
      fills: [{ price: '1.600', qty: '1000' }],
      feesUsd: '1.60',
      fundingUsd: '0',
      pnlUsd: '-81.60',
      realizedR: '-1.0',
    },
  ]);

  await quantDb.insert(quantCandidates).values([
    {
      id: 'cand_1',
      symbol: 'ARKMUSDT',
      side: 'LONG',
      track: 'B',
      playbook: 'PB_NEG_FUNDING_SQUEEZE',
      score: 89,
      gatePayload: {},
      committeeDecision: 'APPROVE',
      at: new Date(now - 1805_000),
    },
    {
      id: 'cand_2',
      symbol: 'BTCUSDT',
      side: 'SHORT',
      track: 'A',
      playbook: 'PB_BLOWOFF_OI_FLUSH',
      score: 72,
      gatePayload: {},
      committeeDecision: 'REJECT',
      outcomeRShadow: '-1.0',
      at: new Date(now - 3600_000),
    },
  ]);
}
