import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { and, desc, eq } from 'drizzle-orm';
import type { Response } from 'express';
import { z } from 'zod';
import { QuantAiClientService } from '../ai-client/quant-ai-client.module.js';
import { Audited, CurrentUser } from '../common/decorators/auth.decorators.js';
import type { AuthenticatedUser } from '../common/request-context.service.js';
import { type AuditResult, SideSchema } from '../contracts/index.js';
import { APP_DB, type AppDatabase } from '../database/database.module.js';
import { onDemandAudits, type OnDemandAuditRow } from '../database/schema/app.schema.js';
import { MarketModule, MarketRepository } from '../market/market.module.js';
import { REDIS_KEYS, RedisService } from '../redis/redis.module.js';

const AUDIT_MAX_PER_HOUR = 5;
const AUDIT_WINDOW_SECONDS = 3600;

export const createAuditRequestSchema = z.object({
  symbol: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9]{2,20}$/, 'Symbol must be a valid ticker (e.g. BTCUSDT)'),
  side: SideSchema.optional(),
});
export type CreateAuditRequestDto = z.infer<typeof createAuditRequestSchema>;

const jobIdParamSchema = z.string().min(4).max(128);

@Injectable()
export class AuditsService {
  constructor(
    @Inject(APP_DB) private readonly appDb: AppDatabase,
    private readonly marketRepo: MarketRepository,
    private readonly quantAi: QuantAiClientService,
    private readonly redis: RedisService,
  ) {}

  private mapRow(row: OnDemandAuditRow) {
    return {
      id: row.id,
      jobId: row.jobId,
      symbol: row.symbol,
      side: row.side,
      status: row.status,
      result: row.result,
      errorMessage: row.errorMessage,
      requestedAt: row.requestedAt.toISOString(),
      completedAt: row.completedAt?.toISOString() ?? null,
    };
  }

  async submitAudit(
    userId: string,
    dto: CreateAuditRequestDto,
  ): Promise<{
    audit: ReturnType<AuditsService['mapRow']>;
    remainingQuotaThisHour: number;
  }> {
    // 1. Validate symbol belongs to eligible universe BEFORE spending AI compute
    const coin = await this.marketRepo.findCoin(dto.symbol);
    if (!coin || coin.isBlacklisted) {
      throw new BadRequestException(
        `Symbol ${dto.symbol} is not in the eligible perpetual futures universe`,
      );
    }

    // 2. Enforce strict 5 requests / hour / user rate limit (US-5.1 & T7.8)
    const rateKey = `${REDIS_KEYS.AUDIT_RATE_PREFIX}${userId}`;
    const { count, ttlSeconds } = await this.redis.incrWithTtl(rateKey, AUDIT_WINDOW_SECONDS);
    if (count > AUDIT_MAX_PER_HOUR) {
      throw new HttpException(
        {
          code: 'AUDIT_RATE_LIMIT_EXCEEDED',
          message: `On-demand AI audit limit exceeded (${AUDIT_MAX_PER_HOUR} per hour). Retry in ${ttlSeconds}s.`,
          retryAfterSeconds: ttlSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    // 3. Submit structured 5-gate audit job to Python FastAPI (no free-form chat)
    const { jobId } = await this.quantAi.submitOnDemandAudit({
      symbol: dto.symbol,
      side: dto.side,
      requestedBy: userId,
    });

    const [created] = await this.appDb
      .insert(onDemandAudits)
      .values({
        jobId,
        userId,
        symbol: dto.symbol,
        side: dto.side ?? null,
        status: 'QUEUED',
      })
      .returning();

    return {
      audit: this.mapRow(created),
      remainingQuotaThisHour: Math.max(0, AUDIT_MAX_PER_HOUR - count),
    };
  }

  async completeFromEvent(payload: AuditResult): Promise<void> {
    await this.appDb
      .update(onDemandAudits)
      .set({
        status: 'COMPLETED',
        result: payload as unknown as Record<string, unknown>,
        completedAt: new Date(payload.completed_at),
      })
      .where(eq(onDemandAudits.jobId, payload.job_id));
  }

  async listForUser(userId: string) {
    const rows = await this.appDb
      .select()
      .from(onDemandAudits)
      .where(eq(onDemandAudits.userId, userId))
      .orderBy(desc(onDemandAudits.requestedAt))
      .limit(30);

    return rows.map((r) => this.mapRow(r));
  }

  async getByJobIdForUser(userId: string, jobId: string) {
    const [row] = await this.appDb
      .select()
      .from(onDemandAudits)
      .where(and(eq(onDemandAudits.jobId, jobId), eq(onDemandAudits.userId, userId)))
      .limit(1);

    if (!row) {
      throw new NotFoundException(`Audit job ${jobId} not found`);
    }
    return this.mapRow(row);
  }
}

@ApiTags('On-Demand 5-Gate AI Audit')
@ApiBearerAuth()
@Controller('api/v1')
export class AuditsController {
  constructor(private readonly audits: AuditsService) {}

  private async handleCreate(
    user: AuthenticatedUser,
    body: CreateAuditRequestDto,
    res: Response,
  ) {
    try {
      return await this.audits.submitAudit(user.id, body);
    } catch (error) {
      if (error instanceof HttpException && error.getStatus() === 429) {
        const resp = error.getResponse() as { retryAfterSeconds?: number };
        res.setHeader('Retry-After', String(resp.retryAfterSeconds ?? 3600));
      }
      throw error;
    }
  }

  @Post('audits')
  @HttpCode(202)
  @Audited('ON_DEMAND_AUDIT_REQUESTED', 'on_demand_audit')
  @ApiOperation({
    summary: 'Submit an eligible universe symbol for a 5-gate Quant + AI Committee audit (5/h/user)',
  })
  submitAudit(
    @CurrentUser() user: AuthenticatedUser,
    @Body({ schema: createAuditRequestSchema }) body: CreateAuditRequestDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.handleCreate(user, body, res);
  }

  @Post('signals/audit')
  @HttpCode(202)
  @Audited('ON_DEMAND_AUDIT_REQUESTED', 'on_demand_audit')
  @ApiOperation({
    summary: 'Alias for POST /api/v1/audits matching Phase 7 T7.8 specification',
  })
  submitSignalAuditAlias(
    @CurrentUser() user: AuthenticatedUser,
    @Body({ schema: createAuditRequestSchema }) body: CreateAuditRequestDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.handleCreate(user, body, res);
  }

  @Get('audits')
  @ApiOperation({ summary: 'List recent on-demand 5-gate audits requested by the current user' })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.audits.listForUser(user.id);
  }

  @Get('audits/:jobId')
  @ApiOperation({ summary: 'Get status and 5-gate verdict of a specific on-demand audit job' })
  getByJobId(
    @CurrentUser() user: AuthenticatedUser,
    @Param('jobId', { schema: jobIdParamSchema }) jobId: string,
  ) {
    return this.audits.getByJobIdForUser(user.id, jobId);
  }
}

@Module({
  imports: [MarketModule],
  controllers: [AuditsController],
  providers: [AuditsService],
  exports: [AuditsService],
})
export class AuditsModule {}
