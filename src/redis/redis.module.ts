import { EventEmitter } from 'node:events';
import { Global, Injectable, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import { AppConfigService } from '../config/config.module.js';

export type RedisMessageHandler = (channel: string, message: string) => void;

interface MemoryEntry {
  value: string;
  expiresAt: number | null;
}

/**
 * Unwraps Node.js 20+/24 `AggregateError` (where `err.message` is `""` when dual-stack
 * IPv6 `::1` + IPv4 `127.0.0.1` connections fail with `ECONNREFUSED`) into a clear diagnostic object.
 */
export function formatRedisError(err: unknown): {
  code?: string;
  message: string;
  hint?: string;
} {
  if (!err || typeof err !== 'object') {
    return { message: String(err) };
  }
  const e = err as {
    code?: string;
    message?: string;
    errors?: Array<{ message?: string; code?: string }>;
  };

  let message = typeof e.message === 'string' ? e.message.trim() : '';
  if (!message && Array.isArray(e.errors) && e.errors.length > 0) {
    message = e.errors
      .map((sub) => (typeof sub?.message === 'string' && sub.message.trim()) || sub?.code || '')
      .filter(Boolean)
      .join('; ');
  }
  if (!message) {
    message = e.code ? `Redis error (${e.code})` : 'Unknown Redis connection error';
  }

  const code =
    e.code ?? (Array.isArray(e.errors) ? e.errors.find((s) => s?.code)?.code : undefined);
  const hint =
    code === 'ECONNREFUSED'
      ? 'Ensure Redis 7 is running at REDIS_URL, or set REDIS_DRIVER=memory in .env for zero-Docker local dev.'
      : undefined;

  return {
    ...(code ? { code } : {}),
    message,
    ...(hint ? { hint } : {}),
  };
}

/**
 * Unified Redis client supporting both production Redis 7 (`ioredis`) and
 * deterministic in-memory Pub/Sub + Cache (`memory`) for zero-Docker local dev & E2E tests.
 */
@Injectable()
export class RedisService implements OnApplicationShutdown {
  private readonly logger = new Logger(RedisService.name);
  private readonly isMemory: boolean;
  private readonly cmdClient?: Redis;
  private readonly subClient?: Redis;

  // In-memory store structures (used only when REDIS_DRIVER === 'memory')
  private readonly kv = new Map<string, MemoryEntry>();
  private readonly lists = new Map<string, string[]>();
  private readonly sets = new Map<string, Set<string>>();
  private readonly bus = new EventEmitter();
  private readonly channelHandlers = new Map<string, Set<RedisMessageHandler>>();
  private readonly patternHandlers = new Map<
    string,
    { regex: RegExp; handlers: Set<RedisMessageHandler> }
  >();

  constructor(private readonly config: AppConfigService) {
    this.isMemory = this.config.get('REDIS_DRIVER') === 'memory';
    this.bus.setMaxListeners(100);

    if (this.isMemory) {
      this.logger.log('Initialized in-memory Redis adapter (Pub/Sub + Cache)');
    } else {
      const url = this.config.get('REDIS_URL');
      const retryStrategy = (times: number) => Math.min(times * 1000, 10_000);

      this.cmdClient = new Redis(url, {
        maxRetriesPerRequest: 3,
        lazyConnect: false,
        retryStrategy,
      });
      this.subClient = new Redis(url, {
        maxRetriesPerRequest: null,
        lazyConnect: false,
        retryStrategy,
      });

      let lastCmdErrorLogAt = 0;
      let lastSubErrorLogAt = 0;

      this.cmdClient.on('error', (err) => {
        const now = Date.now();
        if (now - lastCmdErrorLogAt >= 5000) {
          lastCmdErrorLogAt = now;
          this.logger.error('Redis command client error', formatRedisError(err));
        }
      });
      this.subClient.on('error', (err) => {
        const now = Date.now();
        if (now - lastSubErrorLogAt >= 5000) {
          lastSubErrorLogAt = now;
          this.logger.error('Redis subscriber client error', formatRedisError(err));
        }
      });

      this.subClient.on('message', (channel: string, message: string) => {
        const handlers = this.channelHandlers.get(channel);
        if (!handlers) return;
        for (const handler of handlers) {
          handler(channel, message);
        }
      });

      this.subClient.on('pmessage', (pattern: string, channel: string, message: string) => {
        const entry = this.patternHandlers.get(pattern);
        if (!entry) return;
        for (const handler of entry.handlers) {
          handler(channel, message);
        }
      });
    }
  }

  async ping(): Promise<string> {
    if (this.isMemory) return 'PONG';
    return this.cmdClient!.ping();
  }

  async get(key: string): Promise<string | null> {
    if (this.isMemory) {
      const entry = this.kv.get(key);
      if (!entry) return null;
      if (entry.expiresAt !== null && Date.now() >= entry.expiresAt) {
        this.kv.delete(key);
        return null;
      }
      return entry.value;
    }
    return this.cmdClient!.get(key);
  }

  async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.get(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (this.isMemory) {
      this.kv.set(key, {
        value,
        expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : null,
      });
      return;
    }
    if (ttlSeconds && ttlSeconds > 0) {
      await this.cmdClient!.set(key, value, 'EX', ttlSeconds);
    } else {
      await this.cmdClient!.set(key, value);
    }
  }

  async setJson(key: string, value: unknown, ttlSeconds?: number): Promise<void> {
    await this.set(key, JSON.stringify(value), ttlSeconds);
  }

  async del(...keys: string[]): Promise<number> {
    if (keys.length === 0) return 0;
    if (this.isMemory) {
      let deleted = 0;
      for (const k of keys) {
        if (this.kv.delete(k) || this.lists.delete(k) || this.sets.delete(k)) {
          deleted += 1;
        }
      }
      return deleted;
    }
    return this.cmdClient!.del(...keys);
  }

  /**
   * Atomic counter with sliding/fixed window TTL (returns current count and remaining TTL seconds).
   */
  async incrWithTtl(key: string, ttlSeconds: number): Promise<{ count: number; ttlSeconds: number }> {
    if (this.isMemory) {
      const now = Date.now();
      const existing = this.kv.get(key);
      if (!existing || (existing.expiresAt !== null && now >= existing.expiresAt)) {
        const expiresAt = now + ttlSeconds * 1000;
        this.kv.set(key, { value: '1', expiresAt });
        return { count: 1, ttlSeconds };
      }
      const next = Number(existing.value) + 1;
      existing.value = String(next);
      const remaining =
        existing.expiresAt !== null ? Math.max(1, Math.ceil((existing.expiresAt - now) / 1000)) : ttlSeconds;
      return { count: next, ttlSeconds: remaining };
    }

    const count = await this.cmdClient!.incr(key);
    let ttl = await this.cmdClient!.ttl(key);
    if (count === 1 || ttl < 0) {
      await this.cmdClient!.expire(key, ttlSeconds);
      ttl = ttlSeconds;
    }
    return { count, ttlSeconds: ttl };
  }

  async lpushTrim(key: string, value: string, maxItems: number): Promise<void> {
    if (this.isMemory) {
      const list = this.lists.get(key) ?? [];
      list.unshift(value);
      if (list.length > maxItems) {
        list.length = maxItems;
      }
      this.lists.set(key, list);
      return;
    }
    const multi = this.cmdClient!.multi();
    multi.lpush(key, value);
    multi.ltrim(key, 0, maxItems - 1);
    await multi.exec();
  }

  async lrange(key: string, start: number, stop: number): Promise<string[]> {
    if (this.isMemory) {
      const list = this.lists.get(key) ?? [];
      const end = stop < 0 ? list.length + stop + 1 : stop + 1;
      return list.slice(start, end);
    }
    return this.cmdClient!.lrange(key, start, stop);
  }

  async sadd(key: string, ...members: string[]): Promise<void> {
    if (members.length === 0) return;
    if (this.isMemory) {
      const set = this.sets.get(key) ?? new Set<string>();
      for (const m of members) set.add(m);
      this.sets.set(key, set);
      return;
    }
    await this.cmdClient!.sadd(key, ...members);
  }

  async srem(key: string, ...members: string[]): Promise<void> {
    if (members.length === 0) return;
    if (this.isMemory) {
      const set = this.sets.get(key);
      if (!set) return;
      for (const m of members) set.delete(m);
      return;
    }
    await this.cmdClient!.srem(key, ...members);
  }

  async smembers(key: string): Promise<string[]> {
    if (this.isMemory) {
      return [...(this.sets.get(key) ?? new Set<string>())];
    }
    return this.cmdClient!.smembers(key);
  }

  async publish(channel: string, payload: string | Record<string, unknown>): Promise<void> {
    const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
    if (this.isMemory) {
      const direct = this.channelHandlers.get(channel);
      if (direct) {
        for (const handler of direct) {
          handler(channel, raw);
        }
      }
      for (const { regex, handlers } of this.patternHandlers.values()) {
        if (regex.test(channel)) {
          for (const handler of handlers) {
            handler(channel, raw);
          }
        }
      }
      return;
    }
    await this.cmdClient!.publish(channel, raw);
  }

  async subscribe(channels: readonly string[], handler: RedisMessageHandler): Promise<void> {
    const newChannels: string[] = [];
    for (const channel of channels) {
      let set = this.channelHandlers.get(channel);
      if (!set) {
        set = new Set();
        this.channelHandlers.set(channel, set);
        newChannels.push(channel);
      }
      set.add(handler);
    }
    if (!this.isMemory && newChannels.length > 0) {
      // Do not block NestJS onModuleInit if Redis is temporarily offline; ioredis queues & auto-resubscribes on connect.
      void this.subClient!.subscribe(...newChannels).catch((err: unknown) => {
        this.logger.error('Redis subscribe failed', formatRedisError(err));
      });
    }
  }

  async psubscribe(pattern: string, handler: RedisMessageHandler): Promise<void> {
    let entry = this.patternHandlers.get(pattern);
    let isNew = false;
    if (!entry) {
      const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
      entry = { regex: new RegExp(`^${escaped}$`), handlers: new Set() };
      this.patternHandlers.set(pattern, entry);
      isNew = true;
    }
    entry.handlers.add(handler);
    if (!this.isMemory && isNew) {
      void this.subClient!.psubscribe(pattern).catch((err: unknown) => {
        this.logger.error('Redis psubscribe failed', formatRedisError(err));
      });
    }
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.isMemory) {
      this.kv.clear();
      this.lists.clear();
      this.sets.clear();
      this.channelHandlers.clear();
      this.patternHandlers.clear();
      return;
    }
    await Promise.allSettled([this.subClient?.quit(), this.cmdClient?.quit()]);
  }
}

export const REDIS_KEYS = {
  REGIME_CURRENT: 'quant:regime:current',
  INFLOWS_SNAPSHOT: 'quant:inflows:snapshot',
  INFLOWS_ALERTS_RECENT: 'quant:inflows:alerts:recent',
  TICKER_PREFIX: 'quant:ticker:',
  PAUSED_PLAYBOOKS: 'quant:paused_playbooks',
  AUDIT_RATE_PREFIX: 'app:ratelimit:audit:',
} as const;

@Global()
@Module({
  providers: [RedisService],
  exports: [RedisService],
})
export class RedisModule {}
