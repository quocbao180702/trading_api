import { Controller, Get, Inject, Injectable, Module } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  HealthCheck,
  HealthCheckService,
  HealthIndicatorService,
  TerminusModule,
} from '@nestjs/terminus';
import { SkipThrottle } from '@nestjs/throttler';
import { sql } from 'drizzle-orm';
import { Public, SkipEnvelope } from '../common/decorators/auth.decorators.js';
import {
  APP_DB,
  type AppDatabase,
  QUANT_DB,
  type QuantDatabase,
} from '../database/database.module.js';
import { RedisService } from '../redis/redis.module.js';

@Injectable()
export class InfrastructureHealthIndicator {
  constructor(
    private readonly indicators: HealthIndicatorService,
    @Inject(APP_DB) private readonly appDb: AppDatabase,
    @Inject(QUANT_DB) private readonly quantDb: QuantDatabase,
    private readonly redis: RedisService,
  ) {}

  async checkAppDb() {
    const indicator = this.indicators.check('app_db');
    try {
      await this.appDb.execute(sql`SELECT 1`);
      return indicator.up();
    } catch (err) {
      return indicator.down({
        message: err instanceof Error ? err.message : 'app_db unreachable',
      });
    }
  }

  async checkQuantDb() {
    const indicator = this.indicators.check('quant_db');
    try {
      await this.quantDb.execute(sql`SELECT 1`);
      return indicator.up();
    } catch (err) {
      return indicator.down({
        message: err instanceof Error ? err.message : 'quant_db unreachable',
      });
    }
  }

  async checkRedis() {
    const indicator = this.indicators.check('redis');
    try {
      const pong = await this.redis.ping();
      return pong === 'PONG' ? indicator.up() : indicator.down({ response: pong });
    } catch (err) {
      return indicator.down({
        message: err instanceof Error ? err.message : 'redis unreachable',
      });
    }
  }
}

@ApiTags('Health & Readiness')
@Public()
@SkipThrottle()
@SkipEnvelope()
@Controller()
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly infra: InfrastructureHealthIndicator,
  ) {}

  @Get('health')
  @ApiOperation({ summary: 'Liveness probe (never touches external dependencies)' })
  liveness() {
    return {
      status: 'ok',
      service: 'trading-api',
      timestamp: new Date().toISOString(),
    };
  }

  @Get('ready')
  @HealthCheck()
  @ApiOperation({ summary: 'Readiness probe checking PostgreSQL (app + quant) and Redis' })
  readiness() {
    return this.health.check([
      () => this.infra.checkAppDb(),
      () => this.infra.checkQuantDb(),
      () => this.infra.checkRedis(),
    ]);
  }
}

@Module({
  imports: [TerminusModule.forRoot({ gracefulShutdownTimeoutMs: 1000 })],
  controllers: [HealthController],
  providers: [InfrastructureHealthIndicator],
})
export class HealthModule {}
