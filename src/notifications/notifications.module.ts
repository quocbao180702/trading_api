import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  Module,
  NotFoundException,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { and, asc, eq, lt } from 'drizzle-orm';
import { z } from 'zod';
import { Audited, CurrentUser } from '../common/decorators/auth.decorators.js';
import type { AuthenticatedUser } from '../common/request-context.service.js';
import { AppConfigService } from '../config/config.module.js';
import {
  GradeSchema,
  type InflowAlert,
  SideSchema,
  type SignalContract,
  TrackSchema,
} from '../contracts/index.js';
import { APP_DB, type AppDatabase } from '../database/database.module.js';
import {
  notificationDeliveries,
  notificationRules,
  sessions,
  verifications,
  type NotificationDeliveryRow,
  type NotificationRuleRow,
  type WebPushSubscriptionJson,
} from '../database/schema/app.schema.js';

const webPushSubscriptionSchema = z.object({
  endpoint: z.string().url(),
  keys: z.object({
    p256dh: z.string().min(8),
    auth: z.string().min(8),
  }),
});

export const createNotificationRuleSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    channel: z.enum(['TELEGRAM', 'WEBPUSH']),
    enabled: z.boolean().default(true),
    minGrade: GradeSchema.default('A'),
    sides: z.array(SideSchema).min(1).max(2).default(['LONG', 'SHORT']),
    tracks: z.array(TrackSchema).min(1).max(2).default(['A', 'B']),
    inflowAlerts: z.boolean().default(true),
    telegramChatId: z.string().trim().min(3).max(64).optional(),
    webpushSubscription: webPushSubscriptionSchema.optional(),
  })
  .superRefine((val, ctx) => {
    if (val.channel === 'TELEGRAM' && !val.telegramChatId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['telegramChatId'],
        message: 'telegramChatId is required when channel is TELEGRAM',
      });
    }
    if (val.channel === 'WEBPUSH' && !val.webpushSubscription) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['webpushSubscription'],
        message: 'webpushSubscription is required when channel is WEBPUSH',
      });
    }
  });
export type CreateNotificationRuleDto = z.infer<typeof createNotificationRuleSchema>;

export const updateNotificationRuleSchema = z
  .object({
    name: z.string().trim().min(1).max(64).optional(),
    enabled: z.boolean().optional(),
    minGrade: GradeSchema.optional(),
    sides: z.array(SideSchema).min(1).max(2).optional(),
    tracks: z.array(TrackSchema).min(1).max(2).optional(),
    inflowAlerts: z.boolean().optional(),
    telegramChatId: z.string().trim().min(3).max(64).optional(),
    webpushSubscription: webPushSubscriptionSchema.optional(),
  })
  .refine((v) => Object.values(v).some((field) => field !== undefined), {
    message: 'At least one field must be provided',
  });
export type UpdateNotificationRuleDto = z.infer<typeof updateNotificationRuleSchema>;

const uuidParamSchema = z.string().uuid();

function meetsGradeRequirement(signalGrade: string, minGrade: string): boolean {
  if (minGrade === 'A+') {
    return signalGrade === 'A+';
  }
  return signalGrade === 'A+' || signalGrade === 'A';
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    @Inject(APP_DB) private readonly db: AppDatabase,
    private readonly config: AppConfigService,
  ) {}

  private mapRule(row: NotificationRuleRow) {
    return {
      id: row.id,
      name: row.name,
      channel: row.channel,
      enabled: row.enabled,
      minGrade: row.minGrade,
      sides: row.sides,
      tracks: row.tracks,
      inflowAlerts: row.inflowAlerts,
      telegramChatId: row.telegramChatId,
      hasWebpushSubscription: Boolean(row.webpushSubscription),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async listRules(userId: string) {
    const rows = await this.db
      .select()
      .from(notificationRules)
      .where(eq(notificationRules.userId, userId))
      .orderBy(asc(notificationRules.createdAt));
    return rows.map((r) => this.mapRule(r));
  }

  async createRule(userId: string, dto: CreateNotificationRuleDto) {
    const [created] = await this.db
      .insert(notificationRules)
      .values({
        userId,
        name: dto.name,
        channel: dto.channel,
        enabled: dto.enabled,
        minGrade: dto.minGrade,
        sides: [...new Set(dto.sides)],
        tracks: [...new Set(dto.tracks)],
        inflowAlerts: dto.inflowAlerts,
        telegramChatId: dto.telegramChatId ?? null,
        webpushSubscription: (dto.webpushSubscription as WebPushSubscriptionJson | undefined) ?? null,
      })
      .returning();
    return this.mapRule(created);
  }

  async updateRule(userId: string, id: string, dto: UpdateNotificationRuleDto) {
    const [updated] = await this.db
      .update(notificationRules)
      .set({
        ...(dto.name !== undefined ? { name: dto.name } : {}),
        ...(dto.enabled !== undefined ? { enabled: dto.enabled } : {}),
        ...(dto.minGrade !== undefined ? { minGrade: dto.minGrade } : {}),
        ...(dto.sides !== undefined ? { sides: [...new Set(dto.sides)] } : {}),
        ...(dto.tracks !== undefined ? { tracks: [...new Set(dto.tracks)] } : {}),
        ...(dto.inflowAlerts !== undefined ? { inflowAlerts: dto.inflowAlerts } : {}),
        ...(dto.telegramChatId !== undefined ? { telegramChatId: dto.telegramChatId } : {}),
        ...(dto.webpushSubscription !== undefined
          ? { webpushSubscription: dto.webpushSubscription as WebPushSubscriptionJson }
          : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(notificationRules.id, id), eq(notificationRules.userId, userId)))
      .returning();

    if (!updated) {
      throw new NotFoundException('Notification rule not found');
    }
    return this.mapRule(updated);
  }

  async deleteRule(userId: string, id: string): Promise<void> {
    const [deleted] = await this.db
      .delete(notificationRules)
      .where(and(eq(notificationRules.id, id), eq(notificationRules.userId, userId)))
      .returning({ id: notificationRules.id });

    if (!deleted) {
      throw new NotFoundException('Notification rule not found');
    }
  }

  async sendTestNotification(userId: string, id: string) {
    const [rule] = await this.db
      .select()
      .from(notificationRules)
      .where(and(eq(notificationRules.id, id), eq(notificationRules.userId, userId)))
      .limit(1);

    if (!rule) {
      throw new NotFoundException('Notification rule not found');
    }

    const message = `[CryptoAI Test] Alert rule "${rule.name}" (${rule.channel}) is active.`;
    const delivered = await this.dispatchChannel(rule, {
      title: 'CryptoAI Alert Test',
      body: message,
    });

    return {
      ruleId: rule.id,
      channel: rule.channel,
      delivered: delivered.ok,
      mode: delivered.mode,
    };
  }

  async evaluateSignalEvent(eventId: string, signal: SignalContract): Promise<number> {
    const activeRules = await this.db
      .select()
      .from(notificationRules)
      .where(eq(notificationRules.enabled, true));

    const matching = activeRules.filter(
      (rule) =>
        meetsGradeRequirement(signal.grade, rule.minGrade) &&
        rule.sides.includes(signal.side) &&
        rule.tracks.includes(signal.track),
    );

    let queued = 0;
    for (const rule of matching) {
      const dedupeKey = `${rule.id}:signal:${eventId}`;
      const text = `[${signal.grade}] ${signal.symbol} ${signal.side} (Track ${signal.track}) | ${signal.playbook} | SL ${signal.sl} | R:R ${signal.rr}`;
      const inserted = await this.enqueueAndDeliver(rule, dedupeKey, 'signals.new', {
        title: `${signal.symbol} ${signal.side} (${signal.grade})`,
        body: text,
        signalId: signal.id,
      });
      if (inserted) queued += 1;
    }
    return queued;
  }

  async evaluateInflowAlertEvent(eventId: string, alert: InflowAlert): Promise<number> {
    const activeRules = await this.db
      .select()
      .from(notificationRules)
      .where(and(eq(notificationRules.enabled, true), eq(notificationRules.inflowAlerts, true)));

    const matching = activeRules.filter((rule) => rule.tracks.includes(alert.track));
    let queued = 0;
    for (const rule of matching) {
      const dedupeKey = `${rule.id}:inflow:${eventId}`;
      const text = `[Inflow ${alert.alert_type}] ${alert.symbol} (${alert.direction_bias}): ${alert.summary}`;
      const inserted = await this.enqueueAndDeliver(rule, dedupeKey, 'inflows.alert', {
        title: `${alert.symbol} Inflow Alert`,
        body: text,
        alertId: alert.id,
      });
      if (inserted) queued += 1;
    }
    return queued;
  }

  private async enqueueAndDeliver(
    rule: NotificationRuleRow,
    dedupeKey: string,
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<boolean> {
    const [delivery] = await this.db
      .insert(notificationDeliveries)
      .values({
        ruleId: rule.id,
        userId: rule.userId,
        dedupeKey,
        channel: rule.channel,
        eventType,
        payload,
        status: 'PENDING',
        attempts: 0,
      })
      .onConflictDoNothing()
      .returning();

    if (!delivery) {
      // Deduplicated: already processed for this rule + event
      return false;
    }

    await this.attemptDelivery(delivery, rule);
    return true;
  }

  async attemptDelivery(
    delivery: NotificationDeliveryRow,
    rule?: NotificationRuleRow,
  ): Promise<void> {
    const targetRule =
      rule ??
      (
        await this.db
          .select()
          .from(notificationRules)
          .where(eq(notificationRules.id, delivery.ruleId))
          .limit(1)
      )[0];

    if (!targetRule || !targetRule.enabled) {
      await this.db
        .update(notificationDeliveries)
        .set({ status: 'FAILED', error: 'Rule disabled or removed' })
        .where(eq(notificationDeliveries.id, delivery.id));
      return;
    }

    const rawTitle = delivery.payload.title;
    const rawBody = delivery.payload.body;
    const result = await this.dispatchChannel(targetRule, {
      title: typeof rawTitle === 'string' ? rawTitle : 'CryptoAI Alert',
      body: typeof rawBody === 'string' ? rawBody : '',
    });

    if (result.ok) {
      await this.db
        .update(notificationDeliveries)
        .set({
          status: 'SENT',
          attempts: delivery.attempts + 1,
          sentAt: new Date(),
          error: null,
        })
        .where(eq(notificationDeliveries.id, delivery.id));
    } else {
      const nextAttempts = delivery.attempts + 1;
      await this.db
        .update(notificationDeliveries)
        .set({
          status: nextAttempts >= 3 ? 'FAILED' : 'PENDING',
          attempts: nextAttempts,
          error: result.error ?? 'Dispatch failed',
        })
        .where(eq(notificationDeliveries.id, delivery.id));
    }
  }

  private async dispatchChannel(
    rule: NotificationRuleRow,
    message: { title: string; body: string },
  ): Promise<{ ok: boolean; mode: 'live' | 'dry_run'; error?: string }> {
    if (rule.channel === 'TELEGRAM') {
      const botToken = this.config.get('TELEGRAM_BOT_TOKEN');
      if (!botToken) {
        this.logger.debug('Telegram dry-run notification (TELEGRAM_BOT_TOKEN unset)', {
          ruleId: rule.id,
        });
        return { ok: true, mode: 'dry_run' };
      }
      if (!rule.telegramChatId) {
        return { ok: false, mode: 'live', error: 'Missing telegramChatId' };
      }
      try {
        const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: rule.telegramChatId,
            text: `${message.title}\n${message.body}`,
          }),
          signal: AbortSignal.timeout(4000),
        });
        if (!res.ok) {
          return { ok: false, mode: 'live', error: `Telegram HTTP ${res.status}` };
        }
        return { ok: true, mode: 'live' };
      } catch (err) {
        return {
          ok: false,
          mode: 'live',
          error: err instanceof Error ? err.message : 'Telegram network error',
        };
      }
    }

    if (rule.channel === 'WEBPUSH') {
      const vapidPublic = this.config.get('VAPID_PUBLIC_KEY');
      const vapidPrivate = this.config.get('VAPID_PRIVATE_KEY');
      if (!vapidPublic || !vapidPrivate) {
        this.logger.debug('WebPush dry-run notification (VAPID keys unset)', {
          ruleId: rule.id,
        });
        return { ok: true, mode: 'dry_run' };
      }
      if (!rule.webpushSubscription?.endpoint) {
        return { ok: false, mode: 'live', error: 'Missing WebPush endpoint' };
      }
      return { ok: true, mode: 'dry_run' };
    }

    throw new BadRequestException(`Unsupported notification channel: ${rule.channel}`);
  }
}

/**
 * Background maintenance jobs:
 * 1. Retries transient notification deliveries (persisted in PostgreSQL across restarts).
 * 2. Purges expired Better Auth sessions & verification tokens.
 */
@Injectable()
export class NotificationsMaintenanceWorker {
  private readonly logger = new Logger(NotificationsMaintenanceWorker.name);

  constructor(
    @Inject(APP_DB) private readonly db: AppDatabase,
    private readonly notifications: NotificationsService,
    private readonly config: AppConfigService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async retryPendingDeliveries(): Promise<void> {
    if (this.config.isTest) return;
    const pending = await this.db
      .select()
      .from(notificationDeliveries)
      .where(and(eq(notificationDeliveries.status, 'PENDING'), lt(notificationDeliveries.attempts, 3)))
      .orderBy(asc(notificationDeliveries.createdAt))
      .limit(25);

    for (const item of pending) {
      await this.notifications.attemptDelivery(item);
    }
  }

  @Cron(CronExpression.EVERY_HOUR)
  async purgeExpiredAuthArtifacts(): Promise<void> {
    if (this.config.isTest) return;
    const now = new Date();
    try {
      await Promise.all([
        this.db.delete(sessions).where(lt(sessions.expiresAt, now)),
        this.db.delete(verifications).where(lt(verifications.expiresAt, now)),
      ]);
    } catch (err) {
      this.logger.warn('Failed to purge expired auth sessions', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

@ApiTags('Alert Rules & Notifications')
@ApiBearerAuth()
@Controller('api/v1/notifications/rules')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: 'List Telegram & Web Push alert rules for the current user' })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.notifications.listRules(user.id);
  }

  @Post()
  @Audited('NOTIFICATION_RULE_CREATED', 'notification_rule')
  @ApiOperation({ summary: 'Create a Telegram or Web Push alert rule' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body({ schema: createNotificationRuleSchema }) body: CreateNotificationRuleDto,
  ) {
    return this.notifications.createRule(user.id, body);
  }

  @Patch(':id')
  @Audited('NOTIFICATION_RULE_UPDATED', 'notification_rule')
  @ApiOperation({ summary: 'Update an alert rule' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: updateNotificationRuleSchema }) body: UpdateNotificationRuleDto,
  ) {
    return this.notifications.updateRule(user.id, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @Audited('NOTIFICATION_RULE_DELETED', 'notification_rule')
  @ApiOperation({ summary: 'Delete an alert rule' })
  async remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
  ): Promise<void> {
    await this.notifications.deleteRule(user.id, id);
  }

  @Post(':id/test')
  @HttpCode(200)
  @ApiOperation({ summary: 'Send a test message to verify alert rule configuration' })
  testRule(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
  ) {
    return this.notifications.sendTestNotification(user.id, id);
  }
}

@Module({
  controllers: [NotificationsController],
  providers: [NotificationsService, NotificationsMaintenanceWorker],
  exports: [NotificationsService],
})
export class NotificationsModule {}
