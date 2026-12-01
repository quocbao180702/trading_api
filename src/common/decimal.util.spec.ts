import {
  calculatePositionSize,
  computeWeightedAverageEntry,
  formatDecimal,
  isSignalExtended,
  roundPriceToTick,
} from './decimal.util.js';

describe('decimal.util (Exact Financial Math & Domain Guardrails)', () => {
  it('computes exact weighted average entry without IEEE-754 float drift', () => {
    const avg = computeWeightedAverageEntry([
      { price: '1.420', pct: 30 },
      { price: '1.400', pct: 40 },
      { price: '1.380', pct: 30 },
    ]);
    expect(formatDecimal(avg)).toBe('1.4');
  });

  it('rounds SL away from entry and TP toward entry per crypto-domain-rules', () => {
    expect(roundPriceToTick('1.3149', '0.01', 'SL_LONG')).toBe('1.31');
    expect(roundPriceToTick('1.3101', '0.01', 'SL_SHORT')).toBe('1.32');
    expect(roundPriceToTick('1.499', '0.01', 'TP_LONG')).toBe('1.49');
    expect(roundPriceToTick('1.491', '0.01', 'TP_SHORT')).toBe('1.5');
  });

  it('flags ACTIVE_WAITING signal as extended when mark price exceeds 0.35R past entry zone', () => {
    const ladder = [
      { price: '100', pct: 50 },
      { price: '98', pct: 50 },
    ];
    // avgEntry = 99, sl = 89 => 1R = 10, 0.35R = 3.5, highestEntry = 100 => extended above 103.5
    expect(
      isSignalExtended({
        side: 'LONG',
        state: 'ACTIVE_WAITING',
        ladder,
        sl: '89',
        markPrice: '103.4',
      }),
    ).toBe(false);

    expect(
      isSignalExtended({
        side: 'LONG',
        state: 'ACTIVE_WAITING',
        ladder,
        sl: '89',
        markPrice: '103.6',
      }),
    ).toBe(true);

    // Triggered signals are never marked "waiting extended"
    expect(
      isSignalExtended({
        side: 'LONG',
        state: 'TRIGGERED',
        ladder,
        sl: '89',
        markPrice: '110',
      }),
    ).toBe(false);
  });

  it('enforces Track B hard caps (max 3x leverage, max 0.75% risk) and rounds down to stepSize', () => {
    const res = calculatePositionSize({
      equityUsd: '10000',
      riskPct: '2.0', // Exceeds Track B 0.75% cap -> clamped to 0.75% ($75 max risk)
      track: 'B',
      side: 'LONG',
      ladder: [
        { price: '1.420', pct: 30 },
        { price: '1.400', pct: 40 },
        { price: '1.380', pct: 30 },
      ],
      sl: '1.310',
      maxSignalLeverage: 5,
      requestedLeverage: 10, // Clamped to Track B max 3x
      stepSize: '0.1',
    });

    expect(res.cappedByTrackLimits).toBe(true);
    expect(res.effectiveRiskPct).toBe('0.75');
    expect(res.effectiveLeverage).toBe(3);
    expect(res.avgEntryPrice).toBe('1.4');
    // 1R per unit = 1.40 - 1.31 = 0.09; $75 / 0.09 = 833.333... -> rounded down to stepSize 0.1 = 833.3
    expect(res.totalQuantity).toBe('833.3');
    expect(res.rungs).toHaveLength(3);
  });

  it('caps notional size when leverage limit is tighter than stop-distance risk budget', () => {
    const res = calculatePositionSize({
      equityUsd: '1000',
      riskPct: '1.0', // $10 risk, tight 0.1% stop would imply $10,000 notional, but Track A 10x caps at $10,000; 2x caps at $2,000
      track: 'A',
      side: 'LONG',
      ladder: [{ price: '100', pct: 100 }],
      sl: '99.9',
      maxSignalLeverage: 2,
      stepSize: '0.01',
    });

    expect(res.effectiveLeverage).toBe(2);
    expect(res.positionSizeUsdt).toBe('2000');
    expect(res.totalQuantity).toBe('20');
    expect(res.marginRequiredUsdt).toBe('1000');
  });
});
