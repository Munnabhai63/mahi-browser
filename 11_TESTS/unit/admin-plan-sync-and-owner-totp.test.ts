import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { initializeDatabase } from '../../06_DATABASE/schema.js';
import { setCustomDatabasePath, closeDatabase, getDatabase } from '../../06_DATABASE/connection.js';
import { handleCommercialAPIRequest } from '../../07_BACKEND/commercial/commercial-api-router.js';
import { signAccessToken } from '../../05_AUTH/central-auth-service.js';
import {
  base32Decode,
  clearAllOwnerSessions,
  clearOwnerVerifyRateLimits,
  totpGenerate,
} from '../../07_BACKEND/services/owner-totp-service.js';
import { PRICING_PLANS } from '../../landing/components/pricing/pricing-data.js';
import { getOwnerAdminHtml, getWebAdminHtml } from '../../07_BACKEND/server/web-admin-html.js';

const TEST_TOTP_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

function seedAuthUser(params: { id: string; email: string; role: string; sessionId: string }) {
  const db = getDatabase();
  const now = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  db.prepare(
    `INSERT OR REPLACE INTO auth_users
     (id, email, normalized_email, password_hash, salt, name, role, status, email_verified, plan_id, profile_quota, created_at, updated_at)
     VALUES (?, ?, ?, 'hash', 'salt', 'Test User', ?, 'ACTIVE', 1, 'plan_free', 15, ?, ?)`
  ).run(params.id, params.email, params.email.toLowerCase(), params.role, now, now);

  db.prepare(
    `INSERT OR REPLACE INTO auth_sessions
     (id, user_id, refresh_token_hash, device_id, device_name, platform, ip_address, is_revoked, created_at, last_used_at, expires_at)
     VALUES (?, ?, ?, 'dev_1', 'Test Device', 'win32', '127.0.0.1', 0, ?, ?, ?)`
  ).run(params.sessionId, params.id, `rt_${params.sessionId}_${Date.now()}`, now, now, expiresAt);
}

describe('Admin Commercial Plan Sync & Owner TOTP Step-Up Console', () => {
  let tempDir: string;
  let server: http.Server | undefined;
  let baseUrl: string;
  let adminJwt: string;
  let targetUserId: string;
  const origTotpSecret = process.env.MAHI_OWNER_TOTP_SECRET;

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-admin-plan-totp-'));
    setCustomDatabasePath(path.join(tempDir, 'test.sqlite'));
    await initializeDatabase();

    const adminId = 'usr_super_admin_sync';
    targetUserId = 'usr_customer_sync';
    seedAuthUser({ id: adminId, email: 'superadmin-sync@example.com', role: 'SUPER_ADMIN', sessionId: 'sess_sync_admin' });
    seedAuthUser({ id: targetUserId, email: 'customer-sync@example.com', role: 'USER', sessionId: 'sess_sync_user' });

    adminJwt = signAccessToken({
      userId: adminId,
      email: 'superadmin-sync@example.com',
      role: 'SUPER_ADMIN',
      planId: 'plan_free',
      profileQuota: 15,
      sessionId: 'sess_sync_admin',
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

  beforeEach(() => {
    clearAllOwnerSessions();
    clearOwnerVerifyRateLimits();
    process.env.MAHI_OWNER_TOTP_SECRET = TEST_TOTP_SECRET;
  });

  afterAll(async () => {
    clearAllOwnerSessions();
    clearOwnerVerifyRateLimits();
    if (origTotpSecret === undefined) delete process.env.MAHI_OWNER_TOTP_SECRET;
    else process.env.MAHI_OWNER_TOTP_SECRET = origTotpSecret;
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    closeDatabase();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('syncs /api/v1/admin/plans and /api/v1/admin/pricing/catalog 100% with Landing Page plans without legacy clutter', async () => {
    const paidRes = await fetch(`${baseUrl}/api/v1/admin/plans?paidOnly=true`, {
      headers: { Authorization: `Bearer ${adminJwt}` },
    });
    expect(paidRes.status).toBe(200);
    const paidJson = await paidRes.json();
    expect(paidJson.success).toBe(true);
    expect(paidJson.data.map((p: { id: string }) => p.id)).toEqual(['mahi_starter', 'mahi_growth', 'mahi_ultimate']);

    const landingStarter = PRICING_PLANS.find((p) => p.id === 'starter')!;
    const landingGrowth = PRICING_PLANS.find((p) => p.id === 'growth')!;
    const landingUltimate = PRICING_PLANS.find((p) => p.id === 'ultimate')!;

    const [adminStarter, adminGrowth, adminUltimate] = paidJson.data;
    expect(adminStarter).toMatchObject({
      id: 'mahi_starter',
      name: landingStarter.name,
      tier: 'PRO',
      priceInr: landingStarter.priceINR,
      priceUsd: landingStarter.priceUSD,
      limits: { maxProfiles: 25, maxDevices: 1, maxConcurrentRunning: 3, maxProxies: 25 },
    });
    expect(adminGrowth).toMatchObject({
      id: 'mahi_growth',
      name: landingGrowth.name,
      tier: 'PRO',
      priceInr: landingGrowth.priceINR,
      priceUsd: landingGrowth.priceUSD,
      limits: {
        maxProfiles: 100,
        maxDevices: 1,
        maxConcurrentRunning: 10,
        maxProxies: -1,
        maxCloudBackupProfiles: 25,
      },
    });
    expect(adminUltimate).toMatchObject({
      id: 'mahi_ultimate',
      name: landingUltimate.name,
      tier: 'BUSINESS',
      priceInr: landingUltimate.priceINR,
      priceUsd: landingUltimate.priceUSD,
      limits: {
        maxProfiles: 1000000,
        maxDevices: 2,
        maxConcurrentRunning: 25,
        maxProxies: -1,
        maxCloudBackupProfiles: -1,
      },
    });

    const catalogRes = await fetch(`${baseUrl}/api/v1/admin/pricing/catalog`, {
      headers: { Authorization: `Bearer ${adminJwt}` },
    });
    expect(catalogRes.status).toBe(200);
    const catalogJson = await catalogRes.json();
    expect(catalogJson.success).toBe(true);
    expect(catalogJson.data.paidPlans.map((p: { planId: string }) => p.planId)).toEqual([
      'mahi_starter',
      'mahi_growth',
      'mahi_ultimate',
    ]);
    expect(catalogJson.data.free.planId).toBe('free');
    expect(catalogJson.data.free.profileLimit).toBe(15);
  });

  it('supports Owner TOTP session probe and blocks setup when secret is already configured', async () => {
    const sessBefore = await fetch(`${baseUrl}/api/v1/admin/owner/session`, {
      headers: { Authorization: `Bearer ${adminJwt}` },
    });
    expect(sessBefore.status).toBe(200);
    expect(await sessBefore.json()).toMatchObject({ success: true, configured: true, authenticated: false });

    const setupBlocked = await fetch(`${baseUrl}/api/v1/admin/owner/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
      body: JSON.stringify({ step: 'begin' }),
    });
    expect(setupBlocked.status).toBe(409);

    const code = totpGenerate(base32Decode(TEST_TOTP_SECRET), BigInt(Math.floor(Date.now() / 30000)));
    const verifyRes = await fetch(`${baseUrl}/api/v1/admin/owner/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
      body: JSON.stringify({ code }),
    });
    expect(verifyRes.status).toBe(200);
    const cookieVal = verifyRes.headers.get('set-cookie')?.match(/owner_session=([^;]+)/)?.[1];
    expect(cookieVal).toBeTruthy();

    const sessAfter = await fetch(`${baseUrl}/api/v1/admin/owner/session`, {
      headers: { Authorization: `Bearer ${adminJwt}`, Cookie: `owner_session=${cookieVal}` },
    });
    expect(sessAfter.status).toBe(200);
    expect(await sessAfter.json()).toMatchObject({ success: true, configured: true, authenticated: true });

    const grantRes = await fetch(`${baseUrl}/api/v1/admin/owner/grant`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminJwt}`,
        Cookie: `owner_session=${cookieVal}`,
      },
      body: JSON.stringify({ userId: targetUserId, planId: 'mahi_growth', durationType: '180_DAYS' }),
    });
    expect(grantRes.status).toBe(200);
    const grantJson = await grantRes.json();
    expect(grantJson).toMatchObject({
      success: true,
      planId: 'mahi_growth',
      planName: 'Growth',
      profileLimit: 100,
    });
  });

  it('allows initial Owner TOTP setup and activation when unconfigured (admin-gated only)', async () => {
    delete process.env.MAHI_OWNER_TOTP_SECRET;
    try {
      const sessUnconfigured = await fetch(`${baseUrl}/api/v1/admin/owner/session`, {
        headers: { Authorization: `Bearer ${adminJwt}` },
      });
      expect(await sessUnconfigured.json()).toMatchObject({ success: true, configured: false, authenticated: false });

      const unauthSetup = await fetch(`${baseUrl}/api/v1/admin/owner/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ step: 'begin' }),
      });
      expect(unauthSetup.status).toBe(404);

      const beginRes = await fetch(`${baseUrl}/api/v1/admin/owner/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ step: 'begin' }),
      });
      expect(beginRes.status).toBe(200);
      const beginJson = await beginRes.json();
      expect(beginJson.secret).toMatch(/^[A-Z2-7]{32}$/);
      expect(beginJson.otpauthUri).toContain('otpauth://totp/');

      const liveCode = totpGenerate(base32Decode(beginJson.secret), BigInt(Math.floor(Date.now() / 30000)));
      const confirmRes = await fetch(`${baseUrl}/api/v1/admin/owner/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminJwt}` },
        body: JSON.stringify({ step: 'confirm', code: liveCode }),
      });
      expect(confirmRes.status).toBe(200);
      const confirmJson = await confirmRes.json();
      expect(confirmJson).toMatchObject({ success: true, configured: true, authenticated: true });
      expect(confirmJson.envLine).toBe(`MAHI_OWNER_TOTP_SECRET=${beginJson.secret}`);
    } finally {
      process.env.MAHI_OWNER_TOTP_SECRET = TEST_TOTP_SECRET;
    }
  });

  it('renders CSP-safe Owner TOTP & synced Plan UI templates with zero legacy plan fallbacks', () => {
    const ownerHtml = getOwnerAdminHtml();
    const webHtml = getWebAdminHtml();
    const ownerJs = fs.readFileSync(path.resolve(process.cwd(), '07_BACKEND/server/assets/owner-admin.js'), 'utf8');
    const webJs = fs.readFileSync(path.resolve(process.cwd(), '07_BACKEND/server/assets/web-admin.js'), 'utf8');

    expect(ownerHtml).toContain('id="owner-session-card"');
    expect(ownerHtml).toContain('id="totp-input"');
    expect(ownerHtml).toContain('id="owner-totp-setup-box"');
    expect(ownerHtml).not.toContain('Bypassed for Testing');
    expect(ownerHtml).not.toMatch(/onclick=/i);
    expect(webHtml).not.toMatch(/onclick=/i);

    for (const stale of ['plan_starter_plus', 'plan_pro_plus', 'plan_elite', 'plan_agency', 'plan_custom']) {
      expect(ownerJs).not.toContain(stale);
      expect(webJs).not.toContain(stale);
    }
    expect(webJs).toContain('/api/v1/admin/plans?paidOnly=true');
    expect(webJs).toContain('durationType');
  });
});
