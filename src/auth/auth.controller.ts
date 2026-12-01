import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  Audited,
  CurrentSessionToken,
  CurrentUser,
} from '../common/decorators/auth.decorators.js';
import type { AuthenticatedUser } from '../common/request-context.service.js';
import { BetterAuthService } from './better-auth.service.js';

const sessionIdSchema = z.string().min(4).max(128);

@ApiTags('Auth & Sessions')
@ApiBearerAuth()
@Controller('api/v1/auth')
export class AuthController {
  constructor(private readonly betterAuth: BetterAuthService) {}

  @Get('me')
  @ApiOperation({ summary: 'Get currently authenticated user and session context' })
  getMe(@CurrentUser() user: AuthenticatedUser) {
    return { user };
  }

  @Get('sessions')
  @ApiOperation({ summary: 'List active sessions for the current user' })
  listSessions(
    @CurrentUser() user: AuthenticatedUser,
    @CurrentSessionToken() currentToken?: string,
  ) {
    return this.betterAuth.listActiveSessions(user.id, currentToken);
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  @Audited('AUTH_SESSION_REVOKE', 'session')
  @ApiOperation({ summary: 'Revoke a specific active session and disconnect live streams' })
  async revokeSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', { schema: sessionIdSchema }) sessionId: string,
  ): Promise<void> {
    await this.betterAuth.revokeSessionById(user.id, sessionId);
  }

  @Post('sessions/revoke-others')
  @HttpCode(200)
  @Audited('AUTH_REVOKE_OTHER_SESSIONS', 'session')
  @ApiOperation({ summary: 'Revoke all sessions except the current one' })
  revokeOtherSessions(
    @CurrentUser() user: AuthenticatedUser,
    @CurrentSessionToken() currentToken?: string,
  ) {
    if (!currentToken) {
      throw new UnauthorizedException('Active session token not found');
    }
    return this.betterAuth.revokeOtherSessions(user.id, currentToken);
  }
}
