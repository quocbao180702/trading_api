import {
  CallHandler,
  ExecutionContext,
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  NestInterceptor,
} from '@nestjs/common';
import { APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { desc, eq } from 'drizzle-orm';
import { Observable, tap } from 'rxjs';
import { APP_DB, type AppDatabase } from '../database/database.module.js';
import { type AuditLogRow, auditLogs } from '../database/schema/app.schema.js';
import {
  AUDITED_KEY,
  type AuditedMetadata,
  type AuthenticatedRequest,
} from '../common/decorators/auth.decorators.js';
import { RequestContextService } from '../common/request-context.service.js';

export interface WriteAuditLogInput {
  userId?: string | null;
  actorRole?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class AuditLogService {
  private readonly logger = new Logger(AuditLogService.name);

  constructor(
    @Inject(APP_DB) private readonly db: AppDatabase,
    private readonly reqCtx: RequestContextService,
  ) {}

  async record(input: WriteAuditLogInput): Promise<void> {
    const ctx = this.reqCtx.get();
    try {
      await this.db.insert(auditLogs).values({
        userId: input.userId ?? ctx?.user?.id ?? null,
        actorRole: input.actorRole ?? ctx?.user?.role ?? null,
        action: input.action,
        resourceType: input.resourceType,
        resourceId: input.resourceId ?? null,
        ipAddress: input.ipAddress ?? ctx?.ipAddress ?? null,
        userAgent: input.userAgent ?? ctx?.userAgent ?? null,
        requestId: input.requestId ?? ctx?.requestId ?? null,
        metadata: input.metadata ?? {},
      });
    } catch (err) {
      this.logger.error('Failed to persist security audit log', {
        action: input.action,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async listForUser(userId: string, limit = 50): Promise<AuditLogRow[]> {
    return this.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.userId, userId))
      .orderBy(desc(auditLogs.createdAt))
      .limit(limit);
  }

  async listRecent(limit = 100): Promise<AuditLogRow[]> {
    return this.db.select().from(auditLogs).orderBy(desc(auditLogs.createdAt)).limit(limit);
  }
}

@Injectable()
export class AuditLogInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly auditLogsService: AuditLogService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }
    const meta = this.reflector.getAllAndOverride<AuditedMetadata | undefined>(AUDITED_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!meta) {
      return next.handle();
    }

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const params = (req.params ?? {}) as Record<string, string | undefined>;
    const resourceId = params.id ?? params.playbookId ?? params.jobId ?? params.token ?? null;

    return next.handle().pipe(
      tap((result: unknown) => {
        const resultId =
          resourceId ??
          (result && typeof result === 'object' && 'id' in (result as Record<string, unknown>)
            ? String((result as Record<string, unknown>).id)
            : null);

        void this.auditLogsService.record({
          action: meta.action,
          resourceType: meta.resourceType,
          resourceId: resultId,
          metadata: {
            method: req.method,
            path: req.originalUrl ?? req.url,
          },
        });
      }),
    );
  }
}

@Global()
@Module({
  providers: [
    AuditLogService,
    {
      provide: APP_INTERCEPTOR,
      useClass: AuditLogInterceptor,
    },
  ],
  exports: [AuditLogService],
})
export class AuditLogModule {}
