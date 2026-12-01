import { z } from 'zod';
import { PositiveDecimalStringSchema, SideSchema } from '../contracts/index.js';

export const WatchlistFilterPresetSchema = z.enum([
  'ALL',
  'MAJORS',
  'LOW_CAP',
  'FUNDING_SQUEEZE',
  'WHALE_DEPOSITS',
]);
export type WatchlistFilterPreset = z.infer<typeof WatchlistFilterPresetSchema>;

export const updateProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    image: z.string().url().max(500).nullable().optional(),
  })
  .refine((val) => val.name !== undefined || val.image !== undefined, {
    message: 'At least one profile field must be provided',
  });
export type UpdateProfileDto = z.infer<typeof updateProfileSchema>;

export const upsertSettingsSchema = z.object({
  equityUsd: PositiveDecimalStringSchema,
  riskPct: PositiveDecimalStringSchema,
  defaultTrackFilter: WatchlistFilterPresetSchema.default('ALL'),
  defaultSide: SideSchema.default('LONG'),
  timezone: z.string().trim().min(1).max(64).default('UTC'),
});
export type UpsertSettingsDto = z.infer<typeof upsertSettingsSchema>;

export const createApiKeySchema = z.object({
  exchange: z.enum(['BINANCE', 'BYBIT']),
  label: z.string().trim().min(1).max(64),
  apiKey: z.string().trim().min(8).max(256),
  apiSecret: z.string().trim().min(8).max(256),
  permissions: z
    .array(z.enum(['READ', 'TRADE']))
    .min(1)
    .max(2)
    .default(['READ', 'TRADE']),
});
export type CreateApiKeyDto = z.infer<typeof createApiKeySchema>;
