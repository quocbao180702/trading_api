import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { AuditLogService } from '../audit-log/audit-log.module.js';
import { encryptSecret, fingerprintApiKey, maskApiKey } from '../common/crypto.util.js';
import { formatDecimal, toDecimal } from '../common/decimal.util.js';
import { AppConfigService } from '../config/config.module.js';
import { APP_DB, type AppDatabase } from '../database/database.module.js';
import { isUniqueViolation } from '../database/db-error.util.js';
import {
  apiKeys,
  userSettings,
  users,
  type ApiKeyRow,
  type UserSettingsRow,
} from '../database/schema/app.schema.js';
import type {
  CreateApiKeyDto,
  UpdateProfileDto,
  UpsertSettingsDto,
} from './users.schemas.js';

@Injectable()
export class UsersRepository {
  constructor(@Inject(APP_DB) private readonly db: AppDatabase) {}

  async findUserById(userId: string) {
    const [row] = await this.db.select().from(users).where(eq(users.id, userId)).limit(1);
    return row ?? null;
  }

  async updateUserProfile(userId: string, changes: UpdateProfileDto) {
    const [updated] = await this.db
      .update(users)
      .set({
        ...(changes.name !== undefined ? { name: changes.name } : {}),
        ...(changes.image !== undefined ? { image: changes.image } : {}),
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId))
      .returning();

    if (!updated) {
      throw new NotFoundException('User not found');
    }
    return updated;
  }

  async getOrCreateSettings(userId: string): Promise<UserSettingsRow> {
    const [existing] = await this.db
      .select()
      .from(userSettings)
      .where(eq(userSettings.userId, userId))
      .limit(1);

    if (existing) {
      return existing;
    }

    try {
      const [created] = await this.db
        .insert(userSettings)
        .values({ userId })
        .onConflictDoNothing()
        .returning();
      if (created) return created;
    } catch {
      // Concurrent insert resolved below
    }

    const [reloaded] = await this.db
      .select()
      .from(userSettings)
      .where(eq(userSettings.userId, userId))
      .limit(1);

    if (!reloaded) {
      throw new NotFoundException('Unable to initialize user settings');
    }
    return reloaded;
  }

  async upsertSettings(userId: string, dto: UpsertSettingsDto): Promise<UserSettingsRow> {
    const [row] = await this.db
      .insert(userSettings)
      .values({
        userId,
        equityUsd: dto.equityUsd,
        riskPct: dto.riskPct,
        defaultTrackFilter: dto.defaultTrackFilter,
        defaultSide: dto.defaultSide,
        timezone: dto.timezone,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: userSettings.userId,
        set: {
          equityUsd: dto.equityUsd,
          riskPct: dto.riskPct,
          defaultTrackFilter: dto.defaultTrackFilter,
          defaultSide: dto.defaultSide,
          timezone: dto.timezone,
          updatedAt: new Date(),
        },
      })
      .returning();

    return row;
  }

  async listApiKeys(userId: string): Promise<ApiKeyRow[]> {
    return this.db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.userId, userId))
      .orderBy(desc(apiKeys.createdAt));
  }

  async insertApiKey(values: typeof apiKeys.$inferInsert): Promise<ApiKeyRow> {
    try {
      const [created] = await this.db.insert(apiKeys).values(values).returning();
      return created;
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('This exchange API key is already registered');
      }
      throw error;
    }
  }

  async deleteApiKey(userId: string, id: string): Promise<void> {
    const [deleted] = await this.db
      .delete(apiKeys)
      .where(and(eq(apiKeys.id, id), eq(apiKeys.userId, userId)))
      .returning({ id: apiKeys.id });

    if (!deleted) {
      throw new NotFoundException('API key not found');
    }
  }
}

@Injectable()
export class UsersService {
  constructor(
    private readonly repo: UsersRepository,
    private readonly config: AppConfigService,
    private readonly auditLogs: AuditLogService,
  ) {}

  private mapSettingsResponse(row: UserSettingsRow) {
    return {
      userId: row.userId,
      equityUsd: formatDecimal(toDecimal(row.equityUsd), 8),
      riskPct: formatDecimal(toDecimal(row.riskPct), 4),
      defaultTrackFilter: row.defaultTrackFilter,
      defaultSide: row.defaultSide,
      timezone: row.timezone,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private mapApiKeyResponse(row: ApiKeyRow) {
    return {
      id: row.id,
      exchange: row.exchange,
      label: row.label,
      keyMasked: row.keyMasked,
      permissions: row.permissions,
      isActive: row.isActive,
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async getProfileWithSettings(userId: string) {
    const user = await this.repo.findUserById(userId);
    if (!user) {
      throw new NotFoundException('User not found');
    }
    const settings = await this.repo.getOrCreateSettings(userId);

    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        image: user.image,
        role: user.role,
        emailVerified: user.emailVerified,
        twoFactorEnabled: user.twoFactorEnabled,
        createdAt: user.createdAt.toISOString(),
      },
      settings: this.mapSettingsResponse(settings),
    };
  }

  async updateProfile(userId: string, dto: UpdateProfileDto) {
    const updated = await this.repo.updateUserProfile(userId, dto);
    return {
      id: updated.id,
      email: updated.email,
      name: updated.name,
      image: updated.image,
      role: updated.role,
      emailVerified: updated.emailVerified,
      twoFactorEnabled: updated.twoFactorEnabled,
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  async getSettings(userId: string) {
    const row = await this.repo.getOrCreateSettings(userId);
    return this.mapSettingsResponse(row);
  }

  async updateSettings(userId: string, dto: UpsertSettingsDto) {
    const equity = toDecimal(dto.equityUsd);
    const risk = toDecimal(dto.riskPct);

    if (equity.lte(0) || equity.gt('1000000000')) {
      throw new BadRequestException('equityUsd must be > 0 and <= 1,000,000,000');
    }
    if (risk.lte(0) || risk.gt('5')) {
      throw new BadRequestException('riskPct must be > 0 and <= 5.0% per trade');
    }

    const saved = await this.repo.upsertSettings(userId, {
      ...dto,
      equityUsd: formatDecimal(equity, 18),
      riskPct: formatDecimal(risk, 4),
    });
    return this.mapSettingsResponse(saved);
  }

  async listApiKeys(userId: string) {
    const rows = await this.repo.listApiKeys(userId);
    return rows.map((r) => this.mapApiKeyResponse(r));
  }

  async createApiKey(userId: string, dto: CreateApiKeyDto) {
    const encKey = this.config.get('API_KEY_ENCRYPTION_KEY');
    const created = await this.repo.insertApiKey({
      userId,
      exchange: dto.exchange,
      label: dto.label,
      keyMasked: maskApiKey(dto.apiKey),
      keyEnc: encryptSecret(dto.apiKey, encKey),
      secretEnc: encryptSecret(dto.apiSecret, encKey),
      keyFingerprint: fingerprintApiKey(dto.exchange, dto.apiKey),
      permissions: [...new Set(dto.permissions)],
      isActive: true,
    });
    return this.mapApiKeyResponse(created);
  }

  async deleteApiKey(userId: string, keyId: string): Promise<void> {
    await this.repo.deleteApiKey(userId, keyId);
  }

  async getMyAuditLogs(userId: string) {
    const logs = await this.auditLogs.listForUser(userId, 50);
    return logs.map((l) => ({
      id: l.id,
      action: l.action,
      resourceType: l.resourceType,
      resourceId: l.resourceId,
      ipAddress: l.ipAddress,
      createdAt: l.createdAt.toISOString(),
    }));
  }
}
