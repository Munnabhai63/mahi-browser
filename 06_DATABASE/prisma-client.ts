/**
 * MAHI Platform V2 — PostgreSQL & Prisma Client Singleton
 * Provides lazy connection management, health check probes, and test injection.
 */

import { createRequire } from 'node:module';
import type { PrismaClient as PrismaClientType } from '@prisma/client';
import { parsePgPoolConfig } from './pool-config.js';
import { createLogger } from '../07_BACKEND/utils/logger.js';

const log = createLogger('prisma-client');

const nodeRequire = createRequire(import.meta.url);

interface TestPrismaClientLike extends Partial<PrismaClientType> {
  $queryRaw?: PrismaClientType['$queryRaw'];
  [key: string]: unknown;
}

let prismaInstance: PrismaClientType | null = null;
let pgPoolInstance: { end?: () => Promise<void> } | null = null;
let testPrismaInstance: TestPrismaClientLike | null = null;

function getNormalizedPostgresUrl(): string {
  const rawUrl = process.env.DATABASE_URL;
  const url = rawUrl ? rawUrl.trim().replace(/^["']|["']$/g, '') : '';
  if (rawUrl && rawUrl !== url) {
    process.env.DATABASE_URL = url;
  }
  return url;
}

/**
 * Returns true if DATABASE_URL environment variable is configured for PostgreSQL
 */
export function isPostgresConfigured(): boolean {
  if (testPrismaInstance) return true;
  // If running in Electron desktop runtime (or Vitest offline suites without an injected mock Prisma),
  // PostgreSQL is disabled so desktop runtime and offline tests run against SQLite without needing a live PG server.
  if ((typeof process !== 'undefined' && process.versions?.electron) || (process.env.VITEST && !testPrismaInstance)) {
    return false;
  }
  const url = getNormalizedPostgresUrl();
  return Boolean(
    url &&
    (url.startsWith('postgres://') || url.startsWith('postgresql://'))
  );
}

/**
 * Returns the lazy-initialized singleton PrismaClient instance.
 * Returns null if PostgreSQL is not configured and no test client has been injected.
 */
export function getPrismaClient(): PrismaClientType | null {
  if (testPrismaInstance) {
    return testPrismaInstance as PrismaClientType;
  }

  if (!isPostgresConfigured()) {
    return null;
  }

  if (!prismaInstance) {
    try {
      const connectionString = getNormalizedPostgresUrl();
      const prismaMod = nodeRequire('@prisma/client');
      const adapterMod = nodeRequire('@prisma/adapter-pg');
      const pgMod = nodeRequire('pg');

      const PrismaCtor = prismaMod.PrismaClient || prismaMod.default?.PrismaClient || prismaMod;
      const PrismaPgCtor = adapterMod.PrismaPg || adapterMod.default?.PrismaPg;
      const PoolCtor = pgMod.Pool || pgMod.default?.Pool;

      const poolConfig = parsePgPoolConfig(connectionString);
      const pool = new PoolCtor(poolConfig);
      if (typeof pool.on === 'function') {
        pool.on('error', (poolErr: unknown) => {
          log.warn('[PrismaClient] PostgreSQL idle pool client error', {
            err: poolErr instanceof Error ? poolErr.message : String(poolErr),
          });
        });
      }
      const adapter = new PrismaPgCtor(pool, { disposeExternalPool: true });

      pgPoolInstance = pool;
      prismaInstance = new PrismaCtor({
        adapter,
        log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[PrismaClient] Failed to load @prisma/client:', msg);
      return null;
    }
  }

  return prismaInstance;
}

/**
 * Executes a health check against PostgreSQL via Prisma.
 */
export async function checkPostgresHealth(): Promise<{
  connected: boolean;
  latencyMs?: number;
  error?: string;
}> {
  if (testPrismaInstance) {
    try {
      const start = Date.now();
      if (typeof testPrismaInstance.$queryRaw === 'function') {
        await testPrismaInstance.$queryRaw`SELECT 1`;
      }
      return { connected: true, latencyMs: Date.now() - start };
    } catch (err: unknown) {
      return { connected: false, error: err instanceof Error ? err.message : 'Prisma test query failed' };
    }
  }

  if (!isPostgresConfigured()) {
    return { connected: false, error: 'DATABASE_URL not configured' };
  }

  const client = getPrismaClient();
  if (!client) {
    return { connected: false, error: 'PrismaClient failed to initialize' };
  }

  const start = Date.now();
  try {
    await client.$queryRaw`SELECT 1`;
    return {
      connected: true,
      latencyMs: Date.now() - start,
    };
  } catch (err: unknown) {
    return {
      connected: false,
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : 'Database connection error',
    };
  }
}

/**
 * Disconnects the active PrismaClient instance gracefully.
 */
export async function disconnectPrisma(): Promise<void> {
  if (prismaInstance) {
    try {
      await prismaInstance.$disconnect();
    } catch (err) {
      log.debug('Prisma client disconnect error on reset', {
        err: err instanceof Error ? err.message : String(err),
      });
    }
    prismaInstance = null;
  }
  if (pgPoolInstance?.end) {
    try {
      await pgPoolInstance.end();
    } catch (err) {
      log.debug('PostgreSQL pool end error on reset', {
        err: err instanceof Error ? err.message : String(err),
      });
    }
    pgPoolInstance = null;
  }
}

/**
 * Sets an explicit PrismaClient or mock for automated tests.
 */
export function setPrismaClientForTest(client: TestPrismaClientLike | null): void {
  testPrismaInstance = client;
}

/**
 * Returns true when running as a strict production / Cloud Gateway PostgreSQL server
 * (not inside Vitest or Electron desktop). Missing PG delegates must fail closed here
 * rather than silently falling back to VPS SQLite.
 */
export function isStrictProductionPostgres(): boolean {
  const proc =
    typeof process !== 'undefined'
      ? (process as NodeJS.Process & { versions?: { electron?: string } })
      : undefined;
  return (
    isPostgresConfigured() &&
    (process.env.NODE_ENV === 'production' || process.env.MAHI_CLOUD_GATEWAY === '1') &&
    !process.env.VITEST &&
    !proc?.versions?.electron
  );
}

/**
 * Resolves the active PrismaClient only when all required model delegates exist.
 * In strict Cloud Gateway / production mode, throws if any required delegate is missing.
 * In partial-mock unit tests, warns and returns null so offline test fallbacks stay intact.
 */
export function resolvePgClient(
  requiredModels: ReadonlyArray<keyof PrismaClientType>,
  context = 'PrismaService'
): PrismaClientType | null {
  const prisma = isPostgresConfigured() ? getPrismaClient() : null;
  if (!prisma) {
    return null;
  }

  const record = prisma as unknown as Record<string, unknown>;
  const ready = requiredModels.every((modelName) => Boolean(record[String(modelName)]));
  if (!ready) {
    if (isStrictProductionPostgres()) {
      throw new Error(
        `[${context}][PG_UNAVAILABLE] Required Prisma models (${requiredModels.join(', ')}) unavailable in strict PostgreSQL mode.`
      );
    }
    log.warn(
      `[${context}][PG_CAPABILITY_MISSING] Prisma client cannot serve ${requiredModels.join(', ')}; falling back to local SQLite.`
    );
    return null;
  }

  return prisma;
}

export type { PrismaClientType as PrismaClient };
