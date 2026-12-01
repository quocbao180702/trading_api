import { Decimal } from 'decimal.js';
import type { LadderRung, Side, Track } from '../contracts/index.js';

export const MoneyDecimal = Decimal.clone({
  precision: 38,
  rounding: Decimal.ROUND_HALF_EVEN,
  toExpNeg: -30,
  toExpPos: 38,
});

export const TRACK_RISK_LIMITS = {
  A: {
    maxLeverage: 10,
    defaultRiskPct: '1.0',
    maxRiskPct: '1.5',
  },
  B: {
    maxLeverage: 3,
    defaultRiskPct: '0.5',
    maxRiskPct: '0.75',
  },
} as const;

export function toDecimal(value: string | number | Decimal): Decimal {
  return new MoneyDecimal(value);
}

export function formatDecimal(value: Decimal, maxScale = 18): string {
  const fixed = value.toDecimalPlaces(maxScale, Decimal.ROUND_HALF_EVEN).toFixed();
  if (!fixed.includes('.')) return fixed;
  return fixed.replace(/\.?0+$/, '');
}

/**
 * Computes weighted average entry price across entry ladder rungs using exact Decimal arithmetic.
 */
export function computeWeightedAverageEntry(ladder: readonly LadderRung[]): Decimal {
  if (ladder.length === 0) {
    throw new Error('Entry ladder cannot be empty');
  }
  let weightedSum = toDecimal(0);
  let totalWeight = toDecimal(0);
  for (const rung of ladder) {
    const price = toDecimal(rung.price);
    const weight = toDecimal(rung.pct);
    weightedSum = weightedSum.plus(price.times(weight));
    totalWeight = totalWeight.plus(weight);
  }
  if (totalWeight.lte(0)) {
    throw new Error('Entry ladder total percentage must be positive');
  }
  return weightedSum.dividedBy(totalWeight);
}

/**
 * Rounds order prices to `tickSize` per crypto-domain-rules:
 * - SL rounds AWAY from entry (wider stop, safer against wick noise)
 * - TP rounds TOWARD entry (conservative fill)
 */
export function roundPriceToTick(
  price: string,
  tickSize: string,
  mode: 'SL_LONG' | 'SL_SHORT' | 'TP_LONG' | 'TP_SHORT',
): string {
  const p = toDecimal(price);
  const tick = toDecimal(tickSize);
  if (tick.lte(0)) return formatDecimal(p);

  const roundingMode =
    mode === 'SL_LONG' || mode === 'TP_LONG' ? Decimal.ROUND_DOWN : Decimal.ROUND_UP;
  const ticks = p.dividedBy(tick).toDecimalPlaces(0, roundingMode);
  return formatDecimal(ticks.times(tick));
}

export function roundQtyDownToStep(qty: Decimal, stepSize: string): Decimal {
  const step = toDecimal(stepSize);
  if (step.lte(0)) return qty;
  const steps = qty.dividedBy(step).toDecimalPlaces(0, Decimal.ROUND_DOWN);
  return steps.times(step);
}

/**
 * Evaluates US-3.2 / signal-lifecycle extended state:
 * Returns true if markPrice has moved > extendedRThreshold (0.35R) past the entry zone
 * while the signal is still waiting for entry.
 */
export function isSignalExtended(params: {
  side: Side;
  state: string;
  ladder: readonly LadderRung[];
  sl: string;
  markPrice: string | null | undefined;
  extendedRThreshold?: string;
}): boolean {
  if (params.state !== 'ACTIVE_WAITING' || !params.markPrice) {
    return false;
  }
  const avgEntry = computeWeightedAverageEntry(params.ladder);
  const sl = toDecimal(params.sl);
  const oneR = avgEntry.minus(sl).abs();
  if (oneR.lte(0)) return false;

  const threshold = toDecimal(params.extendedRThreshold ?? '0.35');
  const mark = toDecimal(params.markPrice);
  const prices = params.ladder.map((r) => toDecimal(r.price));

  if (params.side === 'LONG') {
    const highestEntry = Decimal.max(...prices);
    return mark.gt(highestEntry.plus(oneR.times(threshold)));
  }
  const lowestEntry = Decimal.min(...prices);
  return mark.lt(lowestEntry.minus(oneR.times(threshold)));
}

export interface PositionSizeCalculationInput {
  equityUsd: string;
  riskPct: string;
  track: Track;
  side: Side;
  ladder: readonly LadderRung[];
  sl: string;
  maxSignalLeverage: number;
  requestedLeverage?: number;
  stepSize: string;
}

export interface PositionSizeCalculationResult {
  equityUsd: string;
  requestedRiskPct: string;
  effectiveRiskPct: string;
  effectiveLeverage: number;
  cappedByTrackLimits: boolean;
  avgEntryPrice: string;
  slPrice: string;
  stopDistancePct: string;
  riskUsd: string;
  positionSizeUsdt: string;
  totalQuantity: string;
  marginRequiredUsdt: string;
  rungs: Array<{
    pct: number;
    price: string;
    quantity: string;
    notionalUsdt: string;
  }>;
}

/**
 * Deterministic position-size calculator (US-4.2 & Strategy Rulebook §8):
 * Size_USDT = (Equity * Risk%) / (|AvgEntry - SL| / AvgEntry)
 * Enforces Track A (max 10x, 1.5% risk) & Track B (max 3x, 0.75% risk) caps,
 * and rounds quantities DOWN to exchange `stepSize`.
 */
export function calculatePositionSize(
  input: PositionSizeCalculationInput,
): PositionSizeCalculationResult {
  const equity = toDecimal(input.equityUsd);
  const requestedRisk = toDecimal(input.riskPct);
  if (equity.lte(0)) {
    throw new Error('Equity must be positive');
  }
  if (requestedRisk.lte(0)) {
    throw new Error('Risk percentage must be positive');
  }

  const limits = TRACK_RISK_LIMITS[input.track];
  const maxRisk = toDecimal(limits.maxRiskPct);
  const effectiveRisk = Decimal.min(requestedRisk, maxRisk);

  const hardMaxLeverage = Math.min(limits.maxLeverage, input.maxSignalLeverage);
  const desiredLeverage = input.requestedLeverage ?? hardMaxLeverage;
  const effectiveLeverage = Math.max(1, Math.min(desiredLeverage, hardMaxLeverage));

  const cappedByTrackLimits =
    effectiveRisk.lt(requestedRisk) || effectiveLeverage < (input.requestedLeverage ?? desiredLeverage);

  const avgEntry = computeWeightedAverageEntry(input.ladder);
  const sl = toDecimal(input.sl);
  const stopDist = avgEntry.minus(sl).abs();
  if (stopDist.lte(0)) {
    throw new Error('Invalid signal: entry equals stop loss');
  }

  const stopDistanceRatio = stopDist.dividedBy(avgEntry);
  const targetRiskUsd = equity.times(effectiveRisk).dividedBy(100);
  const rawNotionalUsdt = targetRiskUsd.dividedBy(stopDistanceRatio);
  const maxLeverageNotionalUsdt = equity.times(effectiveLeverage);
  const cappedNotionalUsdt = Decimal.min(rawNotionalUsdt, maxLeverageNotionalUsdt);

  const rawTotalQty = cappedNotionalUsdt.dividedBy(avgEntry);
  const totalQty = roundQtyDownToStep(rawTotalQty, input.stepSize);
  const actualNotionalUsdt = totalQty.times(avgEntry);
  const actualRiskUsd = totalQty.times(stopDist);
  const marginRequiredUsdt = actualNotionalUsdt.dividedBy(effectiveLeverage);

  const totalWeight = input.ladder.reduce((acc, r) => acc + r.pct, 0);
  const rungs = input.ladder.map((rung) => {
    const rungShare = toDecimal(rung.pct).dividedBy(totalWeight);
    const rungQty = roundQtyDownToStep(totalQty.times(rungShare), input.stepSize);
    const rungPrice = toDecimal(rung.price);
    return {
      pct: rung.pct,
      price: formatDecimal(rungPrice),
      quantity: formatDecimal(rungQty),
      notionalUsdt: formatDecimal(rungQty.times(rungPrice), 8),
    };
  });

  return {
    equityUsd: formatDecimal(equity, 8),
    requestedRiskPct: formatDecimal(requestedRisk, 4),
    effectiveRiskPct: formatDecimal(effectiveRisk, 4),
    effectiveLeverage,
    cappedByTrackLimits,
    avgEntryPrice: formatDecimal(avgEntry),
    slPrice: formatDecimal(sl),
    stopDistancePct: formatDecimal(stopDistanceRatio.times(100), 4),
    riskUsd: formatDecimal(actualRiskUsd, 8),
    positionSizeUsdt: formatDecimal(actualNotionalUsdt, 8),
    totalQuantity: formatDecimal(totalQty),
    marginRequiredUsdt: formatDecimal(marginRequiredUsdt, 8),
    rungs,
  };
}
