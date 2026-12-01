import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Audited, CurrentUser } from '../common/decorators/auth.decorators.js';
import type { AuthenticatedUser } from '../common/request-context.service.js';
import {
  createApiKeySchema,
  type CreateApiKeyDto,
  updateProfileSchema,
  type UpdateProfileDto,
  upsertSettingsSchema,
  type UpsertSettingsDto,
} from './users.schemas.js';
import { UsersService } from './users.service.js';

const uuidParamSchema = z.string().uuid();

@ApiTags('Users')
@ApiBearerAuth()
@Controller('api/v1/users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('me')
  @ApiOperation({ summary: 'Get current user profile and trading risk settings' })
  getMe(@CurrentUser() user: AuthenticatedUser) {
    return this.users.getProfileWithSettings(user.id);
  }

  @Patch('me')
  @Audited('USER_PROFILE_UPDATED', 'user')
  @ApiOperation({ summary: 'Update display name or avatar URL' })
  updateMe(
    @CurrentUser() user: AuthenticatedUser,
    @Body({ schema: updateProfileSchema }) body: UpdateProfileDto,
  ) {
    return this.users.updateProfile(user.id, body);
  }

  @Get('me/audit-logs')
  @ApiOperation({ summary: 'List security audit history for the current user' })
  getAuditLogs(@CurrentUser() user: AuthenticatedUser) {
    return this.users.getMyAuditLogs(user.id);
  }
}

@ApiTags('Settings & API Key Vault')
@ApiBearerAuth()
@Controller('api/v1/settings')
export class SettingsController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @ApiOperation({ summary: 'Get trading equity, risk %, and default terminal filter settings' })
  getSettings(@CurrentUser() user: AuthenticatedUser) {
    return this.users.getSettings(user.id);
  }

  @Put()
  @Audited('USER_SETTINGS_UPDATED', 'user_settings')
  @ApiOperation({ summary: 'Update trading equity, risk %, and terminal preferences' })
  updateSettings(
    @CurrentUser() user: AuthenticatedUser,
    @Body({ schema: upsertSettingsSchema }) body: UpsertSettingsDto,
  ) {
    return this.users.updateSettings(user.id, body);
  }

  @Get('api-keys')
  @ApiOperation({ summary: 'List masked trade-only exchange API keys stored in the vault' })
  listApiKeys(@CurrentUser() user: AuthenticatedUser) {
    return this.users.listApiKeys(user.id);
  }

  @Post('api-keys')
  @Audited('API_KEY_CREATED', 'api_key')
  @ApiOperation({ summary: 'Encrypt and store a trade-only exchange API key (AES-256-GCM)' })
  createApiKey(
    @CurrentUser() user: AuthenticatedUser,
    @Body({ schema: createApiKeySchema }) body: CreateApiKeyDto,
  ) {
    return this.users.createApiKey(user.id, body);
  }

  @Delete('api-keys/:id')
  @HttpCode(204)
  @Audited('API_KEY_DELETED', 'api_key')
  @ApiOperation({ summary: 'Delete a stored exchange API key' })
  async deleteApiKey(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', { schema: uuidParamSchema }) id: string,
  ): Promise<void> {
    await this.users.deleteApiKey(user.id, id);
  }
}
