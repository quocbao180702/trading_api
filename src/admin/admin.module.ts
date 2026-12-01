import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Module,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { desc, eq, gte } from 'drizzle-orm';
import { z } from 'zod';
import { QuantAiClientService } from '../ai-client/quant-ai-client.module.js';
import { AuditLogService } from '../audit-log/audit-log.module.js';
import { Audited, CurrentUser, Roles } from '../common/decorators/auth.decorators.js';
import { formatDecimal, toDecimal } from '../common/decimal.util.js';
import type { AuthenticatedUser } from '../common/request-context.service.js';
import {
  BacktestSummarySchema,
  PlaybookIdSchema,
  REDIS_CHANNELS,
} from '../contracts/index.js';
import {
  APP_DB,
  type AppDatabase,
  QUANT_DB,
  type QuantDatabase,
} from '../database/database.module.js';
import { playbookOverrides, strategyProposals } from '../database/schema/app.schema.js';
import { quantCandidates, quantLlmCommitteeLogs } from '../database/schema/quant.schema.js';
import { RealtimeModule, RedisBridgeService } from '../realtime/realtime.module.js';
import { REDIS_KEYS, RedisService } from '../redis/redis.module.js';

const ALL_PLAYBOOKS = PlaybookIdSchema.options;

export const togglePlaybookSchema = z.object({
  isPaused: z.boolean(),
  reason: z.string().trim().max(240).optional(),
});
export type TogglePlaybookDto = z.infer<typeof togglePlaybookSchema>;

export const createStrategyProposalSchema = z.object({
  reportPeriod: z.string().trim().min(2).max(64),
  currentVersion: z.string().trim().min(1).max(32),
  proposedVersion: z.string().trim().min(1).max(32),
  reportPayload: z.record(z.string(), z.unknown()),
  backtestSummary: BacktestSummarySchema.optional(),
});
export type CreateStrategyProposalDto = z.infer<typeof createStrategyProposalSchema>;

export const reviewStrategyProposalSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  reviewNote: z.string().trim().min(3).max(500),
});
export type ReviewStrategyProposalDto = z.infer<typeof reviewStrategyProposalSchema>;

export const proposalsQuerySchema = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(),
});
export type ProposalsQueryDto = z.infer<typeof proposalsQuerySchema>;

const playbookParamSchema = z.string().trim().min(2).max(64);
const uuidParamSchema = z.string().uuid();

@Injectable()
export class AdminService {
  constructor(
    @Inject(APP_DB) private readonly appDb: AppDatabase,
    @Inject(QUANT_DB) private readonly quantDb: QuantDatabase,
    private readonly quantAi: QuantAiClientService,
    private readonly redis: RedisService,
    private readonly bridge: RedisBridgeService,
    private readonly auditLogs: AuditLogService,
  ) {}

  async getSystemHealthAndTelemetry() {
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [llmLogs, candidates, quantHealthResult] = await Promise.all([
      this.quantDb
        .select()
        .from(quantLlmCommitteeLogs)
        .where(gte(quantLlmCommitteeLogs.at, since24h)),
      this.quantDb.select().from(quantCandidates).where(gte(quantCandidates.at, since24h)),
      this.quantAi
        .checkHealth()
        .then((data) => ({ reachable: true, ...data }))
        .catch(() => ({
          reachable: false,
          status: 'UNREACHABLE',
          data_lag_s: null,
          last_scan_at: null,
          active_strategy_version: null,
        })),
    ]);

    let totalCostUsd = toDecimal(0);
    let totalTokensIn = 0;
    let totalTokensOut = 0;
    let llmErrorCount = 0;
    for (const log of llmLogs) {
      totalCostUsd = totalCostUsd.plus(toDecimal(log.costUsd));
      totalTokensIn += log.tokensIn;
      totalTokensOut += log.tokensOut;
      if (log.error) llmErrorCount += 1;
    }

    const approvedCandidates = candidates.filter((c) => c.committeeDecision === 'APPROVE').length;
    const rejectedCandidates = candidates.filter((c) => c.committeeDecision === 'REJECT').length;

    return {
      quantAi: {
        ...quantHealthResult,
        circuitBreaker: this.quantAi.getCircuitStatus(),
      },
      realtimeBridge: this.bridge.getBridgeMetrics(),
      llmCommittee24h: {
        totalRuns: llmLogs.length,
        errorCount: llmErrorCount,
        errorRatePct:
          llmLogs.length > 0
            ? formatDecimal(toDecimal(llmErrorCount).dividedBy(llmLogs.length).times(100), 2)
            : '0',
        tokensIn: totalTokensIn,
        tokensOut: totalTokensOut,
        totalCostUsd: formatDecimal(totalCostUsd, 4),
      },
      gates24h: {
        candidatesEvaluated: candidates.length,
        approvedCount: approvedCandidates,
        rejectedCount: rejectedCandidates,
        approvalRatePct:
          candidates.length > 0
            ? formatDecimal(toDecimal(approvedCandidates).dividedBy(candidates.length).times(100), 2)
            : '0',
      },
    };
  }

  async listPlaybooks() {
    const overrides = await this.appDb.select().from(playbookOverrides);
    const map = new Map(overrides.map((o) => [o.playbookId, o]));

    const knownIds = new Set<string>([...ALL_PLAYBOOKS, ...map.keys()]);
    return [...knownIds].map((id) => {
      const ov = map.get(id);
      return {
        playbookId: id,
        isPaused: ov?.isPaused ?? false,
        reason: ov?.reason ?? null,
        updatedBy: ov?.updatedBy ?? null,
        updatedAt: ov?.updatedAt.toISOString() ?? null,
      };
    });
  }

  async setPlaybookPaused(
    adminUserId: string,
    playbookId: string,
    dto: TogglePlaybookDto,
  ) {
    const [saved] = await this.appDb
      .insert(playbookOverrides)
      .values({
        playbookId,
        isPaused: dto.isPaused,
        reason: dto.reason ?? null,
        updatedBy: adminUserId,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: playbookOverrides.playbookId,
        set: {
          isPaused: dto.isPaused,
          reason: dto.reason ?? null,
          updatedBy: adminUserId,
          updatedAt: new Date(),
        },
      })
      .returning();

    if (dto.isPaused) {
      await this.redis.sadd(REDIS_KEYS.PAUSED_PLAYBOOKS, playbookId);
    } else {
      await this.redis.srem(REDIS_KEYS.PAUSED_PLAYBOOKS, playbookId);
    }

    await this.redis.publish(REDIS_CHANNELS.ADMIN_PLAYBOOK_UPDATED, {
      event: REDIS_CHANNELS.ADMIN_PLAYBOOK_UPDATED,
      version: 1,
      id: `${Date.now()}-${playbookId}`,
      ts: new Date().toISOString(),
      producer: 'trading-api',
      data: {
        playbook_id: playbookId,
        is_paused: dto.isPaused,
        reason: dto.reason ?? null,
        updated_by: adminUserId,
      },
    });

    return {
      playbookId: saved.playbookId,
      isPaused: saved.isPaused,
      reason: saved.reason,
      updatedBy: saved.updatedBy,
      updatedAt: saved.updatedAt.toISOString(),
    };
  }

  async listProposals(query: ProposalsQueryDto) {
    const rows = await this.appDb
      .select()
      .from(strategyProposals)
      .where(query.status ? eq(strategyProposals.status, query.status) : undefined)
      .orderBy(desc(strategyProposals.createdAt));

    return rows.map((r) => ({
      id: r.id,
      reportPeriod: r.reportPeriod,
      currentVersion: r.currentVersion,
      proposedVersion: r.proposedVersion,
      status: r.status,
      reportPayload: r.reportPayload,
      backtestSummary: r.backtestSummary,
      reviewedBy: r.reviewedBy,
      reviewNote: r.reviewNote,
      createdAt: r.createdAt.toISOString(),
      reviewedAt: r.reviewedAt?.toISOString() ?? null,
    }));
  }

  async createProposal(dto: CreateStrategyProposalDto) {
    const [created] = await this.appDb
      .insert(strategyProposals)
      .values({
        reportPeriod: dto.reportPeriod,
        currentVersion: dto.currentVersion,
        proposedVersion: dto.proposedVersion,
        status: 'PENDING',
        reportPayload: dto.reportPayload,
        backtestSummary: (dto.backtestSummary as Record<string, unknown> | undefined) ?? null,
      })
      .returning();

    return {
      id: created.id,
      reportPeriod: created.reportPeriod,
      currentVersion: created.currentVersion,
      proposedVersion: created.proposedVersion,
      status: created.status,
      backtestSummary: created.backtestSummary,
      createdAt: created.createdAt.toISOString(),
    };
  }

  async reviewProposal(
    adminUserId: string,
    proposalId: string,
    dto: ReviewStrategyProposalDto,
  ) {
    const [proposal] = await this.appDb
      .select()
      .from(strategyProposals)
      .where(eq(strategyProposals.id, proposalId))
      .limit(1);

    if (!proposal) {
      throw new NotFoundException('Strategy proposal not found');
    }
    if (proposal.status !== 'PENDING') {
      throw new ConflictException(`Strategy proposal is already ${proposal.status}`);
    }

    let verifiedBacktest = proposal.backtestSummary;

    // Golden Rule #5: Cannot approve a strategy version bump unless OOS backtest proves net_expectancy_r > 0
    if (dto.decision === 'APPROVED') {
      const parsedStored = BacktestSummarySchema.safeParse(verifiedBacktest);
      const summary = parsedStored.success
        ? parsedStored.data
        : await this.quantAi.getBacktestSummary(proposal.proposedVersion);

      if (
        summary.strategy_version !== proposal.proposedVersion ||
        !summary.oos_passed ||
        toDecimal(summary.net_expectancy_r).lte(0)
      ) {
        throw new UnprocessableEntityException({
          code: 'BACKTEST_GATE_FAILED',
          message:
            'Strategy version cannot be approved: matching out-of-sample backtest must pass with net_expectancy_r > 0',
        });
      }
      verifiedBacktest = summary as unknown as Record<string, unknown>;
    }

    const [updated] = await this.appDb
      .update(strategyProposals)
      .set({
        status: dto.decision,
        backtestSummary: verifiedBacktest,
        reviewedBy: adminUserId,
        reviewNote: dto.reviewNote,
        reviewedAt: new Date(),
      })
      .where(eq(strategyProposals.id, proposalId))
      .returning();

    return {
      id: updated.id,
      proposedVersion: updated.proposedVersion,
      status: updated.status,
      backtestSummary: updated.backtestSummary,
      reviewedBy: updated.reviewedBy,
      reviewNote: updated.reviewNote,
      reviewedAt: updated.reviewedAt?.toISOString() ?? null,
    };
  }

  async listRecentAuditLogs() {
    const rows = await this.auditLogs.listRecent(100);
    return rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      actorRole: r.actorRole,
      action: r.action,
      resourceType: r.resourceType,
      resourceId: r.resourceId,
      ipAddress: r.ipAddress,
      requestId: r.requestId,
      metadata: r.metadata,
      createdAt: r.createdAt.toISOString(),
    }));
  }
}

@ApiTags('Admin Governance & Telemetry')
@ApiBearerAuth()
@Roles('admin')
@Controller('api/v1/admin')
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('system/health')
  @ApiOperation({
    summary: 'Get Quant-AI health, data lag, gate pass rates, and 24h LLM token/cost telemetry',
  })
  getSystemHealth() {
    return this.admin.getSystemHealthAndTelemetry();
  }

  @Get('playbooks')
  @ApiOperation({ summary: 'List all strategy playbooks and their pause status' })
  listPlaybooks() {
    return this.admin.listPlaybooks();
  }

  @Put('playbooks/:playbookId/pause')
  @Audited('ADMIN_PLAYBOOK_TOGGLED', 'playbook')
  @ApiOperation({ summary: 'Pause or resume a trading playbook and broadcast to quant-ai' })
  togglePlaybook(
    @CurrentUser() adminUser: AuthenticatedUser,
    @Param('playbookId', { schema: playbookParamSchema }) playbookId: string,
    @Body({ schema: togglePlaybookSchema }) body: TogglePlaybookDto,
  ) {
    return this.admin.setPlaybookPaused(adminUser.id, playbookId, body);
  }

  @Get('proposals')
  @ApiOperation({ summary: 'List weekly Post-Mortem Analyst strategy parameter proposals' })
  listProposals(@Query({ schema: proposalsQuerySchema }) query: ProposalsQueryDto) {
    return this.admin.listProposals(query);
  }

  @Post('proposals')
  @Audited('ADMIN_PROPOSAL_INGESTED', 'strategy_proposal')
  @ApiOperation({ summary: 'Register a Post-Mortem Analyst proposal for governance review' })
  createProposal(@Body({ schema: createStrategyProposalSchema }) body: CreateStrategyProposalDto) {
    return this.admin.createProposal(body);
  }

  @Post('proposals/:id/review')
  @HttpCode(200)
  @Audited('ADMIN_PROPOSAL_REVIEWED', 'strategy_proposal')
  @ApiOperation({
    summary: 'Approve or reject a strategy version bump (enforces OOS expectancy > 0 hard gate)',
  })
  reviewProposal(
    @CurrentUser() adminUser: AuthenticatedUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: reviewStrategyProposalSchema }) body: ReviewStrategyProposalDto,
  ) {
    return this.admin.reviewProposal(adminUser.id, id, body);
  }

  @Get('audit-logs')
  @ApiOperation({ summary: 'Inspect recent security and administrative audit logs' })
  listAuditLogs() {
    return this.admin.listRecentAuditLogs();
  }
}

@Module({
  imports: [RealtimeModule],
  controllers: [AdminController],
  providers: [AdminService],
  exports: [AdminService],
})
export class AdminModule {}
