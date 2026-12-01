import { RedisBridgeService, RealtimeGateway } from './realtime.module.js';
import type { AuditsService } from '../audits/audits.module.js';
import type { NotificationsService } from '../notifications/notifications.module.js';
import type { RedisService } from '../redis/redis.module.js';

describe('RedisBridgeService & Ticker Throttling', () => {
  it('drops malformed envelopes and increments contractViolationTotal', async () => {
    const redisStub = {
      setJson: vi.fn(),
      lpushTrim: vi.fn(),
      subscribe: vi.fn(),
      psubscribe: vi.fn(),
    } as unknown as RedisService;
    const emitToRoomMock = vi.fn();
    const gatewayStub = {
      emitToRoom: emitToRoomMock,
      emitThrottledTicker: vi.fn(),
      getConnectedClientCount: () => 2,
    } as unknown as RealtimeGateway;
    const auditsStub = { completeFromEvent: vi.fn() } as unknown as AuditsService;
    const notifStub = {
      evaluateSignalEvent: vi.fn(),
      evaluateInflowAlertEvent: vi.fn(),
    } as unknown as NotificationsService;

    const bridge = new RedisBridgeService(redisStub, gatewayStub, auditsStub, notifStub);

    await bridge.handleRawEvent('signals.new', 'not-valid-json');
    await bridge.handleRawEvent(
      'signals.new',
      JSON.stringify({
        event: 'signals.new',
        version: 1,
        id: '01JTESTBAD001',
        ts: new Date().toISOString(),
        producer: 'quant-ai',
        data: { symbol: 'BTCUSDT', side: 'LONG' }, // Missing required fields
      }),
    );

    const metrics = bridge.getBridgeMetrics();
    expect(metrics.contractViolationTotal).toBe(2);
    expect(metrics.messagesProcessedTotal).toBe(0);
    expect(emitToRoomMock).not.toHaveBeenCalled();
  });

  it('throttles ticker emits to at most 1 per second per symbol', () => {
    const gateway = new RealtimeGateway({} as never, {} as never);
    const emitMock = vi.fn();
    gateway.server = {
      to: () => ({ emit: emitMock }),
    } as never;

    const now = new Date().toISOString();
    gateway.emitThrottledTicker({ symbol: 'BTCUSDT', mark_price: '96000', ts: now });
    gateway.emitThrottledTicker({ symbol: 'BTCUSDT', mark_price: '96010', ts: now });
    gateway.emitThrottledTicker({ symbol: 'ETHUSDT', mark_price: '3400', ts: now });

    expect(emitMock).toHaveBeenCalledTimes(2); // 1 for BTCUSDT, 1 for ETHUSDT; 2nd BTCUSDT burst dropped
  });
});
