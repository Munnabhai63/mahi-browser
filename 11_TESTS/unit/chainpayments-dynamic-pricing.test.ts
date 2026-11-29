import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import type http from 'node:http';
import { initializeDatabase } from '../../06_DATABASE/schema.js';
import { getDatabase } from '../../06_DATABASE/connection.js';
import { registerCentralUser } from '../../05_AUTH/central-auth-service.js';
import { getEmailProvider } from '../../05_AUTH/email-service.js';
import { handleCommercialApiRoutes } from '../../07_BACKEND/commercial/commercial-api-router.js';
import {
  clearDynamicPlanPrices,
  calculateAuthoritativeOrderTotal,
} from '../../07_BACKEND/commercial/canonical-plan-catalog.js';
import {
  syncLandingPlansToSqlite,
  updateCommercialPlanAsync,
} from '../../07_BACKEND/commercial/commercial-plan-service.js';
import { initializePricingTables } from '../../07_BACKEND/commercial/pricing-admin-service.js';
import { validateWebhookEventAmountAndPlan } from '../../07_BACKEND/commercial/payments/payment-activation.js';
import { ChainPaymentsAdapter, paymentService } from '../../07_BACKEND/commercial/payment-service.js';
import { registerOrUpdateDevice } from '../../07_BACKEND/commercial/commercial-device-service.js';
import { getAdminWebSecret } from '../../08_SECURITY/install-secrets.js';

describe('ChainPayments Automated Crypto Gateway & Dynamic DB Pricing', () => {
  const originalFetch = globalThis.fetch;
  const savedEnv = {
    CHAINPAYMENTS_API_KEY: process.env.CHAINPAYMENTS_API_KEY,
    CHAINPAYMENTS_WEBHOOK_SECRET: process.env.CHAINPAYMENTS_WEBHOOK_SECRET,
    CHAINPAYMENTS_BASE_URL: process.env.CHAINPAYMENTS_BASE_URL,
  };

  let userAId: string;
  let userBId: string;
  let userAToken: string;
  let userBToken: string;
  let adminSecret: string;

  function createMockReqRes(
    method: string,
    url: string,
    headers: Record<string, string>,
    rawBody?: string | Record<string, unknown>
  ) {
    let statusCode = 200;
    let responseBody = '';
    const serialized =
      typeof rawBody === 'string' ? rawBody : rawBody ? JSON.stringify(rawBody) : undefined;

    const lowerHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(headers)) {
      lowerHeaders[k.toLowerCase()] = v;
    }

    const req = {
      method,
      url,
      headers: {
        host: 'api.mahibrowser.com',
        'content-type': 'application/json',
        ...lowerHeaders,
      },
      on: (event: string, cb: (arg?: unknown) => void) => {
        if (event === 'data' && serialized) {
          cb(Buffer.from(serialized, 'utf-8'));
        }
        if (event === 'end') {
          cb();
        }
      },
    } as unknown as http.IncomingMessage;

    const res = {
      writeHead: (code: number) => {
        statusCode = code;
      },
      setHeader: () => {},
      end: (data: string) => {
        responseBody = data;
      },
    } as unknown as http.ServerResponse;

    return {
      req,
      res,
      getResponse: () => ({
        status: statusCode,
        body: responseBody ? (JSON.parse(responseBody) as Record<string, unknown>) : {},
      }),
    };
  }

  async function invokeRoute(
    method: string,
    pathUrl: string,
    headers: Record<string, string> = {},
    body?: string | Record<string, unknown>
  ) {
    const urlObj = new URL(`https://api.mahibrowser.com${pathUrl}`);
    const { req, res, getResponse } = createMockReqRes(method, pathUrl, headers, body);
    const handled = await handleCommercialApiRoutes(req, res, urlObj.pathname, method, urlObj);
    return { handled, ...getResponse() };
  }

  function signChainPayments(rawPayload: string, secret: string): string {
    return crypto.createHmac('sha256', secret).update(rawPayload, 'utf-8').digest('hex');
  }

  beforeAll(async () => {
    await initializeDatabase();
    initializePricingTables();
    adminSecret = getAdminWebSecret();
  });

  beforeEach(async () => {
    process.env.CHAINPAYMENTS_BASE_URL = 'https://chainpayments.io/api/public/v1';
    process.env.CHAINPAYMENTS_API_KEY = 'cp_test_api_key_live_123';
    process.env.CHAINPAYMENTS_WEBHOOK_SECRET = 'cp_test_webhook_secret_456';
    clearDynamicPlanPrices();

    const db = getDatabase();
    db.prepare('DELETE FROM commercial_billing_invoices').run();
    db.prepare('DELETE FROM commercial_payments').run();
    db.prepare('DELETE FROM commercial_webhook_events').run();
    db.prepare('DELETE FROM commercial_subscriptions').run();
    db.prepare('DELETE FROM licenses').run();
    db.prepare('DELETE FROM pricing_versions').run();
    db.prepare('DELETE FROM commercial_plans').run();
    syncLandingPlansToSqlite(db);

    const ts = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const resA = await registerCentralUser({
      email: `cp_usera_${ts}@test.com`,
      password: 'UserAStrongPass123!',
      name: 'ChainPayments User A',
    });
    userAId = resA.user!.id;
    userAToken = resA.tokens.accessToken;
    db.prepare("UPDATE auth_users SET status = 'ACTIVE', email_verified = 1 WHERE id = ?").run(userAId);

    const resB = await registerCentralUser({
      email: `cp_userb_${ts}@test.com`,
      password: 'UserBStrongPass123!',
      name: 'ChainPayments User B',
    });
    userBId = resB.user!.id;
    userBToken = resB.tokens.accessToken;
    db.prepare("UPDATE auth_users SET status = 'ACTIVE', email_verified = 1 WHERE id = ?").run(userBId);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  afterAll(() => {
    process.env.CHAINPAYMENTS_API_KEY = savedEnv.CHAINPAYMENTS_API_KEY;
    process.env.CHAINPAYMENTS_WEBHOOK_SECRET = savedEnv.CHAINPAYMENTS_WEBHOOK_SECRET;
    process.env.CHAINPAYMENTS_BASE_URL = savedEnv.CHAINPAYMENTS_BASE_URL;
  });

  it('dynamically serves updated DB INR & fractional USD prices through catalog, checkout & webhook validation', async () => {
    await updateCommercialPlanAsync('mahi_growth', {
      priceAnnual: 1299,
      priceMonthly: 217,
      priceUsd: 19.5,
    });

    const catRes = await invokeRoute('GET', '/api/v1/pricing/catalog');
    expect(catRes.handled).toBe(true);
    expect(catRes.status).toBe(200);
    const catData = catRes.body.data as {
      personal: Array<{ planId: string; priceInr: number; priceUsd: number }>;
      business: Array<{ planId: string }>;
      free: { planId: string; profileLimit: number };
    };
    const growth = catData.personal.find((p) => p.planId === 'mahi_growth');
    expect(growth?.priceInr).toBe(1299);
    expect(growth?.priceUsd).toBe(19.5);
    expect(catData.personal.some((p) => p.planId === 'professional_10')).toBe(false);
    expect(catData.free.profileLimit).toBe(15);

    const usdOrder = calculateAuthoritativeOrderTotal({
      planId: 'mahi_growth',
      billingCycle: 'SEMI_ANNUAL',
      currency: 'USDT',
    });
    expect(usdOrder.currency).toBe('USD');
    expect(usdOrder.totalChargeMinor).toBe(1950);

    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      expect(String(url)).toBe('https://chainpayments.io/api/public/v1/payments');
      expect((init?.headers as Record<string, string>)?.Authorization).toBe(
        'Bearer cp_test_api_key_live_123'
      );
      const sent = JSON.parse(String(init?.body || '{}')) as {
        amount: number;
        externalId: string;
        metadata: Record<string, unknown>;
      };
      expect(sent.amount).toBe(19.5);
      expect(sent.metadata.planId).toBe('mahi_growth');
      expect(sent.metadata.userId).toBe(userAId);
      return new Response(
        JSON.stringify({
          id: 'cp_pay_dynamic_1950',
          externalId: sent.externalId,
          status: 'pending',
          paid: false,
          amount: 19.5,
          checkoutUrl: 'https://chainpayments.io/pay/cp_pay_dynamic_1950',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const checkoutRes = await invokeRoute(
      'POST',
      '/api/v1/billing/checkout',
      { Authorization: `Bearer ${userAToken}` },
      {
        planId: 'mahi_growth',
        billingCycle: 'SEMI_ANNUAL',
        provider: 'chainpayments',
        currency: 'USDT',
      }
    );
    expect(checkoutRes.status).toBe(200);
    expect(checkoutRes.body.amountMinor).toBe(1950);
    expect(checkoutRes.body.currency).toBe('USD');
    expect(checkoutRes.body.provider).toBe('chainpayments');
    expect(checkoutRes.body.checkoutUrl).toBe('https://chainpayments.io/pay/cp_pay_dynamic_1950');

    expect(() =>
      validateWebhookEventAmountAndPlan({
        id: 'evt_ok',
        type: 'payment.succeeded',
        provider: 'chainpayments',
        userId: userAId,
        planId: 'mahi_growth',
        billingCycle: 'SEMI_ANNUAL',
        amountCents: 1950,
        currency: 'USDT',
        externalPaymentId: 'cp_pay_dynamic_1950',
      })
    ).not.toThrow();

    expect(() =>
      validateWebhookEventAmountAndPlan({
        id: 'evt_underpaid',
        type: 'payment.succeeded',
        provider: 'chainpayments',
        userId: userAId,
        planId: 'mahi_growth',
        billingCycle: 'SEMI_ANNUAL',
        amountCents: 1500,
        currency: 'USD',
        externalPaymentId: 'cp_pay_dynamic_1950',
      })
    ).toThrow(/AMOUNT_TAMPERING_DETECTED/);
  });

  it('rejects invalid X-Signature with 401 and safely handles webhook.test / pending / confirmed / idempotent webhooks', async () => {
    const emailSpy = vi.spyOn(getEmailProvider(), 'sendPaymentApprovedEmail').mockResolvedValue(true);

    const forgedBody = JSON.stringify({
      event: 'payment.confirmed',
      eventId: 'cp_forged_1',
      payment: {
        id: 'cp_pay_forged',
        status: 'confirmed',
        paid: true,
        expectedAmount: 9,
        receivedAmount: 9,
        metadata: { userId: userAId, planId: 'mahi_starter', billingCycle: 'MONTHLY' },
      },
    });
    const forgedRes = await invokeRoute(
      'POST',
      '/api/v1/billing/webhook/chainpayments',
      { 'x-signature': 'deadbeef0000' },
      forgedBody
    );
    expect(forgedRes.status).toBe(401);

    const testEventRaw = JSON.stringify({
      event: 'webhook.test',
      eventId: 'evt_cp_webhook_test_1',
    });
    const testSig = signChainPayments(testEventRaw, 'cp_test_webhook_secret_456');
    const testRes = await invokeRoute(
      'POST',
      '/api/v1/billing/webhook/chainpayments',
      { 'x-signature': testSig },
      testEventRaw
    );
    expect(testRes.status).toBe(200);
    expect(emailSpy).not.toHaveBeenCalled();

    const confirmingRaw = JSON.stringify({
      event: 'payment.confirming',
      eventId: 'cp_pay_001:confirming:9',
      payment: {
        id: 'cp_pay_001',
        externalId: 'cp_ord_001',
        status: 'confirming',
        paid: false,
        expectedAmount: 9,
        receivedAmount: 9,
        metadata: { userId: userAId, planId: 'mahi_starter', billingCycle: 'MONTHLY' },
      },
    });
    const confirmingRes = await invokeRoute(
      'POST',
      '/api/v1/billing/webhook/chainpayments',
      { 'x-signature': signChainPayments(confirmingRaw, 'cp_test_webhook_secret_456') },
      confirmingRaw
    );
    expect(confirmingRes.status).toBe(200);
    expect(paymentService.getUserSubscription(userAId)).toBeNull();

    const confirmedRaw = JSON.stringify({
      event: 'payment.confirmed',
      eventId: 'cp_pay_001:confirmed:9',
      payment: {
        id: 'cp_pay_001',
        externalId: 'cp_ord_001',
        status: 'confirmed',
        paid: true,
        chain: 'tron',
        token: 'USDT',
        expectedAmount: 9,
        receivedAmount: 9,
        txHash: '0xabc123',
        metadata: { userId: userAId, planId: 'mahi_starter', billingCycle: 'MONTHLY' },
      },
    });
    const confirmedSig = signChainPayments(confirmedRaw, 'cp_test_webhook_secret_456');
    const confirmedRes = await invokeRoute(
      'POST',
      '/api/v1/billing/webhook/chainpayments',
      { 'x-signature': confirmedSig },
      confirmedRaw
    );
    expect(confirmedRes.status).toBe(200);

    const sub = paymentService.getUserSubscription(userAId);
    expect(sub?.planId).toBe('mahi_starter');
    expect(sub?.status).toBe('ACTIVE');
    expect(sub?.paymentProvider).toBe('chainpayments');
    expect(emailSpy).toHaveBeenCalledTimes(1);

    // Duplicate delivery is strictly idempotent (no double receipt email)
    const replayRes = await invokeRoute(
      'POST',
      '/api/v1/billing/webhook/chainpayments',
      { 'x-signature': confirmedSig },
      confirmedRaw
    );
    expect(replayRes.status).toBe(200);
    expect(emailSpy).toHaveBeenCalledTimes(1);
  });

  it('verifies GET /api/v1/billing/chainpayments/status/:orderId with IDOR protection and paid===true activation', async () => {
    vi.spyOn(getEmailProvider(), 'sendPaymentApprovedEmail').mockResolvedValue(true);

    let pollCall = 0;
    globalThis.fetch = vi.fn(async (url: string | URL, init?: RequestInit) => {
      const target = String(url);
      if (init?.method === 'POST') {
        const sent = JSON.parse(String(init.body || '{}')) as { externalId: string };
        return new Response(
          JSON.stringify({
            success: true,
            payment: {
              id: 'cp_pay_poll_999',
              externalId: sent.externalId,
              status: 'pending',
              paid: false,
              amount: 24,
              checkoutUrl: 'https://chainpayments.io/checkout/cp_pay_poll_999',
            },
          }),
          { status: 200 }
        );
      }
      expect(target).toBe('https://chainpayments.io/api/public/v1/payments/cp_pay_poll_999');
      pollCall += 1;
      if (pollCall === 1) {
        return new Response(
          JSON.stringify({
            success: true,
            payment: {
              id: 'cp_pay_poll_999',
              status: 'confirming',
              paid: false,
              expectedAmount: 24,
              receivedAmount: 24,
            },
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          success: true,
          payment: {
            id: 'cp_pay_poll_999',
            status: 'overpaid',
            paid: true,
            expectedAmount: 24,
            receivedAmount: 25,
            txHash: '0xpolltx',
          },
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const checkoutRes = await invokeRoute(
      'POST',
      '/api/v1/billing/checkout',
      { Authorization: `Bearer ${userAToken}` },
      { planId: 'mahi_ultimate', billingCycle: 'ANNUAL', provider: 'chainpayments', currency: 'USD' }
    );
    expect(checkoutRes.status).toBe(200);
    expect(checkoutRes.body.sessionId).toBe('cp_pay_poll_999');
    expect(checkoutRes.body.checkoutUrl).toBe('https://chainpayments.io/checkout/cp_pay_poll_999');
    const orderId = String(checkoutRes.body.orderId);

    const idorRes = await invokeRoute(
      'GET',
      `/api/v1/billing/chainpayments/status/${orderId}`,
      { Authorization: `Bearer ${userBToken}` }
    );
    expect(idorRes.status).toBe(403);

    const firstPoll = await invokeRoute(
      'GET',
      `/api/v1/billing/chainpayments/status/${orderId}`,
      { Authorization: `Bearer ${userAToken}` }
    );
    expect(firstPoll.status).toBe(200);
    expect(firstPoll.body.status).toBe('PENDING');

    const secondPoll = await invokeRoute(
      'GET',
      `/api/v1/billing/chainpayments/status/${orderId}`,
      { Authorization: `Bearer ${userAToken}` }
    );
    expect(secondPoll.status).toBe(200);
    expect(secondPoll.body.status).toBe('SUCCEEDED');
    expect(paymentService.getUserSubscription(userAId)?.planId).toBe('mahi_ultimate');
  });

  it('unwraps live ChainPayments { success, payment } envelopes for landing growth/ultimate USD payloads and surfaces gateway errors clearly', async () => {
    let callCount = 0;
    globalThis.fetch = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      callCount += 1;
      const sent = JSON.parse(String(init?.body || '{}')) as { amount: number };
      if (callCount === 1) {
        expect(sent.amount).toBe(15);
        return new Response(
          JSON.stringify({
            success: true,
            payment: {
              id: 'cmx_growth_15',
              checkoutUrl: 'https://chainpayments.io/checkout/cmx_growth_15',
              walletAddress: null,
              amount: 15,
              chain: null,
              token: null,
              expiresAt: '2026-11-29T13:09:59.090Z',
              xrpDestinationTag: null,
              solMemoString: null,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const growthRes = await invokeRoute(
      'POST',
      '/api/v1/billing/checkout',
      { Authorization: `Bearer ${userAToken}` },
      {
        planId: 'growth',
        billingCycle: 'SEMI_ANNUAL',
        provider: 'chainpayments',
        currency: 'USD',
        successUrl: 'https://mahibrowser.com/pricing?status=success&provider=chainpayments&plan=growth&currency=USD',
        cancelUrl: 'https://mahibrowser.com/pricing?status=cancelled&provider=chainpayments&plan=growth&currency=USD',
      }
    );
    expect(growthRes.status).toBe(200);
    expect(growthRes.body.sessionId).toBe('cmx_growth_15');
    expect(growthRes.body.checkoutUrl).toBe('https://chainpayments.io/checkout/cmx_growth_15');
    expect(growthRes.body.amountMinor).toBe(1500);

    const incompleteRes = await invokeRoute(
      'POST',
      '/api/v1/billing/checkout',
      { Authorization: `Bearer ${userAToken}` },
      {
        planId: 'ultimate',
        billingCycle: 'ANNUAL',
        provider: 'chainpayments',
        currency: 'USD',
      }
    );
    expect(incompleteRes.status).toBe(400);
    expect(String(incompleteRes.body.error)).toContain('ChainPayments returned an incomplete checkout response');
  });

  it('advertises chainpayments when API key is configured and falls back to usdt_trc20 only when disabled', async () => {
    const enabledRes = await invokeRoute('GET', '/api/v1/billing/gateways');
    expect(enabledRes.status).toBe(200);
    const gatewaysWithKey = enabledRes.body.gateways as Array<{ id: string; enabled: boolean }>;
    expect(gatewaysWithKey.find((g) => g.id === 'chainpayments')?.enabled).toBe(true);
    expect(gatewaysWithKey.find((g) => g.id === 'usdt_trc20')?.enabled).toBe(false);

    delete process.env.CHAINPAYMENTS_API_KEY;
    const fallbackRes = await invokeRoute('GET', '/api/v1/billing/gateways');
    const gatewaysFallback = fallbackRes.body.gateways as Array<{ id: string; enabled: boolean }>;
    expect(gatewaysFallback.find((g) => g.id === 'usdt_trc20')?.enabled).toBe(true);

    // Also verify adapter constructor supports explicit overrides without global env mutation
    const adapter = new ChainPaymentsAdapter({
      baseUrl: 'https://chainpayments.io/api/public/v1',
      apiKey: 'k_override',
      webhookSecret: 'sec_override',
    });
    expect(adapter.verifyWebhookSignature('{"hello":1}', signChainPayments('{"hello":1}', 'sec_override'))).toBe(true);
    expect(adapter.verifyWebhookSignature('{"hello":1}', signChainPayments('{"hello":1}', 'wrong'))).toBe(false);
    expect(adminSecret.length).toBeGreaterThan(0);
  });

  it('deduplicates repeated DEVICE_LIMIT_DENIED audit writes within cooldown window', () => {
    const first = registerOrUpdateDevice({
      userId: userAId,
      deviceId: 'DEV_ALLOWED_1',
      deviceName: 'Allowed Machine',
      maxAllowedDevices: 1,
    });
    expect(first.success).toBe(true);

    const db = getDatabase();
    const before = (
      db
        .prepare("SELECT COUNT(*) as c FROM commercial_audit_logs WHERE actor_id = ? AND action = 'DEVICE_LIMIT_DENIED'")
        .get(userAId) as { c: number }
    ).c;

    const denied1 = registerOrUpdateDevice({
      userId: userAId,
      deviceId: 'DEV_DENIED_POLL_1',
      deviceName: 'Polling Machine',
      maxAllowedDevices: 1,
    });
    const denied2 = registerOrUpdateDevice({
      userId: userAId,
      deviceId: 'DEV_DENIED_POLL_1',
      deviceName: 'Polling Machine',
      maxAllowedDevices: 1,
    });
    expect(denied1.success).toBe(false);
    expect(denied2.success).toBe(false);

    const after = (
      db
        .prepare("SELECT COUNT(*) as c FROM commercial_audit_logs WHERE actor_id = ? AND action = 'DEVICE_LIMIT_DENIED'")
        .get(userAId) as { c: number }
    ).c;
    expect(after - before).toBe(1);
  });

  it('attaches AbortSignal timeout to ChainPayments requests and returns clean 404 on unknown order probes', async () => {
    process.env.CHAINPAYMENTS_API_KEY = 'cp_test_key_timeout_check';
    let capturedInit: RequestInit | undefined;
    globalThis.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      capturedInit = init;
      return new Response(
        JSON.stringify({
          id: 'cmx_timeout_check',
          checkoutUrl: 'https://chainpayments.io/checkout/cmx_timeout_check',
          status: 'PENDING',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }) as unknown as typeof fetch;

    const checkoutRes = await invokeRoute(
      'POST',
      '/api/v1/billing/checkout',
      { Authorization: `Bearer ${userAToken}` },
      {
        planId: 'starter',
        billingCycle: 'MONTHLY',
        provider: 'chainpayments',
        currency: 'USD',
      }
    );
    expect(checkoutRes.status).toBe(200);
    expect(capturedInit?.signal).toBeInstanceOf(AbortSignal);

    const probeRes = await invokeRoute(
      'GET',
      '/api/v1/billing/status?orderId=missing_orphan_order_123',
      { Authorization: `Bearer ${userAToken}` }
    );
    expect(probeRes.status).toBe(404);
  });
});
