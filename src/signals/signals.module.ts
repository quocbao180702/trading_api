import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  Query,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { and, asc, desc, eq, inArray, lt } from 'drizzle-orm';
import { z } from 'zod';
import { CurrentUser } from '../common/decorators/auth.decorators.js';
import {
  calculatePositionSize,
  formatDecimal,
  isSignalExtended,
  toDecimal,
} from '../common/decimal.util.js';
import type { CursorPaginatedPayload } from '../common/http/response-envelope.interceptor.js';
import type { AuthenticatedUser } from '../common/request-context.service.js';
import {
  ACTIVE_SIGNAL_STATES,
  GradeSchema,
  PositiveDecimalStringSchema,
  type Side,
  SideSchema,
  SignalStateSchema,
  type Ticker,
  TickerSchema,
   type Track,
  TrackSchema,
} from '../contracts/index.js';
import { QUANT_DB, type QuantDatabase } from '../database/database.module.js';
import {
  quantCoins,
  quantLlmCommitteeLogs,
  quantPaperTrades,
  quantSignalEvents,
  quantSignals,
  type QuantCoinRow,
  type QuantSignalRow,
} from '../database/schema/quant.schema.js';
import { REDIS_KEYS, RedisService } from '../redis/redis.module.js';
import { UsersModule, UsersRepository } from '../users/users.module.js';

const signalIdSchema = z.string().min(8).max(36);

export const listSignalsQuerySchema = z.object({
  side: SideSchema.optional(),
  track: TrackSchema.optional(),
  grade: GradeSchema.optional(),
  playbook: z.string().trim().min(2).max(64).optional(),
  symbol: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{2,20}$/)
    .optional(),
  stateScope: z.enum(['ACTIVE', 'TERMINAL', 'ALL']).default('ACTIVE'),
  state: SignalStateSchema.optional(),
  cursor: z.string().min(8).max(36).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type ListSignalsQueryDto = z.infer<typeof listSignalsQuerySchema>;

export const positionSizeBodySchema = z.object({
  equityUsd: PositiveDecimalStringSchema.optional(),
  riskPct: PositiveDecimalStringSchema.optional(),
  leverage: z.coerce.number().int().min(1).max(20).optional(),
});
export type PositionSizeBodyDto = z.infer<typeof positionSizeBodySchema>;

@Injectable()
export class SignalsRepository {
  constructor(@Inject(QUANT_DB) private readonly quantDb: QuantDatabase) {}

  async listSignals(query: ListSignalsQueryDto) {
    const conditions = [];

    if (query.side) conditions.push(eq(quantSignals.side, query.side));
    if (query.track) conditions.push(eq(quantSignals.track, query.track));
    if (query.grade) conditions.push(eq(quantSignals.grade, query.grade));
    if (query.playbook) conditions.push(eq(quantSignals.playbook, query.playbook));
    if (query.symbol) conditions.push(eq(quantSignals.symbol, query.symbol));

    if (query.state) {
      conditions.push(eq(quantSignals.state, query.state));
    } else if (query.stateScope === 'ACTIVE') {
      conditions.push(inArray(quantSignals.state, [...ACTIVE_SIGNAL_STATES]));
      // US-3.1: Only A / A+ signals in Long / Short tabs
      if (!query.grade) {
        conditions.push(inArray(quantSignals.grade, ['A+', 'A']));
      }
    } else if (query.stateScope === 'TERMINAL') {
      conditions.push(
        inArray(quantSignals.state, ['STOPPED', 'BREAKEVEN', 'CLOSED', 'EXPIRED', 'INVALIDATED']),
      );
    }

    if (query.cursor) {
      conditions.push(lt(quantSignals.id, query.cursor));
    }

    const rows = await this.quantDb
      .select({
        signal: quantSignals,
        coin: quantCoins,
      })
      .from(quantSignals)
      .leftJoin(quantCoins, eq(quantSignals.symbol, quantCoins.symbol))
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(desc(quantSignals.id))
      .limit(query.limit + 1);

    const hasMore = rows.length > query.limit;
    const pageRows = rows.slice(0, query.limit);
    const nextCursor = hasMore ? pageRows[pageRows.length - 1]!.signal.id : null;

    return { rows: pageRows, nextCursor };
  }

  async findByIdWithCoin(id: string): Promise<{ signal: QuantSignalRow; coin: QuantCoinRow | null } | null> {
    const [row] = await this.quantDb
      .select({
        signal: quantSignals,
        coin: quantCoins,
      })
      .from(quantSignals)
      .leftJoin(quantCoins, eq(quantSignals.symbol, quantCoins.symbol))
      .where(eq(quantSignals.id, id))
      .limit(1);

    return row ?? null;
  }

  async getSignalDossierRelations(signalId: string) {
    const [events, committeeLogs, paperTradeRows] = await Promise.all([
      this.quantDb
        .select()
        .from(quantSignalEvents)
        .where(eq(quantSignalEvents.signalId, signalId))
        .orderBy(asc(quantSignalEvents.at)),
      this.quantDb
        .select()
        .from(quantLlmCommitteeLogs)
        .where(eq(quantLlmCommitteeLogs.signalId, signalId))
        .orderBy(asc(quantLlmCommitteeLogs.at)),
      this.quantDb
        .select()
        .from(quantPaperTrades)
        .where(eq(quantPaperTrades.signalId, signalId))
        .limit(1),
    ]);

    return {
      events,
      committeeLogs,
      paperTrade: paperTradeRows[0] ?? null,
    };
  }
}

@Injectable()
export class SignalsService {
  constructor(
    private readonly repo: SignalsRepository,
    private readonly usersRepo: UsersRepository,
    private readonly redis: RedisService,
  ) {}

  private async getMarkPrice(symbol: string): Promise<string | null> {
    const cached = await this.redis.getJson<unknown>(`${REDIS_KEYS.TICKER_PREFIX}${symbol}`);
    if (!cached) return null;
    const parsed = TickerSchema.safeParse(cached);
    return parsed.success ? (parsed.data as Ticker).mark_price : null;
  }

  private mapSignalCard(
    signal: QuantSignalRow,
    coin: QuantCoinRow | null,
    markPrice: string | null,
  ) {
    const slFormatted = formatDecimal(toDecimal(signal.sl));
    const extended = isSignalExtended({
      side: signal.side as Side,
      state: signal.state,
      ladder: signal.ladder,
      sl: slFormatted,
      markPrice,
    });

    return {
      id: signal.id,
      symbol: signal.symbol,
      side: signal.side,
      track: signal.track,
      sector: coin?.sector ?? 'Other',
      mcapUsd: coin ? formatDecimal(toDecimal(coin.mcapUsd), 2) : null,
      tickSize: coin ? formatDecimal(toDecimal(coin.tickSize)) : '0.0001',
      stepSize: coin ? formatDecimal(toDecimal(coin.stepSize)) : '0.001',
      playbook: signal.playbook,
      grade: signal.grade,
      score: signal.score,
      state: signal.state,
      extended,
      markPrice,
      ladder: signal.ladder,
      sl: slFormatted,
      tp: signal.tps,
      rr: formatDecimal(toDecimal(signal.rr), 2),
      max_leverage: signal.maxLeverage,
      depth_2pct_usd: formatDecimal(toDecimal(signal.depth2PctUsd), 2),
      inflow: signal.inflow,
      committee: signal.committee,
      invalidation: signal.invalidation,
      strategy_version: signal.strategyVersion,
      prompt_versions: signal.promptVersions,
      published_at: signal.publishedAt.toISOString(),
      ttl_until: signal.ttlUntil.toISOString(),
      closed_at: signal.closedAt?.toISOString() ?? null,
      realized_r: signal.realizedR !== null ? formatDecimal(toDecimal(signal.realizedR), 4) : null,
    };
  }

  async listSignals(query: ListSignalsQueryDto): Promise<CursorPaginatedPayload> {
    const { rows, nextCursor } = await this.repo.listSignals(query);
    const items = await Promise.all(
      rows.map(async ({ signal, coin }) => {
        const markPrice = await this.getMarkPrice(signal.symbol);
        return this.mapSignalCard(signal, coin, markPrice);
      }),
    );

    return {
      items,
      nextCursor,
      meta: {
        count: items.length,
        emptyStateMessage:
          items.length === 0 ? '0 high-probability setups — capital preservation active' : null,
      },
    };
  }

  async getSignalDossier(id: string) {
    const found = await this.repo.findByIdWithCoin(id);
    if (!found) {
      throw new NotFoundException(`Signal ${id} not found`);
    }
    const [markPrice, relations] = await Promise.all([
      this.getMarkPrice(found.signal.symbol),
      this.repo.getSignalDossierRelations(id),
    ]);

    return {
      signal: this.mapSignalCard(found.signal, found.coin, markPrice),
      gatePayload: found.signal.gatePayload,
      timeline: relations.events.map((ev) => ({
        id: ev.id,
        fromState: ev.fromState,
        toState: ev.toState,
        markPrice: formatDecimal(toDecimal(ev.markPrice)),
        at: ev.at.toISOString(),
      })),
      committeeDossier: relations.committeeLogs.map((log) => ({
        id: log.id,
        agent: log.agent,
        model: log.model,
        promptVersion: log.promptVersion,
        output: log.output,
        latencyMs: log.latencyMs,
        at: log.at.toISOString(),
      })),
      paperTrade: relations.paperTrade
        ? {
            avgEntry: formatDecimal(toDecimal(relations.paperTrade.avgEntry)),
            filledQty: formatDecimal(toDecimal(relations.paperTrade.filledQty)),
            fills: relations.paperTrade.fills,
            feesUsd: formatDecimal(toDecimal(relations.paperTrade.feesUsd), 4),
            fundingUsd: formatDecimal(toDecimal(relations.paperTrade.fundingUsd), 4),
            pnlUsd: formatDecimal(toDecimal(relations.paperTrade.pnlUsd), 4),
            realizedR: formatDecimal(toDecimal(relations.paperTrade.realizedR), 4),
          }
        : null,
    };
  }

  async computePositionSize(userId: string, signalId: string, body: PositionSizeBodyDto) {
    const found = await this.repo.findByIdWithCoin(signalId);
    if (!found) {
      throw new NotFoundException(`Signal ${signalId} not found`);
    }
    if (!found.coin) {
      throw new UnprocessableEntityException({
        code: 'MISSING_COIN_SPEC',
        message: `Exchange stepSize/tickSize metadata missing for ${found.signal.symbol} (fail-closed)`,
      });
    }
    const settings = await this.usersRepo.getOrCreateSettings(userId);
    const equityUsd = body.equityUsd ?? formatDecimal(toDecimal(settings.equityUsd), 8);
    const riskPct = body.riskPct ?? formatDecimal(toDecimal(settings.riskPct), 4);
    const stepSize = formatDecimal(toDecimal(found.coin.stepSize));

    try {
      return calculatePositionSize({
        equityUsd,
        riskPct,
        track: found.signal.track as Track,
        side: found.signal.side as Side,
        ladder: found.signal.ladder,
        sl: formatDecimal(toDecimal(found.signal.sl)),
        maxSignalLeverage: found.signal.maxLeverage,
        requestedLeverage: body.leverage,
        stepSize,
      });
    } catch (err) {
      throw new BadRequestException(err instanceof Error ? err.message : 'Invalid sizing inputs');
    }
  }
}

@ApiTags('Signals & Position Calculator')
@ApiBearerAuth()
@Controller('api/v1/signals')
export class SignalsController {
  constructor(private readonly signals: SignalsService) {}

  @Get()
  @ApiOperation({
    summary: 'List A/A+ signals with cursor pagination and live mark-price extended detection',
  })
  list(@Query({ schema: listSignalsQuerySchema }) query: ListSignalsQueryDto) {
    return this.signals.listSignals(query);
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get full Deep-Dive Signal Dossier (gates, state timeline, AI committee, paper fills)',
  })
  getOne(@Param('id', { schema: signalIdSchema }) id: string) {
    return this.signals.getSignalDossier(id);
  }

  @Post(':id/position-size')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Compute exact Decimal position size, ladder quantities, and margin enforcing Track A/B caps',
  })
  computePositionSize(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', { schema: signalIdSchema }) id: string,
    @Body({ schema: positionSizeBodySchema }) body: PositionSizeBodyDto,
  ) {
    return this.signals.computePositionSize(user.id, id, body);
  }
}

@Module({
  imports: [UsersModule],
  controllers: [SignalsController],
  providers: [SignalsRepository, SignalsService],
  exports: [SignalsService, SignalsRepository],
})
export class SignalsModule {}
