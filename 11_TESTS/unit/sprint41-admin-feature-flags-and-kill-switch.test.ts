import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { signAccessToken } from '../../05_AUTH/central-auth-service.js';
import { closeDatabase, getDatabase, setCustomDatabasePath } from '../../06_DATABASE/connection.js';
import { setPrismaClientForTest } from '../../06_DATABASE/prisma-client.js';
import { initializeDatabase } from '../../06_DATABASE/schema.js';
import { handleCommercialAPIRequest } from '../../07_BACKEND/commercial/commercial-api-router.js';
import { createFastifyCloudGateway } from '../../07_BACKEND/server/cloud-gateway.js';
import { getOwnerAdminHtml, getWebAdminHtml } from '../../07_BACKEND/server/web-admin-html.js';
import {
  getFeatureFlagsAsync,
  updateFeatureFlagAsync,
} from '../../07_BACKEND/services/feature-flag-service.js';
import { resetKillSwitchForTesting } from '../../07_BACKEND/services/kill-switch-service.js';
import {
  base32Decode,
  clearAllOwnerSessions,
  clearOwnerVerifyRateLimits,
  totpGenerate,
} from '../../07_BACKEND/services/owner-totp-service.js';

const TEST_TOTP_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

function seedAuthUser(params: { id: string; email: string; role: string; sessionId: string }) {
  const db = getDatabase();
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  db.prepare(
    `INSERT OR REPLACE INTO auth_users
     (id, email, normalized_email, password_hash, salt, name, role, status, email_verified, plan_id, profile_quota, created_at, updated_at)
     VALUES (?, ?, ?, 'hash', 'salt', 'Test Actor', ?, 'ACTIVE', 1, 'plan_free', 15, ?, ?)`
  ).run(params.id, params.email, params.email.toLowerCase(), params.role, now, now);

  db.prepare(
    `INSERT OR REPLACE INTO auth_sessions
     (id, user_id, refresh_token_hash, device_id, device_name, platform, ip_address, is_revoked, created_at, last_used_at, expires_at)
     VALUES (?, ?, ?, 'dev_1', 'Test Device', 'win32', '127.0.0.1', 0, ?, ?, ?)`
  ).run(params.sessionId, params.id, `rt_${params.sessionId}_${Date.now()}`, now, now, expiresAt);
}

interface PgMockRow {
  key?: string;
  id?: string;
  [k: string]: unknown;
}

function createPgFeatureFlagsMock() {
  const featureFlagRows: PgMockRow[] = [];
  const auditLogRows: PgMockRow[] = [];
  const commercialAuditRows: PgMockRow[] = [];

  const mockClient = {
    feature_flags: {
      async findMany() {
        return [...featureFlagRows].sort((a, b) => String(a.key || '').localeCompare(String(b.key || '')));
      },
      async upsert(args: {
        where: { key: string };
        update: Record<string, unknown>;
        create: Record<string, unknown>;
      }) {
        const idx = featureFlagRows.findIndex((r) => r.key === args.where.key);
        if (idx === -1) {
          const row = { ...args.where, ...args.create };
          featureFlagRows.push(row);
          return row;
        }
        featureFlagRows[idx] = { ...featureFlagRows[idx], ...args.update };
        return featureFlagRows[idx];
      },
    },
    audit_logs: {
      async create(args: { data: Record<string, unknown> }) {
        auditLogRows.push({ ...args.data });
        return args.data;
      },
    },
    commercial_audit_logs: {
      async create(args: { data: Record<string, unknown> }) {
        commercialAuditRows.push({ ...args.data });
        return args.data;
      },
    },
  } as unknown as PrismaClient;

  return { mockClient, featureFlagRows, auditLogRows, commercialAuditRows };
}

describe('Layer 4 Sprint 4.1: Admin Feature Flags & Owner Emergency Kill Switch UI', () => {
  let tempDir: string;
  let server: http.Server | undefined;
  let baseUrl: string;
  let adminJwt: string;
  let userJwt: string;
  const origTotpSecret = process.env.MAHI_OWNER_TOTP_SECRET;
  const origDatabaseUrl = process.env.DATABASE_URL;

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-sprint41-admin-'));
    setCustomDatabasePath(path.join(tempDir, 'test.sqlite'));
    await initializeDatabase();

    seedAuthUser({
      id: 'usr_super_admin_s41',
      email: 'admin-s41@example.com',
      role: 'SUPER_ADMIN',
      sessionId: 'sess_admin_s41',
    });
    seedAuthUser({
      id: 'usr_customer_s41',
      email: 'user-s41@example.com',
      role: 'USER',
      sessionId: 'sess_user_s41',
    });

    adminJwt = signAccessToken({
      userId: 'usr_super_admin_s41',
      email: 'admin-s41@example.com',
      role: 'SUPER_ADMIN',
      planId: 'plan_free',
      profileQuota: 15,
      sessionId: 'sess_admin_s41',
    });
    userJwt = signAccessToken({
      userId: 'usr_customer_s41',
      email: 'user-s41@example.com',
      role: 'USER',
      planId: 'plan_free',
      profileQuota: 15,
      sessionId: 'sess_user_s41',
    });

    server = http.createServer(async (req, res) => {
      try {
        const handled = await handleCommercialAPIRequest(req, res);
        if (!handled) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: 'Not found' }));
        }
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: err instanceof Error ? err.message : 'Internal error' }));
        }
      }
    });

    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => {
        const addr = server!.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  beforeEach(async () => {
    clearAllOwnerSessions();
    clearOwnerVerifyRateLimits();
    await resetKillSwitchForTesting();
    process.env.MAHI_OWNER_TOTP_SECRET = TEST_TOTP_SECRET;
  });

  afterEach(async () => {
    setPrismaClientForTest(null);
    if (origDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = origDatabaseUrl;
    }
    await resetKillSwitchForTesting();
  });

  afterAll(async () => {
    clearAllOwnerSessions();
    clearOwnerVerifyRateLimits();
    await resetKillSwitchForTesting();
    if (origTotpSecret === undefined) {
      delete process.env.MAHI_OWNER_TOTP_SECRET;
    } else {
      process.env.MAHI_OWNER_TOTP_SECRET = origTotpSecret;
    }
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    closeDatabase();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('1. Commercial Admin /api/v1/admin/feature-flags endpoints', () => {
    it('enforces admin auth (403 unauthenticated, 404 non-staff USER) and strict payload validation', async () => {
      const unauthRes = await fetch(`${baseUrl}/api/v1/admin/feature-flags`);
      expect(unauthRes.status).toBe(403);

      const nonStaffGet = await fetch(`${baseUrl}/api/v1/admin/feature-flags`, {
        headers: { Authorization: `Bearer ${userJwt}` },
      });
      expect(nonStaffGet.status).toBe(404);

      const nonStaffPut = await fetch(`${baseUrl}/api/v1/admin/feature-flags/cloud_sync`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userJwt}` },
        body: JSON.stringify({ enabledGlobal: false }),
      });
      expect(nonStaffPut.status).toBe(404);

      const emptyPut = await fetch(`${baseUrl}/api/v1/admin/feature-flags/cloud_sync`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({}),
      });
      expect(emptyPut.status).toBe(400);

      const unknownFieldPut = await fetch(`${baseUrl}/api/v1/admin/feature-flags/cloud_sync`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ bogusKey: true }),
      });
      expect(unknownFieldPut.status).toBe(400);

      const invalidRolloutPut = await fetch(`${baseUrl}/api/v1/admin/feature-flags/cloud_sync`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ rolloutPercentage: 150 }),
      });
      expect(invalidRolloutPut.status).toBe(400);

      const missingFlagPut = await fetch(`${baseUrl}/api/v1/admin/feature-flags/missing_flag`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ enabledGlobal: false }),
      });
      expect(missingFlagPut.status).toBe(404);
    });

    it('lists, toggles, updates 0% rollout & description, and writes audit logs', async () => {
      const listRes = await fetch(`${baseUrl}/api/v1/admin/feature-flags`, {
        headers: { Authorization: `Bearer ${adminJwt}` },
      });
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as {
        success: boolean;
        data: Array<{ key: string; enabledGlobal: boolean }>;
      };
      expect(listJson.success).toBe(true);
      expect(listJson.data.map((f) => f.key)).toContain('cloud_sync');

      const toggleRes = await fetch(`${baseUrl}/api/v1/admin/feature-flags/cloud_sync`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({
          enabledGlobal: false,
          rolloutPercentage: 0,
          description: 'Maintenance pause for staged rollout',
          minPlanTier: 'business',
          killSwitchActive: true,
        }),
      });
      expect(toggleRes.status).toBe(200);
      const toggleJson = (await toggleRes.json()) as {
        success: boolean;
        data: {
          key: string;
          enabledGlobal: boolean;
          rolloutPercentage: number;
          description: string;
          minPlanTier: string;
          killSwitchActive: boolean;
          updatedAt: string;
        };
      };
      expect(toggleJson.success).toBe(true);
      expect(toggleJson.data.enabledGlobal).toBe(false);
      expect(toggleJson.data.rolloutPercentage).toBe(0);
      expect(toggleJson.data.description).toBe('Maintenance pause for staged rollout');
      expect(toggleJson.data.minPlanTier).toBe('business');
      expect(toggleJson.data.killSwitchActive).toBe(true);

      // Re-fetch to verify persisted 0% rollout is not coerced to 100
      const reloadRes = await fetch(`${baseUrl}/api/v1/admin/feature-flags`, {
        headers: { Authorization: `Bearer ${adminJwt}` },
      });
      const reloadJson = (await reloadRes.json()) as {
        data: Array<{ key: string; rolloutPercentage: number; enabledGlobal: boolean }>;
      };
      const updatedFlag = reloadJson.data.find((f) => f.key === 'cloud_sync');
      expect(updatedFlag?.rolloutPercentage).toBe(0);
      expect(updatedFlag?.enabledGlobal).toBe(false);

      const db = getDatabase();
      const commAudit = db
        .prepare("SELECT * FROM commercial_audit_logs WHERE target_type = 'FEATURE_FLAG' AND target_id = 'cloud_sync' ORDER BY created_at DESC LIMIT 1")
        .get() as { action: string; target_id: string; details: string } | undefined;
      expect(commAudit?.action).toBe('ADMIN_FEATURE_FLAG_KILL_SWITCH_ENABLED');
      expect(commAudit?.details).toContain('"rolloutPercentage":0');

      const sysAudit = db
        .prepare("SELECT * FROM audit_logs WHERE action = 'Update Feature Flag' ORDER BY timestamp DESC LIMIT 1")
        .get() as { details: string } | undefined;
      expect(sysAudit?.details).toContain('cloud_sync');
    });

    it('reads and updates feature flags via PostgreSQL Prisma delegate when DATABASE_URL is configured', async () => {
      const { mockClient, featureFlagRows, auditLogRows } = createPgFeatureFlagsMock();
      process.env.DATABASE_URL = 'postgresql://mock:mock@127.0.0.1:5432/mahi_test';
      setPrismaClientForTest(mockClient);

      const initial = await getFeatureFlagsAsync();
      expect(initial.length).toBeGreaterThanOrEqual(5);
      expect(featureFlagRows.length).toBe(initial.length);

      const updated = await updateFeatureFlagAsync('developer_api', {
        enabledGlobal: false,
        rolloutPercentage: 0,
        description: 'Paused via PG mock',
      });
      expect(updated?.enabledGlobal).toBe(false);
      expect(updated?.rolloutPercentage).toBe(0);
      expect(auditLogRows.some((row) => row.action === 'Update Feature Flag')).toBe(true);

      const persisted = await getFeatureFlagsAsync();
      const devFlag = persisted.find((f) => f.key === 'developer_api');
      expect(devFlag?.enabledGlobal).toBe(false);
      expect(devFlag?.rolloutPercentage).toBe(0);
    });
  });

  describe('2. CSP-safe Feature Flags & Emergency Kill Switch UI contracts', () => {
    it('wires Feature Flags tab cleanly into web-admin.template.ts and web-admin.js with strict CSP', () => {
      const webHtml = getWebAdminHtml();
      const webJs = fs.readFileSync(path.resolve(process.cwd(), '07_BACKEND/server/assets/web-admin.js'), 'utf8');

      expect(webHtml).toContain('data-page="feature_flags"');
      expect(webHtml).toContain('id="nav-feature_flags"');
      expect(webHtml).toContain('Feature Flags');
      expect(webHtml).not.toMatch(/<script(?![^>]*\bsrc=)/i);
      expect(webHtml).not.toMatch(/\bon(?:click|change|input|submit)=/i);

      expect(webJs).toContain('/api/v1/admin/feature-flags');
      expect(webJs).toContain('renderFeatureFlags');
      expect(webJs).toContain('toggleFeatureFlag');
      expect(webJs).toContain('saveFeatureFlagConfig');
      expect(webJs).toContain('role="switch"');
      expect(webJs).toContain('Last Updated:');
      expect(webJs).not.toMatch(/\bon(?:click|change|input|submit)=/i);
    });

    it('renders Emergency Kill Switch card in /admin/owner with accidental-click safeguards and wires TOTP API', async () => {
      const ownerHtml = getOwnerAdminHtml();
      const ownerJs = fs.readFileSync(path.resolve(process.cwd(), '07_BACKEND/server/assets/owner-admin.js'), 'utf8');

      expect(ownerHtml).toContain('id="owner-kill-switch-card"');
      expect(ownerHtml).toContain('id="kill-switch-status-badge"');
      expect(ownerHtml).toContain('id="kill-switch-reason"');
      expect(ownerHtml).toContain('id="kill-switch-confirm-checkbox" disabled');
      expect(ownerHtml).toContain('id="kill-switch-execute-btn" disabled');
      expect(ownerHtml).not.toMatch(/<script(?![^>]*\bsrc=)/i);
      expect(ownerHtml).not.toMatch(/\bon(?:click|change|input|submit)=/i);

      expect(ownerJs).toContain('/api/v1/admin/owner/kill-switch');
      expect(ownerJs).toContain('loadKillSwitchStatus');
      expect(ownerJs).toContain('executeKillSwitchToggle');
      expect(ownerJs).toContain('kill-switch-confirm-checkbox');

      // Exercise real TOTP unlock + GET & POST /api/v1/admin/owner/kill-switch round-trip
      const counter = BigInt(Math.floor(Date.now() / 30_000));
      const code = totpGenerate(base32Decode(TEST_TOTP_SECRET), counter);
      const verifyRes = await fetch(`${baseUrl}/api/v1/admin/owner/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ code }),
      });
      expect(verifyRes.status).toBe(200);
      const ownerCookie = verifyRes.headers.get('set-cookie')?.match(/owner_session=([^;]+)/)?.[1];
      expect(ownerCookie).toBeTruthy();

      const getInitial = await fetch(`${baseUrl}/api/v1/admin/owner/kill-switch`, {
        headers: { Authorization: `Bearer ${adminJwt}`, Cookie: `owner_session=${ownerCookie}` },
      });
      expect(getInitial.status).toBe(200);
      const initialJson = (await getInitial.json()) as { success: boolean; enabled: boolean };
      expect(initialJson.enabled).toBe(false);

      const postEnable = await fetch(`${baseUrl}/api/v1/admin/owner/kill-switch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminJwt}`,
          Cookie: `owner_session=${ownerCookie}`,
        },
        body: JSON.stringify({ enabled: true, reason: 'Sprint 4.1 drill freeze' }),
      });
      expect(postEnable.status).toBe(200);
      const enableJson = (await postEnable.json()) as { enabled: boolean; reason: string };
      expect(enableJson.enabled).toBe(true);
      expect(enableJson.reason).toBe('Sprint 4.1 drill freeze');

      const db = getDatabase();
      const killAudit = db
        .prepare("SELECT action, details FROM commercial_audit_logs WHERE target_id = 'emergency_kill_switch' ORDER BY created_at DESC LIMIT 1")
        .get() as { action: string; details: string } | undefined;
      expect(killAudit?.action).toBe('OWNER_KILL_SWITCH_ENABLED');
      expect(killAudit?.details).toContain('Sprint 4.1 drill freeze');

      const postDisable = await fetch(`${baseUrl}/api/v1/admin/owner/kill-switch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminJwt}`,
          Cookie: `owner_session=${ownerCookie}`,
        },
        body: JSON.stringify({ enabled: false, reason: 'Sprint 4.1 drill complete' }),
      });
      expect(postDisable.status).toBe(200);
      const disableJson = (await postDisable.json()) as { enabled: boolean };
      expect(disableJson.enabled).toBe(false);
    });

    it('serves /health, /admin, and /admin/owner with HTTP 200 on Fastify Cloud Gateway', async () => {
      const gateway = await createFastifyCloudGateway();
      try {
        const healthRes = await gateway.inject({ method: 'GET', url: '/health' });
        expect(healthRes.statusCode).toBe(200);

        const adminRes = await gateway.inject({ method: 'GET', url: '/admin' });
        expect(adminRes.statusCode).toBe(200);
        expect(adminRes.body).toContain('data-page="feature_flags"');

        const ownerRes = await gateway.inject({ method: 'GET', url: '/admin/owner' });
        expect(ownerRes.statusCode).toBe(200);
        expect(ownerRes.body).toContain('id="owner-kill-switch-card"');
      } finally {
        await gateway.close();
      }
    });
  });
});
