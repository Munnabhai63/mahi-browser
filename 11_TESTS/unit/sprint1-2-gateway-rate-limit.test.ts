import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import type { FastifyInstance } from 'fastify';
import { setCustomDatabasePath, closeDatabase } from '../../06_DATABASE/connection.js';
import { initializeDatabase } from '../../06_DATABASE/schema.js';
import { createFastifyCloudGateway } from '../../07_BACKEND/server/cloud-gateway.js';
import { createCentralApiServer } from '../../07_BACKEND/server/app.js';
import { resetGatewayRateLimitsForTesting } from '../../07_BACKEND/server/rate-limit-policy.js';
import { setRedisClientForTest } from '../../08_SECURITY/redis-lock-service.js';

function createAtomicMockRedis(store: Map<string, { val: number | string; exp: number }>) {
  return {
    ping: async () => 'PONG',
    get: async (k: string) => {
      const entry = store.get(k);
      if (!entry) return null;
      if (Date.now() > entry.exp) {
        store.delete(k);
        return null;
      }
      return String(entry.val);
    },
    set: async (k: string, v: string, _ex?: string, ttlSec?: number) => {
      store.set(k, { val: v, exp: Date.now() + (ttlSec || 60) * 1000 });
      return 'OK';
    },
    del: async (k: string) => (store.delete(k) ? 1 : 0),
    incr: async (k: string) => {
      const now = Date.now();
      const entry = store.get(k);
      if (!entry || now > entry.exp) {
        store.set(k, { val: 1, exp: now + 60_000 });
        return 1;
      }
      const next = Number(entry.val) + 1;
      entry.val = next;
      return next;
    },
    pttl: async (k: string) => {
      const entry = store.get(k);
      if (!entry) return -2;
      return Math.max(1, entry.exp - Date.now());
    },
    pexpire: async (k: string, ms: number) => {
      const entry = store.get(k);
      if (!entry) return 0;
      entry.exp = Date.now() + ms;
      return 1;
    },
    eval: async (_script: string, _numKeys: number, key: string, windowMsStr: string) => {
      const windowMs = Number(windowMsStr) || 60_000;
      const now = Date.now();
      const existing = store.get(key);
      if (!existing || existing.exp <= now) {
        store.set(key, { val: 1, exp: now + windowMs });
        return [1, windowMs];
      }
      const nextCount = Number(existing.val) + 1;
      existing.val = nextCount;
      return [nextCount, Math.max(1, existing.exp - now)];
    },
  };
}

describe('Sprint 1.2: Cloud Gateway Public Rate Limiting & TrustProxy Security', () => {
  let tempDir: string;
  let origTrustProxy: string | undefined;
  let origTrustedIps: string | undefined;
  const activeApps: FastifyInstance[] = [];
  const activeServers: http.Server[] = [];

  beforeAll(async () => {
    origTrustProxy = process.env.TRUST_PROXY;
    origTrustedIps = process.env.TRUSTED_PROXY_IPS;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-gw-ratelimit-'));
    setCustomDatabasePath(path.join(tempDir, 'test.sqlite'));
    await initializeDatabase();
  });

  beforeEach(async () => {
    setRedisClientForTest(null);
    delete process.env.TRUST_PROXY;
    delete process.env.TRUSTED_PROXY_IPS;
    await resetGatewayRateLimitsForTesting();
  });

  afterAll(async () => {
    for (const app of activeApps.splice(0)) {
      await app.close().catch(() => {});
    }
    for (const srv of activeServers.splice(0)) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    setRedisClientForTest(null);
    if (origTrustProxy === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = origTrustProxy;
    if (origTrustedIps === undefined) delete process.env.TRUSTED_PROXY_IPS;
    else process.env.TRUSTED_PROXY_IPS = origTrustedIps;
    closeDatabase();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  async function bootGateway(opts: Parameters<typeof createFastifyCloudGateway>[0] = {}): Promise<string> {
    const app = await createFastifyCloudGateway({ logger: false, ...opts });
    activeApps.push(app);
    await app.listen({ port: 0, host: '127.0.0.1' });
    const addr = app.server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    return `http://127.0.0.1:${port}`;
  }

  it('enforces 5 req / 15m on POST /api/v1/commercial/demo-request with 429 JSON, Retry-After, and CORS headers', async () => {
    const baseUrl = await bootGateway();
    const payload = JSON.stringify({
      fullName: 'Lead Tester',
      email: 'lead@mahibrowser.com',
      message: 'Enterprise browser quote',
    });

    for (let i = 1; i <= 5; i++) {
      const res = await fetch(`${baseUrl}/api/v1/commercial/demo-request`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://mahibrowser.com',
        },
        body: payload,
      });
      expect(res.status).toBe(201);
      expect(res.headers.get('x-ratelimit-limit')).toBe('5');
      expect(res.headers.get('x-ratelimit-remaining')).toBe(String(5 - i));
      expect(Number(res.headers.get('x-ratelimit-reset'))).toBeGreaterThan(0);
    }

    // Attempt 6 -> clean 429 with Retry-After and CORS origin preserved
    const blocked = await fetch(`${baseUrl}/api/v1/commercial/demo-request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://mahibrowser.com',
      },
      body: payload,
    });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('x-ratelimit-limit')).toBe('5');
    expect(blocked.headers.get('x-ratelimit-remaining')).toBe('0');
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(blocked.headers.get('access-control-allow-origin')).toBe('https://mahibrowser.com');
    const body = await blocked.json();
    expect(body.success).toBe(false);
    expect(body.code).toBe('RATE_LIMIT_EXCEEDED');
    expect(typeof body.error).toBe('string');
    expect(body.error).not.toMatch(/at\s+|Error:|node_modules/i);
    expect(body.retryAfter).toBeGreaterThan(0);
  });

  it('prevents path-traversal bypass on webhook prefix and applies 10 req / 15m on support/chat', async () => {
    const baseUrl = await bootGateway();
    for (let i = 1; i <= 10; i++) {
      const res = await fetch(`${baseUrl}/api/v1/support/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: `Hello support #${i}` }),
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('x-ratelimit-limit')).toBe('10');
      expect(res.headers.get('x-ratelimit-remaining')).toBe(String(10 - i));
    }

    // Attempt 11 hits /api/v1/commercial/support/chat alias -> shares same bucket and returns 429
    const aliasBlocked = await fetch(`${baseUrl}/api/v1/commercial/support/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Alias flood attempt' }),
    });
    expect(aliasBlocked.status).toBe(429);
    expect(Number(aliasBlocked.headers.get('retry-after'))).toBeGreaterThan(0);

    // Traversal from webhook prefix must NEVER bypass demo-request limit (raw URL-encoded traversal over wire)
    for (let i = 1; i <= 5; i++) {
      const probeRes = await fetch(`${baseUrl}/api/v1/billing/webhook%2F..%2F..%2Fcommercial%2Fdemo-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: 'Probe', email: 'probe@example.com' }),
      });
      expect(probeRes.headers.get('x-ratelimit-limit')).toBe('5');
      expect(probeRes.headers.get('x-ratelimit-remaining')).toBe(String(5 - i));
    }
    const traversalBlocked = await fetch(`${baseUrl}/api/v1/billing/webhook%2F..%2F..%2Fcommercial%2Fdemo-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Probe', email: 'probe@example.com' }),
    });
    expect(traversalBlocked.status).toBe(429);
    expect(Number(traversalBlocked.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('keeps /health, /api/v2/health, and payment webhooks exempt even when global & route limits are exhausted', async () => {
    const baseUrl = await bootGateway({
      rateLimit: { globalMax: 2, globalWindowMs: 60_000 },
    });

    // Exhaust global IP limit cleanly
    expect((await fetch(`${baseUrl}/api/v1/pricing/catalog`)).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/v1/plans`)).status).toBe(200);
    const blocked = await fetch(`${baseUrl}/api/v1/billing/gateways`);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);

    // /health and /api/v2/health remain 200 across repeated probes
    for (let i = 0; i < 6; i++) {
      expect((await fetch(`${baseUrl}/health`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/api/v2/health`)).status).toBe(200);
    }

    // Payment webhooks remain exempt from rate-limiting (never 429)
    for (const whPath of [
      '/api/v1/billing/webhook',
      '/api/v1/billing/webhook/youpi',
      '/api/v1/billing/webhook/chainpayments',
      '/api/v1/commercial/checkout/webhook',
    ]) {
      for (let j = 0; j < 4; j++) {
        const res = await fetch(`${baseUrl}${whPath}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ event: 'payment.test' }),
        });
        expect(res.status).not.toBe(429);
      }
    }
  });

  it('sets proper X-RateLimit-* headers on /api/v1/pricing/catalog, /plans, /updates/check, /billing/gateways, and /funnel/track', async () => {
    const baseUrl = await bootGateway();

    for (const readPath of [
      '/api/v1/plans',
      '/api/v1/pricing/catalog',
      '/api/v1/updates/check?clientVersion=1.5.2',
      '/api/v1/billing/gateways',
    ]) {
      const res = await fetch(`${baseUrl}${readPath}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('x-ratelimit-limit')).toBe('120');
      expect(Number(res.headers.get('x-ratelimit-remaining'))).toBeLessThan(120);
      expect(Number(res.headers.get('x-ratelimit-reset'))).toBeGreaterThan(0);
    }

    const funnelRes = await fetch(`${baseUrl}/api/v1/funnel/track`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventName: 'pricing_view', planId: 'mahi_growth' }),
    });
    expect(funnelRes.status).toBe(200);
    expect(funnelRes.headers.get('x-ratelimit-limit')).toBe('60');
    expect(funnelRes.headers.get('x-ratelimit-remaining')).toBe('59');
  });

  it('respects rightmost X-Forwarded-For hop when trustProxy=1 and resists attacker header spoofing', async () => {
    const baseUrl = await bootGateway({ trustProxy: 1 });

    // Even if attacker varies the left prepended XFF entry, rightmost IP 198.51.100.77 is authoritative
    for (let i = 1; i <= 5; i++) {
      const res = await fetch(`${baseUrl}/api/v1/commercial/demo-request`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `1.2.3.${i}, 198.51.100.77`,
        },
        body: JSON.stringify({ fullName: 'Spoof Attempt', email: 'spoof@example.com' }),
      });
      expect(res.status).toBe(201);
    }

    const blockedSameRealIp = await fetch(`${baseUrl}/api/v1/commercial/demo-request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '9.9.9.9, 198.51.100.77',
      },
      body: JSON.stringify({ fullName: 'Spoof Attempt 6', email: 'spoof@example.com' }),
    });
    expect(blockedSameRealIp.status).toBe(429);

    // Distinct real client IP gets its own clean quota
    const otherRealIp = await fetch(`${baseUrl}/api/v1/commercial/demo-request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '198.51.100.78',
      },
      body: JSON.stringify({ fullName: 'Legit Visitor', email: 'legit@example.com' }),
    });
    expect(otherRealIp.status).toBe(201);
    expect(otherRealIp.headers.get('x-ratelimit-remaining')).toBe('4');

    // Without trustProxy, forwarded headers cannot bypass socket IP limit
    const strictBaseUrl = await bootGateway({ trustProxy: false });
    await resetGatewayRateLimitsForTesting();
    for (let i = 1; i <= 5; i++) {
      await fetch(`${strictBaseUrl}/api/v1/commercial/demo-request`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': `203.0.113.${i}`,
        },
        body: JSON.stringify({ fullName: 'Direct', email: 'direct@example.com' }),
      });
    }
    const strictBlocked = await fetch(`${strictBaseUrl}/api/v1/commercial/demo-request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '203.0.113.99',
      },
      body: JSON.stringify({ fullName: 'Direct 6', email: 'direct@example.com' }),
    });
    expect(strictBlocked.status).toBe(429);
  });

  it('uses Redis atomic counters when available and falls back safely to in-memory/SQLite if Redis throws', async () => {
    const redisStore = new Map<string, { val: number | string; exp: number }>();
    setRedisClientForTest(createAtomicMockRedis(redisStore));

    const baseUrl = await bootGateway({
      rateLimit: { globalMax: 4, globalWindowMs: 60_000 },
    });

    const firstRes = await fetch(`${baseUrl}/api/v1/pricing/catalog`);
    expect(firstRes.status).toBe(200);
    expect([...redisStore.keys()].some((k) => k.startsWith('mahi:dist:gw_rl:'))).toBe(true);

    // Swap Redis client to one that throws on every command -> fallback still enforces limit without 500
    setRedisClientForTest({
      ping: async () => {
        throw new Error('Redis socket hang up');
      },
      get: async () => {
        throw new Error('Redis socket hang up');
      },
      set: async () => {
        throw new Error('Redis socket hang up');
      },
      del: async () => {
        throw new Error('Redis socket hang up');
      },
      incr: async () => {
        throw new Error('Redis socket hang up');
      },
      eval: async () => {
        throw new Error('Redis socket hang up');
      },
    });

    const res2 = await fetch(`${baseUrl}/api/v1/pricing/catalog`);
    expect(res2.status).toBe(200);
    expect(res2.headers.get('x-ratelimit-limit')).toBe('120');

    for (let i = 0; i < 3; i++) {
      expect((await fetch(`${baseUrl}/api/v1/plans`)).status).toBe(200);
    }
    const fallbackBlocked = await fetch(`${baseUrl}/api/v1/plans`);
    expect(fallbackBlocked.status).toBe(429);
    expect(Number(fallbackBlocked.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('enforces the exact same public route rate limits on createCentralApiServer (app.ts)', async () => {
    const server = createCentralApiServer();
    activeServers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    for (let i = 1; i <= 5; i++) {
      const res = await fetch(`${baseUrl}/api/v1/commercial/demo-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fullName: 'Central User', email: 'central@example.com' }),
      });
      expect(res.status).toBe(201);
      expect(res.headers.get('x-ratelimit-limit')).toBe('5');
    }

    const blocked = await fetch(`${baseUrl}/api/v1/commercial/demo-request`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Central User 6', email: 'central@example.com' }),
    });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);

    // /health on Central HTTP Server stays 200
    expect((await fetch(`${baseUrl}/health`)).status).toBe(200);
  });
});
