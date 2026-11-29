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
import { setPrismaClientForTest } from '../../06_DATABASE/prisma-client.js';
import { handleCommercialAPIRequest } from '../../07_BACKEND/commercial/commercial-api-router.js';
import { getUserById, registerUser, signToken } from '../../07_BACKEND/commercial/commercial-auth-service.js';
import { reconcileUserPlanOnLogin } from '../../07_BACKEND/commercial/commercial-reconcile-service.js';
import { clearEncryptedSession } from '../../08_SECURITY/account-service.js';
import { resetHwidCacheForTesting } from '../../08_SECURITY/license-service.js';

// ─── helpers ────────────────────────────────────────────────────────────────

async function callGatewayRoute(
  port: number,
  urlPath: string,
  token: string,
): Promise<{ statusCode: number; body: Record<string, unknown> | null }> {
  return new Promise((resolve) => {
    const req2 = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method: 'GET',
        headers: { authorization: `Bearer ${token}` },
      },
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

async function callStatusRoute(
  port: number,
  token: string,
  hwid = 'hw_regression_test',
): Promise<{ statusCode: number; body: Record<string, unknown> | null }> {
  return callGatewayRoute(port, `/v1/account/status?hwid=${hwid}`, token);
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
    setPrismaClientForTest(null);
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
  });

  // ── Scenario 6: munaffyt production scenario — stale expired SQLite trial + active PG mahi_ultimate ──
  it('preserves PG mahi_ultimate plan, 1M quota, future expires_at, and Business capabilities even with an expired SQLite trial', async () => {
    const reg = registerUser({
      email: `munaffyt_prod_clone_${Date.now()}@example.com`,
      password: 'StrongPassword123!',
      name: 'Munaf Prod Clone',
    });
    expect(reg.success).toBe(true);
    const userId = reg.user!.id;

    // Seed stale SQLite state matching production VPS SQLite for munaffyt
    const db = getDatabase();
    const pastTrialExpiry = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString();
    const futureSubExpiry = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare("UPDATE auth_users SET plan_id = 'plan_free', profile_quota = 50, trial_used = 1, trial_expires_at = ? WHERE id = ?")
      .run(pastTrialExpiry, userId);
    db.prepare(`
      INSERT INTO commercial_subscriptions (id, user_id, plan_id, status, billing_cycle, starts_at, expires_at, payment_provider, created_at)
      VALUES (?, ?, 'professional_50', 'EXPIRED', 'TRIAL', ?, ?, 'GOOGLE_OAUTH_TRIAL', ?)
    `).run(`sub_stale_trial_${Date.now()}`, userId, pastTrialExpiry, pastTrialExpiry, pastTrialExpiry);

    // Mock PG configured + PG Prisma active subscription & lifetime license
    const repoMod = await import('../../06_DATABASE/central-repository.js');
    vi.spyOn(repoMod, 'isPostgresConfigured').mockReturnValue(true);
    const prismaMod = await import('../../06_DATABASE/prisma-client.js');
    vi.spyOn(prismaMod, 'isPostgresConfigured').mockReturnValue(true);

    setPrismaClientForTest({
      auth_users: {
        findUnique: vi.fn().mockResolvedValue({
          id: userId,
          email: reg.user!.email,
          plan_id: 'mahi_ultimate',
          profile_quota: 1000000,
          trial_used: 1,
          trial_expires_at: pastTrialExpiry,
          status: 'ACTIVE',
        }),
      },
      commercial_subscriptions: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'sub_pg_ultimate',
            user_id: userId,
            plan_id: 'mahi_ultimate',
            status: 'ACTIVE',
            billing_cycle: 'MONTHLY',
            starts_at: new Date().toISOString(),
            expires_at: futureSubExpiry,
          },
        ]),
      },
      licenses: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'lic_pg_lifetime',
            account_id: userId,
            status: 'ACTIVE',
            duration_type: 'LIFETIME',
            expires_at: null,
            notes: 'Admin-granted | Plan: plan_enterprise',
            created_at: pastTrialExpiry,
          },
        ]),
      },
    } as never);

    const centralRepo = await import('../../05_AUTH/central/auth-sessions.js');
    vi.spyOn(centralRepo, 'getCentralUserByIdAsync').mockResolvedValue({
      id: userId,
      email: reg.user!.email,
      name: 'Munaf Prod Clone',
      planId: 'mahi_ultimate',
      profileQuota: 1000000,
      status: 'ACTIVE',
      emailVerified: true,
      trialUsed: true,
      trialExpiresAt: pastTrialExpiry,
      createdAt: pastTrialExpiry,
      updatedAt: new Date().toISOString(),
    } as Awaited<ReturnType<typeof centralRepo.getCentralUserByIdAsync>>);

    const token = signToken({ userId, email: reg.user!.email, role: 'USER', plan: 'mahi_ultimate' });

    // 1) /v1/account/status must NOT return free OR stale expired 2026-11-23 expires_at!
    const statusRes = await callStatusRoute(port, token);
    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.body?.plan).toBe('mahi_ultimate');
    expect(statusRes.body?.profile_limit).toBe(1000000);
    expect(statusRes.body?.sync_allowed).toBe(true);
    expect(statusRes.body?.expires_at).toBe(futureSubExpiry);
    expect(new Date(String(statusRes.body?.expires_at)).getTime()).toBeGreaterThan(Date.now());

    // 2) /api/v1/auth/me must return mahi_ultimate, 1M quota, and Business capabilities
    const meRes = await callGatewayRoute(port, '/api/v1/auth/me', token);
    expect(meRes.statusCode).toBe(200);
    const meUser = meRes.body?.user as Record<string, unknown>;
    const meEnt = meRes.body?.entitlements as { maxProfiles?: number; planId?: string; capabilities?: Record<string, boolean> };
    expect(meUser?.planId).toBe('mahi_ultimate');
    expect(meUser?.profileQuota).toBe(1000000);
    expect(meEnt?.maxProfiles).toBe(1000000);
    expect(meEnt?.capabilities?.['workspace.team']).toBe(true);
    expect(meEnt?.capabilities?.['automation.rpa']).toBe(true);

    // 3) reconcileUserPlanOnLogin must NOT downgrade PG mahi_ultimate on login
    const rec = await reconcileUserPlanOnLogin(userId);
    expect(rec.reconciled).toBe(false);
    expect(rec.planId).toBe('mahi_ultimate');
  });

  // ── Scenario 7: Expired 7-day trial user with NO active PG sub/license ───
  it('reverts an expired professional_50 trial user without PG subscriptions/licenses to free', async () => {
    const reg = registerUser({
      email: `expired_pg_trial_only_${Date.now()}@example.com`,
      password: 'StrongPassword123!',
      name: 'Expired Trial Only',
    });
    expect(reg.success).toBe(true);
    const userId = reg.user!.id;

    const repoMod = await import('../../06_DATABASE/central-repository.js');
    vi.spyOn(repoMod, 'isPostgresConfigured').mockReturnValue(true);
    const prismaMod = await import('../../06_DATABASE/prisma-client.js');
    vi.spyOn(prismaMod, 'isPostgresConfigured').mockReturnValue(true);

    setPrismaClientForTest({
      commercial_subscriptions: { findMany: vi.fn().mockResolvedValue([]) },
      licenses: { findMany: vi.fn().mockResolvedValue([]) },
    } as never);

    const pastTrialExpiry = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    const centralRepo = await import('../../05_AUTH/central/auth-sessions.js');
    vi.spyOn(centralRepo, 'getCentralUserByIdAsync').mockResolvedValue({
      id: userId,
      email: reg.user!.email,
      name: 'Expired Trial Only',
      planId: 'professional_50',
      profileQuota: 50,
      status: 'ACTIVE',
      emailVerified: true,
      trialUsed: true,
      trialExpiresAt: pastTrialExpiry,
      createdAt: pastTrialExpiry,
      updatedAt: pastTrialExpiry,
    } as Awaited<ReturnType<typeof centralRepo.getCentralUserByIdAsync>>);

    const token = signToken({ userId, email: reg.user!.email, role: 'USER', plan: 'professional_50' });
    const statusRes = await callStatusRoute(port, token);

    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.body?.plan).toBe('free');
    expect(statusRes.body?.profile_limit).toBe(15);
    expect(statusRes.body?.sync_allowed).toBe(false);
    expect(statusRes.body?.expires_at).toBeNull();
  });

  // ── Scenario 8: Legacy plan_enterprise via PG licenses even when auth_users is stale plan_free ──
  it('resolves legacy plan_enterprise from PG licenses even when auth_users is stale plan_free and SQLite has expired trial', async () => {
    const reg = registerUser({
      email: `pg_lic_only_ent_${Date.now()}@example.com`,
      password: 'StrongPassword123!',
      name: 'License Only Enterprise',
    });
    expect(reg.success).toBe(true);
    const userId = reg.user!.id;

    const db = getDatabase();
    const pastTrialExpiry = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString();
    db.prepare(`
      INSERT INTO commercial_subscriptions (id, user_id, plan_id, status, billing_cycle, starts_at, expires_at, payment_provider, created_at)
      VALUES (?, ?, 'professional_50', 'EXPIRED', 'TRIAL', ?, ?, 'GOOGLE_OAUTH_TRIAL', ?)
    `).run(`sub_exp_lic_test_${Date.now()}`, userId, pastTrialExpiry, pastTrialExpiry, pastTrialExpiry);

    const repoMod = await import('../../06_DATABASE/central-repository.js');
    vi.spyOn(repoMod, 'isPostgresConfigured').mockReturnValue(true);
    const prismaMod = await import('../../06_DATABASE/prisma-client.js');
    vi.spyOn(prismaMod, 'isPostgresConfigured').mockReturnValue(true);

    setPrismaClientForTest({
      commercial_subscriptions: { findMany: vi.fn().mockResolvedValue([]) },
      licenses: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'lic_ent_lifetime',
            account_id: userId,
            status: 'ACTIVE',
            duration_type: 'LIFETIME',
            expires_at: null,
            notes: 'Admin-granted | Plan: plan_enterprise',
            created_at: new Date().toISOString(),
          },
        ]),
      },
    } as never);

    const centralRepo = await import('../../05_AUTH/central/auth-sessions.js');
    vi.spyOn(centralRepo, 'getCentralUserByIdAsync').mockResolvedValue({
      id: userId,
      email: reg.user!.email,
      name: 'License Only Enterprise',
      planId: 'plan_free',
      profileQuota: 15,
      status: 'ACTIVE',
      emailVerified: true,
      createdAt: pastTrialExpiry,
      updatedAt: new Date().toISOString(),
    } as Awaited<ReturnType<typeof centralRepo.getCentralUserByIdAsync>>);

    const token = signToken({ userId, email: reg.user!.email, role: 'USER', plan: 'plan_free' });
    const statusRes = await callStatusRoute(port, token);

    expect(statusRes.statusCode).toBe(200);
    expect(statusRes.body?.plan).toBe('enterprise');
    expect(statusRes.body?.profile_limit).toBe(2500);
    expect(statusRes.body?.sync_allowed).toBe(true);
    expect(statusRes.body?.expires_at).toBeNull();
  });

  // ── Scenario 9: Active SQLite trial_50 does NOT cap /api/v1/auth/me capabilities when PG is mahi_ultimate ──
  it('overrides active SQLite trial_50 entitlements in /api/v1/auth/me when PG has mahi_ultimate', async () => {
    const reg = registerUser({
      email: `pg_ultimate_over_active_trial_${Date.now()}@example.com`,
      password: 'StrongPassword123!',
      name: 'Upgraded From Active Trial',
    });
    expect(reg.success).toBe(true);
    const userId = reg.user!.id;

    // Seed active 7-day SQLite trial (like pranayop12345 / homeisji01 in production)
    const { activateUserTrial } = await import('../../07_BACKEND/commercial/commercial-entitlement-service.js');
    expect(activateUserTrial(userId, 'professional_50').success).toBe(true);

    const repoMod = await import('../../06_DATABASE/central-repository.js');
    vi.spyOn(repoMod, 'isPostgresConfigured').mockReturnValue(true);
    const prismaMod = await import('../../06_DATABASE/prisma-client.js');
    vi.spyOn(prismaMod, 'isPostgresConfigured').mockReturnValue(true);

    const futureSubExpiry = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
    setPrismaClientForTest({
      commercial_subscriptions: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'sub_pg_ult_override',
            user_id: userId,
            plan_id: 'mahi_ultimate',
            status: 'ACTIVE',
            billing_cycle: 'ANNUAL',
            starts_at: new Date().toISOString(),
            expires_at: futureSubExpiry,
          },
        ]),
      },
      licenses: { findMany: vi.fn().mockResolvedValue([]) },
    } as never);

    const centralRepo = await import('../../05_AUTH/central/auth-sessions.js');
    vi.spyOn(centralRepo, 'getCentralUserByIdAsync').mockResolvedValue({
      id: userId,
      email: reg.user!.email,
      name: 'Upgraded From Active Trial',
      planId: 'mahi_ultimate',
      profileQuota: 1000000,
      status: 'ACTIVE',
      emailVerified: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as Awaited<ReturnType<typeof centralRepo.getCentralUserByIdAsync>>);

    const token = signToken({ userId, email: reg.user!.email, role: 'USER', plan: 'mahi_ultimate' });
    const meRes = await callGatewayRoute(port, '/api/v1/auth/me', token);

    expect(meRes.statusCode).toBe(200);
    const meUser = meRes.body?.user as Record<string, unknown>;
    const meEnt = meRes.body?.entitlements as { maxProfiles?: number; capabilities?: Record<string, boolean> };
    expect(meUser?.planId).toBe('mahi_ultimate');
    expect(meUser?.profileQuota).toBe(1000000);
    expect(meEnt?.maxProfiles).toBe(1000000);
    expect(meEnt?.capabilities?.['workspace.team']).toBe(true);
  });

  // ── Scenario 10: /api/v1/entitlements/check & /api/v1/billing/subscription honor PG over SQLite ──
  it('returns PG-authoritative mahi_ultimate across /api/v1/entitlements/check and /api/v1/billing/subscription', async () => {
    const reg = registerUser({
      email: `pg_billing_ent_check_${Date.now()}@example.com`,
      password: 'StrongPassword123!',
      name: 'PG Billing Check User',
    });
    expect(reg.success).toBe(true);
    const userId = reg.user!.id;

    const repoMod = await import('../../06_DATABASE/central-repository.js');
    vi.spyOn(repoMod, 'isPostgresConfigured').mockReturnValue(true);
    const prismaMod = await import('../../06_DATABASE/prisma-client.js');
    vi.spyOn(prismaMod, 'isPostgresConfigured').mockReturnValue(true);

    const futureSubExpiry = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
    const pgSub = {
      id: 'sub_pg_billing_check',
      user_id: userId,
      plan_id: 'mahi_ultimate',
      status: 'ACTIVE',
      billing_cycle: 'ANNUAL',
      starts_at: new Date().toISOString(),
      expires_at: futureSubExpiry,
      payment_provider: 'chainpayments',
    };
    setPrismaClientForTest({
      commercial_subscriptions: {
        findMany: vi.fn().mockResolvedValue([pgSub]),
        findFirst: vi.fn().mockResolvedValue(pgSub),
      },
      licenses: { findMany: vi.fn().mockResolvedValue([]) },
    } as never);

    const centralRepo = await import('../../05_AUTH/central/auth-sessions.js');
    vi.spyOn(centralRepo, 'getCentralUserByIdAsync').mockResolvedValue({
      id: userId,
      email: reg.user!.email,
      name: 'PG Billing Check User',
      planId: 'mahi_ultimate',
      profileQuota: 1000000,
      status: 'ACTIVE',
      emailVerified: true,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as Awaited<ReturnType<typeof centralRepo.getCentralUserByIdAsync>>);

    const token = signToken({ userId, email: reg.user!.email, role: 'USER', plan: 'mahi_ultimate' });

    const entRes = await callGatewayRoute(port, '/api/v1/entitlements/check?deviceId=dev_pg_test', token);
    expect(entRes.statusCode).toBe(200);
    const entData = entRes.body?.data as { planId?: string; maxProfiles?: number; capabilities?: Record<string, boolean> };
    expect(entData?.planId).toBe('mahi_ultimate');
    expect(entData?.maxProfiles).toBe(1000000);
    expect(entData?.capabilities?.['workspace.team']).toBe(true);

    const subRes = await callGatewayRoute(port, '/api/v1/billing/subscription', token);
    expect(subRes.statusCode).toBe(200);
    const subObj = subRes.body?.subscription as { planId?: string; maxProfiles?: number } | null;
    const subEnt = subRes.body?.entitlements as { planId?: string; maxProfiles?: number };
    expect(subObj?.planId).toBe('mahi_ultimate');
    expect(subEnt?.planId).toBe('mahi_ultimate');
    expect(subEnt?.maxProfiles).toBe(1000000);
  });

  // ── Scenario 11: cloud-profile-access treats PG plan_free (+5 bonus = 20) as Free, not Paid ──
  it('treats PG plan_free with profile_quota=20 as FREE in getUserSyncUsageAsync without misclassifying as paid', async () => {
    const reg = registerUser({
      email: `pg_plan_free_cloud_quota_${Date.now()}@example.com`,
      password: 'StrongPassword123!',
      name: 'PG Plan Free Quota',
    });
    expect(reg.success).toBe(true);
    const userId = reg.user!.id;

    // Seed expired SQLite trial (50 profiles) that must NOT override PG plan_free (20 review-bonus quota)
    const pastTrialExpiry = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString();
    const db = getDatabase();
    db.prepare("UPDATE auth_users SET plan_id = 'professional_50', profile_quota = 50, trial_used = 1, trial_expires_at = ? WHERE id = ?")
      .run(pastTrialExpiry, userId);
    db.prepare(`
      INSERT INTO commercial_subscriptions (id, user_id, plan_id, status, billing_cycle, starts_at, expires_at, payment_provider, created_at)
      VALUES (?, ?, 'professional_50', 'EXPIRED', 'TRIAL', ?, ?, 'DIRECT_TRIAL', ?)
    `).run(`sub_exp_cloud_free_${Date.now()}`, userId, pastTrialExpiry, pastTrialExpiry, pastTrialExpiry);

    const repoMod = await import('../../06_DATABASE/central-repository.js');
    vi.spyOn(repoMod, 'isPostgresConfigured').mockReturnValue(true);
    const prismaMod = await import('../../06_DATABASE/prisma-client.js');
    vi.spyOn(prismaMod, 'isPostgresConfigured').mockReturnValue(true);
    setPrismaClientForTest({
      commercial_subscriptions: { findMany: vi.fn().mockResolvedValue([]) },
      licenses: { findMany: vi.fn().mockResolvedValue([]) },
    } as never);
    const centralRepo = await import('../../05_AUTH/central/auth-sessions.js');
    vi.spyOn(centralRepo, 'getCentralUserByIdAsync').mockResolvedValue({
      id: userId,
      email: reg.user!.email,
      name: 'PG Plan Free Quota',
      planId: 'plan_free',
      profileQuota: 20,
      status: 'ACTIVE',
      emailVerified: true,
      createdAt: pastTrialExpiry,
      updatedAt: pastTrialExpiry,
    } as Awaited<ReturnType<typeof centralRepo.getCentralUserByIdAsync>>);
    vi.spyOn(repoMod, 'getCentralRepository').mockReturnValue({
      listCloudProfiles: vi.fn().mockResolvedValue([]),
      findAuthUserById: vi.fn().mockResolvedValue({
        id: userId,
        email: reg.user!.email,
        plan_id: 'plan_free',
        profile_quota: 20,
        status: 'ACTIVE',
      }),
    } as never);

    const { getUserSyncUsageAsync } = await import('../../07_BACKEND/services/cloud-profile/cloud-profile-access.js');
    const usage = await getUserSyncUsageAsync(userId);
    expect(usage.max_profiles).toBe(20);
  });
});
