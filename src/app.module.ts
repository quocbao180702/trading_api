import { Module, StandardSchemaValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ScheduleModule } from '@nestjs/schedule';
import { AdminModule } from './admin/admin.module.js';
import { QuantAiClientModule } from './ai-client/quant-ai-client.module.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuditLogModule } from './audit-log/audit-log.module.js';
import { AuditsModule } from './audits/audits.module.js';
import { AuthModule } from './auth/auth.module.js';
import { ApiExceptionFilter } from './common/http/api-exception.filter.js';
import { ResponseEnvelopeInterceptor } from './common/http/response-envelope.interceptor.js';
import { RateLimitModule } from './common/rate-limit.module.js';
import { AppConfigModule } from './config/config.module.js';
import { DatabaseModule } from './database/database.module.js';
import { HealthModule } from './health/health.module.js';
import { InflowsModule } from './inflows/inflows.module.js';
import { MarketModule } from './market/market.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { ObserveInstrument, ObserveModule } from './observe.js';
import { PerformanceModule } from './performance/performance.module.js';
import { RealtimeModule } from './realtime/realtime.module.js';
import { RedisModule } from './redis/redis.module.js';
import { SignalsModule } from './signals/signals.module.js';
import { UsersModule } from './users/users.module.js';
import { WatchlistsModule } from './watchlists/watchlists.module.js';

export { ObserveInstrument, ObserveModule };

@Module({
  imports: [
    // 1. NestJS Observe APM (first in imports so shutdown traces cover background jobs)
    ObserveModule.forRoot({
      enabled:
        process.env.NODE_ENV === 'production' && Boolean(process.env.OBSERVE_APP_KEY),
      appKey: process.env.OBSERVE_APP_KEY ?? '',
      appSecret: process.env.OBSERVE_APP_SECRET ?? '',
      serviceId: 'trading-api',
      http: {
        ignore: ['/health', '/ready'],
      },
    }),
    // 2. Core configuration, schedulers & infrastructure
    AppConfigModule,
    ScheduleModule.forRoot(),
    EventEmitterModule.forRoot(),
    DatabaseModule,
    RedisModule,
    AuditLogModule,
    // 3. Authentication & RBAC BEFORE RateLimitModule so req.user is populated for per-user throttling
    AuthModule,
    RateLimitModule,
    QuantAiClientModule,
    // 4. Health & Domain Feature Modules
    HealthModule,
    UsersModule,
    WatchlistsModule,
    InflowsModule,
    MarketModule,
    SignalsModule,
    PerformanceModule,
    AuditsModule,
    NotificationsModule,
    RealtimeModule,
    AdminModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_PIPE,
      useClass: StandardSchemaValidationPipe,
    },
    {
      provide: APP_FILTER,
      useClass: ApiExceptionFilter,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: ResponseEnvelopeInterceptor,
    },
  ],
})
export class AppModule {}
