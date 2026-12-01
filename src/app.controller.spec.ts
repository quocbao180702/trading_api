import { Test, TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';

describe('AppController', () => {
  let appController: AppController;

  beforeEach(async () => {
    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [AppService],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  it('returns trading-api service metadata', () => {
    const info = appController.getRoot();
    expect(info.service).toBe('trading-api');
    expect(info.status).toBe('online');
    expect(info.restBasePath).toBe('/api/v1');
    expect(info.authBasePath).toBe('/api/auth');
  });
});
