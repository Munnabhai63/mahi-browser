/**
 * Edge Rate Limiting Policy & Enforcer for MAHI Cloud Gateway (Fastify & Central HTTP)
 *
 * Uses distributed fixed-window counters (`consumeFixedWindowRateLimitAsync`) backed by
 * Redis atomic Lua (`INCR`/`PEXPIRE`) with safe PostgreSQL and SQLite/in-memory fallback.
 * Strictly exempts `/health` probes, payment webhooks, CORS preflights, and static assets.
 */

import type http from 'node:http';
import path from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  consumeFixedWindowRateLimitAsync,
  clearDistributedStateNamespaceAsync,
} from '../../08_SECURITY/distributed-state-service.js';
import {
  isTrustedOrigin,
  normalizeIp,
  resolveTrustedClientIp,
  type ClientIpTrustProxyOption,
} from '../utils/http-security.js';
import { applyNodeSecurityHeaders } from '../utils/security-headers.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('rate-limit-policy');

export const GATEWAY_RATE_LIMIT_NAMESPACE = 'gw_rl';
export const DEFAULT_GLOBAL_WINDOW_MS = 60_000;
export const DEFAULT_GLOBAL_MAX_REQUESTS = 300;

export interface GatewayRateLimitOptions {
  enabled?: boolean;
  globalMax?: number;
  globalWindowMs?: number;
  trustProxy?: ClientIpTrustProxyOption;
}

export interface GatewayRateLimitRule {
  id: string;
  windowMs: number;
  maxRequests: number;
  message: string;
}

export interface GatewayRateLimitHeaders {
  limit: number;
  remaining: number;
  resetSeconds: number;
}

export interface GatewayRateLimitDecision {
  allowed: boolean;
  exempt: boolean;
  clientIp: string;
  policyId?: string;
  retryAfterSeconds: number;
  message: string;
  headers?: GatewayRateLimitHeaders;
}

const DEMO_REQUEST_RULE: GatewayRateLimitRule = {
  id: 'demo_request',
  windowMs: 15 * 60_000,
  maxRequests: 5,
  message: 'Too many demo requests from this IP. Please try again later.',
};

const SUPPORT_CHAT_RULE: GatewayRateLimitRule = {
  id: 'support_chat',
  windowMs: 15 * 60_000,
  maxRequests: 10,
  message: 'Too many support chat requests from this IP. Please wait before sending more messages.',
};

const FUNNEL_TRACK_RULE: GatewayRateLimitRule = {
  id: 'funnel_track',
  windowMs: 60_000,
  maxRequests: 60,
  message: 'Funnel tracking rate limit exceeded. Please slow down requests.',
};

const ERROR_TELEMETRY_RULE: GatewayRateLimitRule = {
  id: 'error_telemetry',
  windowMs: 60_000,
  maxRequests: 20,
  message: 'Too many telemetry error reports from this IP. Please slow down.',
};

const PUBLIC_CATALOG_READ_RULE: GatewayRateLimitRule = {
  id: 'public_catalog_read',
  windowMs: 60_000,
  maxRequests: 120,
  message: 'Too many catalog read requests. Please retry shortly.',
};

const STATIC_EXEMPT_PREFIXES = ['/assets/', '/admin-assets/', '/_next/'];
const STATIC_EXEMPT_PATHS = new Set(['/favicon.ico', '/robots.txt', '/sitemap.xml']);
const HEALTH_EXEMPT_PATHS = new Set([
  '/health',
  '/api/v1/health',
  '/api/v2/health',
  '/api/v1/engines/health',
]);
const WEBHOOK_EXEMPT_PREFIXES = [
  '/api/v1/billing/webhook',
  '/api/v1/commercial/checkout/webhook',
  '/api/v1/remote/billing/webhook',
];

const PUBLIC_READ_PATHS = new Set([
  '/api/v1/plans',
  '/api/v1/pricing/catalog',
  '/api/v1/plans/catalog',
  '/api/v1/updates/check',
  '/api/v1/billing/gateways',
]);

/**
 * Normalizes URL paths before route matching so traversal (`/../`) or double-slash encoding
 * cannot bypass route-specific rate limits or spoof exemptions.
 */
export function normalizeGatewayRateLimitPath(rawUrlOrPath: string): string {
  const withoutQuery = (rawUrlOrPath || '/').split('?')[0].split('#')[0];
  let decoded = withoutQuery;
  try {
    decoded = decodeURIComponent(withoutQuery);
  } catch {
    decoded = withoutQuery;
  }
  const slashNormalized = decoded.replace(/\\/g, '/');
  const normalized = path.posix.normalize(slashNormalized.startsWith('/') ? slashNormalized : `/${slashNormalized}`);
  if (normalized.length > 1 && normalized.endsWith('/')) {
    return normalized.slice(0, -1);
  }
  return normalized || '/';
}

/**
 * Returns true if a request must never be delayed or blocked by IP rate limiting
 * (`/health`, payment webhooks, CORS `OPTIONS` preflights, and static assets).
 */
export function isGatewayRateLimitExempt(rawPathname: string, method: string): boolean {
  const upperMethod = (method || 'GET').toUpperCase();
  if (upperMethod === 'OPTIONS') {
    return true;
  }

  const normalizedPath = normalizeGatewayRateLimitPath(rawPathname);
  if (HEALTH_EXEMPT_PATHS.has(normalizedPath)) {
    return true;
  }

  for (const webhookPrefix of WEBHOOK_EXEMPT_PREFIXES) {
    if (normalizedPath === webhookPrefix || normalizedPath.startsWith(`${webhookPrefix}/`)) {
      return true;
    }
  }

  if (STATIC_EXEMPT_PATHS.has(normalizedPath)) {
    return true;
  }
  for (const staticPrefix of STATIC_EXEMPT_PREFIXES) {
    if (normalizedPath.startsWith(staticPrefix)) {
      return true;
    }
  }

  return false;
}

/**
 * Resolves strict route-specific rate-limit tier for unauthenticated public endpoints,
 * or `null` when only the global gateway tier applies.
 */
export function resolveGatewayRoutePolicy(rawPathname: string, method: string): GatewayRateLimitRule | null {
  const upperMethod = (method || 'GET').toUpperCase();
  const normalizedPath = normalizeGatewayRateLimitPath(rawPathname);

  if ((normalizedPath === '/api/v1/commercial/demo-request' || normalizedPath === '/api/v1/demo-request') && upperMethod === 'POST') {
    return DEMO_REQUEST_RULE;
  }

  if (
    (normalizedPath === '/api/v1/support/chat' || normalizedPath === '/api/v1/commercial/support/chat') &&
    upperMethod === 'POST'
  ) {
    return SUPPORT_CHAT_RULE;
  }

  if (normalizedPath === '/api/v1/funnel/track' && upperMethod === 'POST') {
    return FUNNEL_TRACK_RULE;
  }

  if (normalizedPath === '/api/v1/telemetry/error' && upperMethod === 'POST') {
    return ERROR_TELEMETRY_RULE;
  }

  if ((upperMethod === 'GET' || upperMethod === 'HEAD') && PUBLIC_READ_PATHS.has(normalizedPath)) {
    return PUBLIC_CATALOG_READ_RULE;
  }

  return null;
}

function parsePositiveIntEnv(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function resolveGlobalRule(options?: GatewayRateLimitOptions): GatewayRateLimitRule {
  return {
    id: 'gateway_global',
    maxRequests:
      options?.globalMax && options.globalMax > 0
        ? options.globalMax
        : parsePositiveIntEnv(process.env.GATEWAY_GLOBAL_RATE_LIMIT_MAX, DEFAULT_GLOBAL_MAX_REQUESTS),
    windowMs:
      options?.globalWindowMs && options.globalWindowMs > 0
        ? options.globalWindowMs
        : parsePositiveIntEnv(process.env.GATEWAY_GLOBAL_RATE_LIMIT_WINDOW_MS, DEFAULT_GLOBAL_WINDOW_MS),
    message: 'Too many requests from this IP. Please slow down and try again shortly.',
  };
}

function computeResetSeconds(resetAtMs: number, retryAfterSeconds: number, windowMs: number): number {
  const fromResetAt = Math.ceil((resetAtMs - Date.now()) / 1000);
  if (Number.isFinite(fromResetAt) && fromResetAt > 0) {
    return fromResetAt;
  }
  return retryAfterSeconds > 0 ? retryAfterSeconds : Math.max(1, Math.ceil(windowMs / 1000));
}

async function consumeRuleForIp(
  rule: GatewayRateLimitRule,
  clientIp: string
): Promise<{
  allowed: boolean;
  retryAfterSeconds: number;
  headers: GatewayRateLimitHeaders;
}> {
  const result = await consumeFixedWindowRateLimitAsync({
    namespace: GATEWAY_RATE_LIMIT_NAMESPACE,
    key: `${rule.id}:${clientIp}`,
    windowMs: rule.windowMs,
    maxAttempts: rule.maxRequests,
  });

  const resetSeconds = computeResetSeconds(result.resetAt, result.retryAfterSeconds, rule.windowMs);
  const retryAfterSeconds = result.allowed
    ? 0
    : Math.max(1, result.retryAfterSeconds || resetSeconds);

  return {
    allowed: result.allowed,
    retryAfterSeconds,
    headers: {
      limit: rule.maxRequests,
      remaining: result.remaining,
      resetSeconds,
    },
  };
}

/**
 * Evaluates global + route-specific rate limits for an incoming HTTP request.
 */
export async function evaluateGatewayRateLimit(
  req: http.IncomingMessage,
  rawUrlOrPath: string,
  rawMethod = 'GET',
  options?: GatewayRateLimitOptions
): Promise<GatewayRateLimitDecision> {
  const clientIp = normalizeIp(resolveTrustedClientIp(req, options?.trustProxy)) || '127.0.0.1';
  if (options?.enabled === false) {
    return {
      allowed: true,
      exempt: true,
      clientIp,
      retryAfterSeconds: 0,
      message: '',
    };
  }

  const normalizedPath = normalizeGatewayRateLimitPath(rawUrlOrPath);
  const method = (rawMethod || req.method || 'GET').toUpperCase();

  if (isGatewayRateLimitExempt(normalizedPath, method)) {
    return {
      allowed: true,
      exempt: true,
      clientIp,
      retryAfterSeconds: 0,
      message: '',
    };
  }

  const globalRule = resolveGlobalRule(options);
  const globalOutcome = await consumeRuleForIp(globalRule, clientIp);
  if (!globalOutcome.allowed) {
    return {
      allowed: false,
      exempt: false,
      clientIp,
      policyId: globalRule.id,
      retryAfterSeconds: globalOutcome.retryAfterSeconds,
      message: globalRule.message,
      headers: globalOutcome.headers,
    };
  }

  const routePolicy = resolveGatewayRoutePolicy(normalizedPath, method);
  if (routePolicy) {
    const routeOutcome = await consumeRuleForIp(routePolicy, clientIp);
    return {
      allowed: routeOutcome.allowed,
      exempt: false,
      clientIp,
      policyId: routePolicy.id,
      retryAfterSeconds: routeOutcome.retryAfterSeconds,
      message: routePolicy.message,
      headers: routeOutcome.headers,
    };
  }

  return {
    allowed: true,
    exempt: false,
    clientIp,
    policyId: globalRule.id,
    retryAfterSeconds: 0,
    message: '',
    headers: globalOutcome.headers,
  };
}

function buildRateLimitErrorBody(decision: GatewayRateLimitDecision): {
  success: false;
  error: string;
  code: 'RATE_LIMIT_EXCEEDED';
  retryAfter: number;
} {
  return {
    success: false,
    error: decision.message || 'Too many requests. Please try again later.',
    code: 'RATE_LIMIT_EXCEEDED',
    retryAfter: Math.max(1, decision.retryAfterSeconds || 1),
  };
}

/**
 * Fastify `onRequest` hook enforcing gateway-wide and public route rate limits.
 * Runs after `@fastify/cors` so cross-origin `429` responses preserve CORS headers.
 */
export function createFastifyRateLimitHook(options?: GatewayRateLimitOptions) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> => {
    try {
      const decision = await evaluateGatewayRateLimit(request.raw, request.url, request.method, options);
      if (decision.exempt) {
        return undefined;
      }

      if (decision.headers) {
        reply.header('X-RateLimit-Limit', String(decision.headers.limit));
        reply.header('X-RateLimit-Remaining', String(decision.headers.remaining));
        reply.header('X-RateLimit-Reset', String(decision.headers.resetSeconds));
      }

      if (!decision.allowed) {
        reply.header('Retry-After', String(decision.retryAfterSeconds));
        reply.code(429).send(buildRateLimitErrorBody(decision));
        return reply;
      }
      return undefined;
    } catch (err: unknown) {
      log.warn('Rate limit check failed unexpectedly; allowing request fail-open', {
        path: request.url.split('?')[0],
        err: err instanceof Error ? err.message : String(err),
      });
      return undefined;
    }
  };
}

/**
 * Node HTTP (`app.ts` / `handleCentralApiRequest`) companion enforcer sharing the exact
 * same policy engine, headers, and safe `429` JSON error body.
 * Returns `true` when the response has been terminated with `429`.
 */
export async function applyNodeGatewayRateLimitAsync(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  method: string,
  options?: GatewayRateLimitOptions
): Promise<boolean> {
  try {
    const decision = await evaluateGatewayRateLimit(req, pathname, method, options);
    if (decision.exempt) {
      return false;
    }

    if (decision.headers) {
      res.setHeader('X-RateLimit-Limit', String(decision.headers.limit));
      res.setHeader('X-RateLimit-Remaining', String(decision.headers.remaining));
      res.setHeader('X-RateLimit-Reset', String(decision.headers.resetSeconds));
    }

    if (!decision.allowed) {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : '';
      if (origin && isTrustedOrigin(origin)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader(
          'Access-Control-Expose-Headers',
          'X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Retry-After'
        );
      }
      applyNodeSecurityHeaders(res, pathname);
      res.setHeader('Retry-After', String(decision.retryAfterSeconds));
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(buildRateLimitErrorBody(decision)));
      return true;
    }

    return false;
  } catch (err: unknown) {
    log.warn('Node HTTP rate limit check failed; allowing request fail-open', {
      path: pathname,
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Clears gateway rate-limit counters across local Map / SQLite / PostgreSQL stores for tests.
 */
export async function resetGatewayRateLimitsForTesting(): Promise<void> {
  await clearDistributedStateNamespaceAsync(GATEWAY_RATE_LIMIT_NAMESPACE);
}
