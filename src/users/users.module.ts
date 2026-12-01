import { Module } from '@nestjs/common';
import { SettingsController, UsersController } from './users.controller.js';
import { UsersRepository, UsersService } from './users.service.js';

export { UsersRepository, UsersService };

@Module({
  controllers: [UsersController, SettingsController],
  providers: [UsersRepository, UsersService],
  exports: [UsersService, UsersRepository],
})
export class UsersModule {}
