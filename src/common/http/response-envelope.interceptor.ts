import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { map, Observable } from 'rxjs';
import { type AuthenticatedRequest, SKIP_ENVELOPE_KEY } from '../decorators/auth.decorators.js';

export interface CursorPaginatedPayload<T = unknown> {
  items: T[];
  nextCursor: string | null;
  meta?: Record<string, unknown>;
}

function isCursorPaginatedPayload(val: unknown): val is CursorPaginatedPayload {
  return (
    val !== null &&
    typeof val === 'object' &&
    Array.isArray((val as CursorPaginatedPayload).items) &&
    'nextCursor' in (val as CursorPaginatedPayload)
  );
}

@Injectable()
export class ResponseEnvelopeInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const skip = this.reflector.getAllAndOverride<boolean>(SKIP_ENVELOPE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (skip) {
      return next.handle();
    }

    const req = context.switchToHttp().getRequest<AuthenticatedRequest & Request>();
    const path = req.originalUrl ?? req.url ?? '';
    if (
      path.startsWith('/api/auth') ||
      path.startsWith('/health') ||
      path.startsWith('/ready') ||
      path.startsWith('/docs')
    ) {
      return next.handle();
    }

    const requestId = req.requestId ?? 'unknown';

    return next.handle().pipe(
      map((payload: unknown) => {
        if (payload === undefined) {
          return undefined;
        }
        if (
          payload !== null &&
          typeof payload === 'object' &&
          'success' in (payload as Record<string, unknown>) &&
          typeof (payload as Record<string, unknown>).success === 'boolean'
        ) {
          return payload;
        }
        if (isCursorPaginatedPayload(payload)) {
          return {
            success: true,
            data: payload.items,
            meta: {
              nextCursor: payload.nextCursor,
              ...payload.meta,
              requestId,
            },
          };
        }
        return {
          success: true,
          data: payload,
          meta: { requestId },
        };
      }),
    );
  }
}
