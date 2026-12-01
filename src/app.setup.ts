import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { BetterAuthService } from './auth/better-auth.service.js';
import type { AuthenticatedRequest } from './common/decorators/auth.decorators.js';
import { RequestContextService } from './common/request-context.service.js';
import { AppConfigService } from './config/config.module.js';

const SAFE_REQUEST_ID_REGEX = /^[\w.-]{1,128}$/;

/**
 * Shared HTTP pipeline configuration invoked by both `main.ts` and E2E test suites
 * (ensures tests exercise the exact production middleware, Better Auth handler, CORS, and parsers).
 */
export function configureApp(app: NestExpressApplication): void {
  const config = app.get(AppConfigService);
  const reqCtx = app.get(RequestContextService);
  const betterAuth = app.get(BetterAuthService);

  app.set('trust proxy', 1);
  app.set('query parser', 'extended');

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  const allowedOrigins = config.webOrigins;
  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
    exposedHeaders: ['X-Request-Id', 'Retry-After', 'set-auth-token'],
  });

  // 1. Request-ID + AsyncLocalStorage context runs FIRST on every request
  app.use((req: AuthenticatedRequest & Request, res: Response, next: NextFunction) => {
    const incoming = req.header('x-request-id');
    const requestId =
      incoming && SAFE_REQUEST_ID_REGEX.test(incoming) ? incoming : randomUUID();
    req.requestId = requestId;
    res.setHeader('X-Request-Id', requestId);

    const ipAddress = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    const userAgent = req.header('user-agent') ?? 'unknown';

    reqCtx.run({ requestId, ipAddress, userAgent }, () => next());
  });

  // 2. Mount Better Auth middleware BEFORE body parsers so raw request stream stays intact
  app.use((req: Request, res: Response, next: NextFunction) => {
    const url = req.originalUrl ?? req.url ?? '';
    if (url === '/api/auth' || url.startsWith('/api/auth/') || url.startsWith('/api/auth?')) {
      void betterAuth.handleNodeRequest(req, res);
      return;
    }
    next();
  });

  // 3. Body parsers for all NestJS `/api/v1/*` routes (100kb limit per OWASP best practices)
  app.useBodyParser('json', { limit: '100kb' });
  app.useBodyParser('urlencoded', { extended: true, limit: '100kb' });

  // 4. OpenAPI / Swagger documentation in non-production environments
  if (!config.isProduction) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Crypto AI Futures Trading API')
      .setDescription(
        'Production-ready NestJS 12 Gateway for Better Auth, Read-Only Quant Signals, Inflow Radar, Realtime Socket.IO, and 5-Gate AI Audits.',
      )
      .setVersion('1.0.0')
      .addBearerAuth()
      .build();

    const documentFactory = () => {
      const document = SwaggerModule.createDocument(app, swaggerConfig);
      document.paths['/docs-json'] = {
        get: {
          summary: 'OpenAPI 3.0 specification JSON',
          responses: { '200': { description: 'OpenAPI JSON document' } },
        },
      };
      return document;
    };

    SwaggerModule.setup('docs', app, documentFactory);
  }

  app.enableShutdownHooks();
}
