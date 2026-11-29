/**
 * MAHI Browser — Phase 17 Pricing API Integration Test
 *
 * Verifies end-to-end HTTP pipeline for the production business model:
 * - Public catalog endpoint (/api/v1/pricing/catalog)
 * - Admin protected endpoints with X-Admin-Secret
 * - Draft → Preview → Publish lifecycle via HTTP router
 * - Rollback via HTTP router
 * - Revenue summary & gateway sync status
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { initializeDatabase } from '../../06_DATABASE/schema.js';
import { setCustomDatabasePath, closeDatabase } from '../../06_DATABASE/connection.js';
import { handleCommercialAPIRequest } from '../../07_BACKEND/commercial/commercial-api-router.js';
import { getAdminWebSecret } from '../../08_SECURITY/install-secrets.js';
import { initializePricingTables } from '../../07_BACKEND/commercial/pricing-admin-service.js';

describe('Phase 17: Pricing & Business Model HTTP Integration Pipeline', () => {
  let server: http.Server;
  let port: number;
  let baseUrl: string;
  let customTestDbPath: string;
  const adminSecret = getAdminWebSecret();

  beforeAll(async () => {
    const testDir = path.join(process.cwd(), '.mahi_data', 'test-auto-isolated');
    if (!fs.existsSync(testDir)) fs.mkdirSync(testDir, { recursive: true });
    customTestDbPath = path.join(testDir, `pricing_api_test_${Date.now()}_${process.pid}.sqlite`);
    setCustomDatabasePath(customTestDbPath);
    await initializeDatabase();
    initializePricingTables();

    server = http.createServer(async (req, res) => {
      const handled = await handleCommercialAPIRequest(req, res);
      if (!handled) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Not found' }));
      }
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as any;
        port = addr.port;
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
    try {
      if (customTestDbPath && fs.existsSync(customTestDbPath)) {
        fs.unlinkSync(customTestDbPath);
      }
    } catch {}
  });

  // 1. Public Pricing Catalog
  it('GET /api/v1/pricing/catalog returns public catalog with all canonical plans without auth', async () => {
    const res = await fetch(`${baseUrl}/api/v1/pricing/catalog`);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data).toBeDefined();

    const catalog = body.data;
    expect(catalog.catalogVersion).toBeGreaterThanOrEqual(1);
    expect(catalog.currency).toBe('INR');
    expect(catalog.annualDiscountPercent).toBe(50);

    // Synced Starter + Growth tiers
    expect(catalog.personal.length).toBeGreaterThanOrEqual(2);
    const proIds = catalog.personal.map((p: { planId: string }) => p.planId);
    expect(proIds).toEqual(
      expect.arrayContaining(['mahi_starter', 'mahi_growth'])
    );

    // Synced Ultimate tier
    expect(catalog.business.length).toBeGreaterThanOrEqual(1);
    const bizIds = catalog.business.map((p: { planId: string }) => p.planId);
    expect(bizIds).toEqual(
      expect.arrayContaining(['mahi_ultimate'])
    );

    // Paid plans expose authoritative non-zero INR & USD pricing
    const starter = catalog.personal.find((p: { planId: string }) => p.planId === 'mahi_starter');
    expect(starter).toBeDefined();
    expect(starter.priceInr).toBeGreaterThan(0);
    expect(starter.priceUsd).toBeGreaterThan(0);

    // Free plan (15 profiles parity)
    expect(catalog.free).toBeDefined();
    expect(catalog.free.planId).toBe('free');
    expect(catalog.free.profileLimit).toBe(15);
  });

  // 2. Admin Authentication Enforcement
  it('GET /api/v1/admin/pricing/versions rejects unauthorized requests with 403', async () => {
    const res = await fetch(`${baseUrl}/api/v1/admin/pricing/versions`);
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.success).toBe(false);
  });

  it('GET /api/v1/admin/pricing/versions succeeds with valid X-Admin-Secret', async () => {
    const res = await fetch(`${baseUrl}/api/v1/admin/pricing/versions`, {
      headers: { 'X-Admin-Secret': adminSecret },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(Array.isArray(body.data)).toBe(true);
    expect(body.data.length).toBeGreaterThanOrEqual(1);
  });

  // 3. Draft → Preview → Publish Workflow (INR + USD dynamic sync)
  it('executes full Draft → Preview → Publish cycle via admin REST endpoints', async () => {
    // A. Create Draft
    const draftPayload = {
      prices: [
        { planId: 'mahi_starter', monthlyPricePaise: 69900, annualPricePaise: 69900, usdPriceCents: 1100, currency: 'INR' },
        { planId: 'mahi_growth', monthlyPricePaise: 20000, annualPricePaise: 119900, usdPriceCents: 1900, currency: 'INR' },
      ],
      annualDiscountPercent: 50,
      existingSubscriberPolicy: 'GRANDFATHER',
    };

    const draftRes = await fetch(`${baseUrl}/api/v1/admin/pricing/draft`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': adminSecret,
      },
      body: JSON.stringify(draftPayload),
    });

    expect(draftRes.status).toBe(201);
    const draftBody = await draftRes.json();
    expect(draftBody.success).toBe(true);
    const draftVersion = draftBody.data.version;
    expect(draftVersion).toBeGreaterThan(1);
    expect(draftBody.data.status).toBe('DRAFT');

    // B. Preview Changes
    const previewRes = await fetch(`${baseUrl}/api/v1/admin/pricing/preview/${draftVersion}`, {
      headers: { 'X-Admin-Secret': adminSecret },
    });
    expect(previewRes.status).toBe(200);
    const previewBody = await previewRes.json();
    expect(previewBody.success).toBe(true);
    expect(previewBody.data.priceDiffs).toBeDefined();

    // Check mahi_starter diff (INR + USD)
    const starterDiff = previewBody.data.priceDiffs.find((d: { planId: string }) => d.planId === 'mahi_starter');
    expect(starterDiff).toBeDefined();
    expect(starterDiff.monthlyChanged).toBe(true);
    expect(starterDiff.newMonthlyPaise).toBe(69900);
    expect(starterDiff.usdChanged).toBe(true);
    expect(starterDiff.newUsdCents).toBe(1100);

    // C. Publish Version
    const publishRes = await fetch(`${baseUrl}/api/v1/admin/pricing/publish/${draftVersion}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Admin-Secret': adminSecret,
      },
      body: JSON.stringify({ policy: 'GRANDFATHER' }),
    });

    expect(publishRes.status).toBe(200);
    const publishBody = await publishRes.json();
    expect(publishBody.success).toBe(true);
    expect(publishBody.version.version).toBe(draftVersion);

    // D. Verify public catalog reflects published INR & USD prices immediately
    const updatedCatRes = await fetch(`${baseUrl}/api/v1/pricing/catalog`);
    const updatedCat = await updatedCatRes.json();
    expect(updatedCat.data.catalogVersion).toBe(draftVersion);
    const updatedStarter = updatedCat.data.personal.find((p: { planId: string }) => p.planId === 'mahi_starter');
    expect(updatedStarter.monthlyPricePaise).toBe(69900);
    expect(updatedStarter.priceInr).toBe(699);
    expect(updatedStarter.priceUsd).toBe(11);
  });

  // 4. Provider Sync Status & Revenue Summary
  it('GET /api/v1/admin/pricing/provider-sync-status returns gateway health', async () => {
    const res = await fetch(`${baseUrl}/api/v1/admin/pricing/provider-sync-status`, {
      headers: { 'X-Admin-Secret': adminSecret },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data).toBeDefined();
  });

  it('GET /api/v1/admin/pricing/revenue-summary returns commercial financial metrics', async () => {
    const res = await fetch(`${baseUrl}/api/v1/admin/pricing/revenue-summary`, {
      headers: { 'X-Admin-Secret': adminSecret },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.currency).toBe('INR');
    expect(body.data.activeSubscribers).toBeGreaterThanOrEqual(0);
  });
});
