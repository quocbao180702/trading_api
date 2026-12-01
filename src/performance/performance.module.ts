import { Controller, Get, Inject, Injectable, Module, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Decimal } from 'decimal.js';
import { and, asc, eq, gte } from 'drizzle-orm';
import { z } from 'zod';
import { formatDecimal, toDecimal } from '../common/decimal.util.js';
import { GradeSchema, SideSchema, TrackSchema } from '../contracts/index.js';
import { QUANT_DB, type QuantDatabase } from '../database/database.module.js';
import { quantPaperTrades, quantSignals } from '../database/schema/quant.schema.js';

export const performanceQuerySchema = z.object({
  track: TrackSchema.optional(),
  side: SideSchema.optional(),
  grade: GradeSchema.optional(),
  playbook: z.string().trim().min(2).max(64).optional(),
  strategyVersion: z.string().trim().min(1).max(32).optional(),
  window: z.enum(['7d', '30d', '90d', 'all']).default('30d'),
});
export type PerformanceQueryDto = z.infer<typeof performanceQuerySchema>;

const WINDOW_DAYS: Record<Exclude<PerformanceQueryDto['window'], 'all'>, number> = {
  '7d': 7,
  '30d': 30,
  '90d': 90,
};

interface SignalWithPnl {
  id: string;
  symbol: string;
  side: string;
  track: string;
  playbook: string;
  grade: string;
  state: string;
  publishedAt: Date;
  closedAt: Date | null;
  realizedR: Decimal | null;
  pnlUsd: Decimal;
}

@Injectable()
export class PerformanceService {
  constructor(@Inject(QUANT_DB) private readonly quantDb: QuantDatabase) {}

  private async loadFilteredSignals(query: PerformanceQueryDto): Promise<SignalWithPnl[]> {
    const conditions = [];
    if (query.track) conditions.push(eq(quantSignals.track, query.track));
    if (query.side) conditions.push(eq(quantSignals.side, query.side));
    if (query.grade) conditions.push(eq(quantSignals.grade, query.grade));
    if (query.playbook) conditions.push(eq(quantSignals.playbook, query.playbook));
    if (query.strategyVersion) {
      conditions.push(eq(quantSignals.strategyVersion, query.strategyVersion));
    }
    if (query.window !== 'all') {
      const since = new Date(Date.now() - WINDOW_DAYS[query.window] * 24 * 60 * 60 * 1000);
      conditions.push(gte(quantSignals.publishedAt, since));
    }

    const rows = await this.quantDb
      .select({
        signal: quantSignals,
        trade: quantPaperTrades,
      })
      .from(quantSignals)
      .leftJoin(quantPaperTrades, eq(quantSignals.id, quantPaperTrades.signalId))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(asc(quantSignals.publishedAt));

    return rows
      .filter((r) => r.signal.state !== 'PENDING_COMMITTEE' && r.signal.state !== 'REJECTED')
      .map(({ signal, trade }) => ({
        id: signal.id,
        symbol: signal.symbol,
        side: signal.side,
        track: signal.track,
        playbook: signal.playbook,
        grade: signal.grade,
        state: signal.state,
        publishedAt: signal.publishedAt,
        closedAt: signal.closedAt,
        realizedR:
          signal.realizedR !== null
            ? toDecimal(signal.realizedR)
            : trade?.realizedR !== undefined
              ? toDecimal(trade.realizedR)
              : null,
        pnlUsd: trade ? toDecimal(trade.pnlUsd) : toDecimal(0),
      }));
  }

  private computeStats(items: SignalWithPnl[]) {
    let activeCount = 0;
    let expiredCount = 0;
    let invalidatedCount = 0;
    let closedTradesCount = 0;
    let tp1ReachedCount = 0;
    let winCount = 0;
    let grossProfitR = toDecimal(0);
    let grossLossAbsR = toDecimal(0);
    let totalR = toDecimal(0);
    let totalPnlUsd = toDecimal(0);

    let runningR = toDecimal(0);
    let peakR = toDecimal(0);
    let maxDrawdownR = toDecimal(0);

    for (const s of items) {
      if (['ACTIVE_WAITING', 'TRIGGERED', 'TP1_BE', 'TP2'].includes(s.state)) {
        activeCount += 1;
        if (s.state === 'TP1_BE' || s.state === 'TP2') {
          tp1ReachedCount += 1;
        }
        continue;
      }
      if (s.state === 'EXPIRED') {
        expiredCount += 1;
        continue;
      }
      if (s.state === 'INVALIDATED') {
        invalidatedCount += 1;
        continue;
      }

      // Triggered & closed paper trade states: STOPPED, BREAKEVEN, CLOSED
      closedTradesCount += 1;
      const r = s.realizedR ?? toDecimal(0);
      totalR = totalR.plus(r);
      totalPnlUsd = totalPnlUsd.plus(s.pnlUsd);

      if (s.state === 'BREAKEVEN' || r.gt(0)) {
        tp1ReachedCount += 1;
      }
      if (r.gt(0)) {
        winCount += 1;
        grossProfitR = grossProfitR.plus(r);
      } else if (r.lt(0)) {
        grossLossAbsR = grossLossAbsR.plus(r.abs());
      }

      runningR = runningR.plus(r);
      if (runningR.gt(peakR)) {
        peakR = runningR;
      }
      const dd = peakR.minus(runningR);
      if (dd.gt(maxDrawdownR)) {
        maxDrawdownR = dd;
      }
    }

    const tp1Denominator = closedTradesCount + activeCount;
    const tp1HitRatePct =
      tp1Denominator > 0
        ? formatDecimal(toDecimal(tp1ReachedCount).dividedBy(tp1Denominator).times(100), 2)
        : '0';
    const winRatePct =
      closedTradesCount > 0
        ? formatDecimal(toDecimal(winCount).dividedBy(closedTradesCount).times(100), 2)
        : '0';
    const netExpectancyR =
      closedTradesCount > 0 ? formatDecimal(totalR.dividedBy(closedTradesCount), 4) : '0';
    const profitFactor = grossLossAbsR.gt(0)
      ? formatDecimal(grossProfitR.dividedBy(grossLossAbsR), 3)
      : grossProfitR.gt(0)
        ? 'INF'
        : '0';

    return {
      totalPublished: items.length,
      activeCount,
      closedTradesCount,
      expiredCount,
      invalidatedCount,
      tp1HitRatePct,
      winRatePct,
      profitFactor,
      netExpectancyR,
      totalR: formatDecimal(totalR, 4),
      maxDrawdownR: formatDecimal(maxDrawdownR, 4),
      totalPaperPnlUsd: formatDecimal(totalPnlUsd, 2),
    };
  }

  async getSummary(query: PerformanceQueryDto) {
    const items = await this.loadFilteredSignals(query);
    return {
      window: query.window,
      ...this.computeStats(items),
    };
  }

  async getBreakdown(query: PerformanceQueryDto) {
    const items = await this.loadFilteredSignals(query);
    const groupBy = (keyFn: (s: SignalWithPnl) => string) => {
      const buckets = new Map<string, SignalWithPnl[]>();
      for (const item of items) {
        const k = keyFn(item);
        const list = buckets.get(k) ?? [];
        list.push(item);
        buckets.set(k, list);
      }
      return [...buckets.entries()].map(([key, bucket]) => ({
        key,
        ...this.computeStats(bucket),
      }));
    };

    return {
      byTrack: groupBy((s) => s.track),
      byPlaybook: groupBy((s) => s.playbook),
      byGrade: groupBy((s) => s.grade),
      bySide: groupBy((s) => s.side),
    };
  }

  async getEquityCurve(query: PerformanceQueryDto) {
    const items = await this.loadFilteredSignals(query);
    const closed = items
      .filter((s) => ['STOPPED', 'BREAKEVEN', 'CLOSED'].includes(s.state))
      .sort((a, b) => (a.closedAt ?? a.publishedAt).getTime() - (b.closedAt ?? b.publishedAt).getTime());

    let cumulativeR = toDecimal(0);
    let peakR = toDecimal(0);
    return closed.map((s) => {
      const r = s.realizedR ?? toDecimal(0);
      cumulativeR = cumulativeR.plus(r);
      if (cumulativeR.gt(peakR)) peakR = cumulativeR;
      const drawdownR = peakR.minus(cumulativeR);
      return {
        signalId: s.id,
        symbol: s.symbol,
        side: s.side,
        playbook: s.playbook,
        at: (s.closedAt ?? s.publishedAt).toISOString(),
        tradeR: formatDecimal(r, 4),
        cumulativeR: formatDecimal(cumulativeR, 4),
        drawdownR: formatDecimal(drawdownR, 4),
      };
    });
  }
}

@ApiTags('Performance Ledger')
@ApiBearerAuth()
@Controller('api/v1/performance')
export class PerformanceController {
  constructor(private readonly performance: PerformanceService) {}

  @Get('summary')
  @ApiOperation({
    summary:
      'Get honest historical performance metrics (win rate, PF, avg R, max DD, expired & invalidated counts)',
  })
  getSummary(@Query({ schema: performanceQuerySchema }) query: PerformanceQueryDto) {
    return this.performance.getSummary(query);
  }

  @Get('breakdown')
  @ApiOperation({ summary: 'Get performance breakdown by Track, Playbook, Grade, and Side' })
  getBreakdown(@Query({ schema: performanceQuerySchema }) query: PerformanceQueryDto) {
    return this.performance.getBreakdown(query);
  }

  @Get('equity-curve')
  @ApiOperation({ summary: 'Get chronological cumulative R and drawdown curve for charting' })
  getEquityCurve(@Query({ schema: performanceQuerySchema }) query: PerformanceQueryDto) {
    return this.performance.getEquityCurve(query);
  }
}

@Module({
  controllers: [PerformanceController],
  providers: [PerformanceService],
  exports: [PerformanceService],
})
export class PerformanceModule {}
