import crypto from 'node:crypto';
import type http from 'node:http';
import type { PrismaClient } from '@prisma/client';
import { sendJSON, parseBody } from '../router-shared.js';
import { validateStrictBody } from '../../../utils/app-error.js';
import {
  OwnerVerifySchema,
  OwnerSetupSchema,
  OwnerGrantSchema,
  OwnerPlanMutationSchema,
  OwnerUserMutationSchema,
  OwnerKillSwitchSchema,
} from '../../validation/commercial-schemas.js';
import { calculateExpiryDate, generateLicenseKey, revokeLicense } from '../../../../04_LICENSING/license-engine.js';
import type { LicenseDurationType } from '../../../../10_CONFIG/shared/types/license.js';
import {
  isOwnerConfigured,
  verifyOwnerTotp,
  beginOwnerTotpSetup,
  confirmOwnerTotpSetup,
  createOwnerSessionAsync,
  isOwnerSessionAsync,
  revokeOwnerSessionAsync,
  OWNER_SESSION_TTL_MS,
  checkOwnerVerifyRateLimitAsync,
  recordFailedOwnerVerifyAttemptAsync,
  recordSuccessfulOwnerVerifyAttemptAsync,
} from '../../../services/owner-totp-service.js';
import {
  getEmergencyKillSwitchStateAsync,
  setEmergencyKillSwitchAsync,
  rejectIfEmergencyFrozen,
} from '../../../services/kill-switch-service.js';
import { getDatabase } from '../../../../06_DATABASE/connection.js';
import { isPostgresConfigured } from '../../../../06_DATABASE/central-repository.js';
import { getPrismaClient, isStrictProductionPostgres } from '../../../../06_DATABASE/prisma-client.js';
import { ensurePgCommercialMirror, syncCommercialMirrorFromAuthSqlite } from '../../../../05_AUTH/user-model-unifier.js';
import { resolveCommercialPlan } from '../../payment-service.js';
import {
  type AdminResolvedUser,
  type AdminRouteContext,
  requireAdminAccess,
  getOwnerSessionCookie,
  requireOwnerSession,
  recordOwnerActionAudit,
  resolveOwnerTargetOrRespond,
  resolveTrustedClientIp,
} from './admin-shared.js';
import { createLogger } from '../../../utils/logger.js';

const log = createLogger('owner-console-routes');

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function hasPgModels(prisma: Partial<PrismaClient> | null, ...keys: Array<keyof PrismaClient>): prisma is PrismaClient {
  if (!prisma) return false;
  return keys.every((key) => Boolean(prisma[key]));
}

interface SqliteLicenseIdRow {
  id: string;
}

async function syncCommercialUserPlanPg(
  prisma: Partial<PrismaClient>,
  _targetUser: AdminResolvedUser,
  userId: string,
  planId: string,
  now: string,
  label: string
): Promise<void> {
  try {
    const commUser = await ensurePgCommercialMirror(prisma, userId);
    if (commUser && typeof prisma.commercial_users?.update === 'function') {
      await prisma.commercial_users.update({
        where: { id: userId },
        data: { plan_id: planId, updated_at: now },
      });
    }
  } catch (err: unknown) {
    log.warn(`[OwnerService] commercial_users ${label} skipped/warn:`, errMsg(err));
  }
}

async function syncCommercialUserStatusPg(
  prisma: Partial<PrismaClient>,
  userId: string,
  status: string,
  now: string,
  label: string
): Promise<void> {
  try {
    if (typeof prisma.commercial_users?.findFirst !== 'function') return;
    const commUser = await prisma.commercial_users.findFirst({ where: { id: userId } });
    if (commUser) {
      await prisma.commercial_users.update({ where: { id: userId }, data: { status, updated_at: now } });
    }
  } catch (err: unknown) {
    log.warn(`[OwnerService] commercial_users ${label} status update skipped/warn:`, errMsg(err));
  }
}

async function deactivateUserDevicesPg(prisma: Partial<PrismaClient>, userId: string): Promise<void> {
  try {
    if (typeof prisma.licenses?.findMany !== 'function') return;
    const userLicenses = await prisma.licenses.findMany({ where: { account_id: userId }, select: { id: true } });
    const licIds = userLicenses.map((l) => l.id);
    if (licIds.length > 0 && typeof prisma.license_devices?.updateMany === 'function') {
      await prisma.license_devices.updateMany({
        where: { license_id: { in: licIds }, status: 'ACTIVE' },
        data: { status: 'DEACTIVATED' },
      });
    }
  } catch (err: unknown) {
    log.warn('[OwnerService] license_devices deactivation skipped/warn:', errMsg(err));
  }
}

function buildOwnerSessionCookieHeader(req: http.IncomingMessage, sessionToken: string, maxAgeSeconds: number): string {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  const host = String(req.headers.host || '').toLowerCase();
  const isEncryptedSocket = Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
  const isLoopbackHttp =
    !isEncryptedSocket &&
    !proto.includes('https') &&
    (host.startsWith('127.0.0.1') || host.startsWith('localhost'));
  const securePart = !isLoopbackHttp ? '; Secure' : '';
  return `owner_session=${sessionToken}; HttpOnly; SameSite=Strict${securePart}; Path=/; Max-Age=${maxAgeSeconds}`;
}

/** Handles TOTP-gated Owner console routes including kill switch, grants, plans, and bans. */
export async function handleOwnerConsoleRoutes(ctx: AdminRouteContext): Promise<boolean> {
  const { req, res, pathname, method } = ctx;
  if (!pathname.startsWith('/api/v1/admin/owner/')) return false;

  if (pathname === '/api/v1/admin/owner/session' && method === 'GET') {
    const adminGate = await requireAdminAccess(req, res, undefined, { hideUnauthenticated: true });
    if (!adminGate.ok) return true;
    const configured = isOwnerConfigured();
    const cookieToken = getOwnerSessionCookie(req);
    const authenticated = configured && cookieToken ? await isOwnerSessionAsync(cookieToken) : false;
    sendJSON(res, 200, {
      success: true,
      configured,
      authenticated,
      ttlSeconds: Math.floor(OWNER_SESSION_TTL_MS / 1000),
    });
    return true;
  }

  if (pathname === '/api/v1/admin/owner/setup' && method === 'POST') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody, { hideUnauthenticated: true });
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(OwnerSetupSchema, rawBody, res);
    if (!parsed.ok) return true;
    if (isOwnerConfigured()) {
      sendJSON(res, 409, { success: false, error: 'Owner TOTP is already configured on this server.' });
      return true;
    }
    const body = parsed.data;
    const rawCode = body?.code !== undefined && body?.code !== null ? String(body.code).trim() : '';
    if (body?.step === 'confirm' || rawCode) {
      const confirmed = confirmOwnerTotpSetup(rawCode);
      if (!confirmed.ok) {
        sendJSON(res, 400, { success: false, error: confirmed.error });
        return true;
      }
      const sessionToken = await createOwnerSessionAsync();
      res.setHeader('Set-Cookie', buildOwnerSessionCookieHeader(req, sessionToken, 1800));
      sendJSON(res, 200, {
        success: true,
        configured: true,
        authenticated: true,
        envLine: confirmed.envLine,
      });
      return true;
    }

    const setup = beginOwnerTotpSetup();
    sendJSON(res, 200, { success: true, configured: false, ...setup });
    return true;
  }

  if (
    (pathname === '/api/v1/admin/owner/verify' || pathname === '/api/v1/admin/owner/verify-totp') &&
    method === 'POST'
  ) {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody, { hideUnauthenticated: true });
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(OwnerVerifySchema, rawBody, res);
    if (!parsed.ok) return true;
    const body = parsed.data;
    if (!isOwnerConfigured()) {
      sendJSON(res, 503, { success: false, error: 'Owner console not configured.' });
      return true;
    }
    const clientIp = resolveTrustedClientIp(req);
    if (!(await checkOwnerVerifyRateLimitAsync(clientIp))) {
      sendJSON(res, 429, { success: false, error: 'Too many failed verification attempts. Please try again later.' });
      return true;
    }
    const code = body?.code !== undefined && body?.code !== null ? String(body.code).trim() : '';
    if (!code || !verifyOwnerTotp(code)) {
      await recordFailedOwnerVerifyAttemptAsync(clientIp);
      sendJSON(res, 401, { success: false, error: 'Invalid or expired code' });
      return true;
    }

    await recordSuccessfulOwnerVerifyAttemptAsync(clientIp);
    const sessionToken = await createOwnerSessionAsync();
    res.setHeader('Set-Cookie', buildOwnerSessionCookieHeader(req, sessionToken, 1800));
    sendJSON(res, 200, { success: true });
    return true;
  }

  if (pathname === '/api/v1/admin/owner/logout' && method === 'POST') {
    const adminGate = await requireAdminAccess(req, res, undefined, { hideUnauthenticated: true });
    if (!adminGate.ok) return true;
    const cookieToken = getOwnerSessionCookie(req);
    if (cookieToken) {
      await revokeOwnerSessionAsync(cookieToken);
    }
    res.setHeader('Set-Cookie', buildOwnerSessionCookieHeader(req, '', 0));
    res.writeHead(204);
    res.end();
    return true;
  }

  if (pathname === '/api/v1/admin/owner/kill-switch' && method === 'GET') {
    const adminGate = await requireAdminAccess(req, res, undefined, { hideUnauthenticated: true });
    if (!adminGate.ok) return true;
    if (!(await requireOwnerSession(req, res))) return true;
    const state = await getEmergencyKillSwitchStateAsync();
    sendJSON(res, 200, { success: true, ...state });
    return true;
  }

  if (pathname === '/api/v1/admin/owner/kill-switch' && method === 'POST') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody, { hideUnauthenticated: true });
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(OwnerKillSwitchSchema, rawBody, res);
    if (!parsed.ok) return true;
    const body = parsed.data;
    if (!(await requireOwnerSession(req, res))) return true;

    const state = await setEmergencyKillSwitchAsync({
      enabled: body.enabled,
      reason: body.reason,
      updatedBy: adminGate.actor.id || adminGate.actor.name || 'OWNER',
    });

    await recordOwnerActionAudit({
      action: body.enabled ? 'OWNER_KILL_SWITCH_ENABLED' : 'OWNER_KILL_SWITCH_DISABLED',
      targetType: 'SYSTEM',
      targetId: 'emergency_kill_switch',
      details: {
        enabled: state.enabled,
        dbEnabled: state.dbEnabled,
        envOverride: state.envOverride,
        reason: body.reason,
        ip: ctx.clientIp,
      },
      ip: ctx.clientIp,
    });

    sendJSON(res, 200, { success: true, ...state });
    return true;
  }

  if (pathname === '/api/v1/admin/owner/grant' && method === 'POST') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody, { hideUnauthenticated: true });
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(OwnerGrantSchema, rawBody, res);
    if (!parsed.ok) return true;
    const body = parsed.data;
    if (!(await requireOwnerSession(req, res))) return true;
    if (await rejectIfEmergencyFrozen(res, 'owner_license_grant')) return true;

    const clientIp = resolveTrustedClientIp(req);
    const resolved = await resolveOwnerTargetOrRespond(res, body?.userId, 'grant');
    if (!resolved.ok) return true;
    const { user: targetUser, userId } = resolved;

    const targetPlan = resolveCommercialPlan(body?.planId ? String(body.planId).trim() : '');
    if (!targetPlan) {
      sendJSON(res, 400, { success: false, error: 'PLAN_NOT_FOUND' });
      return true;
    }

    const durationType = (body?.durationType || '30_DAYS') as LicenseDurationType;
    const now = new Date().toISOString();
    const expiresAt = calculateExpiryDate(durationType, now, body?.customExpiresAt);
    const maxDevices = targetPlan.limits?.maxDevices && targetPlan.limits.maxDevices > 0 ? targetPlan.limits.maxDevices : 1;
    const grantBillingCycle =
      durationType === '1_YEAR'
        ? 'ANNUAL'
        : durationType === '180_DAYS'
          ? 'SEMI_ANNUAL'
          : durationType === '90_DAYS'
            ? 'QUARTERLY'
            : 'MONTHLY';
    const customerName = (targetUser.name || targetUser.email || userId).trim();
    const notes = `Admin-granted | Plan: ${targetPlan.id}${body?.reason ? ` | Reason: ${body.reason}` : ''}`;

    const { rawKey, keyHash, keyMasked } = generateLicenseKey();
    const licenseId = crypto.randomUUID();
    const prisma = isPostgresConfigured() ? (getPrismaClient() as Partial<PrismaClient> | null) : null;
    let planSyncFailed = false;

    if (hasPgModels(prisma, 'licenses', 'auth_users')) {
      try {
        await prisma.licenses.create({
          data: {
            id: licenseId,
            license_key_hash: keyHash,
            key_masked: keyMasked,
            customer_name: customerName,
            account_id: userId,
            status: 'ACTIVE',
            duration_type: durationType,
            max_devices: maxDevices,
            starts_at: now,
            expires_at: expiresAt,
            created_at: now,
            created_by: 'OWNER',
            revoked_at: null,
            last_validation_at: null,
            notes,
          },
        });
      } catch (err: unknown) {
        log.error('[OwnerService][CRITICAL] Postgres license create failed:', errMsg(err));
        sendJSON(res, 500, { success: false, error: 'Failed to create license in database' });
        return true;
      }

      try {
        await prisma.auth_users.update({
          where: { id: userId },
          data: { plan_id: targetPlan.id, profile_quota: targetPlan.limits?.maxProfiles, updated_at: now },
        });
      } catch (err: unknown) {
        log.error('[OwnerService][CRITICAL] PG plan sync error', errMsg(err));
        planSyncFailed = true;
      }

      await syncCommercialUserPlanPg(prisma, targetUser, userId, targetPlan.id, now, 'plan sync');

      try {
        const partialPrisma = prisma as Partial<PrismaClient>;
        if (typeof partialPrisma.commercial_subscriptions?.create === 'function') {
          await partialPrisma.commercial_subscriptions.create({
            data: {
              id: `sub_${crypto.randomUUID()}`,
              user_id: userId,
              plan_id: targetPlan.id,
              license_id: licenseId,
              status: 'ACTIVE',
              billing_cycle: grantBillingCycle,
              starts_at: now,
              expires_at: expiresAt,
              payment_provider: 'OWNER_GRANT',
              created_at: now,
            },
          });
        }
      } catch (err: unknown) {
        log.warn('[OwnerService] commercial_subscriptions grant sync skipped/warn:', errMsg(err));
      }
    } else {
      try {
        const db = getDatabase();
        db.prepare(`
          INSERT INTO licenses (
            id, license_key_hash, key_masked, customer_name, account_id,
            status, duration_type, max_devices, starts_at, expires_at,
            created_at, created_by, revoked_at, last_validation_at, notes
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          licenseId,
          keyHash,
          keyMasked,
          customerName,
          userId,
          'ACTIVE',
          durationType,
          maxDevices,
          now,
          expiresAt,
          now,
          'OWNER',
          null,
          null,
          notes
        );

        try {
          if (db.prepare('SELECT id FROM auth_users WHERE id = ?').get(userId)) {
            db.prepare('UPDATE auth_users SET plan_id = ?, updated_at = ? WHERE id = ?').run(targetPlan.id, now, userId);
          }
          syncCommercialMirrorFromAuthSqlite(db, userId);
        } catch (e: unknown) {
          log.error('[OwnerService][CRITICAL] SQLite plan sync error', errMsg(e));
          planSyncFailed = true;
        }

        try {
          db.prepare(`
            INSERT INTO commercial_subscriptions (
              id, user_id, plan_id, license_id, status, billing_cycle, starts_at, expires_at, payment_provider, created_at
            ) VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?, 'OWNER_GRANT', ?)
          `).run(
            `sub_${crypto.randomUUID()}`,
            userId,
            targetPlan.id,
            licenseId,
            grantBillingCycle,
            now,
            expiresAt,
            now
          );
        } catch (e: unknown) {
          log.warn('[OwnerService] SQLite subscription grant sync warn:', errMsg(e));
        }
      } catch (err: unknown) {
        log.error('[OwnerService][CRITICAL] SQLite license create failed:', errMsg(err));
        sendJSON(res, 500, { success: false, error: 'Failed to create license' });
        return true;
      }
    }

    await recordOwnerActionAudit({
      action: 'OWNER_GRANT_PREMIUM',
      targetType: 'LICENSE',
      targetId: licenseId,
      details: { target: userId, planId: targetPlan.id, licenseId, reason: body?.reason, ip: clientIp },
      ip: clientIp,
    });

    sendJSON(res, 200, {
      success: true,
      licenseId,
      keyMasked,
      rawKey,
      planId: targetPlan.id,
      planName: targetPlan.name,
      profileLimit: targetPlan.limits?.maxProfiles ?? 0,
      planSyncFailed,
    });
    return true;
  }

  if (pathname === '/api/v1/admin/owner/remove' && method === 'POST') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody, { hideUnauthenticated: true });
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(OwnerUserMutationSchema, rawBody, res);
    if (!parsed.ok) return true;
    const body = parsed.data;
    if (!(await requireOwnerSession(req, res))) return true;

    const clientIp = resolveTrustedClientIp(req);
    const resolved = await resolveOwnerTargetOrRespond(res, body?.userId, 'remove');
    if (!resolved.ok) return true;
    const { userId } = resolved;

    const reason = body?.reason || 'Revoked by owner';
    let revokedCount = 0;

    try {
      if (body?.licenseId) {
        if (await revokeLicense(String(body.licenseId).trim(), reason)) revokedCount++;
      } else {
        const prisma = isPostgresConfigured() ? (getPrismaClient() as Partial<PrismaClient> | null) : null;
        if (!hasPgModels(prisma, 'licenses') && isStrictProductionPostgres()) {
          throw new Error('PostgreSQL licenses model unavailable in strict Cloud Gateway mode.');
        }
        const userLicenses: SqliteLicenseIdRow[] = hasPgModels(prisma, 'licenses')
          ? await prisma.licenses.findMany({
              where: { account_id: userId, status: { in: ['ACTIVE', 'NOT_ACTIVATED', 'EXPIRED'] } },
              select: { id: true },
            })
          : (getDatabase()
              .prepare("SELECT id FROM licenses WHERE account_id = ? AND status IN ('ACTIVE', 'NOT_ACTIVATED', 'EXPIRED')")
              .all(userId) as unknown as SqliteLicenseIdRow[]);
        for (const lic of userLicenses) {
          if (await revokeLicense(lic.id, reason)) revokedCount++;
        }
      }
    } catch (err: unknown) {
      log.error('[OwnerService][CRITICAL] License revoke error during remove:', errMsg(err));
      sendJSON(res, 500, { success: false, error: 'Failed to revoke licenses' });
      return true;
    }

    const now = new Date().toISOString();
    let planSyncFailed = false;
    const prisma = isPostgresConfigured() ? (getPrismaClient() as Partial<PrismaClient> | null) : null;

    if (hasPgModels(prisma, 'auth_users')) {
      try {
        await prisma.auth_users.update({ where: { id: userId }, data: { plan_id: 'plan_free', updated_at: now } });
      } catch (err: unknown) {
        log.error('[OwnerService][CRITICAL] PG plan reset error', errMsg(err));
        planSyncFailed = true;
      }
      try {
        const partialPrisma = prisma as Partial<PrismaClient>;
        if (typeof partialPrisma.commercial_users?.findFirst === 'function') {
          const commUser = await partialPrisma.commercial_users.findFirst({ where: { id: userId } });
          if (commUser) {
            await partialPrisma.commercial_users.update({
              where: { id: userId },
              data: { plan_id: 'plan_free', updated_at: now },
            });
          }
        }
      } catch (err: unknown) {
        log.warn('[OwnerService] commercial_users plan reset skipped/warn:', errMsg(err));
      }
    } else {
      try {
        const db = getDatabase();
        db.prepare('UPDATE auth_users SET plan_id = ?, updated_at = ? WHERE id = ?').run('plan_free', now, userId);
        syncCommercialMirrorFromAuthSqlite(db, userId);
      } catch {
        planSyncFailed = true;
      }
    }

    await recordOwnerActionAudit({
      action: 'OWNER_REMOVE_PREMIUM',
      targetType: body?.licenseId ? 'LICENSE' : 'USER',
      targetId: body?.licenseId ? String(body.licenseId) : userId,
      details: { target: userId, licenseId: body?.licenseId, revokedCount, reason: body?.reason, ip: clientIp },
      ip: clientIp,
    });

    sendJSON(res, 200, { success: true, revokedCount, planSyncFailed });
    return true;
  }

  if (pathname === '/api/v1/admin/owner/set-plan' && method === 'POST') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody, { hideUnauthenticated: true });
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(OwnerPlanMutationSchema, rawBody, res);
    if (!parsed.ok) return true;
    const body = parsed.data;
    if (!(await requireOwnerSession(req, res))) return true;

    const clientIp = resolveTrustedClientIp(req);
    const resolved = await resolveOwnerTargetOrRespond(res, body?.userId, 'set-plan');
    if (!resolved.ok) return true;
    const { user: targetUser, userId } = resolved;

    const targetPlan = resolveCommercialPlan(body?.planId ? String(body.planId).trim() : '');
    if (!targetPlan) {
      sendJSON(res, 400, { success: false, error: 'PLAN_NOT_FOUND' });
      return true;
    }

    const fromPlan = targetUser.plan_id || 'unknown';
    const now = new Date().toISOString();
    const prisma = isPostgresConfigured() ? (getPrismaClient() as Partial<PrismaClient> | null) : null;
    const isPaidPlan = targetPlan.id !== 'plan_free' && targetPlan.id !== 'free';

    if (hasPgModels(prisma, 'auth_users')) {
      try {
        await prisma.auth_users.update({
          where: { id: userId },
          data: { plan_id: targetPlan.id, profile_quota: targetPlan.limits?.maxProfiles, updated_at: now },
        });
      } catch (err: unknown) {
        log.error('[OwnerService][CRITICAL] PG set-plan error', errMsg(err));
        sendJSON(res, 500, { success: false, error: 'Failed to update plan in database' });
        return true;
      }

      await syncCommercialUserPlanPg(prisma, targetUser, userId, targetPlan.id, now, 'set-plan');

      try {
        const partialPrisma = prisma as Partial<PrismaClient>;
        if (isPaidPlan && typeof partialPrisma.commercial_subscriptions?.create === 'function') {
          const expDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
          await partialPrisma.commercial_subscriptions.create({
            data: {
              id: `sub_${crypto.randomUUID()}`,
              user_id: userId,
              plan_id: targetPlan.id,
              status: 'ACTIVE',
              billing_cycle: 'MONTHLY',
              starts_at: now,
              expires_at: expDate,
              payment_provider: 'OWNER_SET_PLAN',
              created_at: now,
            },
          });
        } else if (!isPaidPlan && typeof partialPrisma.commercial_subscriptions?.updateMany === 'function') {
          await partialPrisma.commercial_subscriptions.updateMany({
            where: { user_id: userId, status: 'ACTIVE' },
            data: { status: 'CANCELLED' },
          });
        }
      } catch (err: unknown) {
        log.warn('[OwnerService] commercial_subscriptions set-plan sync skipped/warn:', errMsg(err));
      }
    } else {
      try {
        const db = getDatabase();
        db.prepare('UPDATE auth_users SET plan_id = ?, updated_at = ? WHERE id = ?').run(targetPlan.id, now, userId);
        syncCommercialMirrorFromAuthSqlite(db, userId);
        try {
          if (isPaidPlan) {
            const expDate = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
            db.prepare(`
              INSERT INTO commercial_subscriptions (
                id, user_id, plan_id, status, billing_cycle, starts_at, expires_at, payment_provider, created_at
              ) VALUES (?, ?, ?, 'ACTIVE', 'MONTHLY', ?, ?, 'OWNER_SET_PLAN', ?)
            `).run(`sub_${crypto.randomUUID()}`, userId, targetPlan.id, now, expDate, now);
          } else {
            db.prepare("UPDATE commercial_subscriptions SET status = 'CANCELLED' WHERE user_id = ? AND status = 'ACTIVE'").run(
              userId
            );
          }
        } catch (syncErr) {
          log.warn('Failed syncing SQLite subscription state during owner set-plan', {
            userId,
            err: errMsg(syncErr),
          });
        }
      } catch (err: unknown) {
        log.error('[OwnerService][CRITICAL] SQLite set-plan error', errMsg(err));
        sendJSON(res, 500, { success: false, error: 'Failed to update plan' });
        return true;
      }
    }

    await recordOwnerActionAudit({
      action: 'OWNER_PLAN_CHANGED',
      targetType: 'USER',
      targetId: userId,
      details: { target: userId, from: fromPlan, to: targetPlan.id, reason: body?.reason, ip: clientIp },
      ip: clientIp,
    });

    sendJSON(res, 200, { success: true, from: fromPlan, to: targetPlan.id });
    return true;
  }

  if ((pathname === '/api/v1/admin/owner/suspend' || pathname === '/api/v1/admin/owner/resume') && method === 'POST') {
    const isSuspend = pathname.endsWith('/suspend');
    const newStatus = isSuspend ? 'SUSPENDED' : 'ACTIVE';
    const auditAction = isSuspend ? 'OWNER_USER_SUSPENDED' : 'OWNER_USER_RESUMED';

    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody, { hideUnauthenticated: true });
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(OwnerUserMutationSchema, rawBody, res);
    if (!parsed.ok) return true;
    const body = parsed.data;
    if (!(await requireOwnerSession(req, res))) return true;

    const clientIp = resolveTrustedClientIp(req);
    const resolved = await resolveOwnerTargetOrRespond(res, body?.userId, 'status change');
    if (!resolved.ok) return true;
    const { userId } = resolved;

    const now = new Date().toISOString();
    const prisma = isPostgresConfigured() ? (getPrismaClient() as Partial<PrismaClient> | null) : null;

    if (hasPgModels(prisma, 'auth_users')) {
      try {
        await prisma.auth_users.update({ where: { id: userId }, data: { status: newStatus, updated_at: now } });
      } catch (err: unknown) {
        log.error('[OwnerService][CRITICAL] PG status update failed:', errMsg(err));
        sendJSON(res, 500, { success: false, error: 'Failed to update user status in database' });
        return true;
      }
      await syncCommercialUserStatusPg(prisma, userId, newStatus, now, 'suspend/resume');
      if (isSuspend) {
        await deactivateUserDevicesPg(prisma, userId);
      }
    } else {
      try {
        const db = getDatabase();
        db.prepare('UPDATE auth_users SET status = ?, updated_at = ? WHERE id = ?').run(newStatus, now, userId);
        syncCommercialMirrorFromAuthSqlite(db, userId);
        if (isSuspend) {
          try {
            db.prepare(`
              UPDATE license_devices SET status = 'DEACTIVATED'
              WHERE status = 'ACTIVE' AND license_id IN (SELECT id FROM licenses WHERE account_id = ?)
            `).run(userId);
          } catch (devErr) {
            log.warn('Failed deactivating license devices on suspend', {
              userId,
              err: errMsg(devErr),
            });
          }
        }
      } catch (err: unknown) {
        log.error('[OwnerService][CRITICAL] SQLite status update failed:', errMsg(err));
        sendJSON(res, 500, { success: false, error: 'Failed to update user status' });
        return true;
      }
    }

    await recordOwnerActionAudit({
      action: auditAction,
      targetType: 'USER',
      targetId: userId,
      details: { target: userId, status: newStatus, reason: body?.reason, ip: clientIp },
      ip: clientIp,
    });

    sendJSON(res, 200, { success: true, status: newStatus });
    return true;
  }

  if (pathname === '/api/v1/admin/owner/ban' && method === 'POST') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody, { hideUnauthenticated: true });
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(OwnerUserMutationSchema, rawBody, res);
    if (!parsed.ok) return true;
    const body = parsed.data;
    if (!(await requireOwnerSession(req, res))) return true;

    const clientIp = resolveTrustedClientIp(req);
    const resolved = await resolveOwnerTargetOrRespond(res, body?.userId, 'ban');
    if (!resolved.ok) return true;
    const { userId } = resolved;

    const now = new Date().toISOString();
    const reason = body?.reason || 'User banned by owner';
    let revokedCount = 0;
    const prisma = isPostgresConfigured() ? (getPrismaClient() as Partial<PrismaClient> | null) : null;

    if (hasPgModels(prisma, 'auth_users')) {
      try {
        await prisma.auth_users.update({ where: { id: userId }, data: { status: 'BANNED', updated_at: now } });
      } catch (err: unknown) {
        log.error('[OwnerService][CRITICAL] PG ban status update failed:', errMsg(err));
        sendJSON(res, 500, { success: false, error: 'Failed to ban user in database' });
        return true;
      }
      await syncCommercialUserStatusPg(prisma, userId, 'BANNED', now, 'ban');
      try {
        if (typeof (prisma as Partial<PrismaClient>).licenses?.findMany === 'function') {
          const userLicenses = await prisma.licenses.findMany({
            where: { account_id: userId, status: { in: ['ACTIVE', 'NOT_ACTIVATED', 'EXPIRED'] } },
            select: { id: true },
          });
          for (const lic of userLicenses) {
            if (await revokeLicense(lic.id, reason)) revokedCount++;
          }
        }
      } catch (err: unknown) {
        log.error('[OwnerService][CRITICAL] Mass license revoke failed on ban:', errMsg(err));
      }
      await deactivateUserDevicesPg(prisma, userId);
    } else {
      try {
        const db = getDatabase();
        db.prepare('UPDATE auth_users SET status = ?, updated_at = ? WHERE id = ?').run('BANNED', now, userId);
        syncCommercialMirrorFromAuthSqlite(db, userId);
        const userLicenses = db
          .prepare("SELECT id FROM licenses WHERE account_id = ? AND status IN ('ACTIVE', 'NOT_ACTIVATED', 'EXPIRED')")
          .all(userId) as unknown as SqliteLicenseIdRow[];
        for (const lic of userLicenses) {
          if (await revokeLicense(lic.id, reason)) revokedCount++;
        }
        try {
          db.prepare(`
            UPDATE license_devices SET status = 'DEACTIVATED'
            WHERE status = 'ACTIVE' AND license_id IN (SELECT id FROM licenses WHERE account_id = ?)
          `).run(userId);
        } catch (devErr) {
          log.warn('Failed deactivating license devices on ban', {
            userId,
            err: errMsg(devErr),
          });
        }
      } catch (err: unknown) {
        log.error('[OwnerService][CRITICAL] SQLite ban failed:', errMsg(err));
        sendJSON(res, 500, { success: false, error: 'Failed to ban user' });
        return true;
      }
    }

    await recordOwnerActionAudit({
      action: 'OWNER_USER_BANNED',
      targetType: 'USER',
      targetId: userId,
      details: { target: userId, status: 'BANNED', revokedCount, reason: body?.reason, ip: clientIp },
      ip: clientIp,
    });

    sendJSON(res, 200, { success: true, status: 'BANNED', revokedCount });
    return true;
  }

  if (pathname === '/api/v1/admin/owner/unban' && method === 'POST') {
    const rawBody = await parseBody(req);
    const adminGate = await requireAdminAccess(req, res, rawBody, { hideUnauthenticated: true });
    if (!adminGate.ok) return true;
    const parsed = validateStrictBody(OwnerUserMutationSchema, rawBody, res);
    if (!parsed.ok) return true;
    const body = parsed.data;
    if (!(await requireOwnerSession(req, res))) return true;

    const clientIp = resolveTrustedClientIp(req);
    const resolved = await resolveOwnerTargetOrRespond(res, body?.userId, 'unban');
    if (!resolved.ok) return true;
    const { userId } = resolved;

    const now = new Date().toISOString();
    const prisma = isPostgresConfigured() ? (getPrismaClient() as Partial<PrismaClient> | null) : null;

    if (hasPgModels(prisma, 'auth_users')) {
      try {
        await prisma.auth_users.update({ where: { id: userId }, data: { status: 'ACTIVE', updated_at: now } });
      } catch (err: unknown) {
        log.error('[OwnerService][CRITICAL] PG unban failed:', errMsg(err));
        sendJSON(res, 500, { success: false, error: 'Failed to unban user in database' });
        return true;
      }
      await syncCommercialUserStatusPg(prisma, userId, 'ACTIVE', now, 'unban');
    } else {
      try {
        const db = getDatabase();
        db.prepare('UPDATE auth_users SET status = ?, updated_at = ? WHERE id = ?').run('ACTIVE', now, userId);
        syncCommercialMirrorFromAuthSqlite(db, userId);
      } catch (err: unknown) {
        log.error('[OwnerService][CRITICAL] SQLite unban failed:', errMsg(err));
        sendJSON(res, 500, { success: false, error: 'Failed to unban user' });
        return true;
      }
    }

    await recordOwnerActionAudit({
      action: 'OWNER_USER_UNBANNED',
      targetType: 'USER',
      targetId: userId,
      details: { target: userId, status: 'ACTIVE', reason: body?.reason, ip: clientIp },
      ip: clientIp,
    });

    sendJSON(res, 200, {
      success: true,
      status: 'ACTIVE',
      note: 'Account unbanned. Existing licenses remain revoked; re-grant is required if access is desired.',
    });
    return true;
  }

  return false;
}
