import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';
import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';
import { bearer, twoFactor } from 'better-auth/plugins';
import { and, desc, eq, gt, ne } from 'drizzle-orm';
import { AppConfigService } from '../config/config.module.js';
import type { AuthenticatedUser, UserRole } from '../common/request-context.service.js';
import { APP_DB, type AppDatabase } from '../database/database.module.js';
import {
  accounts,
  sessions,
  twoFactors,
  users,
  verifications,
} from '../database/schema/app.schema.js';
import { SessionRevocationService } from './session-revocation.service.js';

export interface ResolvedAuthSession {
  user: AuthenticatedUser;
  sessionToken: string;
  sessionId: string;
  expiresAt: Date;
}

@Injectable()
export class BetterAuthService {
  readonly auth;
  private readonly nodeHandler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;

  constructor(
    @Inject(APP_DB) private readonly db: AppDatabase,
    private readonly config: AppConfigService,
    private readonly revocations: SessionRevocationService,
  ) {
    const isTest = this.config.isTest;
    const googleClientId = this.config.get('GOOGLE_CLIENT_ID');
    const googleClientSecret = this.config.get('GOOGLE_CLIENT_SECRET');

    this.auth = betterAuth({
      appName: 'CryptoAI Futures Terminal',
      baseURL: this.config.get('BETTER_AUTH_URL'),
      basePath: '/api/auth',
      secret: this.config.get('BETTER_AUTH_SECRET'),
      trustedOrigins: this.config.webOrigins,
      database: drizzleAdapter(this.db, {
        provider: 'pg',
        schema: {
          user: users,
          session: sessions,
          account: accounts,
          verification: verifications,
          twoFactor: twoFactors,
        },
      }),
      emailAndPassword: {
        enabled: true,
        autoSignIn: true,
        minPasswordLength: 8,
        maxPasswordLength: 128,
        password: {
          hash: async (password: string) =>
            argon2Hash(password, {
              algorithm: 2, // Argon2id
              memoryCost: isTest ? 4096 : 19456,
              timeCost: isTest ? 1 : 2,
              parallelism: 1,
            }),
          verify: async ({ hash, password }: { hash: string; password: string }) =>
            argon2Verify(hash, password),
        },
      },
      ...(googleClientId && googleClientSecret
        ? {
            socialProviders: {
              google: {
                clientId: googleClientId,
                clientSecret: googleClientSecret,
              },
            },
          }
        : {}),
      user: {
        additionalFields: {
          role: {
            type: 'string',
            required: false,
            defaultValue: 'trader',
            input: false, // Prevent privilege escalation via self-signup payload
          },
          banned: {
            type: 'boolean',
            required: false,
            defaultValue: false,
            input: false,
          },
          banReason: {
            type: 'string',
            required: false,
            input: false,
          },
        },
      },
      session: {
        expiresIn: 60 * 60 * 24 * 7, // 7 days rotating window
        updateAge: 60 * 60 * 24, // Rotate expiration every 24h
      },
      databaseHooks: {
        session: {
          delete: {
            after: async (deletedSession) => {
              if (deletedSession?.token) {
                await this.revocations.revokeSession(deletedSession.token, 'sign_out');
              }
            },
          },
        },
      },
      rateLimit: {
        enabled: !isTest,
        window: 60,
        max: 30,
        customRules: {
          '/sign-in/email': { window: 60, max: 5 },
          '/sign-up/email': { window: 3600, max: 10 },
          '/two-factor/verify-totp': { window: 60, max: 5 },
        },
      },
      plugins: [
        bearer(),
        twoFactor({
          issuer: 'CryptoAI Futures Terminal',
          otpOptions: {
            period: 30,
            digits: 6,
          },
        }),
      ],
    });

    this.nodeHandler = toNodeHandler(this.auth);
  }

  async handleNodeRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    await this.nodeHandler(req, res);
  }

  /**
   * Resolves a session from HTTP headers (supports both Better Auth session cookies
   * and `Authorization: Bearer <token>` via the bearer plugin), then loads fresh role/ban status from DB.
   */
  async resolveSessionFromHeaders(
    nodeHeaders: IncomingHttpHeaders,
  ): Promise<ResolvedAuthSession | null> {
    if (!nodeHeaders.authorization && !nodeHeaders.cookie) {
      return null;
    }
    const result = await this.auth.api.getSession({
      headers: fromNodeHeaders(nodeHeaders),
    });
    if (!result?.session || !result.user) {
      return null;
    }

    const [freshUser] = await this.db
      .select()
      .from(users)
      .where(eq(users.id, result.user.id))
      .limit(1);

    if (!freshUser) {
      return null;
    }
    if (freshUser.banned) {
      if (!freshUser.banExpires || freshUser.banExpires.getTime() > Date.now()) {
        throw new ForbiddenException(freshUser.banReason ?? 'Account is suspended');
      }
    }

    const role: UserRole = freshUser.role === 'admin' ? 'admin' : 'trader';
    return {
      user: {
        id: freshUser.id,
        email: freshUser.email,
        name: freshUser.name,
        role,
        emailVerified: freshUser.emailVerified,
        twoFactorEnabled: freshUser.twoFactorEnabled,
        image: freshUser.image,
      },
      sessionToken: result.session.token,
      sessionId: result.session.id,
      expiresAt: new Date(result.session.expiresAt),
    };
  }

  /**
   * Authenticates a raw session bearer token or cookie header (used by Socket.IO handshake).
   */
  async resolveSessionFromSocketHandshake(params: {
    token?: string;
    cookieHeader?: string;
  }): Promise<ResolvedAuthSession | null> {
    const headers: IncomingHttpHeaders = {};
    if (params.token) {
      headers.authorization = params.token.startsWith('Bearer ')
        ? params.token
        : `Bearer ${params.token}`;
    }
    if (params.cookieHeader) {
      headers.cookie = params.cookieHeader;
    }
    if (!headers.authorization && !headers.cookie) {
      return null;
    }
    try {
      return await this.resolveSessionFromHeaders(headers);
    } catch {
      return null;
    }
  }

  async listActiveSessions(userId: string, currentToken?: string) {
    const now = new Date();
    const rows = await this.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, now)))
      .orderBy(desc(sessions.createdAt));

    return rows.map((row) => ({
      id: row.id,
      ipAddress: row.ipAddress,
      userAgent: row.userAgent,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      isCurrent: row.token === currentToken,
    }));
  }

  async revokeSessionById(userId: string, sessionId: string): Promise<void> {
    const [deleted] = await this.db
      .delete(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId)))
      .returning();

    if (!deleted) {
      throw new NotFoundException('Session not found');
    }
    await this.revocations.revokeSession(deleted.token, 'user_revoked_session');
  }

  async revokeOtherSessions(userId: string, currentToken: string): Promise<{ revokedCount: number }> {
    const deleted = await this.db
      .delete(sessions)
      .where(and(eq(sessions.userId, userId), ne(sessions.token, currentToken)))
      .returning();

    await Promise.all(
      deleted.map((s) => this.revocations.revokeSession(s.token, 'user_revoked_other_sessions')),
    );
    return { revokedCount: deleted.length };
  }
}
