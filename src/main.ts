import { ConsoleLogger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule, ObserveInstrument } from './app.module.js';
import { configureApp } from './app.setup.js';
import { AppConfigService } from './config/config.module.js';

async function bootstrap() {
  const isProd = process.env.NODE_ENV === 'production';
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bodyParser: false,
    forceCloseConnections: true,
    instrument: ObserveInstrument,
    logger: new ConsoleLogger({
      json: isProd,
      logLevels: isProd ? ['log', 'warn', 'error', 'fatal'] : ['log', 'warn', 'error', 'debug'],
      redact: [
        'password',
        'authorization',
        'cookie',
        'token',
        'apiKey',
        'apiSecret',
        'secretEnc',
        'keyEnc',
      ],
    }),
  });

  configureApp(app);

  const server = app.getHttpServer();
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;

  const config = app.get(AppConfigService);
  await app.listen(config.get('PORT'), '0.0.0.0');
}

await bootstrap();
