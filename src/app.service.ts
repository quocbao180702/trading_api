import { Injectable } from '@nestjs/common';

@Injectable()
export class AppService {
  getApiInfo() {
    return {
      service: 'trading-api',
      version: '1.0.0',
      status: 'online',
      authBasePath: '/api/auth',
      restBasePath: '/api/v1',
      docsPath: '/docs',
      healthPath: '/health',
      readyPath: '/ready',
    };
  }
}
