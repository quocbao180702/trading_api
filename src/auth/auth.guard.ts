import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import {
  type AuthenticatedRequest,
  IS_PUBLIC_KEY,
  ROLES_KEY,
} from '../common/decorators/auth.decorators.js';
import { RequestContextService, type UserRole } from '../common/request-context.service.js';
import { BetterAuthService } from './better-auth.service.js';

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly betterAuth: BetterAuthService,
    private readonly reqCtx: RequestContextService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') {
      return true;
    }

    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const res = context.switchToHttp().getResponse<Response>();

    // Better Auth's own handler routes (`/api/auth/*`) manage their own session/sign-in lifecycle
    const path = req.originalUrl ?? req.url ?? '';
    if (path.startsWith('/api/auth')) {
      return true;
    }

    const resolved = await this.betterAuth.resolveSessionFromHeaders(req.headers);
    if (resolved) {
      req.user = resolved.user;
      req.sessionToken = resolved.sessionToken;
      this.reqCtx.setAuth(resolved.user, resolved.sessionToken);
      return true;
    }

    if (isPublic) {
      return true;
    }

    res.setHeader('WWW-Authenticate', 'Bearer realm="trading-api"');
    throw new UnauthorizedException('Authentication required');
  }
}

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') {
      return true;
    }

    const requiredRoles = this.reflector.getAllAndOverride<UserRole[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.user) {
      throw new UnauthorizedException('Authentication required');
    }
    if (!requiredRoles.includes(req.user.role)) {
      throw new ForbiddenException('Insufficient permissions for this resource');
    }
    return true;
  }
}
