import { Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { formatDecimal, toDecimal } from '../common/decimal.util.js';
import {
  type InflowAlert,
  InflowAlertSchema,
  type InflowSnapshot,
  InflowSnapshotSchema,
  SectorSchema,
  TrackSchema,
} from '../contracts/index.js';
import { REDIS_KEYS, RedisService } from '../redis/redis.module.js';

export const radarQuerySchema = z.object({
  track: TrackSchema.optional(),
  sector: SectorSchema.optional(),
  onlyAnomalies: z.stringbool().default(false),
  sortBy: z.enum(['whale_z', 'spot_cvd', 'oi_delta']).default('whale_z'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type RadarQueryDto = z.infer<typeof radarQuerySchema>;

export const alertsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type AlertsQueryDto = z.infer<typeof alertsQuerySchema>;

@Injectable()
export class InflowsService {
  constructor(private readonly redis: RedisService) {}

  async getSnapshotMap(): Promise<Map<string, InflowSnapshot>> {
    const raw = await this.redis.getJson<unknown[]>(REDIS_KEYS.INFLOWS_SNAPSHOT);
    const map = new Map<string, InflowSnapshot>();
    if (!Array.isArray(raw)) return map;
    for (const item of raw) {
      const parsed = InflowSnapshotSchema.safeParse(item);
      if (parsed.success) {
        map.set(parsed.data.symbol, parsed.data);
      }
    }
    return map;
  }

  async getRadar(query: RadarQueryDto): Promise<InflowSnapshot[]> {
    const map = await this.getSnapshotMap();
    let items = [...map.values()];

    if (query.track) {
      items = items.filter((i) => i.track === query.track);
    }
    if (query.sector) {
      items = items.filter((i) => i.sector === query.sector);
    }
    if (query.onlyAnomalies) {
      items = items.filter(
        (i) =>
          i.stealth_accumulation ||
          i.funding_squeeze_candidate ||
          i.whale_deposit_alert ||
          toDecimal(i.whale_z_score).abs().gte('2.5'),
      );
    }

    items.sort((a, b) => {
      if (query.sortBy === 'spot_cvd') {
        return toDecimal(b.spot_cvd_4h_usd).comparedTo(toDecimal(a.spot_cvd_4h_usd));
      }
      if (query.sortBy === 'oi_delta') {
        return toDecimal(b.oi_delta_4h_pct).comparedTo(toDecimal(a.oi_delta_4h_pct));
      }
      return toDecimal(b.whale_z_score).abs().comparedTo(toDecimal(a.whale_z_score).abs());
    });

    return items.slice(0, query.limit);
  }

  async getSectorRotation() {
    const map = await this.getSnapshotMap();
    const groups = new Map<
      string,
      {
        sector: string;
        coinCount: number;
        spotCvd4hUsd: ReturnType<typeof toDecimal>;
        perpCvd4hUsd: ReturnType<typeof toDecimal>;
        whaleNet4hUsd: ReturnType<typeof toDecimal>;
        squeezeCount: number;
        stealthCount: number;
      }
    >();

    for (const item of map.values()) {
      const existing = groups.get(item.sector) ?? {
        sector: item.sector,
        coinCount: 0,
        spotCvd4hUsd: toDecimal(0),
        perpCvd4hUsd: toDecimal(0),
        whaleNet4hUsd: toDecimal(0),
        squeezeCount: 0,
        stealthCount: 0,
      };
      existing.coinCount += 1;
      existing.spotCvd4hUsd = existing.spotCvd4hUsd.plus(toDecimal(item.spot_cvd_4h_usd));
      existing.perpCvd4hUsd = existing.perpCvd4hUsd.plus(toDecimal(item.perp_cvd_4h_usd));
      existing.whaleNet4hUsd = existing.whaleNet4hUsd.plus(toDecimal(item.whale_net_4h_usd));
      if (item.funding_squeeze_candidate) existing.squeezeCount += 1;
      if (item.stealth_accumulation) existing.stealthCount += 1;
      groups.set(item.sector, existing);
    }

    const ranked = [...groups.values()].sort((a, b) =>
      b.spotCvd4hUsd.comparedTo(a.spotCvd4hUsd),
    );

    return ranked.map((g, index) => ({
      rank: index + 1,
      sector: g.sector,
      coinCount: g.coinCount,
      spotCvd4hUsd: formatDecimal(g.spotCvd4hUsd, 2),
      perpCvd4hUsd: formatDecimal(g.perpCvd4hUsd, 2),
      whaleNet4hUsd: formatDecimal(g.whaleNet4hUsd, 2),
      squeezeCount: g.squeezeCount,
      stealthCount: g.stealthCount,
    }));
  }

  async getRecentAlerts(limit = 30): Promise<InflowAlert[]> {
    const rawList = await this.redis.lrange(REDIS_KEYS.INFLOWS_ALERTS_RECENT, 0, limit - 1);
    const out: InflowAlert[] = [];
    for (const raw of rawList) {
      try {
        const parsed = InflowAlertSchema.safeParse(JSON.parse(raw));
        if (parsed.success) {
          out.push(parsed.data);
        }
      } catch {
        // Ignore invalid entries
      }
    }
    return out;
  }
}

@ApiTags('Money Inflows & Sector Rotation')
@ApiBearerAuth()
@Controller('api/v1/inflows')
export class InflowsController {
  constructor(private readonly inflows: InflowsService) {}

  @Get('radar')
  @ApiOperation({ summary: 'Get real-time Money Inflow Radar across Track A & Track B coins' })
  getRadar(@Query({ schema: radarQuerySchema }) query: RadarQueryDto) {
    return this.inflows.getRadar(query);
  }

  @Get('sectors')
  @ApiOperation({ summary: 'Get sector rotation rankings aggregated by 4h Spot CVD & Whale Netflow' })
  getSectors() {
    return this.inflows.getSectorRotation();
  }

  @Get('alerts')
  @ApiOperation({ summary: 'Get recent whale accumulation, stealth OI, and CEX deposit alerts' })
  getAlerts(@Query({ schema: alertsQuerySchema }) query: AlertsQueryDto) {
    return this.inflows.getRecentAlerts(query.limit);
  }
}

@Module({
  controllers: [InflowsController],
  providers: [InflowsService],
  exports: [InflowsService],
})
export class InflowsModule {}
