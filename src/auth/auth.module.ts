import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { RequestContextService } from '../common/request-context.service.js';
import { AuthController } from './auth.controller.js';
import { AuthGuard, RolesGuard } from './auth.guard.js';
import { BetterAuthService } from './better-auth.service.js';
import { SessionRevocationService } from './session-revocation.service.js';

@Global()
@Module({
  controllers: [AuthController],
  providers: [
    RequestContextService,
    SessionRevocationService,
    BetterAuthService,
    AuthGuard,
    RolesGuard,
    {
      provide: APP_GUARD,
      useExisting: AuthGuard,
    },
    {
      provide: APP_GUARD,
      useExisting: RolesGuard,
    },
  ],
  exports: [
    RequestContextService,
    SessionRevocationService,
    BetterAuthService,
    AuthGuard,
    RolesGuard,
  ],
})
export class AuthModule {}
