import {
  Controller,
  Get,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Decimal } from 'decimal.js';
import { and, asc, desc, eq, gte } from 'drizzle-orm';
import { z } from 'zod';
import { CurrentUser } from '../common/decorators/auth.decorators.js';
import { formatDecimal, toDecimal } from '../common/decimal.util.js';
import type { AuthenticatedUser } from '../common/request-context.service.js';
import {
  type RegimeState,
  RegimeStateSchema,
  SectorSchema,
  type Ticker,
  TickerSchema,
  TrackSchema,
} from '../contracts/index.js';
import { QUANT_DB, type QuantDatabase } from '../database/database.module.js';
import {
  quantBookMetrics,
  quantCandles1m,
  quantCoins,
  quantFunding,
  quantOpenInterest,
  quantOrderflow1m,
  quantUnlocks,
  type QuantCoinRow,
} from '../database/schema/quant.schema.js';
import { InflowsModule, InflowsService } from '../inflows/inflows.module.js';
import { REDIS_KEYS, RedisService } from '../redis/redis.module.js';
import { WatchlistFilterPresetSchema } from '../users/users.schemas.js';
import { WatchlistsModule, WatchlistsRepository } from '../watchlists/watchlists.module.js';

const symbolParamSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{2,20}$/);

export const liveWatchlistQuerySchema = z.object({
  filter: WatchlistFilterPresetSchema.default('ALL'),
  sector: SectorSchema.optional(),
  search: z.string().trim().max(24).optional(),
  watchlistId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type LiveWatchlistQueryDto = z.infer<typeof liveWatchlistQuerySchema>;

export const coinsQuerySchema = z.object({
  track: TrackSchema.optional(),
  sector: SectorSchema.optional(),
});
export type CoinsQueryDto = z.infer<typeof coinsQuerySchema>;

export const candlesQuerySchema = z.object({
  market: z.enum(['PERP', 'SPOT']).default('PERP'),
  tf: z.enum(['1m', '5m', '15m', '1h', '4h', '1d']).default('15m'),
  limit: z.coerce.number().int().min(10).max(1000).default(500),
});
export type CandlesQueryDto = z.infer<typeof candlesQuerySchema>;

export const derivativesQuerySchema = z.object({
  limit: z.coerce.number().int().min(10).max(500).default(240),
});
export type DerivativesQueryDto = z.infer<typeof derivativesQuerySchema>;

const TF_MINUTES: Record<CandlesQueryDto['tf'], number> = {
  '1m': 1,
  '5m': 5,
  '15m': 15,
  '1h': 60,
  '4h': 240,
  '1d': 1440,
};

@Injectable()
export class MarketRepository {
  constructor(@Inject(QUANT_DB) private readonly quantDb: QuantDatabase) {}

  async listUniverseCoins(filters?: { track?: string; sector?: string }): Promise<QuantCoinRow[]> {
    const conditions = [eq(quantCoins.isBlacklisted, false)];
    if (filters?.track) conditions.push(eq(quantCoins.track, filters.track));
    if (filters?.sector) conditions.push(eq(quantCoins.sector, filters.sector));

    return this.quantDb
      .select()
      .from(quantCoins)
      .where(and(...conditions))
      .orderBy(asc(quantCoins.symbol));
  }

  async findCoin(symbol: string): Promise<QuantCoinRow | null> {
    const [row] = await this.quantDb
      .select()
      .from(quantCoins)
      .where(eq(quantCoins.symbol, symbol))
      .limit(1);
    return row ?? null;
  }

  async listUpcomingUnlocks(symbol: string) {
    const now = new Date();
    return this.quantDb
      .select()
      .from(quantUnlocks)
      .where(and(eq(quantUnlocks.symbol, symbol), gte(quantUnlocks.unlockAt, now)))
      .orderBy(asc(quantUnlocks.unlockAt))
      .limit(10);
  }

  async getLatestBookMetric(symbol: string) {
    const [row] = await this.quantDb
      .select()
      .from(quantBookMetrics)
      .where(eq(quantBookMetrics.symbol, symbol))
      .orderBy(desc(quantBookMetrics.ts))
      .limit(1);
    return row ?? null;
  }

  async getCandles(symbol: string, market: 'PERP' | 'SPOT', tf: CandlesQueryDto['tf'], limit: number) {
    const bucketMin = TF_MINUTES[tf];
    // Fetch enough 1m closed bars to build up to `limit` aggregated candles cleanly
    const rawLimit = Math.min(limit * bucketMin, 10_000);
    const rows = await this.quantDb
      .select()
      .from(quantCandles1m)
      .where(and(eq(quantCandles1m.symbol, symbol), eq(quantCandles1m.market, market)))
      .orderBy(desc(quantCandles1m.ts))
      .limit(rawLimit);

    const chronological = rows.reverse();
    if (bucketMin === 1) {
      return chronological.slice(-limit).map((r) => ({
        ts: r.ts.toISOString(),
        o: formatDecimal(toDecimal(r.o)),
        h: formatDecimal(toDecimal(r.h)),
        l: formatDecimal(toDecimal(r.l)),
        c: formatDecimal(toDecimal(r.c)),
        v: formatDecimal(toDecimal(r.v)),
        quoteV: formatDecimal(toDecimal(r.quoteV), 4),
      }));
    }

    const bucketMs = bucketMin * 60_000;
    const nowBucket = Math.floor(Date.now() / bucketMs) * bucketMs;
    const buckets = new Map<
      number,
      {
        ts: string;
        o: Decimal;
        h: Decimal;
        l: Decimal;
        c: Decimal;
        v: Decimal;
        quoteV: Decimal;
      }
    >();

    for (const r of chronological) {
      const bucketStart = Math.floor(r.ts.getTime() / bucketMs) * bucketMs;
      // Golden Rule #4: Closed candles only (never emit live forming HTF bucket)
      if (bucketStart >= nowBucket) {
        continue;
      }
      const existing = buckets.get(bucketStart);
      const o = toDecimal(r.o);
      const h = toDecimal(r.h);
      const l = toDecimal(r.l);
      const c = toDecimal(r.c);
      const v = toDecimal(r.v);
      const qv = toDecimal(r.quoteV);

      if (!existing) {
        buckets.set(bucketStart, {
          ts: new Date(bucketStart).toISOString(),
          o,
          h,
          l,
          c,
          v,
          quoteV: qv,
        });
      } else {
        existing.h = Decimal.max(existing.h, h);
        existing.l = Decimal.min(existing.l, l);
        existing.c = c;
        existing.v = existing.v.plus(v);
        existing.quoteV = existing.quoteV.plus(qv);
      }
    }

    return [...buckets.values()].slice(-limit).map((b) => ({
      ts: b.ts,
      o: formatDecimal(b.o),
      h: formatDecimal(b.h),
      l: formatDecimal(b.l),
      c: formatDecimal(b.c),
      v: formatDecimal(b.v),
      quoteV: formatDecimal(b.quoteV, 4),
    }));
  }

  async getDerivativesSeries(symbol: string, limit: number) {
    const [spotFlow, perpFlow, oiRows, fundingRows, bookRow] = await Promise.all([
      this.quantDb
        .select()
        .from(quantOrderflow1m)
        .where(and(eq(quantOrderflow1m.symbol, symbol), eq(quantOrderflow1m.market, 'SPOT')))
        .orderBy(desc(quantOrderflow1m.ts))
        .limit(limit),
      this.quantDb
        .select()
        .from(quantOrderflow1m)
        .where(and(eq(quantOrderflow1m.symbol, symbol), eq(quantOrderflow1m.market, 'PERP')))
        .orderBy(desc(quantOrderflow1m.ts))
        .limit(limit),
      this.quantDb
        .select()
        .from(quantOpenInterest)
        .where(eq(quantOpenInterest.symbol, symbol))
        .orderBy(desc(quantOpenInterest.ts))
        .limit(limit),
      this.quantDb
        .select()
        .from(quantFunding)
        .where(eq(quantFunding.symbol, symbol))
        .orderBy(desc(quantFunding.ts))
        .limit(limit),
      this.getLatestBookMetric(symbol),
    ]);

    const buildCumulativeCvd = (rows: typeof spotFlow) => {
      let running = toDecimal(0);
      return rows.reverse().map((r) => {
        running = running.plus(toDecimal(r.cvdDeltaUsd));
        return {
          ts: r.ts.toISOString(),
          cvdDeltaUsd: formatDecimal(toDecimal(r.cvdDeltaUsd), 2),
          cumulativeCvdUsd: formatDecimal(running, 2),
          whaleBuyUsd: formatDecimal(toDecimal(r.whaleBuyUsd), 2),
          whaleSellUsd: formatDecimal(toDecimal(r.whaleSellUsd), 2),
        };
      });
    };

    return {
      symbol,
      spotCvd: buildCumulativeCvd(spotFlow),
      perpCvd: buildCumulativeCvd(perpFlow),
      openInterest: oiRows.reverse().map((r) => ({
        ts: r.ts.toISOString(),
        exchange: r.exchange,
        oiContracts: formatDecimal(toDecimal(r.oiContracts), 4),
        oiUsd: formatDecimal(toDecimal(r.oiUsd), 2),
      })),
      funding: fundingRows.reverse().map((r) => ({
        ts: r.ts.toISOString(),
        exchange: r.exchange,
        rate: formatDecimal(toDecimal(r.rate), 8),
        intervalH: r.intervalH,
        mark: formatDecimal(toDecimal(r.mark)),
        index: formatDecimal(toDecimal(r.index)),
        nextFundingAt: r.nextFundingAt?.toISOString() ?? null,
      })),
      orderbook: bookRow
        ? {
            ts: bookRow.ts.toISOString(),
            depth2PctBidUsd: formatDecimal(toDecimal(bookRow.depth2PctBidUsd), 2),
            depth2PctAskUsd: formatDecimal(toDecimal(bookRow.depth2PctAskUsd), 2),
            imbalance: formatDecimal(toDecimal(bookRow.imbalance), 6),
            spoofBid: bookRow.spoofBid,
            spoofAsk: bookRow.spoofAsk,
          }
        : null,
    };
  }
}

@Injectable()
export class MarketService {
  constructor(
    private readonly repo: MarketRepository,
    private readonly inflows: InflowsService,
    private readonly watchlistsRepo: WatchlistsRepository,
    private readonly redis: RedisService,
  ) {}

  async getCurrentRegime(): Promise<RegimeState> {
    const cached = await this.redis.getJson<unknown>(REDIS_KEYS.REGIME_CURRENT);
    if (cached) {
      const parsed = RegimeStateSchema.safeParse(cached);
      if (parsed.success) {
        return parsed.data;
      }
    }
    // Fail-safe neutral state before Python publishes its first regime snapshot
    return {
      stance: 'NEUTRAL_ROTATION',
      btc_price: '0',
      btc_change_24h_pct: '0',
      btcd_pct: '0',
      btcd_trend_4h: 'FLAT',
      top_inflow_sectors: [],
      next_macro_event: null,
      narrator_summary: 'Awaiting initial regime telemetry from quant-ai scanner.',
      prompt_version: 'v1',
      kill_switch_active: false,
      kill_switch_reason: null,
      updated_at: new Date().toISOString(),
    };
  }

  async getLatestTicker(symbol: string): Promise<Ticker | null> {
    const cached = await this.redis.getJson<unknown>(`${REDIS_KEYS.TICKER_PREFIX}${symbol}`);
    if (!cached) return null;
    const parsed = TickerSchema.safeParse(cached);
    return parsed.success ? parsed.data : null;
  }

  private mapCoinRow(coin: QuantCoinRow) {
    return {
      symbol: coin.symbol,
      baseAsset: coin.baseAsset,
      exchanges: coin.exchanges,
      hasBinanceSpot: coin.hasBinanceSpot,
      primarySpotVenue: coin.primarySpotVenue,
      dexPoolAddress: coin.dexPoolAddress,
      chain: coin.chain,
      mcapUsd: formatDecimal(toDecimal(coin.mcapUsd), 2),
      fdvUsd: formatDecimal(toDecimal(coin.fdvUsd), 2),
      sector: coin.sector,
      track: coin.track,
      tickSize: formatDecimal(toDecimal(coin.tickSize)),
      stepSize: formatDecimal(toDecimal(coin.stepSize)),
      fundingIntervalH: coin.fundingIntervalH,
      listedAt: coin.listedAt.toISOString(),
    };
  }

  async listCoins(query: CoinsQueryDto) {
    const rows = await this.repo.listUniverseCoins(query);
    return rows.map((c) => this.mapCoinRow(c));
  }

  async getCoinDetail(symbol: string) {
    const coin = await this.repo.findCoin(symbol);
    if (!coin || coin.isBlacklisted) {
      throw new NotFoundException(`Symbol ${symbol} is not in the active coin universe`);
    }
    const [unlocks, book, ticker, inflowMap] = await Promise.all([
      this.repo.listUpcomingUnlocks(symbol),
      this.repo.getLatestBookMetric(symbol),
      this.getLatestTicker(symbol),
      this.inflows.getSnapshotMap(),
    ]);

    return {
      coin: this.mapCoinRow(coin),
      ticker,
      inflow: inflowMap.get(symbol) ?? null,
      upcomingUnlocks: unlocks.map((u) => ({
        id: u.id,
        unlockAt: u.unlockAt.toISOString(),
        amount: formatDecimal(toDecimal(u.amount), 4),
        pctCirc: formatDecimal(toDecimal(u.pctCirc), 4),
        category: u.category,
      })),
      orderbook: book
        ? {
            ts: book.ts.toISOString(),
            depth2PctBidUsd: formatDecimal(toDecimal(book.depth2PctBidUsd), 2),
            depth2PctAskUsd: formatDecimal(toDecimal(book.depth2PctAskUsd), 2),
            imbalance: formatDecimal(toDecimal(book.imbalance), 6),
            spoofBid: book.spoofBid,
            spoofAsk: book.spoofAsk,
          }
        : null,
    };
  }

  async getLiveWatchlist(userId: string, query: LiveWatchlistQueryDto) {
    let symbolAllowlist: Set<string> | null = null;
    if (query.watchlistId) {
      const wl = await this.watchlistsRepo.findByIdForUser(userId, query.watchlistId);
      if (!wl) {
        throw new NotFoundException('Watchlist not found');
      }
      symbolAllowlist = new Set(wl.symbols);
    }

    const [coins, inflowMap] = await Promise.all([
      this.repo.listUniverseCoins({ sector: query.sector }),
      this.inflows.getSnapshotMap(),
    ]);

    const searchUpper = query.search?.toUpperCase();
    const enriched = await Promise.all(
      coins.map(async (coin) => {
        if (symbolAllowlist && !symbolAllowlist.has(coin.symbol)) return null;
        if (
          searchUpper &&
          !coin.symbol.includes(searchUpper) &&
          !coin.baseAsset.toUpperCase().includes(searchUpper)
        ) {
          return null;
        }
        const inflow = inflowMap.get(coin.symbol) ?? null;

        // Preset filters per US-2.2: All / Majors / Low-Cap / Funding Squeeze / Whale Deposits
        if (query.filter === 'MAJORS' && coin.track !== 'A') return null;
        if (query.filter === 'LOW_CAP' && coin.track !== 'B') return null;
        if (query.filter === 'FUNDING_SQUEEZE' && !inflow?.funding_squeeze_candidate) return null;
        if (query.filter === 'WHALE_DEPOSITS' && !inflow?.whale_deposit_alert) return null;

        const ticker = await this.getLatestTicker(coin.symbol);
        return {
          ...this.mapCoinRow(coin),
          markPrice: ticker?.mark_price ?? inflow?.mark_price ?? null,
          priceChange24hPct: ticker?.change_24h_pct ?? inflow?.price_change_24h_pct ?? null,
          volume24hUsd: inflow?.volume_24h_usd ?? null,
          spotCvd4hUsd: inflow?.spot_cvd_4h_usd ?? null,
          perpCvd4hUsd: inflow?.perp_cvd_4h_usd ?? null,
          oiDelta4hPct: inflow?.oi_delta_4h_pct ?? null,
          fundingRate: ticker?.funding_rate ?? inflow?.funding_rate ?? null,
          nextFundingAt: ticker?.next_funding_at ?? inflow?.next_funding_at ?? null,
          fundingSqueezeCandidate: inflow?.funding_squeeze_candidate ?? false,
          whaleDepositAlert: inflow?.whale_deposit_alert ?? false,
          stealthAccumulation: inflow?.stealth_accumulation ?? false,
        };
      }),
    );

    return enriched.filter((item): item is NonNullable<typeof item> => item !== null).slice(0, query.limit);
  }

  async getCandles(symbol: string, query: CandlesQueryDto) {
    const coin = await this.repo.findCoin(symbol);
    if (!coin || coin.isBlacklisted) {
      throw new NotFoundException(`Symbol ${symbol} is not in the active coin universe`);
    }
    const candles = await this.repo.getCandles(symbol, query.market, query.tf, query.limit);
    return {
      symbol,
      market: query.market,
      timeframe: query.tf,
      tickSize: formatDecimal(toDecimal(coin.tickSize)),
      candles,
    };
  }

  async getDerivatives(symbol: string, query: DerivativesQueryDto) {
    const coin = await this.repo.findCoin(symbol);
    if (!coin || coin.isBlacklisted) {
      throw new NotFoundException(`Symbol ${symbol} is not in the active coin universe`);
    }
    return this.repo.getDerivativesSeries(symbol, query.limit);
  }
}

@ApiTags('Market, Regime & Charts')
@ApiBearerAuth()
@Controller('api/v1/market')
export class MarketController {
  constructor(private readonly market: MarketService) {}

  @Get('regime')
  @ApiOperation({ summary: 'Get live Gate 1 Regime & AI Narrator banner state' })
  getRegime() {
    return this.market.getCurrentRegime();
  }

  @Get('watchlist')
  @ApiOperation({
    summary:
      'Get live enriched Crypto Watchlist filtered by All / Majors / Low-Cap / Funding Squeeze / Whale Deposits',
  })
  getLiveWatchlist(
    @CurrentUser() user: AuthenticatedUser,
    @Query({ schema: liveWatchlistQuerySchema }) query: LiveWatchlistQueryDto,
  ) {
    return this.market.getLiveWatchlist(user.id, query);
  }

  @Get('coins')
  @ApiOperation({ summary: 'List eligible perpetual futures universe coins' })
  listCoins(@Query({ schema: coinsQuerySchema }) query: CoinsQueryDto) {
    return this.market.listCoins(query);
  }

  @Get('coins/:symbol')
  @ApiOperation({ summary: 'Get coin metadata, upcoming unlocks, and live orderbook depth' })
  getCoin(@Param('symbol', { schema: symbolParamSchema }) symbol: string) {
    return this.market.getCoinDetail(symbol);
  }

  @Get('coins/:symbol/candles')
  @ApiOperation({ summary: 'Get closed OHLCV candles for CoinDrawer Lightweight Charts' })
  getCandles(
    @Param('symbol', { schema: symbolParamSchema }) symbol: string,
    @Query({ schema: candlesQuerySchema }) query: CandlesQueryDto,
  ) {
    return this.market.getCandles(symbol, query);
  }

  @Get('coins/:symbol/derivatives')
  @ApiOperation({
    summary: 'Get Spot/Perp CVD, Open Interest, Funding history, and Spoof/Depth metrics',
  })
  getDerivatives(
    @Param('symbol', { schema: symbolParamSchema }) symbol: string,
    @Query({ schema: derivativesQuerySchema }) query: DerivativesQueryDto,
  ) {
    return this.market.getDerivatives(symbol, query);
  }
}

@Module({
  imports: [InflowsModule, WatchlistsModule],
  controllers: [MarketController],
  providers: [MarketRepository, MarketService],
  exports: [MarketService, MarketRepository],
})
export class MarketModule {}
