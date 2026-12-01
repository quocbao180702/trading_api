import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { Global, Inject, Injectable, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import pg from 'pg';
import { AppConfigService } from '../config/config.module.js';
import * as appSchema from './schema/app.schema.js';
import * as quantSchema from './schema/quant.schema.js';
import { APP_SCHEMA_DDL, QUANT_SCHEMA_DDL } from './schema-bootstrap.sql.js';

export const APP_DB = Symbol('APP_DB');
export const QUANT_DB = Symbol('QUANT_DB');
export const DB_RESOURCES = Symbol('DB_RESOURCES');

export type AppDatabase = PgDatabase<PgQueryResultHKT, typeof appSchema>;
export type QuantDatabase = PgDatabase<PgQueryResultHKT, typeof quantSchema>;

export interface DatabaseResources {
  appDb: AppDatabase;
  quantDb: QuantDatabase;
  close: () => Promise<void>;
}

async function createDatabaseResources(config: AppConfigService): Promise<DatabaseResources> {
  const logger = new Logger('DatabaseModule');
  const driver = config.get('DATABASE_DRIVER');

  if (driver === 'pglite') {
    const dataDir = config.get('PGLITE_DATA_DIR');
    if (dataDir !== 'memory://' && !dataDir.startsWith('memory://')) {
      await mkdir(dirname(dataDir), { recursive: true });
    }
    const client = dataDir.startsWith('memory://') ? new PGlite() : new PGlite(dataDir);
    await client.waitReady;
    await client.exec(APP_SCHEMA_DDL);
    await client.exec(QUANT_SCHEMA_DDL);
    logger.log(`Initialized PGlite PostgreSQL 16 engine (${dataDir})`);

    const appDb = drizzlePglite(client, { schema: appSchema }) as unknown as AppDatabase;
    const quantDb = drizzlePglite(client, { schema: quantSchema }) as unknown as QuantDatabase;

    return {
      appDb,
      quantDb,
      close: async () => {
        await client.close();
      },
    };
  }

  // Production / standard PostgreSQL 16 + TimescaleDB pools
  const appPool = new pg.Pool({
    connectionString: config.get('DATABASE_URL'),
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

  // Enforce session-level read-only transactions on the quant pool in addition to DB role ACLs
  const quantPool = new pg.Pool({
    connectionString: config.get('QUANT_DATABASE_URL'),
    max: 20,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    options: '-c default_transaction_read_only=on',
  });

  const appDb = drizzlePg(appPool, { schema: appSchema }) as unknown as AppDatabase;
  const quantDb = drizzlePg(quantPool, { schema: quantSchema }) as unknown as QuantDatabase;

  return {
    appDb,
    quantDb,
    close: async () => {
      await Promise.allSettled([appPool.end(), quantPool.end()]);
    },
  };
}

@Injectable()
export class DatabaseShutdownService implements OnApplicationShutdown {
  constructor(@Inject(DB_RESOURCES) private readonly resources: DatabaseResources) {}

  async onApplicationShutdown(): Promise<void> {
    await this.resources.close();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: DB_RESOURCES,
      inject: [AppConfigService],
      useFactory: createDatabaseResources,
    },
    {
      provide: APP_DB,
      inject: [DB_RESOURCES],
      useFactory: (resources: DatabaseResources): AppDatabase => resources.appDb,
    },
    {
      provide: QUANT_DB,
      inject: [DB_RESOURCES],
      useFactory: (resources: DatabaseResources): QuantDatabase => resources.quantDb,
    },
    DatabaseShutdownService,
  ],
  exports: [APP_DB, QUANT_DB, DB_RESOURCES],
})
export class DatabaseModule {}
