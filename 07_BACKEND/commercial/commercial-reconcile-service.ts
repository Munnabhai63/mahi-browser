/**
 * MAHI Browser — Commercial Subscription Reconcile Service
 * P0 Remediation: Authority is commercial_subscriptions.
 *
 * Reconciles user plan and profile quota on login:
 * - Only upgrades or matches plan.
 * - NEVER downgrades an active subscription to a lower plan.
 * - If subscription is expired, resets to plan_free with warning log.
 * - In-memory Set loop guard prevents concurrent reconciliation runs on the same user.
 */

import { getDatabase } from '../../06_DATABASE/connection.js';
import { isPostgresConfigured, getCentralRepository } from '../../06_DATABASE/central-repository.js';
import { resolvePgClient } from '../../06_DATABASE/prisma-client.js';
import { ensurePgCommercialMirror, syncCommercialMirrorFromAuthSqlite } from '../../05_AUTH/user-model-unifier.js';
import { CANONICAL_PLAN_CATALOG, legacyPlanIdToCanonical } from './canonical-plan-catalog.js';
import { getCommercialPlanById } from './commercial-plan-service.js';
import { fetchActivePgEntitlementAsync } from './pg-entitlement-resolver.js';
import { createLogger } from '../utils/logger.js';
const log = createLogger('commercial-reconcile-service');

interface SqliteSubscriptionRow {
  id: string;
  plan_id: string;
  status: string;
  expires_at: string | null;
}

interface SqliteAuthPlanRow {
  plan_id: string | null;
}

function getReconcileErrMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const inFlightReconciliations = new Set<string>();

export function getPlanRank(planId: string | null | undefined): number {
  if (!planId) return 0;
  const canonicalId = legacyPlanIdToCanonical(planId);
  if (canonicalId && CANONICAL_PLAN_CATALOG[canonicalId]) {
    return CANONICAL_PLAN_CATALOG[canonicalId].tierRank;
  }
  if (planId === 'plan_free' || planId === 'free') return 0;
  if (planId.includes('starter') || planId === 'plan_starter') return 25;
  if (planId.includes('pro') || planId === 'plan_pro') return 100;
  if (planId.includes('growth') || planId.includes('business')) return 200;
  if (planId.includes('ultimate') || planId.includes('enterprise')) return 1000;
  return 10;
}

export function getProfileQuotaForPlan(planId: string): number {
  const plan = getCommercialPlanById(planId);
  if (plan?.limits?.maxProfiles && typeof plan.limits.maxProfiles === 'number') {
    return plan.limits.maxProfiles;
  }
  const canonicalId = legacyPlanIdToCanonical(planId);
  if (canonicalId && CANONICAL_PLAN_CATALOG[canonicalId]) {
    return CANONICAL_PLAN_CATALOG[canonicalId].profileLimit;
  }
  if (planId.includes('enterprise')) return 500;
  if (planId.includes('business')) return 100;
  if (planId.includes('pro')) return 50;
  if (planId.includes('starter')) return 25;
  return 10;
}

export async function reconcileUserPlanOnLogin(
  userId: string
): Promise<{ reconciled: boolean; planId?: string }> {
  if (!userId) {
    return { reconciled: false };
  }

  if (inFlightReconciliations.has(userId)) {
    return { reconciled: false };
  }

  inFlightReconciliations.add(userId);
  try {
    const pg = resolvePgClient(['commercial_subscriptions', 'auth_users', 'commercial_users'], 'CommercialReconcileService');
    const now = new Date().toISOString();

    if (pg) {
      const subs = await pg.commercial_subscriptions.findMany({
        where: { user_id: userId },
        orderBy: { created_at: 'desc' },
      });

      const pgAuth = await pg.auth_users.findUnique({
        where: { id: userId },
        select: { plan_id: true },
      });
      const currentPlan = pgAuth?.plan_id || 'plan_free';

      const activeSub = subs.find((s) => {
        if (s.status !== 'ACTIVE') return false;
        if (!s.expires_at) return true;
        return new Date(s.expires_at).getTime() > Date.now();
      });

      if (activeSub) {
        const targetPlan = activeSub.plan_id;
        if (getPlanRank(targetPlan) < getPlanRank(currentPlan)) {
          return { reconciled: false, planId: currentPlan };
        }
        if (currentPlan === targetPlan) {
          return { reconciled: false, planId: currentPlan };
        }

        const targetProfiles = getProfileQuotaForPlan(targetPlan);
        await pg.auth_users.update({
          where: { id: userId },
          data: { plan_id: targetPlan, profile_quota: targetProfiles, updated_at: now },
        });
        await ensurePgCommercialMirror(pg, userId);
        await pg.commercial_users.updateMany({
          where: { id: userId },
          data: { plan_id: targetPlan, updated_at: now },
        });
        return { reconciled: true, planId: targetPlan };
      }

      const pgEntitlement = await fetchActivePgEntitlementAsync(userId);
      if (pgEntitlement.hasAuthoritativePaid && pgEntitlement.authoritativePlanId) {
        return { reconciled: false, planId: pgEntitlement.authoritativePlanId };
      }

      const expiredSub = subs.find((s) => {
        if (s.status === 'EXPIRED') return true;
        return s.status === 'ACTIVE' && s.expires_at ? new Date(s.expires_at).getTime() <= Date.now() : false;
      });

      if (expiredSub && currentPlan !== 'plan_free') {
        const expiredIsLowerTrial =
          (expiredSub.plan_id === 'professional_50' || expiredSub.plan_id === 'trial_50') &&
          getPlanRank(currentPlan) > getPlanRank(expiredSub.plan_id);
        if (expiredIsLowerTrial) {
          return { reconciled: false, planId: currentPlan };
        }

        const freeQuota = getProfileQuotaForPlan('plan_free');
        await pg.commercial_subscriptions.update({
          where: { id: expiredSub.id },
          data: { status: 'EXPIRED', updated_at: now },
        });
        await pg.auth_users.update({
          where: { id: userId },
          data: { plan_id: 'plan_free', profile_quota: freeQuota, updated_at: now },
        });
        await ensurePgCommercialMirror(pg, userId);
        await pg.commercial_users.updateMany({
          where: { id: userId },
          data: { plan_id: 'plan_free', updated_at: now },
        });
        return { reconciled: true, planId: 'plan_free' };
      }

      return { reconciled: false, planId: currentPlan };
    }

    const db = getDatabase();

    // Query user's subscriptions ordered by created_at DESC
    let subs: SqliteSubscriptionRow[] = [];
    try {
      subs = db.prepare(`
        SELECT * FROM commercial_subscriptions
        WHERE user_id = ?
        ORDER BY created_at DESC
      `).all<SqliteSubscriptionRow>(userId);
    } catch (err: unknown) {
      log.error('[Reconcile] Error fetching subscriptions for user', userId, getReconcileErrMsg(err));
      return { reconciled: false };
    }

    // Determine current plan from PostgreSQL (if configured) or SQLite
    let currentPlan = 'plan_free';
    if (isPostgresConfigured()) {
      try {
        const repo = getCentralRepository();
        const pgUser = await repo.findAuthUserById(userId);
        if (pgUser?.plan_id) {
          currentPlan = pgUser.plan_id;
        }
      } catch (err: unknown) {
        log.error('[Reconcile] Error reading PG user plan for', userId, getReconcileErrMsg(err));
      }
    } else {
      try {
        const row = db.prepare('SELECT plan_id FROM auth_users WHERE id = ?').get<SqliteAuthPlanRow>(userId);
        if (row?.plan_id) {
          currentPlan = row.plan_id;
        }
      } catch (err) {
        log.debug('Skipped SQLite auth_users plan lookup in reconcile', {
          userId,
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // Identify active subscription (SQLite or PG)
    const activeSub = subs.find((s) => {
      if (s.status !== 'ACTIVE') return false;
      if (!s.expires_at) return true;
      return new Date(s.expires_at).getTime() > Date.now();
    });

    if (activeSub) {
      const targetPlan = activeSub.plan_id;
      const currentRank = getPlanRank(currentPlan);
      const targetRank = getPlanRank(targetPlan);

      // Rule: NEVER downgrade an active subscription (unless expired)
      if (targetRank < currentRank) {
        return { reconciled: false, planId: currentPlan };
      }

      // If matching or already on target plan, no need to update
      if (currentPlan === targetPlan) {
        return { reconciled: false, planId: currentPlan };
      }

      // Upgrade / match: Update PG and SQLite
      const targetProfiles = getProfileQuotaForPlan(targetPlan);
      if (isPostgresConfigured()) {
        try {
          const repo = getCentralRepository();
          await repo.updateAuthUser(userId, {
            plan_id: targetPlan,
            profile_quota: targetProfiles,
          });
        } catch (err: unknown) {
          log.error('[Reconcile][CRITICAL] PG plan upgrade failed for user', userId, getReconcileErrMsg(err));
          return { reconciled: false, planId: currentPlan };
        }
      }

      try {
        db.prepare('UPDATE auth_users SET plan_id = ?, profile_quota = ?, updated_at = ? WHERE id = ?')
          .run(targetPlan, targetProfiles, now, userId);
        syncCommercialMirrorFromAuthSqlite(db, userId);
      } catch (err) {
        log.warn('Failed persisting reconciled plan upgrade to SQLite', {
          userId,
          targetPlan,
          err: err instanceof Error ? err.message : String(err),
        });
      }

      return { reconciled: true, planId: targetPlan };
    }

    const pgEntitlement = await fetchActivePgEntitlementAsync(userId);

    // No active SQLite subscription: check if user had a subscription that is now expired
    const expiredSub = subs.find((s) => {
      if (s.status === 'EXPIRED') return true;
      if (s.status === 'ACTIVE' && s.expires_at && new Date(s.expires_at).getTime() <= Date.now()) {
        return true;
      }
      return false;
    });

    if (pgEntitlement.hasAuthoritativePaid && pgEntitlement.authoritativePlanId) {
      return { reconciled: false, planId: pgEntitlement.authoritativePlanId };
    }

    if (expiredSub && currentPlan !== 'plan_free') {
      // Never let an expired SQLite trial (e.g. professional_50) downgrade a higher PG paid plan.
      const expiredIsLowerTrial =
        (expiredSub.plan_id === 'professional_50' || expiredSub.plan_id === 'trial_50') &&
        getPlanRank(currentPlan) > getPlanRank(expiredSub.plan_id);
      if (isPostgresConfigured() && expiredIsLowerTrial) {
        log.warn('[Reconcile] SQLite subscription expired but PG has active higher paid plan; skipping downgrade', {
          userId,
          currentPlan,
          expiredSubId: expiredSub.id,
        });
        try {
          db.prepare("UPDATE commercial_subscriptions SET status = 'EXPIRED' WHERE id = ?").run(expiredSub.id);
        } catch { /* non-fatal */ }
        return { reconciled: false, planId: currentPlan };
      }

      log.warn('[Reconcile][EXPIRED] Active subscription expired for user', userId, 'resetting to plan_free');
      const freeQuota = getProfileQuotaForPlan('plan_free');

      if (isPostgresConfigured()) {
        try {
          const repo = getCentralRepository();
          await repo.updateAuthUser(userId, {
            plan_id: 'plan_free',
            profile_quota: freeQuota,
          });
        } catch (err: unknown) {
          log.error('[Reconcile][CRITICAL] PG plan reset failed for user', userId, getReconcileErrMsg(err));
          return { reconciled: false, planId: currentPlan };
        }
      }

      try {
        db.prepare('UPDATE auth_users SET plan_id = ?, profile_quota = ?, updated_at = ? WHERE id = ?')
          .run('plan_free', freeQuota, now, userId);
        syncCommercialMirrorFromAuthSqlite(db, userId);
        db.prepare("UPDATE commercial_subscriptions SET status = 'EXPIRED' WHERE id = ?")
          .run(expiredSub.id);
      } catch (err) {
        log.warn('Failed persisting reconciled expired-plan reset to SQLite', {
          userId,
          subId: expiredSub.id,
          err: err instanceof Error ? err.message : String(err),
        });
      }

      return { reconciled: true, planId: 'plan_free' };
    }

    return { reconciled: false, planId: currentPlan };
  } finally {
    inFlightReconciliations.delete(userId);
  }
}
