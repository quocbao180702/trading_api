import {
  Injectable,
  Logger,
  Module,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Subscription } from 'rxjs';
import type { Server, Socket } from 'socket.io';
import { z } from 'zod';
import { AuditsModule, AuditsService } from '../audits/audits.module.js';
import { BetterAuthService } from '../auth/better-auth.service.js';
import { SessionRevocationService } from '../auth/session-revocation.service.js';
import {
  AuditResultSchema,
  EventEnvelopeSchema,
  HealthEventSchema,
  InflowAlertSchema,
  InflowSnapshotSchema,
  REDIS_CHANNELS,
  RegimeStateSchema,
  SignalContractSchema,
  SignalUpdateSchema,
  type Ticker,
  TickerSchema,
} from '../contracts/index.js';
import { NotificationsModule, NotificationsService } from '../notifications/notifications.module.js';
import { REDIS_KEYS, RedisService } from '../redis/redis.module.js';

const PUBLIC_ROOMS_REGEX =
  /^(signals:(long|short)|signal:[0-9A-Za-z_-]{8,36}|ticker:[A-Z0-9]{2,20}|inflows|regime)$/;

interface SocketUserData {
  userId: string;
  sessionToken: string;
  role: 'trader' | 'admin';
}

@WebSocketGateway({
  cors: {
    origin: (
      origin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      if (!origin) return callback(null, true);
      const allowed = (process.env.WEB_ORIGINS ?? 'http://localhost:5173,http://localhost:3000')
        .split(',')
        .map((s) => s.trim());
      callback(null, allowed.includes(origin));
    },
    credentials: true,
  },
})
export class RealtimeGateway
  implements OnGatewayConnection, OnGatewayDisconnect, OnModuleInit, OnModuleDestroy
{
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(RealtimeGateway.name);
  private revocationSub?: Subscription;
  private readonly connectedSockets = new Map<string, Socket>();
  private readonly lastTickerEmitMs = new Map<string, number>();

  constructor(
    private readonly betterAuth: BetterAuthService,
    private readonly revocations: SessionRevocationService,
  ) {}

  onModuleInit(): void {
    // Immediately terminate open WebSocket streams when a session or user is revoked
    this.revocationSub = this.revocations.stream$.subscribe((sig) => {
      for (const socket of this.connectedSockets.values()) {
        const data = socket.data as Partial<SocketUserData>;
        const matches =
          (sig.type === 'user' && data.userId === sig.targetId) ||
          (sig.type === 'session' && data.sessionToken === sig.targetId);
        if (matches) {
          socket.emit('auth.revoked', { reason: sig.reason });
          socket.disconnect(true);
        }
      }
    });
  }

  onModuleDestroy(): void {
    this.revocationSub?.unsubscribe();
    this.connectedSockets.clear();
    this.lastTickerEmitMs.clear();
  }

  getConnectedClientCount(): number {
    return this.connectedSockets.size;
  }

  async handleConnection(client: Socket): Promise<void> {
    try {
      const token =
        typeof client.handshake.auth?.token === 'string'
          ? client.handshake.auth.token
          : undefined;
      const cookieHeader =
        typeof client.handshake.headers.cookie === 'string'
          ? client.handshake.headers.cookie
          : undefined;

      const resolved = await this.betterAuth.resolveSessionFromSocketHandshake({
        token,
        cookieHeader,
      });

      if (!resolved) {
        client.emit('auth.error', { message: 'Unauthorized socket handshake' });
        client.disconnect(true);
        return;
      }

      const data: SocketUserData = {
        userId: resolved.user.id,
        sessionToken: resolved.sessionToken,
        role: resolved.user.role,
      };
      client.data = data;
      this.connectedSockets.set(client.id, client);

      await client.join(`user:${resolved.user.id}`);
      if (resolved.user.role === 'admin') {
        await client.join('admin:system');
      }
      client.emit('realtime.ready', {
        userId: resolved.user.id,
        role: resolved.user.role,
      });
    } catch (err) {
      this.logger.warn('Socket handshake rejected', {
        error: err instanceof Error ? err.message : String(err),
      });
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket): void {
    this.connectedSockets.delete(client.id);
  }

  @SubscribeMessage('join')
  async handleJoin(
    @ConnectedSocket() client: Socket,
    @MessageBody() room: unknown,
  ): Promise<{ ok: boolean; room?: string; error?: string }> {
    const data = client.data as Partial<SocketUserData> | undefined;
    if (!data?.userId) {
      return { ok: false, error: 'UNAUTHENTICATED' };
    }
    if (typeof room !== 'string' || !PUBLIC_ROOMS_REGEX.test(room)) {
      return { ok: false, error: 'INVALID_OR_FORBIDDEN_ROOM' };
    }
    await client.join(room);
    return { ok: true, room };
  }

  @SubscribeMessage('leave')
  async handleLeave(
    @ConnectedSocket() client: Socket,
    @MessageBody() room: unknown,
  ): Promise<{ ok: boolean }> {
    if (typeof room !== 'string') {
      return { ok: false };
    }
    await client.leave(room);
    return { ok: true };
  }

  emitToRoom(room: string, event: string, payload: unknown): void {
    if (!this.server) return;
    this.server.to(room).emit(event, payload);
  }

  /**
   * Rule 8: Throttle ticker emits to <= 1 message/sec per symbol.
   */
  emitThrottledTicker(ticker: Ticker): void {
    const now = Date.now();
    const last = this.lastTickerEmitMs.get(ticker.symbol) ?? 0;
    if (now - last < 1000) {
      return;
    }
    this.lastTickerEmitMs.set(ticker.symbol, now);
    this.emitToRoom(`ticker:${ticker.symbol}`, `ticker.${ticker.symbol}`, ticker);
  }
}

const SUBSCRIBED_CHANNELS = [
  REDIS_CHANNELS.SIGNALS_NEW,
  REDIS_CHANNELS.SIGNALS_UPDATED,
  REDIS_CHANNELS.INFLOWS_SNAPSHOT,
  REDIS_CHANNELS.INFLOWS_ALERT,
  REDIS_CHANNELS.REGIME_CHANGED,
  REDIS_CHANNELS.AUDIT_COMPLETED,
  REDIS_CHANNELS.SYSTEM_HEALTH,
] as const;

const InflowSnapshotArraySchema = z.array(InflowSnapshotSchema);

@Injectable()
export class RedisBridgeService implements OnModuleInit {
  private readonly logger = new Logger(RedisBridgeService.name);
  private messagesProcessed = 0;
  private contractViolations = 0;

  constructor(
    private readonly redis: RedisService,
    private readonly gateway: RealtimeGateway,
    private readonly audits: AuditsService,
    private readonly notifications: NotificationsService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.redis.subscribe(SUBSCRIBED_CHANNELS, (channel, raw) => {
      void this.handleRawEvent(channel, raw);
    });
    await this.redis.psubscribe('ticker.*', (channel, raw) => {
      void this.handleRawEvent(channel, raw);
    });
  }

  getBridgeMetrics() {
    return {
      messagesProcessedTotal: this.messagesProcessed,
      contractViolationTotal: this.contractViolations,
      connectedSockets: this.gateway.getConnectedClientCount(),
    };
  }

  private recordContractViolation(channel: string, reason: string): void {
    this.contractViolations += 1;
    this.logger.warn('Dropped Redis event due to contract violation', {
      channel,
      reason,
      contractViolationTotal: this.contractViolations,
    });
  }

  async handleRawEvent(channel: string, raw: string): Promise<void> {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      this.recordContractViolation(channel, 'INVALID_JSON');
      return;
    }

    const envelopeParsed = EventEnvelopeSchema.safeParse(json);
    if (!envelopeParsed.success) {
      this.recordContractViolation(channel, 'INVALID_ENVELOPE');
      return;
    }

    const envelope = envelopeParsed.data;

    if (channel.startsWith('ticker.')) {
      const parsed = TickerSchema.safeParse(envelope.data);
      if (!parsed.success) {
        this.recordContractViolation(channel, 'INVALID_TICKER_SCHEMA');
        return;
      }
      this.messagesProcessed += 1;
      await this.redis.setJson(`${REDIS_KEYS.TICKER_PREFIX}${parsed.data.symbol}`, parsed.data, 60);
      this.gateway.emitThrottledTicker(parsed.data);
      return;
    }

    switch (channel) {
      case REDIS_CHANNELS.SIGNALS_NEW: {
        const parsed = SignalContractSchema.safeParse(envelope.data);
        if (!parsed.success) {
          this.recordContractViolation(channel, 'INVALID_SIGNAL_SCHEMA');
          return;
        }
        this.messagesProcessed += 1;
        const sideRoom = `signals:${parsed.data.side.toLowerCase()}`;
        this.gateway.emitToRoom(sideRoom, REDIS_CHANNELS.SIGNALS_NEW, parsed.data);
        await this.notifications.evaluateSignalEvent(envelope.id, parsed.data);
        break;
      }

      case REDIS_CHANNELS.SIGNALS_UPDATED: {
        const parsed = SignalUpdateSchema.safeParse(envelope.data);
        if (!parsed.success) {
          this.recordContractViolation(channel, 'INVALID_SIGNAL_UPDATE_SCHEMA');
          return;
        }
        this.messagesProcessed += 1;
        this.gateway.emitToRoom(
          `signal:${parsed.data.id}`,
          REDIS_CHANNELS.SIGNALS_UPDATED,
          parsed.data,
        );
        this.gateway.emitToRoom(
          `signals:${parsed.data.side.toLowerCase()}`,
          REDIS_CHANNELS.SIGNALS_UPDATED,
          parsed.data,
        );
        break;
      }

      case REDIS_CHANNELS.INFLOWS_SNAPSHOT: {
        const parsed = InflowSnapshotArraySchema.safeParse(envelope.data);
        if (!parsed.success) {
          this.recordContractViolation(channel, 'INVALID_INFLOW_SNAPSHOT_SCHEMA');
          return;
        }
        this.messagesProcessed += 1;
        await this.redis.setJson(REDIS_KEYS.INFLOWS_SNAPSHOT, parsed.data, 120);
        this.gateway.emitToRoom('inflows', REDIS_CHANNELS.INFLOWS_SNAPSHOT, parsed.data);
        break;
      }

      case REDIS_CHANNELS.INFLOWS_ALERT: {
        const parsed = InflowAlertSchema.safeParse(envelope.data);
        if (!parsed.success) {
          this.recordContractViolation(channel, 'INVALID_INFLOW_ALERT_SCHEMA');
          return;
        }
        this.messagesProcessed += 1;
        await this.redis.lpushTrim(
          REDIS_KEYS.INFLOWS_ALERTS_RECENT,
          JSON.stringify(parsed.data),
          100,
        );
        this.gateway.emitToRoom('inflows', REDIS_CHANNELS.INFLOWS_ALERT, parsed.data);
        await this.notifications.evaluateInflowAlertEvent(envelope.id, parsed.data);
        break;
      }

      case REDIS_CHANNELS.REGIME_CHANGED: {
        const parsed = RegimeStateSchema.safeParse(envelope.data);
        if (!parsed.success) {
          this.recordContractViolation(channel, 'INVALID_REGIME_SCHEMA');
          return;
        }
        this.messagesProcessed += 1;
        await this.redis.setJson(REDIS_KEYS.REGIME_CURRENT, parsed.data, 7200);
        this.gateway.emitToRoom('regime', REDIS_CHANNELS.REGIME_CHANGED, parsed.data);
        break;
      }

      case REDIS_CHANNELS.AUDIT_COMPLETED: {
        const parsed = AuditResultSchema.safeParse(envelope.data);
        if (!parsed.success) {
          this.recordContractViolation(channel, 'INVALID_AUDIT_RESULT_SCHEMA');
          return;
        }
        this.messagesProcessed += 1;
        await this.audits.completeFromEvent(parsed.data);
        this.gateway.emitToRoom(
          `user:${parsed.data.requested_by}`,
          REDIS_CHANNELS.AUDIT_COMPLETED,
          parsed.data,
        );
        break;
      }

      case REDIS_CHANNELS.SYSTEM_HEALTH: {
        const parsed = HealthEventSchema.safeParse(envelope.data);
        if (!parsed.success) {
          this.recordContractViolation(channel, 'INVALID_HEALTH_EVENT_SCHEMA');
          return;
        }
        this.messagesProcessed += 1;
        this.gateway.emitToRoom('admin:system', REDIS_CHANNELS.SYSTEM_HEALTH, parsed.data);
        if (parsed.data.kill_switch_active) {
          this.gateway.emitToRoom('regime', REDIS_CHANNELS.SYSTEM_HEALTH, parsed.data);
        }
        break;
      }

      default:
        break;
    }
  }
}

@Module({
  imports: [AuditsModule, NotificationsModule],
  providers: [RealtimeGateway, RedisBridgeService],
  exports: [RealtimeGateway, RedisBridgeService],
})
export class RealtimeModule {}
