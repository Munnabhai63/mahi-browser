import { FREE_PROFILE_LIMIT, PRO_PROFILE_LIMIT } from '../10_CONFIG/freemium-limits.js';
import { hasValidOfflineLicenseKey } from './license-service.js';
import { findAuthoritativeUserSqlite } from '../05_AUTH/user-model-unifier.js';
import { isOnlineRevoked, isGraceExpired } from './license-status-service.js';
import { getDynamicPrice } from './price-service.js';
import { getDatabase } from '../06_DATABASE/connection.js';
import { hasValidAccountSubscription, getAccountPlanLimits, isBusinessPlan, readCachedStatus, getAccountSession } from './account-service.js';
import { getActiveUserId } from '../07_BACKEND/commercial/session-context.js';
import { getWritableUserDataDir } from '../07_BACKEND/utils/runtime-paths.js';
import { getCanonicalPlan, legacyPlanIdToCanonical } from '../07_BACKEND/commercial/canonical-plan-catalog.js';
import { FREE_PROXY_SLOT_LIMIT, LEGACY_DEFAULT_PAID_PLAN_ID } from '../10_CONFIG/shared/plans.js';
import { createLogger } from '../07_BACKEND/utils/logger.js';

const log = createLogger('freemium-guard');

function getUserDataPath(): string {
  return getWritableUserDataDir();
}

/**
 * Returns true if the device has an authentic, unexpired RSA-signed MAHI- license.
 * The ONLY path to PRO is an RSA-signed license verified with the public key.
 * If expired, missing, revoked, or grace-expired, returns false so limits fall back to FREE tier.
 */
export function hasValidLicense(): boolean {
  if (isOnlineRevoked() || isGraceExpired()) {
    return false;
  }
  return hasValidOfflineLicenseKey(getUserDataPath());
}

/**
 * Resolves the effective owner ID for quota enforcement.
 * Defaults to authenticated session account_id, then active memory user ID,
 * and finally 'SYSTEM_OWNER' (desktop guest).
 */
export function resolveDefaultOwnerId(explicitOwnerId?: string): string {
  if (explicitOwnerId) return explicitOwnerId;
  try {
    const session = getAccountSession();
    if (session?.account_id) return session.account_id;
  } catch (err) {
    log.debug('Account session lookup skipped in resolveDefaultOwnerId', {
      err: err instanceof Error ? err.message : String(err),
    });
  }
  try {
    const activeUserId = getActiveUserId();
    if (activeUserId) return activeUserId;
  } catch (err) {
    log.debug('Active user ID lookup skipped in resolveDefaultOwnerId', {
      err: err instanceof Error ? err.message : String(err),
    });
  }
  return 'SYSTEM_OWNER';
}

/**
 * Returns current number of active (non-deleted) profiles in the database.
 * Supports isolation by owner_id (defaults to active user or 'SYSTEM_OWNER' for desktop guest profiles).
 */
export function getNonDeletedProfileCount(ownerId?: string): number {
  try {
    const targetOwner = resolveDefaultOwnerId(ownerId);
    const db = getDatabase();
    if (targetOwner === 'SYSTEM_OWNER') {
      const row = db.prepare(
        "SELECT COUNT(*) as count FROM profiles WHERE deleted_at IS NULL AND (owner_id = 'SYSTEM_OWNER' OR owner_id = 'LOCAL_CLIENT' OR owner_id IS NULL)"
      ).get() as { count: number } | undefined;
      return typeof row?.count === 'number' ? row.count : 0;
    }
    const row = db.prepare(
      'SELECT COUNT(*) as count FROM profiles WHERE deleted_at IS NULL AND owner_id = ?'
    ).get(targetOwner) as { count: number } | undefined;
    return typeof row?.count === 'number' ? row.count : 0;
  } catch {
    return 0;
  }
}

export function isUserBusiness(): boolean {
  if (!hasValidAccountSubscription()) return false;
  const cached = readCachedStatus();
  return isBusinessPlan(cached?.plan);
}

export function isUserPro(): boolean {
  return hasValidAccountSubscription() || hasValidLicense();
}

/**
 * Validates whether creating `additionalCount` profiles is permitted under current plan.
 * Throws a user-friendly error if the limit is exceeded.
 */
export function assertCanCreateProfile(additionalCount = 1, ownerId?: string): void {
  const resolvedOwner = resolveDefaultOwnerId(ownerId);
  const currentCount = getNonDeletedProfileCount(resolvedOwner);
  const limits = getPlanLimitsInfo(resolvedOwner);

  // Unlimited tier entitlement bypass (Annual/Ultimate tier with 100,000+ quota or -1)
  if (limits.maxProfiles === -1) return;
  if (limits.tier === 'BUSINESS' && limits.maxProfiles >= 100000) return;
  if (limits.maxProfiles >= 100000) return;  // quota expansion

  if (currentCount + additionalCount > limits.maxProfiles) {
    if (limits.tier === 'FREE' || limits.maxProfiles <= FREE_PROFILE_LIMIT) {
      const price = getDynamicPrice();
      throw new Error(
        `Free plan limit reached (${limits.maxProfiles} profiles). Upgrade MAHI PRO (₹${price}/year) for ${PRO_PROFILE_LIMIT} profiles.`
      );
    } else if (limits.maxProfiles <= PRO_PROFILE_LIMIT) {
      throw new Error(
        `PRO plan limit reached (${PRO_PROFILE_LIMIT} profiles). Upgrade to BUSINESS to unlock up to 300+ profiles and Team Workspaces.`
      );
    } else {
      throw new Error(
        `Business plan limit reached (${limits.maxProfiles} profiles). Please contact support for an enterprise quota expansion.`
      );
    }
  }
}

/**
 * Helper to query plan information without throwing.
 */
export function getPlanLimitsInfo(ownerId?: string): {
  isLicensed: boolean;
  isPro: boolean;
  isBusiness: boolean;
  currentCount: number;
  maxProfiles: number;
  freeLimit: number;
  proLimit: number;
  tier: 'FREE' | 'PRO' | 'BUSINESS';
} {
  const isLicensed = hasValidLicense();
  const isBiz = isUserBusiness();
  const isPro = isBiz || isUserPro();
  const accountLimits = getAccountPlanLimits();
  const resolvedOwner = resolveDefaultOwnerId(ownerId);

  let maxProfiles = FREE_PROFILE_LIMIT;
  if (isBiz) {
    maxProfiles = Math.max(accountLimits.maxProfiles, 100);
  } else if (isPro) {
    maxProfiles = accountLimits.maxProfiles > 15 ? accountLimits.maxProfiles : PRO_PROFILE_LIMIT;
  } else {
    if (accountLimits.maxProfiles > FREE_PROFILE_LIMIT) {
      maxProfiles = accountLimits.maxProfiles;
    }
    if (resolvedOwner && resolvedOwner !== 'SYSTEM_OWNER') {
      try {
        const db = getDatabase();
        const userRow = findAuthoritativeUserSqlite(db, resolvedOwner);
        if (userRow) {
          const hasTrialHistory = Boolean(
            userRow.trial_used ||
              (userRow.trial_expires_at && new Date(userRow.trial_expires_at).getTime() <= Date.now()),
          );
          let reviewBonusFloor = FREE_PROFILE_LIMIT;
          try {
            const approvedReview = db
              .prepare(
                "SELECT 1 AS ok FROM review_reward_claims WHERE user_id = ? AND status = 'APPROVED' AND reward_type = 'PROFILE_QUOTA_5' LIMIT 1",
              )
              .get(userRow.id) as { ok?: number } | undefined;
            if (approvedReview) {
              reviewBonusFloor = FREE_PROFILE_LIMIT + 5;
            }
          } catch {
            // Table may not exist before migrations
          }
          const freeQuota = hasTrialHistory
            ? reviewBonusFloor
            : Math.max(FREE_PROFILE_LIMIT, reviewBonusFloor, Number(userRow.profile_quota || 0));
          const sqliteMax = freeQuota + Number(userRow.bonus_profiles || 0);
          if (sqliteMax > maxProfiles) {
            maxProfiles = sqliteMax;
          }
        }
      } catch (err) {
        log.debug('SQLite profile_quota lookup skipped in getPlanLimitsInfo', {
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  const tier: 'FREE' | 'PRO' | 'BUSINESS' = isBiz ? 'BUSINESS' : isPro ? 'PRO' : 'FREE';

  return {
    isLicensed,
    isPro,
    isBusiness: isBiz,
    currentCount: getNonDeletedProfileCount(resolvedOwner),
    maxProfiles,
    freeLimit: FREE_PROFILE_LIMIT,
    proLimit: PRO_PROFILE_LIMIT,
    tier,
  };
}

export function getProxyCount(): number {
  try {
    const db = getDatabase();
    const row = db.prepare('SELECT COUNT(*) as count FROM proxies').get() as { count: number } | undefined;
    return typeof row?.count === 'number' ? row.count : 0;
  } catch {
    return 0;
  }
}

export function getProxyLimitsInfo(ownerId?: string): {
  currentCount: number;
  maxProxies: number;
  planId: string;
} {
  const resolvedOwner = resolveDefaultOwnerId(ownerId);
  let effectivePlanId = 'plan_free';

  if (resolvedOwner && resolvedOwner !== 'SYSTEM_OWNER') {
    try {
      const db = getDatabase();
      const userRow = findAuthoritativeUserSqlite(db, resolvedOwner);

      if (userRow) {
        const subRow = db
          .prepare(
            "SELECT plan_id, status, expires_at FROM commercial_subscriptions WHERE user_id = ? AND status IN ('ACTIVE', 'TRIAL') ORDER BY starts_at DESC LIMIT 1"
          )
          .get(resolvedOwner) as { plan_id?: string; status?: string; expires_at?: string | null } | undefined;

        const subActive = Boolean(
          subRow && !(subRow.expires_at && new Date(subRow.expires_at).getTime() <= Date.now())
        );

        if (subActive && subRow?.plan_id) {
          effectivePlanId = subRow.plan_id;
        } else if (
          userRow.plan_id &&
          userRow.plan_id !== 'plan_free' &&
          userRow.plan_id !== 'free' &&
          !(userRow.trial_expires_at && new Date(userRow.trial_expires_at).getTime() <= Date.now())
        ) {
          effectivePlanId = userRow.plan_id;
        }
      }
    } catch (err) {
      // Fall back to account session / license checks when commercial tables aren't initialized
      log.debug('Commercial quota table lookup skipped; falling back to session cache', {
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (effectivePlanId === 'plan_free') {
    const accountLimits = getAccountPlanLimits();
    if (accountLimits.isPro && accountLimits.plan) {
      effectivePlanId = accountLimits.plan;
    } else if (hasValidLicense()) {
      effectivePlanId = LEGACY_DEFAULT_PAID_PLAN_ID;
    }
  }

  const canonicalId = legacyPlanIdToCanonical(effectivePlanId);
  let maxProxies = FREE_PROXY_SLOT_LIMIT;
  if (canonicalId) {
    const def = getCanonicalPlan(canonicalId);
    if (def && typeof def.proxySlotLimit === 'number') {
      maxProxies = def.proxySlotLimit;
    } else if (canonicalId !== 'free') {
      maxProxies = -1;
    }
  } else if (effectivePlanId !== 'plan_free' && effectivePlanId !== 'free') {
    maxProxies = -1;
  }

  return {
    currentCount: getProxyCount(),
    maxProxies,
    planId: effectivePlanId,
  };
}

export function assertCanCreateProxy(additionalCount = 1, ownerId?: string): void {
  const { currentCount, maxProxies } = getProxyLimitsInfo(ownerId);
  if (maxProxies === -1 || maxProxies >= 100000) return;

  if (currentCount + additionalCount > maxProxies) {
    if (maxProxies <= 15) {
      throw new Error(
        `Free plan custom proxy slot limit reached (${maxProxies} slots). Upgrade to Starter (25 slots) or Growth/Ultimate (Unlimited proxies).`
      );
    }
    throw new Error(
      `Custom proxy slot limit reached (${maxProxies} slots). Upgrade to Growth or Ultimate for Unlimited custom proxies.`
    );
  }
}

/**
 * Asserts that the desktop environment has entitlement for a specific capability.
 */
export function assertCapability(capability: string): void {
  // 1. Basic features available to all users (including reverse-engineered native C++ hooks and humanizer)
  if (
    capability === 'profile.basic' ||
    capability === 'proxy.custom' ||
    capability === 'stealth.nativeHooks117' ||
    capability === 'stealth.aiHumanizer'
  ) {
    return;
  }

  // 2. Capabilities requiring BUSINESS tier
  const throwFeatureGate = (requiredPlan: 'BUSINESS' | 'PRO', message: string): never => {
    const err = new Error(message) as Error & {
      code: 'FEATURE_NOT_INCLUDED';
      capability: string;
      requiredPlan: 'BUSINESS' | 'PRO';
    };
    err.code = 'FEATURE_NOT_INCLUDED';
    err.capability = capability;
    err.requiredPlan = requiredPlan;
    throw err;
  };

  if (capability === 'workspace.team') {
    if (!isUserBusiness()) {
      throwFeatureGate(
        'BUSINESS',
        `FEATURE_NOT_INCLUDED: Feature "${capability}" requires a MAHI BUSINESS subscription. Please upgrade to unlock team workspaces.`
      );
    }
    return;
  }

  // 3. Capabilities requiring PRO or BUSINESS
  const isPro = isUserPro();
  if (!isPro) {
    throwFeatureGate(
      'PRO',
      `FEATURE_NOT_INCLUDED: Feature "${capability}" requires MAHI PRO or Business plan. Please upgrade to unlock.`
    );
  }
}

