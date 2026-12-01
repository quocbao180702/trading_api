import { ServiceUnavailableException } from '@nestjs/common';
import { QuantAiClientService } from './quant-ai-client.module.js';
import type { AppConfigService } from '../config/config.module.js';
import { RequestContextService } from '../common/request-context.service.js';

describe('QuantAiClientService (Resilience & Fail-Closed Circuit Breaker)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  function createService(overrides: Record<string, unknown> = {}) {
    const values: Record<string, unknown> = {
      QUANT_AI_BASE_URL: 'http://quant-ai.internal:8000',
      QUANT_AI_INTERNAL_TOKEN: 'secret-internal-token-1234567890',
      QUANT_AI_TIMEOUT_MS: 2000,
      QUANT_AI_CB_FAILURE_THRESHOLD: 2,
      QUANT_AI_CB_OPEN_MS: 50,
      ...overrides,
    };
    const fakeConfig = {
      get: (k: string) => values[k],
    } as unknown as AppConfigService;
    const reqCtx = new RequestContextService();
    return { service: new QuantAiClientService(fakeConfig, reqCtx), reqCtx };
  }

  it('propagates X-Internal-Token and X-Request-Id on /internal/audit', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ job_id: 'job_01JXYZ' }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { service, reqCtx } = createService();
    const res = await reqCtx.run(
      { requestId: 'req-trace-99', ipAddress: '127.0.0.1', userAgent: 'vitest' },
      () => service.submitOnDemandAudit({ symbol: 'BTCUSDT', side: 'LONG', requestedBy: 'u1' }),
    );

    expect(res.jobId).toBe('job_01JXYZ');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://quant-ai.internal:8000/internal/audit');
    expect((init.headers as Record<string, string>)['X-Internal-Token']).toBe(
      'secret-internal-token-1234567890',
    );
    expect((init.headers as Record<string, string>)['X-Request-Id']).toBe('req-trace-99');
  });

  it('trips circuit breaker to OPEN after consecutive failures and recovers after cooldown', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
      .mockResolvedValueOnce(new Response('service down', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 'ok', data_lag_s: 0.4 }), { status: 200 }),
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { service } = createService({ QUANT_AI_CB_FAILURE_THRESHOLD: 2, QUANT_AI_CB_OPEN_MS: 40 });

    await expect(service.checkHealth()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(service.getCircuitStatus().state).toBe('CLOSED');

    await expect(service.checkHealth()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(service.getCircuitStatus().state).toBe('OPEN');

    // While OPEN, fails closed immediately without invoking fetch
    await expect(service.checkHealth()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Wait for cooldown -> HALF_OPEN -> successful probe resets to CLOSED
    await new Promise((r) => setTimeout(r, 55));
    expect(service.getCircuitStatus().state).toBe('HALF_OPEN');

    const health = await service.checkHealth();
    expect(health.status).toBe('ok');
    expect(service.getCircuitStatus().state).toBe('CLOSED');
  });
});
