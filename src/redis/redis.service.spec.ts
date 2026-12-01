import { validateEnv } from '../config/env.schema.js';
import { formatRedisError } from './redis.module.js';

describe('formatRedisError & Smart Driver Resolution', () => {
  it('unwraps Node.js dual-stack AggregateError where err.message is empty string', () => {
    const sub1 = Object.assign(new Error('connect ECONNREFUSED ::1:6379'), {
      code: 'ECONNREFUSED',
    });
    const sub2 = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:6379'), {
      code: 'ECONNREFUSED',
    });
    const aggErr = Object.assign(new AggregateError([sub1, sub2], ''), {
      code: 'ECONNREFUSED',
    });

    expect(aggErr.message).toBe('');
    const formatted = formatRedisError(aggErr);
    expect(formatted.code).toBe('ECONNREFUSED');
    expect(formatted.message).toContain('connect ECONNREFUSED ::1:6379');
    expect(formatted.message).toContain('connect ECONNREFUSED 127.0.0.1:6379');
    expect(formatted.hint).toContain('REDIS_DRIVER=memory');
  });

  it('defaults to pglite and memory in development when DATABASE_URL and REDIS_URL are omitted', () => {
    const env = validateEnv({ NODE_ENV: 'development' });
    expect(env.DATABASE_DRIVER).toBe('pglite');
    expect(env.REDIS_DRIVER).toBe('memory');
  });

  it('automatically switches to pg and ioredis when DATABASE_URL and REDIS_URL are provided', () => {
    const env = validateEnv({
      NODE_ENV: 'development',
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/crypto_ai',
      REDIS_URL: 'redis://localhost:6379',
    });
    expect(env.DATABASE_DRIVER).toBe('pg');
    expect(env.REDIS_DRIVER).toBe('ioredis');
  });

  it('rejects pglite and memory drivers in production', () => {
    const baseProdEnv = {
      NODE_ENV: 'production',
      BETTER_AUTH_SECRET: 'real-production-secret-at-least-32-characters-long',
      QUANT_AI_INTERNAL_TOKEN: 'real-production-internal-token-32chars',
      API_KEY_ENCRYPTION_KEY:
        'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
    };

    expect(() =>
      validateEnv({
        ...baseProdEnv,
        DATABASE_DRIVER: 'pglite',
      }),
    ).toThrow(/DATABASE_DRIVER=pg/);

    expect(() =>
      validateEnv({
        ...baseProdEnv,
        DATABASE_DRIVER: 'pg',
        REDIS_DRIVER: 'memory',
      }),
    ).toThrow(/REDIS_DRIVER=ioredis/);
  });
});
