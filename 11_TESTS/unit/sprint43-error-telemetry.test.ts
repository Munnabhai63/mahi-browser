import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { signAccessToken } from '../../05_AUTH/central-auth-service.js';
import { closeDatabase, getDatabase, setCustomDatabasePath } from '../../06_DATABASE/connection.js';
import { setPrismaClientForTest } from '../../06_DATABASE/prisma-client.js';
import { initializeDatabase } from '../../06_DATABASE/schema.js';
import { createFastifyCloudGateway } from '../../07_BACKEND/server/cloud-gateway.js';
import { getWebAdminHtml } from '../../07_BACKEND/server/web-admin-html.js';
import {
  dispatchTelemetryReportAsync,
  resetTelemetryClientCooldownForTesting,
} from '../../07_BACKEND/services/error-telemetry-client.js';
import {
  ERROR_TELEMETRY_CATEGORY,
  listErrorTelemetryAsync,
  parseSentryDsn,
  recordErrorTelemetryAsync,
} from '../../07_BACKEND/services/error-telemetry-service.js';
import { clearDistributedStateNamespaceAsync } from '../../08_SECURITY/distributed-state-service.js';
import { GATEWAY_RATE_LIMIT_NAMESPACE } from '../../07_BACKEND/server/rate-limit-policy.js';
import {
  sanitizeClientTelemetryPayload,
  sanitizeTelemetryText,
} from '../../10_CONFIG/shared/telemetry-sanitizer.js';
import {
  installGlobalRendererErrorHooks,
  reportRendererError,
  resetRendererTelemetryForTesting,
} from '../../01_UI/utils/renderer-telemetry.js';

interface PgAuditRow {
  id: string;
  timestamp: string;
  category: string;
  severity: string;
  action: string;
  details: string;
  profile_id: string | null;
  profile_name: string | null;
  metadata_json: string | null;
}

function createPgAuditMock() {
  const rows = new Map<string, PgAuditRow>();

  const mockClient = {
    audit_logs: {
      findUnique: async (args: { where: { id: string } }) => rows.get(args.where.id) || null,
      create: async (args: { data: PgAuditRow }) => {
        rows.set(args.data.id, { ...args.data });
        return { ...args.data };
      },
      update: async (args: { where: { id: string }; data: Partial<PgAuditRow> }) => {
        const existing = rows.get(args.where.id);
        if (!existing) throw new Error('Not found');
        const next = { ...existing, ...args.data };
        rows.set(args.where.id, next);
        return { ...next };
      },
      findMany: async (args?: { where?: { category?: string }; take?: number }) => {
        let list = Array.from(rows.values());
        if (args?.where?.category) {
          list = list.filter((r) => r.category === args.where?.category);
        }
        list.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
        return args?.take ? list.slice(0, args.take) : list;
      },
    },
  } as unknown as PrismaClient;

  return { mockClient, rows };
}

describe('Sprint 4.3 — Real-Time Crash & Error Telemetry', () => {
  let tempDir: string;
  let dbPath: string;
  let adminJwt = '';

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-sprint43-telemetry-'));
    dbPath = path.join(tempDir, 'telemetry.sqlite');
    setCustomDatabasePath(dbPath);
    await initializeDatabase();

    const db = getDatabase();
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
    db.prepare(
      `INSERT OR REPLACE INTO auth_users
       (id, email, normalized_email, password_hash, salt, name, role, status, email_verified, plan_id, profile_quota, created_at, updated_at)
       VALUES (?, ?, ?, 'h', 's', 'Telemetry Admin', 'SUPER_ADMIN', 'ACTIVE', 1, 'plan_free', 15, ?, ?)`
    ).run('usr_adm_s43', 'admin-s43@example.com', 'admin-s43@example.com', now, now);
    db.prepare(
      `INSERT OR REPLACE INTO auth_sessions
       (id, user_id, refresh_token_hash, device_id, device_name, platform, ip_address, is_revoked, created_at, last_used_at, expires_at)
       VALUES (?, ?, ?, 'dev_1', 'AdminBox', 'win32', '127.0.0.1', 0, ?, ?, ?)`
    ).run('sess_adm_s43', 'usr_adm_s43', 'rt_adm_s43', now, now, expiresAt);

    adminJwt = signAccessToken({
      userId: 'usr_adm_s43',
      email: 'admin-s43@example.com',
      role: 'SUPER_ADMIN',
      planId: 'plan_free',
      profileQuota: 15,
      sessionId: 'sess_adm_s43',
    });
  });

  afterAll(() => {
    setPrismaClientForTest(null);
    closeDatabase();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  beforeEach(async () => {
    setPrismaClientForTest(null);
    resetTelemetryClientCooldownForTesting();
    resetRendererTelemetryForTesting();
    await clearDistributedStateNamespaceAsync(GATEWAY_RATE_LIMIT_NAMESPACE);
    const db = getDatabase();
    db.prepare('DELETE FROM audit_logs WHERE category = ?').run(ERROR_TELEMETRY_CATEGORY);
  });

  afterEach(() => {
    delete process.env.SENTRY_DSN;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('1. Privacy Scrubbing & Optional Sentry Forwarding', () => {
    it('scrubs tokens, headers, cookies, passwords, emails, DB URLs, and usernames in file paths', () => {
      const dirty =
        'Bearer abcdefghijklmnopqrstuvwxyz123456 eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOiIxIn0.sig123456 ' +
        'Cookie: session=supersecret Authorization: Bearer secret123 password=MyPass99! ' +
        'postgresql://admin:dbSecret42@db.example.com:5432/prod user@private.com ' +
        'at run (C:\\Users\\munaf\\Desktop\\mahai brouser\\app.js:10:5) ' +
        'at load (/Users/alice/Projects/app.js:4:2) (/home/bob/work/main.js:1:1)';

      const scrubbed = sanitizeTelemetryText(dirty, 2000);
      expect(scrubbed).not.toContain('abcdefghijklmnopqrstuvwxyz123456');
      expect(scrubbed).not.toContain('sig123456');
      expect(scrubbed).not.toContain('supersecret');
      expect(scrubbed).not.toContain('MyPass99!');
      expect(scrubbed).not.toContain('dbSecret42');
      expect(scrubbed).not.toContain('user@private.com');
      expect(scrubbed).not.toContain('\\munaf\\');
      expect(scrubbed).not.toContain('/alice/');
      expect(scrubbed).not.toContain('/bob/');
      expect(scrubbed).toContain('[REDACTED]');
      expect(scrubbed).toContain('[EMAIL_REDACTED]');
      expect(scrubbed).toContain('C:\\Users\\[USER]');
      expect(scrubbed).toContain('/Users/[USER]');
      expect(scrubbed).toContain('/home/[USER]');
    });

    it('forwards sanitized telemetry to Sentry when SENTRY_DSN is set and skips cleanly when unset', async () => {
      const fetchSpy = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal('fetch', fetchSpy);

      expect(parseSentryDsn('https://pub123456@o123.ingest.sentry.io/987654')).toEqual({
        storeUrl: 'https://o123.ingest.sentry.io/api/987654/store/',
        publicKey: 'pub123456',
      });

      const localRec = await recordErrorTelemetryAsync({
        source: 'desktop-renderer',
        appVersion: '1.5.2',
        os: 'win32-x64',
        errorName: 'TypeError',
        message: 'Cannot read property foo with token=mysecret123',
        stack: 'Error: boom at C:\\Users\\munaf\\app.tsx:12:4',
      });
      expect(localRec.sentryForwarded).toBe(false);
      expect(fetchSpy).not.toHaveBeenCalled();

      process.env.SENTRY_DSN = 'https://pub123456@o123.ingest.sentry.io/987654';
      const sentryRec = await recordErrorTelemetryAsync({
        source: 'desktop-main',
        appVersion: '1.5.2',
        os: 'win32-x64',
        errorName: 'UncaughtException',
        message: 'Failed with Bearer supersecretjwtvalue12345 at /home/secretuser/index.js',
      });
      expect(sentryRec.sentryForwarded).toBe(true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const sentBody = String(fetchSpy.mock.calls[0]?.[1]?.body || '');
      expect(sentBody).not.toContain('supersecretjwtvalue12345');
      expect(sentBody).not.toContain('secretuser');
    });
  });

  describe('2. Gateway Ingestion, Validation, PG Deduplication, Rate Limiting & Admin API', () => {
    it('validates strict Zod schema, scrubs & deduplicates in PostgreSQL audit_logs, and lists via /api/v1/admin/telemetry/errors', async () => {
      const { mockClient, rows } = createPgAuditMock();
      setPrismaClientForTest(mockClient);

      const gateway = await createFastifyCloudGateway({ rateLimit: { globalMax: 100 } });
      try {
        // Rejects disallowed extra secret fields (`cookies`)
        const rejectedRes = await gateway.inject({
          method: 'POST',
          url: '/api/v1/telemetry/error',
          payload: {
            source: 'desktop-renderer',
            appVersion: '1.5.2',
            os: 'win32',
            errorName: 'TestError',
            message: 'Oops',
            cookies: 'session=abc',
          },
        });
        expect(rejectedRes.statusCode).toBe(400);

        const firstRes = await gateway.inject({
          method: 'POST',
          url: '/api/v1/telemetry/error',
          payload: {
            source: 'desktop-renderer',
            appVersion: '1.5.2',
            os: 'win32-x64',
            errorName: 'RenderCrash',
            message: 'Boom token=secret_val_999 at C:\\Users\\munaf\\ui.tsx:99',
            stack: 'RenderCrash: Boom\n  at Panel (C:\\Users\\munaf\\ui.tsx:99:11)',
            component: 'ErrorBoundary',
          },
        });
        expect(firstRes.statusCode).toBe(202);
        const firstJson = firstRes.json() as { success: boolean; data: { stackHash: string; count: number } };
        expect(firstJson.success).toBe(true);
        expect(firstJson.data.count).toBe(1);

        // Second occurrence with different line number still deduplicates? Let's test identical stackHash / normalized frame
        const secondRes = await gateway.inject({
          method: 'POST',
          url: '/api/v1/telemetry/error',
          payload: {
            source: 'desktop-renderer',
            appVersion: '1.5.2',
            os: 'win32-x64',
            errorName: 'RenderCrash',
            message: 'Boom token=other_secret_111 at C:\\Users\\alice\\ui.tsx:104',
            stack: 'RenderCrash: Boom\n  at Panel (C:\\Users\\alice\\ui.tsx:104:11)',
            component: 'ErrorBoundary',
          },
        });
        expect(secondRes.statusCode).toBe(202);
        const secondJson = secondRes.json() as { data: { stackHash: string; count: number } };
        expect(secondJson.data.stackHash).toBe(firstJson.data.stackHash);
        expect(secondJson.data.count).toBe(2);

        // Inspect persisted PG row to prove zero secret or username leaks
        expect(rows.size).toBe(1);
        const savedRow = Array.from(rows.values())[0];
        expect(savedRow.details).not.toContain('secret_val_999');
        expect(savedRow.details).not.toContain('munaf');
        expect(savedRow.metadata_json).not.toContain('other_secret_111');
        expect(savedRow.metadata_json).not.toContain('alice');

        // Unauthorized Admin listing must fail with 403
        const unauthAdmin = await gateway.inject({
          method: 'GET',
          url: '/api/v1/admin/telemetry/errors',
        });
        expect(unauthAdmin.statusCode).toBe(403);

        // Authorized Admin listing returns grouped deduplicated items
        const authAdmin = await gateway.inject({
          method: 'GET',
          url: '/api/v1/admin/telemetry/errors?source=desktop-renderer',
          headers: { Authorization: `Bearer ${adminJwt}` },
        });
        expect(authAdmin.statusCode).toBe(200);
        const adminJson = authAdmin.json() as {
          success: boolean;
          source: string;
          summary: { totalGroups: number; totalOccurrences: number };
          data: Array<{ count: number; errorName: string; message: string }>;
        };
        expect(adminJson.success).toBe(true);
        expect(adminJson.source).toBe('postgres');
        expect(adminJson.summary.totalGroups).toBe(1);
        expect(adminJson.summary.totalOccurrences).toBe(2);
        expect(adminJson.data[0]?.count).toBe(2);
        expect(adminJson.data[0]?.errorName).toBe('RenderCrash');
      } finally {
        await gateway.close();
      }
    });

    it('enforces 20/min IP rate limiting on POST /api/v1/telemetry/error', async () => {
      const gateway = await createFastifyCloudGateway({ rateLimit: { globalMax: 100 } });
      try {
        for (let i = 0; i < 20; i++) {
          const res = await gateway.inject({
            method: 'POST',
            url: '/api/v1/telemetry/error',
            payload: {
              source: 'desktop-renderer',
              appVersion: '1.5.2',
              os: 'linux-x64',
              errorName: 'RateTest',
              message: `Err #${i}`,
            },
          });
          expect(res.statusCode).toBe(202);
        }

        const blocked = await gateway.inject({
          method: 'POST',
          url: '/api/v1/telemetry/error',
          payload: {
            source: 'desktop-renderer',
            appVersion: '1.5.2',
            os: 'linux-x64',
            errorName: 'RateTest',
            message: 'Err #21 should block',
          },
        });
        expect(blocked.statusCode).toBe(429);
        expect(blocked.headers['retry-after']).toBeDefined();
        expect(blocked.headers['x-ratelimit-limit']).toBe('20');
      } finally {
        await gateway.close();
      }
    });

    it('records sanitized gateway telemetry on unhandled 5xx without leaking raw stack traces to clients', async () => {
      const { mockClient } = createPgAuditMock();
      setPrismaClientForTest(mockClient);

      const gateway = await createFastifyCloudGateway({ rateLimit: { globalMax: 100 } });
      gateway.get('/api/v1/test-crash-500', async () => {
        throw new Error('PrismaClient failed at C:\\Users\\munaf\\secret.ts with password=supersecret');
      });

      try {
        const res = await gateway.inject({
          method: 'GET',
          url: '/api/v1/test-crash-500',
        });
        expect(res.statusCode).toBe(500);
        const bodyText = res.body;
        expect(bodyText).not.toContain('munaf');
        expect(bodyText).not.toContain('supersecret');
        expect(bodyText).not.toContain('PrismaClient');

        // Wait a microtask tick for fire-and-forget async telemetry write
        await new Promise((r) => setTimeout(r, 30));
        const list = await listErrorTelemetryAsync({ source: 'gateway' });
        expect(list.items.length).toBe(1);
        expect(list.items[0]?.source).toBe('gateway');
        expect(list.items[0]?.severity).toBe('CRITICAL');
        expect(list.items[0]?.message).not.toContain('munaf');
        expect(list.items[0]?.message).not.toContain('supersecret');
        expect(list.items[0]?.route).toBe('/api/v1/test-crash-500');
      } finally {
        await gateway.close();
      }
    });
  });

  describe('3. Desktop Client Throttling, Fault Tolerance & Admin UI Contract', () => {
    it('dispatches scrubbed telemetry over HTTP cleanly, suppresses rapid duplicates, and fails safely offline', async () => {
      const gateway = await createFastifyCloudGateway({ rateLimit: { globalMax: 100 } });
      const addr = await gateway.listen({ port: 0, host: '127.0.0.1' });
      try {
        const payload = sanitizeClientTelemetryPayload({
          source: 'desktop-main',
          appVersion: '1.5.2',
          os: 'win32-x64',
          errorName: 'MainLoopError',
          message: 'Failed auth_token=tok123 in C:\\Users\\munaf\\desktop',
        });
        expect(payload.message).not.toContain('tok123');
        expect(payload.message).not.toContain('munaf');

        const first = await dispatchTelemetryReportAsync(payload, {
          endpointUrl: `${addr}/api/v1/telemetry/error`,
          allowInTest: true,
        });
        expect(first.accepted).toBe(true);

        // Duplicate within 30s cooldown is suppressed cleanly on client
        const dup = await dispatchTelemetryReportAsync(payload, {
          endpointUrl: `${addr}/api/v1/telemetry/error`,
          allowInTest: true,
        });
        expect(dup.accepted).toBe(false);

        // Offline endpoint never throws
        const offline = await dispatchTelemetryReportAsync(
          { ...payload, message: 'Different error signature' },
          { endpointUrl: 'http://127.0.0.1:1/api/v1/telemetry/error', allowInTest: true }
        );
        expect(offline.accepted).toBe(false);
      } finally {
        await gateway.close();
      }
    });

    it('wires renderer ErrorBoundary, global window hooks, Electron main hooks, and CSP-safe Admin UI tab', () => {
      const reportMock = vi.fn().mockRejectedValue(new Error('offline IPC'));
      (globalThis as { window?: unknown }).window = {
        location: { hash: '#/profiles', pathname: '/' },
        addEventListener: vi.fn(),
        mahiAPI: { reportErrorTelemetry: reportMock },
      };
      try {
        expect(() =>
          reportRendererError({
            errorName: 'RenderBug',
            message: 'Bearer secret_renderer_tok at C:\\Users\\munaf\\Panel.tsx:10',
            component: 'ProfilesList',
          })
        ).not.toThrow();
        expect(reportMock).toHaveBeenCalledTimes(1);
        const dispatched = reportMock.mock.calls[0]?.[0] as { message: string };
        expect(dispatched.message).not.toContain('secret_renderer_tok');
        expect(dispatched.message).not.toContain('munaf');

        installGlobalRendererErrorHooks();
      } finally {
        delete (globalThis as { window?: unknown }).window;
      }

      const webHtml = getWebAdminHtml();
      const webJs = fs.readFileSync(path.resolve(process.cwd(), '07_BACKEND/server/assets/web-admin.js'), 'utf8');
      const errorBoundarySrc = fs.readFileSync(path.resolve(process.cwd(), '01_UI/components/ErrorBoundary.tsx'), 'utf8');
      const mainTsxSrc = fs.readFileSync(path.resolve(process.cwd(), '01_UI/main.tsx'), 'utf8');
      const mainBackendSrc = fs.readFileSync(path.resolve(process.cwd(), '07_BACKEND/index.ts'), 'utf8');

      expect(webHtml).toContain('data-page="error_telemetry"');
      expect(webHtml).not.toMatch(/\bon(?:click|change|input|submit)=/i);
      expect(webJs).toContain('renderErrorTelemetry');
      expect(webJs).toContain('/api/v1/admin/telemetry/errors');
      expect(webJs).not.toMatch(/\bon(?:click|change|input|submit)=/i);

      expect(errorBoundarySrc).toContain('reportRendererError');
      expect(mainTsxSrc).toContain('installGlobalRendererErrorHooks');
      expect(mainBackendSrc).toContain('dispatchTelemetryReportAsync');
    });
  });
});
