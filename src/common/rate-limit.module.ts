import { Injectable, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AppConfigService } from '../config/config.module.js';
import type { AuthenticatedRequest } from './decorators/auth.decorators.js';

@Injectable()
export class UserAwareThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    const authReq = req as unknown as AuthenticatedRequest;
    if (authReq.user?.id) {
      return `user:${authReq.user.id}`;
    }
    const ip =
      (typeof authReq.ip === 'string' && authReq.ip) ||
      (authReq.socket && typeof authReq.socket.remoteAddress === 'string'
        ? authReq.socket.remoteAddress
        : 'unknown');
    return `ip:${ip}`;
  }
}

/**
 * Imported AFTER `AuthModule` in `AppModule` so `req.user` is already populated
 * when `UserAwareThrottlerGuard` computes per-user rate limit buckets.
 */
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [AppConfigService],
      useFactory: (config: AppConfigService) => ({
        throttlers: [
          {
            name: 'default',
            ttl: 60_000,
            limit: config.get('THROTTLE_LIMIT'),
          },
        ],
      }),
    }),
  ],
  providers: [
    UserAwareThrottlerGuard,
    {
      provide: APP_GUARD,
      useExisting: UserAwareThrottlerGuard,
    },
  ],
  exports: [UserAwareThrottlerGuard],
})
export class RateLimitModule {}
