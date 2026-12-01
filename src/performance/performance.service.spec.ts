import { PerformanceService } from './performance.module.js';
import type { QuantDatabase } from '../database/database.module.js';

function createStubQuantDb(rows: Array<{ signal: Record<string, unknown>; trade: Record<string, unknown> | null }>): QuantDatabase {
  const chain = {
    from: () => chain,
    leftJoin: () => chain,
    where: () => chain,
    orderBy: async () => rows,
  };
  return {
    select: () => chain,
  } as unknown as QuantDatabase;
}

describe('PerformanceService (Honest Ledger & Exact Decimal Metrics)', () => {
  it('returns zeroed metrics safely when no signals have been published', async () => {
    const service = new PerformanceService(createStubQuantDb([]));
    const summary = await service.getSummary({ window: '30d' });

    expect(summary.totalPublished).toBe(0);
    expect(summary.winRatePct).toBe('0');
    expect(summary.profitFactor).toBe('0');
    expect(summary.netExpectancyR).toBe('0');
    expect(summary.maxDrawdownR).toBe('0');
  });

  it('computes max peak-to-trough R drawdown and preserves expired/invalidated counts', async () => {
    const t0 = new Date('2026-11-01T00:00:00Z');
    const t1 = new Date('2026-11-02T00:00:00Z');
    const t2 = new Date('2026-11-03T00:00:00Z');
    const t3 = new Date('2026-11-04T00:00:00Z');
    const t4 = new Date('2026-11-05T00:00:00Z');

    const rows = [
      {
        signal: {
          id: 's1',
          symbol: 'BTCUSDT',
          side: 'LONG',
          track: 'A',
          playbook: 'PB_A',
          grade: 'A+',
          state: 'CLOSED',
          publishedAt: t0,
          closedAt: t0,
          realizedR: '3.0',
        },
        trade: { pnlUsd: '300', realizedR: '3.0' },
      },
      {
        signal: {
          id: 's2',
          symbol: 'ETHUSDT',
          side: 'LONG',
          track: 'A',
          playbook: 'PB_A',
          grade: 'A',
          state: 'STOPPED',
          publishedAt: t1,
          closedAt: t1,
          realizedR: '-1.0',
        },
        trade: { pnlUsd: '-100', realizedR: '-1.0' },
      },
      {
        signal: {
          id: 's3',
          symbol: 'SOLUSDT',
          side: 'SHORT',
          track: 'B',
          playbook: 'PB_B',
          grade: 'A',
          state: 'STOPPED',
          publishedAt: t2,
          closedAt: t2,
          realizedR: '-1.0',
        },
        trade: { pnlUsd: '-50', realizedR: '-1.0' },
      },
      {
        signal: {
          id: 's4',
          symbol: 'ARKMUSDT',
          side: 'LONG',
          track: 'B',
          playbook: 'PB_B',
          grade: 'A+',
          state: 'EXPIRED',
          publishedAt: t3,
          closedAt: t3,
          realizedR: null,
        },
        trade: null,
      },
      {
        signal: {
          id: 's5',
          symbol: 'WLDUSDT',
          side: 'SHORT',
          track: 'B',
          playbook: 'PB_B',
          grade: 'A',
          state: 'INVALIDATED',
          publishedAt: t4,
          closedAt: t4,
          realizedR: null,
        },
        trade: null,
      },
    ];

    const service = new PerformanceService(createStubQuantDb(rows));
    const summary = await service.getSummary({ window: 'all' });

    expect(summary.totalPublished).toBe(5);
    expect(summary.closedTradesCount).toBe(3);
    expect(summary.expiredCount).toBe(1);
    expect(summary.invalidatedCount).toBe(1);
    // Cumulative R path: +3.0 -> +2.0 -> +1.0 => peak 3.0, trough 1.0 => maxDrawdownR = 2
    expect(summary.totalR).toBe('1');
    expect(summary.maxDrawdownR).toBe('2');
    expect(summary.profitFactor).toBe('1.5');
    expect(summary.totalPaperPnlUsd).toBe('150');

    const curve = await service.getEquityCurve({ window: 'all' });
    expect(curve).toHaveLength(3);
    expect(curve[2]!.drawdownR).toBe('2');
  });
});
