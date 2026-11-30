import type http from 'node:http';
import type { URL } from 'node:url';
import { sendJSON, parseBody, getAuthUserAsync, signAccountStatus } from './router-shared.js';
import { sendSafeError, validateStrictBody } from '../../utils/app-error.js';
import {
  SwitchDeviceSchema,
  DemoRequestSchema,
  FunnelTrackSchema,
  TelemetryErrorReportSchema,
  ActivateLicenseKeySchema,
  RevokeDeviceSchema,
  ReviewClaimSubmitSchema,
} from '../validation/commercial-schemas.js';
import {
  recordErrorTelemetryAsync,
  type TelemetryIngestInput,
} from '../../services/error-telemetry-service.js';
import {
  getReviewClaimStatusForUser,
  submitReviewClaim,
} from '../review-reward-service.js';
import { getCentralUserByIdAsync, verifyAccessToken, type AuthUser } from '../../../05_AUTH/central-auth-service.js';
import {
  evaluateUserEntitlementsAsync,
  activateCommercialLicenseForUserAsync,
} from '../commercial-entitlement-service.js';
import { createDemoRequestAsync } from '../demo-service.js';
import { recordFunnelEventAsync } from '../funnel-service.js';
import { getUserDevicesAsync, revokeCommercialDeviceAsync, registerOrUpdateDeviceAsync } from '../commercial-device-service.js';
import { evaluateServerStatus } from '../../../04_LICENSING/license-engine.js';
import type { LicenseStatus } from '../../../10_CONFIG/shared/types/license.js';
import {
  getCommercialPlans,
  getCommercialPlanById,
  syncCommercialPlansWithPostgresAsync,
} from '../commercial-plan-service.js';
import { buildPlanCatalogAsync } from '../pricing-admin-service.js';
import { checkVersionCompatibilityAsync } from '../commercial-version-service.js';
import { resolveCommercialPlan } from '../payment-service.js';
import { isPostgresConfigured } from '../../../06_DATABASE/central-repository.js';
import { resolvePgClient } from '../../../06_DATABASE/prisma-client.js';
import { getDatabase } from '../../../06_DATABASE/connection.js';
import {
  fetchActivePgEntitlementAsync,
  isCentralUserExpiredTrialWithoutPaidPg,
} from '../pg-entitlement-resolver.js';
import { rejectIfEmergencyFrozen } from '../../services/kill-switch-service.js';
import {
  FREE_PROFILE_LIMIT,
  PRO_PROFILE_LIMIT,
  TRIAL_PROFILE_LIMIT,
  normalizeClientStatusPlanAlias,
} from '../../../10_CONFIG/shared/plans.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('client-entitlement-routes');

interface SqliteLicenseRow {
  id: string;
  key_masked: string;
  status: string;
  expires_at: string | null;
  revoked_at: string | null;
  notes: string | null;
  max_devices?: number;
  created_at?: string | null;
}

interface CountRow {
  count?: number;
}

interface PlanIdRow {
  plan_id?: string | null;
}

export async function handleClientEntitlementRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  method: string,
  parsedUrl: URL,
  routePath: string,
  clientIp: string
): Promise<boolean> {
  if (routePath === '/v1/account/status' && method === 'GET') {
    const auth = await getAuthUserAsync(req);
    if (!auth) {
      sendJSON(res, 401, { success: false, error: 'Unauthorized. Valid token required.' });
      return true;
    }
    const hwidParam = (parsedUrl.searchParams.get('hwid') || '').trim();
    const legacyHwidParam = (parsedUrl.searchParams.get('legacyHwid') || parsedUrl.searchParams.get('legacyDeviceId') || '').trim() || undefined;

    const entitlements = await evaluateUserEntitlementsAsync(auth.userId, hwidParam || undefined, undefined, legacyHwidParam);

    // 1. Fetch authoritative central user record & active PG subscriptions/licenses
    let centralUser: AuthUser | null = null;
    try {
      centralUser = await getCentralUserByIdAsync(auth.userId);
    } catch (err) {
      log.debug('Central user fetch skipped during client entitlement probe', {
        userId: auth.userId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
    const pgEntitlement = await fetchActivePgEntitlementAsync(auth.userId);

    // 2. Resolve Plan — PG active subscriptions/licenses and PG centralUser.planId are authoritative.
    // SQLite-based entitlements are secondary (stale when PG updated via admin/billing without SQLite sync),
    // except when a central trial record expired with no paid PG subscription or license backing it.
    const expiredTrialNoPaidPg = isCentralUserExpiredTrialWithoutPaidPg(centralUser, pgEntitlement, entitlements);
    const pgAuthPlan = centralUser?.planId;
    const pgAuthIsPaid = Boolean(pgAuthPlan && pgAuthPlan !== 'plan_free' && pgAuthPlan !== 'free');
    const pgPaidPlan = !expiredTrialNoPaidPg
      ? (pgAuthIsPaid ? pgAuthPlan : pgEntitlement.authoritativePlanId) || null
      : null;

    const sqlitePlanId = expiredTrialNoPaidPg ? 'free' : (entitlements?.planId || entitlements?.plan?.id);
    const rawPlanBeforeAlias = pgPaidPlan || sqlitePlanId || (expiredTrialNoPaidPg ? 'free' : pgAuthPlan) || 'free';
    const rawPlan = normalizeClientStatusPlanAlias(rawPlanBeforeAlias);

    // 3. User status check (Banned / Suspended accounts are immediately demoted)
    const isBannedOrSuspended =
      (centralUser?.status as string | undefined) === 'BANNED' ||
      centralUser?.status === 'SUSPENDED' ||
      entitlements?.user?.status === 'BANNED' ||
      entitlements?.user?.status === 'SUSPENDED';

    const plan = isBannedOrSuspended ? 'free' : rawPlan;
    const targetPlan = resolveCommercialPlan(rawPlanBeforeAlias) || resolveCommercialPlan(plan);

    // 4. Resolve Profile Limits & Cloud Sync
    let profile_limit = FREE_PROFILE_LIMIT;
    if (isBannedOrSuspended) {
      profile_limit = 0;
    } else if (plan !== 'free') {
      if (pgPaidPlan) {
        profile_limit = pgAuthIsPaid
          ? centralUser?.profileQuota || targetPlan?.limits?.maxProfiles || entitlements?.maxProfiles || PRO_PROFILE_LIMIT
          : targetPlan?.limits?.maxProfiles || entitlements?.maxProfiles || centralUser?.profileQuota || PRO_PROFILE_LIMIT;
      } else {
        profile_limit = entitlements?.maxProfiles || centralUser?.profileQuota || targetPlan?.limits?.maxProfiles || TRIAL_PROFILE_LIMIT;
      }
    } else {
      const pgFreeQuota = isPostgresConfigured() && !expiredTrialNoPaidPg ? (centralUser?.profileQuota ?? 0) : 0;
      profile_limit = Math.max(
        FREE_PROFILE_LIMIT,
        pgFreeQuota,
        entitlements?.maxProfiles || entitlements?.limits?.maxProfiles || FREE_PROFILE_LIMIT
      );
    }

    // For paid plans, always allow cloud sync regardless of stale SQLite entitlement features
    const sync_allowed = !isBannedOrSuspended && (plan !== 'free' ? true : (entitlements?.features?.['cloud.sync'] ?? false));

    // 5. Expiration time — prefer authoritative PG subscription/license; never copy stale EXPIRED SQLite trial timestamps onto paid accounts
    let expires_at: string | null = null;
    if (!isBannedOrSuspended && plan !== 'free') {
      if (pgEntitlement.hasAuthoritativePaid) {
        expires_at = pgEntitlement.authoritativeExpiresAt;
      } else if (entitlements?.subscription && entitlements.subscription.status !== 'EXPIRED') {
        const rawSubExpires: unknown = entitlements.subscription.expiresAt ?? null;
        const iso =
          rawSubExpires instanceof Date
            ? rawSubExpires.toISOString()
            : typeof rawSubExpires === 'string'
              ? rawSubExpires
              : rawSubExpires != null
                ? String(rawSubExpires)
                : null;
        if (!iso || new Date(iso).getTime() > Date.now() || Number.isNaN(new Date(iso).getTime())) {
          expires_at = iso;
        }
      } else if (entitlements?.isTrialActive && centralUser?.trialExpiresAt) {
        expires_at = centralUser.trialExpiresAt;
      }
    }

    const server_time = Date.now();
    const canonical = `${auth.userId}:${hwidParam}:${plan}:${profile_limit}:${sync_allowed ? 1 : 0}:${expires_at || ''}:${server_time}`;
    const sig = signAccountStatus(canonical);

    sendJSON(res, 200, {
      success: true,
      account_id: auth.userId,
      hwid: hwidParam,
      plan,
      profile_limit,
      sync_allowed,
      expires_at,
      server_time,
      sig,
    });
    return true;
  }

  if (routePath === '/v1/account/switch-device' && method === 'POST') {
    const rawBody = await parseBody(req);
    const parsed = validateStrictBody(SwitchDeviceSchema, rawBody, res);
    if (!parsed.ok) return true;
    const body = parsed.data;
    const auth = await getAuthUserAsync(req);
    const token = body.token || (req.headers['x-mahi-token'] as string);
    const userId = auth?.userId || (token ? verifyAccessToken(token)?.userId : null);
    if (!userId) {
      sendJSON(res, 401, { success: false, error: 'Unauthorized' });
      return true;
    }
    const hwid = body.hwid || '';
    const legacyHwid = body.legacyHwid || body.legacyDeviceId || undefined;
    if (hwid) {
      await registerOrUpdateDeviceAsync({
        userId,
        deviceId: hwid,
        legacyDeviceId: legacyHwid,
        deviceName: body.deviceName || 'Windows Desktop',
        ipAddress: clientIp,
      });
    }
    sendJSON(res, 200, { success: true, message: 'Device rebound successfully' });
    return true;
  }

  if (routePath === '/api/v1/commercial/demo-request' && method === 'POST') {
    const rawBody = await parseBody(req);
    const parsed = validateStrictBody(DemoRequestSchema, rawBody, res);
    if (!parsed.ok) return true;
    const result = await createDemoRequestAsync(parsed.data as unknown as Parameters<typeof createDemoRequestAsync>[0]);
    sendJSON(res, result.success ? 201 : 400, result);
    return true;
  }

  if (routePath === '/api/v1/funnel/track' && method === 'POST') {
    const rawBody = await parseBody(req);
    const parsed = validateStrictBody(FunnelTrackSchema, rawBody, res);
    if (!parsed.ok) return true;
    const result = await recordFunnelEventAsync({
      ...(parsed.data as unknown as Parameters<typeof recordFunnelEventAsync>[0]),
      ipAddress: clientIp,
    });
    sendJSON(res, result.success ? 200 : 400, result);
    return true;
  }

  if (routePath === '/api/v1/telemetry/error' && method === 'POST') {
    const rawBody = await parseBody(req);
    const parsed = validateStrictBody(TelemetryErrorReportSchema, rawBody, res);
    if (!parsed.ok) return true;
    try {
      const record = await recordErrorTelemetryAsync(parsed.data as TelemetryIngestInput);
      sendJSON(res, 202, {
        success: true,
        data: {
          id: record.id,
          stackHash: record.stackHash,
          count: record.count,
          firstSeenAt: record.firstSeenAt,
          lastSeenAt: record.lastSeenAt,
          sentryForwarded: record.sentryForwarded,
        },
      });
    } catch (err: unknown) {
      sendSafeError(res, err, { fallbackStatus: 500 });
    }
    return true;
  }

  if ((pathname === '/api/v1/me/license' || routePath === '/api/v1/me/license') && method === 'GET') {
    const auth = await getAuthUserAsync(req);
    if (!auth) {
      sendJSON(res, 401, { success: false, error: 'Unauthorized. Bearer token required.' });
      return true;
    }

    const pg = resolvePgClient(
      ['licenses', 'license_devices', 'commercial_subscriptions', 'auth_users'],
      'ClientEntitlementRoutes'
    );

    if (pg) {
      const userLicenses = await pg.licenses.findMany({
        where: { account_id: auth.userId },
        orderBy: { created_at: 'desc' },
      });
      const sorted = [...userLicenses].sort((a, b) => {
        const aRank = a.status === 'ACTIVE' ? 0 : 1;
        const bRank = b.status === 'ACTIVE' ? 0 : 1;
        return aRank - bRank;
      });
      const row = sorted[0];
      if (!row) {
        sendJSON(res, 404, { success: false, error: 'NO_LICENSE' });
        return true;
      }

      const devicesCount = await pg.license_devices.count({
        where: { license_id: row.id, status: 'ACTIVE' },
      });

      const evaluatedStatus = evaluateServerStatus(row.status as LicenseStatus, row.expires_at, row.revoked_at);
      if (evaluatedStatus !== row.status) {
        try {
          await pg.licenses.update({
            where: { id: row.id },
            data: { status: evaluatedStatus },
          });
        } catch (err) {
          log.warn('Failed updating evaluated license status in PostgreSQL', {
            licenseId: row.id,
            evaluatedStatus,
            err: err instanceof Error ? err.message : String(err),
          });
        }
      }

      let planId = '';
      if (row.notes) {
        const match = row.notes.match(/Plan:\s*([^\s|]+)/i);
        if (match) planId = match[1];
      }
      if (!planId) {
        const subRow = await pg.commercial_subscriptions.findFirst({
          where: { user_id: auth.userId },
          orderBy: { created_at: 'desc' },
          select: { plan_id: true },
        });
        if (subRow?.plan_id) planId = subRow.plan_id;
        else {
          const u = await pg.auth_users.findUnique({
            where: { id: auth.userId },
            select: { plan_id: true },
          });
          if (u?.plan_id) planId = u.plan_id;
        }
      }
      if (!planId) planId = 'free';

      const plan = getCommercialPlanById(planId);
      const planName = plan ? plan.name : planId;

      sendJSON(res, 200, {
        success: true,
        data: {
          hasLicense: true,
          keyMasked: row.key_masked,
          planId,
          planName,
          status: evaluatedStatus,
          deviceLimit: row.max_devices || 1,
          devicesUsed: devicesCount,
          validUntil: row.expires_at || null,
          createdAt: row.created_at || null,
        },
      });
      return true;
    }

    const db = getDatabase();
    // Scope strictly to auth.userId — never accept a userId query parameter (prevent IDOR)
    const row = db.prepare(`
      SELECT * FROM licenses 
      WHERE account_id = ? 
      ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END, created_at DESC 
      LIMIT 1
    `).get(auth.userId) as SqliteLicenseRow | undefined;

    if (!row) {
      sendJSON(res, 404, { success: false, error: 'NO_LICENSE' });
      return true;
    }

    const devicesCount = (db.prepare(
      "SELECT COUNT(*) as count FROM license_devices WHERE license_id = ? AND status = 'ACTIVE'"
    ).get(row.id) as CountRow | undefined)?.count || 0;

    const evaluatedStatus = evaluateServerStatus(row.status as LicenseStatus, row.expires_at, row.revoked_at);
    if (evaluatedStatus !== row.status) {
      try {
        db.prepare('UPDATE licenses SET status = ? WHERE id = ?').run(evaluatedStatus, row.id);
      } catch (err) {
        log.warn('Failed updating evaluated license status in SQLite', {
          licenseId: row.id,
          evaluatedStatus,
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Resolve planId and planName
    let planId = '';
    if (row.notes) {
      const match = row.notes.match(/Plan:\s*([^\s|]+)/i);
      if (match) planId = match[1];
    }
    if (!planId) {
      const subRow = db.prepare('SELECT plan_id FROM commercial_subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1').get(auth.userId) as PlanIdRow | undefined;
      if (subRow?.plan_id) planId = subRow.plan_id;
      else {
        const u = db.prepare('SELECT plan_id FROM auth_users WHERE id = ?').get(auth.userId) as PlanIdRow | undefined;
        if (u?.plan_id) planId = u.plan_id;
      }
    }
    if (!planId) planId = 'free';

    const plan = getCommercialPlanById(planId);
    const planName = plan ? plan.name : planId;

    sendJSON(res, 200, {
      success: true,
      data: {
        hasLicense: true,
        keyMasked: row.key_masked,
        planId,
        planName,
        status: evaluatedStatus,
        deviceLimit: row.max_devices || 1,
        devicesUsed: devicesCount,
        validUntil: row.expires_at || null,
        createdAt: row.created_at || null,
      },
    });
    return true;
  }

  if (pathname === '/api/v1/entitlements/check' && method === 'GET') {
    const auth = await getAuthUserAsync(req);
    if (!auth) {
      sendJSON(res, 401, { success: false, error: 'Unauthorized. Bearer token required.' });
      return true;
    }
    const deviceId = parsedUrl.searchParams.get('deviceId') || undefined;
    const deviceName = parsedUrl.searchParams.get('deviceName') || undefined;
    const legacyDeviceId = parsedUrl.searchParams.get('legacyDeviceId') || undefined;
    const entitlements = await evaluateUserEntitlementsAsync(auth.userId, deviceId, deviceName, legacyDeviceId);
    sendJSON(res, 200, { success: true, data: entitlements });
    return true;
  }

  if (pathname === '/api/v1/entitlements/activate-key' && method === 'POST') {
    const auth = await getAuthUserAsync(req);
    if (!auth) {
      sendJSON(res, 401, { success: false, error: 'Unauthorized. Bearer token required.' });
      return true;
    }
    if (await rejectIfEmergencyFrozen(res, 'license_activation')) return true;
    const rawBody = await parseBody(req);
    const parsed = validateStrictBody(ActivateLicenseKeySchema, rawBody, res);
    if (!parsed.ok) return true;
    const body = parsed.data;
    const result = await activateCommercialLicenseForUserAsync(auth.userId, body.licenseKey, body.deviceId, body.deviceName);
    sendJSON(res, result.success ? 200 : 400, result);
    return true;
  }

  // -------------------------------------------------------------
  // 3. USER DEVICES (Authenticated)
  // -------------------------------------------------------------
  if (pathname === '/api/v1/devices/my-devices' && method === 'GET') {
    const auth = await getAuthUserAsync(req);
    if (!auth) {
      sendJSON(res, 401, { success: false, error: 'Unauthorized. Bearer token required.' });
      return true;
    }
    const devices = await getUserDevicesAsync(auth.userId);
    sendJSON(res, 200, { success: true, data: devices });
    return true;
  }

  if (pathname === '/api/v1/devices/revoke' && method === 'POST') {
    const auth = await getAuthUserAsync(req);
    if (!auth) {
      sendJSON(res, 401, { success: false, error: 'Unauthorized. Bearer token required.' });
      return true;
    }
    const rawBody = await parseBody(req);
    const parsed = validateStrictBody(RevokeDeviceSchema, rawBody, res);
    if (!parsed.ok) return true;
    const ok = await revokeCommercialDeviceAsync(parsed.data.deviceId, { id: auth.userId, name: auth.email, role: auth.role }, auth.userId);
    sendJSON(res, 200, { success: ok });
    return true;
  }

  // -------------------------------------------------------------
  // 4. PLANS & PRICING (Public)
  // -------------------------------------------------------------
  if (pathname === '/api/v1/plans' && method === 'GET') {
    await syncCommercialPlansWithPostgresAsync();
    const plans = getCommercialPlans();
    sendJSON(res, 200, { success: true, data: plans });
    return true;
  }

  if ((pathname === '/api/v1/pricing/catalog' || pathname === '/api/v1/plans/catalog') && method === 'GET') {
    try {
      const catalog = await buildPlanCatalogAsync();
      sendJSON(res, 200, { success: true, data: catalog });
    } catch (err: unknown) {
      sendSafeError(res, err, { fallbackStatus: 500 });
    }
    return true;
  }

  // -------------------------------------------------------------
  // 5. SOFTWARE VERSIONS & COMPATIBILITY
  // -------------------------------------------------------------
  if (
    (routePath === '/api/v1/account/review-claim/status' || routePath === '/v1/account/review-claim/status') &&
    method === 'GET'
  ) {
    const auth = await getAuthUserAsync(req);
    if (!auth) {
      sendJSON(res, 401, { success: false, error: 'Unauthorized. Bearer token required.' });
      return true;
    }
    try {
      const status = await getReviewClaimStatusForUser(auth.userId);
      sendJSON(res, 200, status);
    } catch (err: unknown) {
      sendSafeError(res, err, { fallbackStatus: 400 });
    }
    return true;
  }

  if (
    (routePath === '/api/v1/account/review-claim' || routePath === '/v1/account/review-claim') &&
    method === 'POST'
  ) {
    const auth = await getAuthUserAsync(req);
    if (!auth) {
      sendJSON(res, 401, { success: false, error: 'Unauthorized. Bearer token required.' });
      return true;
    }
    const rawBody = await parseBody(req);
    const parsed = validateStrictBody(ReviewClaimSubmitSchema, rawBody, res);
    if (!parsed.ok) return true;
    try {
      const result = await submitReviewClaim(
        auth.userId,
        {
          platform: parsed.data.platform,
          reviewerNameOrUrl: parsed.data.reviewerNameOrUrl,
        },
        { ipAddress: clientIp }
      );
      sendJSON(res, result.resubmitted ? 200 : 201, {
        success: true,
        claim: result.claim,
        resubmitted: result.resubmitted,
        message: result.resubmitted
          ? 'Review claim updated and resubmitted for verification.'
          : 'Review claim submitted! Your reward will be credited once verified by our team.',
      });
    } catch (err: unknown) {
      sendSafeError(res, err, { fallbackStatus: 400 });
    }
    return true;
  }

  if (pathname === '/api/v1/updates/check' && method === 'GET') {
    const clientVersion = parsedUrl.searchParams.get('clientVersion') || '1.0.0';
    const status = await checkVersionCompatibilityAsync(clientVersion);
    sendJSON(res, 200, { success: true, data: status });
    return true;
  }

  return false;
}
