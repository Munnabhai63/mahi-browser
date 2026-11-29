/**
 * Regression test: PG-authoritative plan wins over stale SQLite plan_free
 *
 * Covers the P0 bug introduced in commit fa5acfa where existing paid users
 * (e.g. munaffyt with PG plan_id = 'mahi_ultimate' and active PG commercial_subscriptions)
 * were shown as FREE because stale SQLite had plan_id = 'plan_free' and
 * evaluateUserEntitlements returned planId = 'free', which then overrode
 * the PG-sourced centralUser.planId in /v1/account/status.
 *
 * Fix: client-entitlement-routes.ts uses centralUser.planId (from PG) when it
 * is non-free, ignoring stale SQLite entitlements.planId.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  closeDatabase,
  getDatabase,
  initSqlEngine,
  setCustomDatabasePath,
} from '../../06_DATABASE/connection.js';
import { initializeDatabase } from '../../06_DATABASE/schema.js';
import { handleCommercialAPIRequest } from '../../07_BACKEND/commercial/commercial-api-router.js';
import { getUserById, registerUser, signToken } from '../../07_BACKEND/commercial/commercial-auth-service.js';
import { clearEncryptedSession, saveEncryptedSession } from '../../08_SECURITY/account-service.js';
import { resetHwidCacheForTesting } from '../../08_SECURITY/license-service.js';

// ─── helpers ────────────────────────────────────────────────────────────────

function makeRequest(
  method: string,
  url: string,
  headers: Record<string, string> = {},
  bodyObj?: Record<string, unknown>,
) {
  const rawBody = bodyObj ? Buffer.from(JSON.stringify(bodyObj)) : Buffer.alloc(0);
  const req = new http.IncomingMessage(null as never);
  Object.assign(req, {
    method,
    url,
    headers: {
      'content-type': 'application/json',
      'content-length': String(rawBody.length),
      ...headers,
    },
    socket: { remoteAddress: '127.0.0.1' },
  });
  let resBody = '';
  let statusCode = 200;
  const res = new http.ServerResponse(req);
  Object.assign(res, {
    writeHead: (code: number) => { statusCode = code; return res; },
    setHeader: () => res,
    end: (chunk?: string | Buffer) => {
      if (chunk) resBody += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      return res;
    },
  });
  process.nextTick(() => {
    if (rawBody.length > 0) req.emit('data', rawBody);
    req.emit('end');
  });
  return {
    req,
    res,
    result: () => ({ statusCode, json: resBody ? (JSON.parse(resBody) as Record<string, unknown>) : null }),
  };
}

async function callStatusRoute(
  port: number,
  token: string,
  hwid = 'hw_regression_test',
): Promise<{ statusCode: number; body: Record<string, unknown> | null }> {
  return new Promise((resolve) => {
    const req2 = http.request(
      { hostname: '127.0.0.1', port, path: `/v1/account/status?hwid=${hwid}`, method: 'GET',
        headers: { authorization: `Bearer ${token}` } },
      (res) => {
        let data = '';
        res.on('data', (chunk: Buffer) => { data += chunk.toString(); });
        res.on('end', () => resolve({
          statusCode: res.statusCode ?? 0,
          body: data ? (JSON.parse(data) as Record<string, unknown>) : null,
        }));
      },
    );
    req2.on('error', (err) => resolve({ statusCode: 0, body: { error: String(err) } }));
    req2.end();
  });
}

// ─── test suite ─────────────────────────────────────────────────────────────

describe('PG-authoritative plan — stale SQLite plan_free regression', () => {
  const testDir = path.join(os.tmpdir(), `mahi-pg-stale-test-${process.pid}-${Date.now()}`);
  const dbPath = path.join(testDir, 'regression.sqlite');

  const origAppData = process.env.APPDATA;
  const origAdminUrl = process.env.MAHI_ADMIN_URL;
  const origTestDbPath = process.env.MAHI_TEST_DB_PATH;

  let server: http.Server;
  let port: number;

  beforeAll(async () => {
    fs.mkdirSync(testDir, { recursive: true });
    process.env.APPDATA = path.join(testDir, 'appdata');
    process.env.MAHI_TEST_DB_PATH = dbPath;
    setCustomDatabasePath(dbPath);
    await initSqlEngine();
    await initializeDatabase();

    // Start local HTTP server delegating to handleCommercialAPIRequest
    server = http.createServer((req, res) => {
      void handleCommercialAPIRequest(req, res).then((handled) => {
        if (!handled && !res.writableEnded) {
          res.writeHead(404);
          res.end(JSON.stringify({ error: 'not found' }));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as { port: number }).port;
    process.env.MAHI_ADMIN_URL = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    if (origAppData !== undefined) process.env.APPDATA = origAppData; else delete process.env.APPDATA;
    if (origAdminUrl !== undefined) process.env.MAHI_ADMIN_URL = origAdminUrl; else delete process.env.MAHI_ADMIN_URL;
    if (origTestDbPath !== undefined) process.env.MAHI_TEST_DB_PATH = origTestDbPath; else delete process.env.MAHI_TEST_DB_PATH;
    try { fs.rmSync(testDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  beforeEach(() => {
    clearEncryptedSession();
    resetHwidCacheForTesting();
  });

  afterEach(() => {
    clearEncryptedSession();
    vi.restoreAllMocks();
  });

  // ── Scenario 1: PG has mahi_ultimate, SQLite has plan_free ─────────────────
  it('returns mahi_ultimate plan when PG centralUser has mahi_ultimate but SQLite user has plan_free', async () => {
    // Register user — SQLite gets plan_free by default
    const reg = registerUser({
      email: `pg_ultimate_stale_sqlite_${Date.now()}@example.com`,
      password: 'StrongPassword123!',
      name: 'PG Ultimate User',
    });
    expect(reg.success, 'User registration failed').toBe(true);
    const userId = reg.user!.id;

    // Confirm SQLite has plan_free
    const dbUser = getUserById(userId);
    expect(dbUser?.planId).toBe('plan_free');

    // Mock getCentralUserByIdAsync to return PG data with mahi_ultimate
    // This simulates the OWNER_SET_PLAN admin console action on PG without SQLite sync
    const centralRepo = await import('../../05_AUTH/central/auth-sessions.js');
    vi.spyOn(centralRepo, 'getCentralUserByIdAsync').mockResolvedValue({
      id: userId,
      email: reg.user!.email,
      name: 'PG Ultimate User',
      planId: 'mahi_ultimate',
      profileQuota: 1000000,
      status: 'ACTIVE',
      emailVerified: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as Awaited<ReturnType<typeof centralRepo.getCentralUserByIdAsync>>);

    const token = signToken({ userId, email: reg.user!.email, role: 'USER', plan: 'mahi_ultimate' });

    const { statusCode, body } = await callStatusRoute(port, token);

    expect(statusCode).toBe(200);
    expect(body?.plan).toBe('mahi_ultimate');
    expect(body?.profile_limit).toBeGreaterThanOrEqual(1000000);
    expect(body?.sync_allowed).toBe(true);
  });

  // ── Scenario 2: PG has plan_enterprise (legacy), SQLite has plan_free ──────
  it('returns plan_enterprise when PG centralUser has plan_enterprise but SQLite has plan_free', async () => {
    const reg = registerUser({
      email: `pg_enterprise_stale_${Date.now()}@example.com`,
      password: 'StrongPassword123!',
      name: 'PG Enterprise User',
    });
    expect(reg.success).toBe(true);
    const userId = reg.user!.id;

    const centralRepo = await import('../../05_AUTH/central/auth-sessions.js');
    vi.spyOn(centralRepo, 'getCentralUserByIdAsync').mockResolvedValue({
      id: userId,
      email: reg.user!.email,
      name: 'PG Enterprise User',
      planId: 'plan_enterprise',
      profileQuota: 500000,
      status: 'ACTIVE',
      emailVerified: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as Awaited<ReturnType<typeof centralRepo.getCentralUserByIdAsync>>);

    const token = signToken({ userId, email: reg.user!.email, role: 'USER', plan: 'plan_enterprise' });
    const { statusCode, body } = await callStatusRoute(port, token);

    expect(statusCode).toBe(200);
    expect(body?.plan).not.toBe('free');
    expect(['plan_enterprise', 'enterprise']).toContain(body?.plan);
    expect(body?.sync_allowed).toBe(true);
  });

  // ── Scenario 3: Genuinely free user (no PG override) still gets free plan ──
  it('returns free plan for a genuinely free user with no PG plan override', async () => {
    const reg = registerUser({
      email: `genuine_free_${Date.now()}@example.com`,
      password: 'StrongPassword123!',
      name: 'Genuine Free User',
    });
    expect(reg.success).toBe(true);
    const userId = reg.user!.id;

    // Mock PG returning plan_free (or null) — no override
    const centralRepo = await import('../../05_AUTH/central/auth-sessions.js');
    vi.spyOn(centralRepo, 'getCentralUserByIdAsync').mockResolvedValue({
      id: userId,
      email: reg.user!.email,
      name: 'Genuine Free User',
      planId: 'plan_free',
      profileQuota: 15,
      status: 'ACTIVE',
      emailVerified: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as Awaited<ReturnType<typeof centralRepo.getCentralUserByIdAsync>>);

    const token = signToken({ userId, email: reg.user!.email, role: 'USER', plan: 'free' });
    const { statusCode, body } = await callStatusRoute(port, token);

    expect(statusCode).toBe(200);
    expect(body?.plan).toBe('free');
    expect(Number(body?.profile_limit)).toBeGreaterThanOrEqual(15);
  });

  // ── Scenario 4: Banned user with PG mahi_ultimate must NOT get paid plan ───
  it('returns free plan and profile_limit=0 for BANNED user even if PG has paid plan', async () => {
    const reg = registerUser({
      email: `banned_ultimate_${Date.now()}@example.com`,
      password: 'StrongPassword123!',
      name: 'Banned Ultimate User',
    });
    expect(reg.success).toBe(true);
    const userId = reg.user!.id;

    const centralRepo = await import('../../05_AUTH/central/auth-sessions.js');
    vi.spyOn(centralRepo, 'getCentralUserByIdAsync').mockResolvedValue({
      id: userId,
      email: reg.user!.email,
      name: 'Banned Ultimate User',
      planId: 'mahi_ultimate',
      profileQuota: 1000000,
      status: 'BANNED',
      emailVerified: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as Awaited<ReturnType<typeof centralRepo.getCentralUserByIdAsync>>);

    const token = signToken({ userId, email: reg.user!.email, role: 'USER', plan: 'mahi_ultimate' });
    const { statusCode, body } = await callStatusRoute(port, token);

    expect(statusCode).toBe(200);
    expect(body?.plan).toBe('free');
    expect(Number(body?.profile_limit)).toBe(0);
    expect(body?.sync_allowed).toBe(false);
  });

  // ── Scenario 5: evaluateUserEntitlements does NOT destructively downgrade SQLite
  //               when PG is configured (isPostgresConfigured = true) ──────────
  it('does not overwrite SQLite plan_id to plan_free when PG is configured and trial is expired', async () => {
    const { isPostgresConfigured } = await import('../../06_DATABASE/central-repository.js');
    // Only run this scenario when PG is NOT configured (test env), to test the guard separately
    // We mock isPostgresConfigured to return true
    vi.spyOn(await import('../../06_DATABASE/central-repository.js'), 'isPostgresConfigured').mockReturnValue(true);

    const reg = registerUser({
      email: `trial_expired_pg_${Date.now()}@example.com`,
      password: 'StrongPassword123!',
      name: 'Expired Trial PG User',
    });
    expect(reg.success).toBe(true);
    const userId = reg.user!.id;

    // Set SQLite user to have an expired trial plan
    const db = getDatabase();
    const pastDate = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare("UPDATE auth_users SET plan_id = 'plan_trial', trial_expires_at = ? WHERE id = ?")
      .run(pastDate, userId);

    const { evaluateUserEntitlements } = await import('../../07_BACKEND/commercial/commercial-entitlement-service.js');
    // evaluateUserEntitlements should NOT downgrade SQLite to plan_free when PG is configured
    evaluateUserEntitlements(userId);

    // SQLite plan_id should remain 'plan_trial' (not reset to plan_free) since PG is authoritative
    const afterUser = getUserById(userId);
    expect(afterUser?.planId).not.toBe('plan_free');

    vi.restoreAllMocks();
  });
});
