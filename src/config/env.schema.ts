import { z } from 'zod';

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  WEB_ORIGINS: z.string().default('http://localhost:5173,http://localhost:3000'),
  THROTTLE_LIMIT: z.coerce.number().int().positive().default(120),

  OBSERVE_APP_KEY: z.string().optional().default(''),
  OBSERVE_APP_SECRET: z.string().optional().default(''),

  BETTER_AUTH_SECRET: z
    .string()
    .min(32, 'BETTER_AUTH_SECRET must be at least 32 characters')
    .default('dev-only-better-auth-secret-32-chars-minimum!'),
  BETTER_AUTH_URL: z.string().url().default('http://localhost:3000'),

  GOOGLE_CLIENT_ID: z.string().optional().default(''),
  GOOGLE_CLIENT_SECRET: z.string().optional().default(''),

  DATABASE_DRIVER: z.enum(['pg', 'pglite']).optional(),
  DATABASE_URL: z
    .string()
    .default('postgresql://api_app_rw:change_me@localhost:5432/crypto_ai'),
  QUANT_DATABASE_URL: z
    .string()
    .default('postgresql://api_app_rw:change_me@localhost:5432/crypto_ai'),
  PGLITE_DATA_DIR: z.string().default('./data/pglite'),

  REDIS_DRIVER: z.enum(['ioredis', 'memory']).optional(),
  REDIS_URL: z.string().default('redis://localhost:6379'),

  QUANT_AI_BASE_URL: z.string().url().default('http://localhost:8000'),
  QUANT_AI_INTERNAL_TOKEN: z
    .string()
    .min(16)
    .default('dev-internal-shared-token-change-me'),
  QUANT_AI_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  QUANT_AI_CB_FAILURE_THRESHOLD: z.coerce.number().int().positive().default(5),
  QUANT_AI_CB_OPEN_MS: z.coerce.number().int().positive().default(30000),

  API_KEY_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'API_KEY_ENCRYPTION_KEY must be 64 hex chars (32 bytes)')
    .default('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),

  TELEGRAM_BOT_TOKEN: z.string().optional().default(''),
  VAPID_PUBLIC_KEY: z.string().optional().default(''),
  VAPID_PRIVATE_KEY: z.string().optional().default(''),
  VAPID_SUBJECT: z.string().default('mailto:ops@crypto-ai.local'),
});

export type AppEnv = Omit<z.infer<typeof envSchema>, 'DATABASE_DRIVER' | 'REDIS_DRIVER'> & {
  DATABASE_DRIVER: 'pg' | 'pglite';
  REDIS_DRIVER: 'ioredis' | 'memory';
};

function hasNonEmptyEnv(raw: Record<string, unknown>, key: string): boolean {
  const val = raw[key];
  return typeof val === 'string' && val.trim().length > 0;
}

export function validateEnv(raw: Record<string, unknown>): AppEnv {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }

  const isProd = parsed.data.NODE_ENV === 'production';
  const databaseDriver: 'pg' | 'pglite' =
    parsed.data.DATABASE_DRIVER ??
    (isProd || hasNonEmptyEnv(raw, 'DATABASE_URL') ? 'pg' : 'pglite');
  const redisDriver: 'ioredis' | 'memory' =
    parsed.data.REDIS_DRIVER ??
    (isProd || hasNonEmptyEnv(raw, 'REDIS_URL') ? 'ioredis' : 'memory');

  const resolved: AppEnv = {
    ...parsed.data,
    DATABASE_DRIVER: databaseDriver,
    REDIS_DRIVER: redisDriver,
  };

  if (isProd) {
    if (
      resolved.BETTER_AUTH_SECRET.startsWith('dev-only-') ||
      resolved.BETTER_AUTH_SECRET.startsWith('change-me-')
    ) {
      throw new Error('Production requires a real BETTER_AUTH_SECRET');
    }
    if (
      resolved.QUANT_AI_INTERNAL_TOKEN.startsWith('dev-internal-') ||
      resolved.QUANT_AI_INTERNAL_TOKEN.startsWith('change-me-')
    ) {
      throw new Error('Production requires a real QUANT_AI_INTERNAL_TOKEN');
    }
    if (
      resolved.API_KEY_ENCRYPTION_KEY ===
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
    ) {
      throw new Error('Production requires a unique 32-byte API_KEY_ENCRYPTION_KEY');
    }
    if (resolved.DATABASE_DRIVER === 'pglite') {
      throw new Error('Production must use DATABASE_DRIVER=pg');
    }
    if (resolved.REDIS_DRIVER === 'memory') {
      throw new Error('Production must use REDIS_DRIVER=ioredis');
    }
  }
  return resolved;
}
