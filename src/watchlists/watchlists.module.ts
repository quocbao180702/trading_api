import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Module,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { and, asc, eq, ne } from 'drizzle-orm';
import { z } from 'zod';
import { Audited, CurrentUser } from '../common/decorators/auth.decorators.js';
import type { AuthenticatedUser } from '../common/request-context.service.js';
import { APP_DB, type AppDatabase } from '../database/database.module.js';
import { isUniqueViolation } from '../database/db-error.util.js';
import { type WatchlistRow, watchlists } from '../database/schema/app.schema.js';
import { WatchlistFilterPresetSchema } from '../users/users.schemas.js';

const symbolSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{2,20}$/, 'Invalid symbol format');

export const createWatchlistSchema = z.object({
  name: z.string().trim().min(1).max(64),
  symbols: z.array(symbolSchema).max(200).default([]),
  filterPreset: WatchlistFilterPresetSchema.default('ALL'),
  isDefault: z.boolean().default(false),
});
export type CreateWatchlistDto = z.infer<typeof createWatchlistSchema>;

export const updateWatchlistSchema = z
  .object({
    name: z.string().trim().min(1).max(64).optional(),
    symbols: z.array(symbolSchema).max(200).optional(),
    filterPreset: WatchlistFilterPresetSchema.optional(),
    isDefault: z.boolean().optional(),
  })
  .refine(
    (v) =>
      v.name !== undefined ||
      v.symbols !== undefined ||
      v.filterPreset !== undefined ||
      v.isDefault !== undefined,
    { message: 'At least one field must be provided' },
  );
export type UpdateWatchlistDto = z.infer<typeof updateWatchlistSchema>;

const uuidParamSchema = z.string().uuid();

@Injectable()
export class WatchlistsRepository {
  constructor(@Inject(APP_DB) private readonly db: AppDatabase) {}

  async listByUser(userId: string): Promise<WatchlistRow[]> {
    return this.db
      .select()
      .from(watchlists)
      .where(eq(watchlists.userId, userId))
      .orderBy(asc(watchlists.createdAt));
  }

  async findByIdForUser(userId: string, id: string): Promise<WatchlistRow | null> {
    const [row] = await this.db
      .select()
      .from(watchlists)
      .where(and(eq(watchlists.id, id), eq(watchlists.userId, userId)))
      .limit(1);
    return row ?? null;
  }

  async create(userId: string, dto: CreateWatchlistDto): Promise<WatchlistRow> {
    const uniqueSymbols = [...new Set(dto.symbols)];
    try {
      return await this.db.transaction(async (tx) => {
        if (dto.isDefault) {
          await tx
            .update(watchlists)
            .set({ isDefault: false, updatedAt: new Date() })
            .where(eq(watchlists.userId, userId));
        }
        const [created] = await tx
          .insert(watchlists)
          .values({
            userId,
            name: dto.name,
            symbols: uniqueSymbols,
            filterPreset: dto.filterPreset,
            isDefault: dto.isDefault,
          })
          .returning();
        return created;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(`Watchlist "${dto.name}" already exists`);
      }
      throw error;
    }
  }

  async update(userId: string, id: string, dto: UpdateWatchlistDto): Promise<WatchlistRow> {
    try {
      return await this.db.transaction(async (tx) => {
        if (dto.isDefault) {
          await tx
            .update(watchlists)
            .set({ isDefault: false, updatedAt: new Date() })
            .where(and(eq(watchlists.userId, userId), ne(watchlists.id, id)));
        }
        const [updated] = await tx
          .update(watchlists)
          .set({
            ...(dto.name !== undefined ? { name: dto.name } : {}),
            ...(dto.symbols !== undefined ? { symbols: [...new Set(dto.symbols)] } : {}),
            ...(dto.filterPreset !== undefined ? { filterPreset: dto.filterPreset } : {}),
            ...(dto.isDefault !== undefined ? { isDefault: dto.isDefault } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(watchlists.id, id), eq(watchlists.userId, userId)))
          .returning();

        if (!updated) {
          throw new NotFoundException('Watchlist not found');
        }
        return updated;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException(`Watchlist "${dto.name}" already exists`);
      }
      throw error;
    }
  }

  async delete(userId: string, id: string): Promise<void> {
    const [deleted] = await this.db
      .delete(watchlists)
      .where(and(eq(watchlists.id, id), eq(watchlists.userId, userId)))
      .returning({ id: watchlists.id });

    if (!deleted) {
      throw new NotFoundException('Watchlist not found');
    }
  }
}

@Injectable()
export class WatchlistsService {
  constructor(private readonly repo: WatchlistsRepository) {}

  private mapRow(row: WatchlistRow) {
    return {
      id: row.id,
      name: row.name,
      symbols: row.symbols,
      filterPreset: row.filterPreset,
      isDefault: row.isDefault,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async list(userId: string) {
    const rows = await this.repo.listByUser(userId);
    return rows.map((r) => this.mapRow(r));
  }

  async getForUser(userId: string, id: string) {
    const row = await this.repo.findByIdForUser(userId, id);
    if (!row) {
      throw new NotFoundException('Watchlist not found');
    }
    return this.mapRow(row);
  }

  async create(userId: string, dto: CreateWatchlistDto) {
    const row = await this.repo.create(userId, dto);
    return this.mapRow(row);
  }

  async update(userId: string, id: string, dto: UpdateWatchlistDto) {
    const row = await this.repo.update(userId, id, dto);
    return this.mapRow(row);
  }

  async delete(userId: string, id: string): Promise<void> {
    await this.repo.delete(userId, id);
  }
}

@ApiTags('Watchlists')
@ApiBearerAuth()
@Controller('api/v1/watchlists')
export class WatchlistsController {
  constructor(private readonly watchlists: WatchlistsService) {}

  @Get()
  @ApiOperation({ summary: 'List all saved watchlists for the current user' })
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.watchlists.list(user.id);
  }

  @Post()
  @Audited('WATCHLIST_CREATED', 'watchlist')
  @ApiOperation({ summary: 'Create a custom symbol watchlist with filter preset' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body({ schema: createWatchlistSchema }) body: CreateWatchlistDto,
  ) {
    return this.watchlists.create(user.id, body);
  }

  @Patch(':id')
  @Audited('WATCHLIST_UPDATED', 'watchlist')
  @ApiOperation({ summary: 'Update watchlist name, symbols, or filter preset' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
    @Body({ schema: updateWatchlistSchema }) body: UpdateWatchlistDto,
  ) {
    return this.watchlists.update(user.id, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @Audited('WATCHLIST_DELETED', 'watchlist')
  @ApiOperation({ summary: 'Delete a saved watchlist' })
  async remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
  ): Promise<void> {
    await this.watchlists.delete(user.id, id);
  }
}

@Module({
  controllers: [WatchlistsController],
  providers: [WatchlistsRepository, WatchlistsService],
  exports: [WatchlistsService, WatchlistsRepository],
})
export class WatchlistsModule {}
