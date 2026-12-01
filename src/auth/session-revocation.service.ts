import { Injectable, OnModuleInit } from '@nestjs/common';
import { filter, Observable, Subject } from 'rxjs';
import { RedisService } from '../redis/redis.module.js';

export interface RevocationSignal {
  type: 'session' | 'user';
  targetId: string;
  reason: string;
}

const REVOCATION_CHANNEL = 'app.auth.revoked';

@Injectable()
export class SessionRevocationService implements OnModuleInit {
  private readonly revocations$ = new Subject<RevocationSignal>();

  constructor(private readonly redis: RedisService) {}

  async onModuleInit(): Promise<void> {
    await this.redis.subscribe([REVOCATION_CHANNEL], (_channel, raw) => {
      try {
        const parsed = JSON.parse(raw) as RevocationSignal;
        if (parsed && (parsed.type === 'session' || parsed.type === 'user') && parsed.targetId) {
          this.revocations$.next(parsed);
        }
      } catch {
        // Ignore malformed messages
      }
    });
  }

  get stream$(): Observable<RevocationSignal> {
    return this.revocations$.asObservable();
  }

  untilRevoked(userId: string, sessionToken?: string): Observable<RevocationSignal> {
    return this.revocations$.pipe(
      filter(
        (sig) =>
          (sig.type === 'user' && sig.targetId === userId) ||
          (Boolean(sessionToken) && sig.type === 'session' && sig.targetId === sessionToken),
      ),
    );
  }

  async revokeSession(sessionToken: string, reason = 'session_revoked'): Promise<void> {
    const payload: RevocationSignal = { type: 'session', targetId: sessionToken, reason };
    await this.redis.publish(REVOCATION_CHANNEL, payload as unknown as Record<string, unknown>);
  }

  async revokeUser(userId: string, reason = 'user_revoked'): Promise<void> {
    const payload: RevocationSignal = { type: 'user', targetId: userId, reason };
    await this.redis.publish(REVOCATION_CHANNEL, payload as unknown as Record<string, unknown>);
  }
}
