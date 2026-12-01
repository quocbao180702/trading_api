import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    hookTimeout: 60_000,
    testTimeout: 30_000,
    env: {
      NODE_ENV: 'test',
      DATABASE_DRIVER: 'pglite',
      PGLITE_DATA_DIR: 'memory://',
      REDIS_DRIVER: 'memory',
      BETTER_AUTH_SECRET: 'test-better-auth-secret-with-at-least-32-characters!',
      BETTER_AUTH_URL: 'http://localhost:3000',
      QUANT_AI_BASE_URL: 'http://quant-ai.internal:8000',
      QUANT_AI_INTERNAL_TOKEN: 'test-quant-ai-internal-shared-secret',
      THROTTLE_LIMIT: '500',
    },
  },
});
