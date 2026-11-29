import type { PrismaClient } from '@prisma/client';
import { getDatabase } from '../../06_DATABASE/connection.js';
import { isPostgresConfigured } from '../../06_DATABASE/central-repository.js';
import { resolvePgClient } from '../../06_DATABASE/prisma-client.js';
import { getCentralUserByIdAsync, type AuthUser } from '../../05_AUTH/central-auth-service.js';
import { ensurePgCommercialMirror, syncCommercialMirrorFromAuthSqlite } from '../../05_AUTH/user-model-unifier.js';
import type {
  CommercialEntitlements,
  CommercialPlan,
  CommercialSubscription,
  CommercialUser,
  FeatureCapability,
  CommercialPlanTier,
} from '../../10_CONFIG/shared/types/commercial.js';
import type { LicenseStatus } from '../../10_CONFIG/shared/types/license.js';
import { getUserById, getUserByIdAsync } from './commercial-auth-service.js';
import {
  getCommercialPlanById,
  syncCommercialPlansWithPostgresAsync,
  DEFAULT_COMMERCIAL_PLANS,
} from './commercial-plan-service.js';
import { resolveCapabilitiesForCanonicalPlan } from './canonical-plan-catalog.js';
import {
  fetchActivePgEntitlementAsync,
  getEntitlementPlanRank,
  isCentralUserExpiredTrialWithoutPaidPg,
} from './pg-entitlement-resolver.js';
import {
  registerOrUpdateDevice,
  registerOrUpdateDeviceAsync,
  getUserDevices,
  getUserDevicesAsync,
} from './commercial-device-service.js';
import { getDeviceId, getDeviceName } from '../../03_HARDWARE/device-id.js';
import { getRealUserProfileCount } from '../../02_BROWSER/services/starter-profiles-service.js';
import { processManager } from '../../02_BROWSER/process-manager.js';
import {
  validateCurrentLicense,
  getLicenseById,
  normalizeLicenseKey,
  hashLicenseKey,
  evaluateServerStatus,
} from '../../04_LICENSING/license-engine.js';
import { hasValidLicense, resolveDefaultOwnerId } from '../../08_SECURITY/freemium-guard.js';
import { hasValidAccountSubscription, readCachedStatus, getAccountSession, isBusinessPlan } from '../../08_SECURITY/account-service.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('commercial-entitlement-service');

function getApprovedReviewProfileQuotaFloor(db: ReturnType<typeof getDatabase>, userId: string): number {
  try {
    const row = db
      .prepare(
        "SELECT 1 AS ok FROM review_reward_claims WHERE user_id = ? AND status = 'APPROVED' AND reward_type = 'PROFILE_QUOTA_5' LIMIT 1",
      )
      .get(userId) as { ok?: number } | undefined;
    return row ? 20 : 15;
  } catch {
    return 15;
  }
}

interface CommercialSubscriptionRow {
  id: string;
  user_id: string;
  plan_id: string;
  license_id?: string | null;
  status: string;
  billing_cycle: string;
  starts_at: string;
  expires_at: string | null;
  payment_provider?: string | null;
  external_sub_id?: string | null;
  created_at: string;
}

interface LegacyLicenseRow {
  id: string;
  key_masked: string;
  status: string;
  duration_type?: string;
  starts_at?: string | null;
  expires_at?: string | null;
  notes?: string | null;
  created_at: string;
}

interface TrialUserRow {
  trial_used?: number | boolean | null;
  trial_expires_at?: string | null;
}

interface SqliteDbWithTransaction {
  transaction?: <T>(fn: () => T) => () => T;
}

export interface EntitlementCapabilityError extends Error {
  code: string;
  status: number;
  capability: FeatureCapability;
  requiredPlan: CommercialPlanTier;
  requiredTier: CommercialPlanTier;
  planName: string;
  featureName: string;
}

export const CAPABILITY_REQUIREMENTS: Record<
  FeatureCapability,
  { requiredTier: CommercialPlanTier; planName: string; featureName: string }
> = {
  'profile.basic': { requiredTier: 'FREE', planName: 'Free', featureName: 'Basic Profiles' },
  'profile.multiple': { requiredTier: 'PRO', planName: 'Professional 10', featureName: 'Bulk Profile Creation' },
  'cloud.sync': { requiredTier: 'PRO', planName: 'Professional 10', featureName: 'Cloud Profile Sync' },
  'cloud.browser': { requiredTier: 'PRO', planName: 'Professional 50', featureName: 'Cloud Browser Isolated Execution' },
  'proxy.builtin': { requiredTier: 'PRO', planName: 'Professional 25', featureName: 'Built-in Commercial Proxies' },
  'proxy.custom': { requiredTier: 'FREE', planName: 'Free', featureName: 'Custom BYOP Proxies' },
  'automation.rpa': { requiredTier: 'PRO', planName: 'Professional 50', featureName: 'Visual RPA Automation Studio' },
  'automation.scheduler': { requiredTier: 'PRO', planName: 'Professional 50', featureName: 'Automation Task Scheduler' },
  'automation.multiProfile': { requiredTier: 'PRO', planName: 'Professional 50', featureName: 'Multi-Profile Batch Automation' },
  'automation.cookieWarmer': { requiredTier: 'PRO', planName: 'Professional 50', featureName: 'Smart Cookie Warmer' },
  'automation.synchronizer': { requiredTier: 'PRO', planName: 'Professional 100', featureName: 'CDP Action Synchronizer' },
  'workspace.team': { requiredTier: 'BUSINESS', planName: 'Team 50', featureName: 'Team Workspaces & RBAC' },
  'workspace.sharing': { requiredTier: 'PRO', planName: 'Professional 25', featureName: 'Profile Sharing' },
  'api.remote': { requiredTier: 'PRO', planName: 'Professional 100', featureName: 'Remote Cloud API' },
  'api.webhooks': { requiredTier: 'PRO', planName: 'Professional 100', featureName: 'Webhook Notifications' },
  'mobile.cloudBrowser': { requiredTier: 'PRO', planName: 'Professional 10', featureName: 'Mobile Cloud Browser Stream' },
  'advanced.fingerprint': { requiredTier: 'PRO', planName: 'Professional 10', featureName: 'Advanced Hardware Noise Spoofing' },
  'stealth.nativeHooks117': { requiredTier: 'FREE', planName: 'Free', featureName: '117 C++ Native Stealth Hooks (ClientRects & WebGPU)' },
  'stealth.aiHumanizer': { requiredTier: 'FREE', planName: 'Free', featureName: 'AI Humanizer Typing & Mouse Curves' },
  'stealth.multiCore': { requiredTier: 'PRO', planName: 'Professional 50', featureName: 'Multi-Core Chromium Version Selector' },
  'stealth.fakeVideoKYC': { requiredTier: 'PRO', planName: 'Professional 50', featureName: 'Virtual Video Camera Stream (KYC Bypass)' },
  'api.localDaemon': { requiredTier: 'PRO', planName: 'Professional 100', featureName: 'Local Automation Daemon & Bot API' },
};

export function resolveCapabilitiesForPlan(
  plan?: CommercialPlan | null,
  subscription?: CommercialSubscription
): Record<FeatureCapability, boolean> {
  const resolvedPlan = plan || DEFAULT_COMMERCIAL_PLANS[0];
  const isSubActive = !subscription || subscription.status === 'ACTIVE' || subscription.status === 'TRIAL';
  const effectiveTier: CommercialPlanTier = isSubActive ? resolvedPlan.tier : 'FREE';

  // Try canonical plan catalog first (supports per-plan differentiation: Pro 10/25/50/100)
  const planId = resolvedPlan.id;
  if (isSubActive) {
    const canonicalCaps = resolveCapabilitiesForCanonicalPlan(planId);
    // If we got a non-free result from canonical, use it
    const hasAnyCap = Object.values(canonicalCaps).some(v => v && v !== canonicalCaps['proxy.custom']);
    if (hasAnyCap || effectiveTier !== 'FREE') {
      return canonicalCaps;
    }
  }

  // Fallback: legacy tier-based resolution
  if (effectiveTier === 'BUSINESS' || effectiveTier === 'ENTERPRISE' || effectiveTier === 'CUSTOM') {
    return resolveCapabilitiesForCanonicalPlan('business_growth');
  }

  if (effectiveTier === 'PRO') {
    // Legacy plan_pro maps to professional_100 (highest personal tier)
    return resolveCapabilitiesForCanonicalPlan('professional_100');
  }

  // FREE Tier
  return resolveCapabilitiesForCanonicalPlan('free');
}

export function evaluateUserEntitlements(
  userId: string,
  targetDeviceId?: string,
  targetDeviceName?: string,
  legacyDeviceId?: string
): CommercialEntitlements {
  const db = getDatabase();
  const currentDeviceId = targetDeviceId || getDeviceId();
  const currentDeviceName = targetDeviceName || getDeviceName();

  const defaultFreePlan = DEFAULT_COMMERCIAL_PLANS[0];

  // 1. Fetch User Record
  const user = getUserById(userId);

  // If user not in legacy local database, resolve through central account session or license
  if (!user) {
    const isSubActive = hasValidAccountSubscription();
    const isLicenseActive = hasValidLicense();
    const session = getAccountSession();
    const cached = readCachedStatus();

    let effectivePlan = defaultFreePlan;
    let capabilities = resolveCapabilitiesForPlan(defaultFreePlan);

    if (isSubActive && cached?.plan) {
      const planNorm = cached.plan.toLowerCase().trim();
      const isBiz = isBusinessPlan(planNorm);
      effectivePlan =
        getCommercialPlanById(planNorm) ||
        (isBiz
          ? (getCommercialPlanById('plan_business') || DEFAULT_COMMERCIAL_PLANS[2])
          : (getCommercialPlanById('plan_pro') || DEFAULT_COMMERCIAL_PLANS[1]));
      capabilities = resolveCapabilitiesForCanonicalPlan(planNorm);
    } else if (isLicenseActive) {
      effectivePlan = getCommercialPlanById('plan_pro') || DEFAULT_COMMERCIAL_PLANS[1];
      capabilities = resolveCapabilitiesForPlan(effectivePlan);
    }

    const maxProfiles = (cached?.profile_limit && cached.profile_limit > 0)
      ? cached.profile_limit
      : effectivePlan.limits.maxProfiles;

    const runningCount = processManager.getRunningCount();

    return {
      allowed: true,
      user: {
        id: userId || session?.account_id || 'LOCAL_CLIENT',
        email: session?.email || 'local@mahibrowser.local',
        name: session?.email ? session.email.split('@')[0] : 'Local User',
        role: 'USER',
        status: 'ACTIVE',
        planId: effectivePlan.id,
      },
      plan: effectivePlan,
      device: {
        deviceId: currentDeviceId,
        status: 'ACTIVE',
        isAuthorized: true,
      },
      limits: {
        ...effectivePlan.limits,
        maxProfiles,
      },
      capabilities,
      usage: {
        profilesCount: getRealUserProfileCount(userId),
        runningProfilesCount: runningCount,
        activeDevicesCount: 1,
      },
    };
  }

  // 2. Check User Status (ACTIVE, SUSPENDED, BANNED)
  if (user.status === 'BANNED') {
    return {
      allowed: false,
      reason: 'Account has been banned by an administrator.',
      user,
      plan: defaultFreePlan,
      device: {
        deviceId: currentDeviceId,
        status: 'REVOKED',
        isAuthorized: false,
      },
      limits: { ...defaultFreePlan.limits, maxProfiles: 0, maxConcurrentRunning: 0 },
      capabilities: resolveCapabilitiesForPlan(defaultFreePlan),
      usage: { profilesCount: 0, runningProfilesCount: 0, activeDevicesCount: 0 },
    };
  }

  if (user.status === 'SUSPENDED') {
    return {
      allowed: false,
      reason: 'Account is currently suspended.',
      user,
      plan: defaultFreePlan,
      device: {
        deviceId: currentDeviceId,
        status: 'REVOKED',
        isAuthorized: false,
      },
      limits: { ...defaultFreePlan.limits, maxProfiles: 0, maxConcurrentRunning: 0 },
      capabilities: resolveCapabilitiesForPlan(defaultFreePlan),
      usage: { profilesCount: 0, runningProfilesCount: 0, activeDevicesCount: 0 },
    };
  }

  // 3. Fetch Plan
  const plan = getCommercialPlanById(user.planId) || defaultFreePlan;

  // 4. Fetch Active or Trial Subscription
  const subRow = db.prepare(
    "SELECT * FROM commercial_subscriptions WHERE user_id = ? AND status IN ('ACTIVE', 'TRIAL') ORDER BY starts_at DESC LIMIT 1"
  ).get(user.id) as CommercialSubscriptionRow | undefined;

  let subscription: CommercialSubscription | undefined;
  if (subRow) {
    const isTrialSub = subRow.billing_cycle === 'TRIAL' || subRow.status === 'TRIAL';
    const isExpired = Boolean(
      (subRow.expires_at && new Date(subRow.expires_at).getTime() <= Date.now()) ||
      (isTrialSub && user.trialExpiresAt && new Date(user.trialExpiresAt).getTime() <= Date.now())
    );

    if (isExpired) {
      const revertedFreeQuota = getApprovedReviewProfileQuotaFloor(db, user.id);
      if (!isPostgresConfigured()) {
        try {
          db.prepare("UPDATE commercial_subscriptions SET status = 'EXPIRED' WHERE id = ?").run(subRow.id);
          db.prepare("UPDATE auth_users SET plan_id = 'plan_free', profile_quota = ? WHERE id = ?").run(
            revertedFreeQuota,
            user.id,
          );
          syncCommercialMirrorFromAuthSqlite(db, user.id);
        } catch (downgradeErr) {
          log.warn('Failed persisting expired subscription downgrade to plan_free', {
            userId: user.id,
            subId: subRow.id,
            err: downgradeErr instanceof Error ? downgradeErr.message : String(downgradeErr),
          });
        }
      } else {
        // PG mode: just mark the SQLite sub as EXPIRED without touching SQLite auth_users.plan_id
        try {
          db.prepare("UPDATE commercial_subscriptions SET status = 'EXPIRED' WHERE id = ?").run(subRow.id);
        } catch (expireErr) {
          log.debug('Failed marking SQLite subscription EXPIRED (PG mode)', { userId: user.id, err: expireErr });
        }
      }
      user.planId = 'plan_free';
      user.profileQuota = revertedFreeQuota;
    }

    subscription = {
      id: subRow.id,
      userId: subRow.user_id,
      planId: subRow.plan_id,
      licenseId: subRow.license_id || undefined,
      status: isExpired ? 'EXPIRED' : (subRow.status as CommercialSubscription['status']),
      billingCycle: subRow.billing_cycle as CommercialSubscription['billingCycle'],
      startsAt: subRow.starts_at,
      expiresAt: subRow.expires_at,
      paymentProvider: subRow.payment_provider || undefined,
      externalSubId: subRow.external_sub_id || undefined,
      createdAt: subRow.created_at,
    };
  }

  // Check if there is an active direct license assigned to this account
  let activeLicRow: LegacyLicenseRow | null = null;
  try {
    activeLicRow = (db.prepare(
      "SELECT * FROM licenses WHERE account_id = ? AND status = 'ACTIVE' AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC LIMIT 1"
    ).get(user.id, new Date().toISOString()) as LegacyLicenseRow | undefined) ?? null;
  } catch (licErr) {
    log.debug('Skipped legacy licenses lookup during entitlement evaluation', {
      userId: user.id,
      err: licErr instanceof Error ? licErr.message : String(licErr),
    });
  }

  if (!subRow && activeLicRow) {
    let licPlanId = user.planId !== 'plan_free' ? user.planId : '';
    if (!licPlanId && activeLicRow.notes) {
      const match = activeLicRow.notes.match(/Plan:\s*([a-zA-Z0-9_-]+)/);
      if (match) licPlanId = match[1];
    }
    if (!licPlanId) licPlanId = 'plan_pro';

    subscription = {
      id: `sub_lic_${activeLicRow.id}`,
      userId: user.id,
      planId: licPlanId,
      licenseId: activeLicRow.id,
      status: 'ACTIVE',
      billingCycle: activeLicRow.duration_type === 'LIFETIME' ? 'LIFETIME' : (activeLicRow.duration_type === '365_DAYS' ? 'ANNUAL' : 'MONTHLY'),
      startsAt: activeLicRow.starts_at || activeLicRow.created_at,
      expiresAt: activeLicRow.expires_at ?? null,
      paymentProvider: 'ADMIN_LICENSE',
      createdAt: activeLicRow.created_at,
    };
    if (user.planId === 'plan_free') {
      user.planId = licPlanId;
    }
  } else if (!subRow && !activeLicRow && user.trialExpiresAt && new Date(user.trialExpiresAt).getTime() <= Date.now() && user.planId !== 'plan_free') {
    const revertedFreeQuota = getApprovedReviewProfileQuotaFloor(db, user.id);
    // Only persist the downgrade to SQLite when PG is NOT configured; always reflect expiry in memory.
    if (!isPostgresConfigured()) {
      try {
        db.prepare("UPDATE auth_users SET plan_id = 'plan_free', profile_quota = ? WHERE id = ?").run(
          revertedFreeQuota,
          user.id,
        );
        syncCommercialMirrorFromAuthSqlite(db, user.id);
      } catch (downgradeErr) {
        log.warn('Failed downgrading expired trial user to plan_free', {
          userId: user.id,
          err: downgradeErr instanceof Error ? downgradeErr.message : String(downgradeErr),
        });
      }
    }
    user.planId = 'plan_free';
    user.profileQuota = revertedFreeQuota;
  }

  // 5. Check License Binding (if any)
  let licenseInfo: CommercialEntitlements['license'] | undefined;
  if (subscription?.licenseId) {
    const lic = getLicenseById(subscription.licenseId);
    if (lic) {
      licenseInfo = {
        id: lic.id,
        keyMasked: lic.keyMasked,
        status: lic.status,
        expiresAt: lic.expiresAt,
      };
    }
  } else if (activeLicRow) {
    licenseInfo = {
      id: activeLicRow.id,
      keyMasked: activeLicRow.key_masked,
      status: activeLicRow.status,
      expiresAt: activeLicRow.expires_at ?? null,
    };
  }

  // 6. Check Device Authorization & Limits
  const devReg = registerOrUpdateDevice({
    userId: user.id,
    licenseId: subscription?.licenseId,
    deviceId: currentDeviceId,
    legacyDeviceId,
    deviceName: currentDeviceName,
    maxAllowedDevices: plan.limits.maxDevices,
  });

  const userDevices = getUserDevices(user.id);
  const activeDevCount = userDevices.filter((d) => d.status === 'ACTIVE').length;

  const runningCount = processManager.getRunningCount();

  const isDeviceAuthorized = devReg.success;
  const isTrialActive = Boolean(user.trialExpiresAt && new Date(user.trialExpiresAt).getTime() > Date.now());
  const isTrialUser = Boolean(isTrialActive && (user.signupIntent === 'trial' || subscription?.billingCycle === 'TRIAL' || subscription?.status === 'TRIAL'));
  const hasExpiredTrialPlanOnly = Boolean(
    user.trialExpiresAt &&
      !isTrialActive &&
      (user.planId === 'plan_trial' ||
        user.planId === 'trial_50' ||
        user.planId === 'trial' ||
        (user.planId === 'professional_50' &&
          (user.signupIntent === 'trial' || subscription?.billingCycle === 'TRIAL')))
  );
  const isSubActive = Boolean(
    (subscription && (subscription.status === 'ACTIVE' || subscription.status === 'TRIAL') && !(subscription.expiresAt && new Date(subscription.expiresAt).getTime() <= Date.now())) ||
    Boolean(activeLicRow) ||
    (!hasExpiredTrialPlanOnly && user.planId && user.planId !== 'plan_free' && user.planId !== 'free')
  );
  const effectivePlanObj = (!isTrialUser && !isSubActive) ? defaultFreePlan : (isSubActive ? plan : (isTrialUser ? (getCommercialPlanById('professional_50') || plan) : defaultFreePlan));
  const capabilities = resolveCapabilitiesForPlan(effectivePlanObj, subscription);

  // Phase 23: MostLogin-style Enterprise Feature Overrides per User
  if (user.featureOverrides) {
    if (user.featureOverrides.qunkong) {
      capabilities['automation.synchronizer'] = true;
    }
    if (user.featureOverrides.multiCore) {
      capabilities['stealth.multiCore'] = true;
    }
    if (user.featureOverrides.apiDaemon) {
      capabilities['api.localDaemon'] = true;
    }
    if (user.featureOverrides.rpa) {
      capabilities['automation.rpa'] = true;
    }
  }

  const trialPlanId = (isTrialUser && isTrialActive) ? 'trial_50' : (effectivePlanObj.id.replace('plan_', '') || 'free');
  // Phase 23: Factor in GoLogin-style Quota Boosters (+10, +50 profiles) & Free/Lifetime review profile_quota boosts
  const bonusProfiles = user.bonusProfiles || 0;
  const planBaseMaxProfiles = (isTrialUser && isTrialActive) ? 50 : effectivePlanObj.limits.maxProfiles;
  const approvedReviewFloor = getApprovedReviewProfileQuotaFloor(db, user.id);
  const isLifetimePlan = isSubActive && subscription?.expiresAt === null && !activeLicRow?.expires_at;
  const hasExpiredTrialHistory = Boolean(
    user.trialUsed || (user.trialExpiresAt && new Date(user.trialExpiresAt).getTime() <= Date.now()),
  );
  let baseMaxProfiles = planBaseMaxProfiles;
  if (isLifetimePlan) {
    baseMaxProfiles = Math.max(planBaseMaxProfiles, user.profileQuota || 0);
  } else if (!isTrialUser && !isSubActive) {
    baseMaxProfiles = hasExpiredTrialHistory
      ? Math.max(planBaseMaxProfiles, approvedReviewFloor)
      : Math.max(planBaseMaxProfiles, user.profileQuota || 0, approvedReviewFloor);
  }
  const effectiveMaxProfiles = baseMaxProfiles + bonusProfiles;

  return {
    allowed: isDeviceAuthorized,
    reason: isDeviceAuthorized ? undefined : devReg.message,
    planId: trialPlanId,
    maxProfiles: effectiveMaxProfiles,
    isTrialActive,
    user,
    plan: effectivePlanObj,
    subscription,
    license: licenseInfo,
    device: {
      deviceId: currentDeviceId,
      status: isDeviceAuthorized ? 'ACTIVE' : 'REVOKED',
      isAuthorized: isDeviceAuthorized,
    },
    limits: {
      ...effectivePlanObj.limits,
      maxProfiles: effectiveMaxProfiles,
    },
    capabilities,
    features: {
      ...capabilities,
      uniqueFingerprints: true,
      cloudSync: true,
    } as unknown as Record<FeatureCapability, boolean>,
    usage: {
      profilesCount: getRealUserProfileCount(user.id),
      runningProfilesCount: runningCount,
      activeDevicesCount: activeDevCount,
    },
  };
}

/**
 * Validates whether a user account has entitlement for a specific capability.
 */
export function checkCapability(
  userId: string,
  capability: FeatureCapability
): {
  allowed: boolean;
  entitled: boolean;
  reason?: string;
  requiredTier: CommercialPlanTier;
  requiredPlan: CommercialPlanTier;
  planName: string;
  featureName: string;
} {
  const req = CAPABILITY_REQUIREMENTS[capability] || {
    requiredTier: 'PRO',
    planName: 'Professional',
    featureName: capability,
  };

  const user = getUserById(userId);
  if (user && (user.status === 'SUSPENDED' || user.status === 'BANNED')) {
    return {
      allowed: false,
      entitled: false,
      reason: 'Account access is suspended or unauthorized.',
      requiredPlan: req.requiredTier,
      ...req,
    };
  }

  const defaultFreePlan = DEFAULT_COMMERCIAL_PLANS[0];
  let isSubActive = false;
  let isTrialActive = Boolean(user?.trialExpiresAt && new Date(user.trialExpiresAt).getTime() > Date.now());

  if (user) {
    const db = getDatabase();
    const subRow = db
      .prepare("SELECT * FROM commercial_subscriptions WHERE user_id = ? AND status IN ('ACTIVE', 'TRIAL') ORDER BY starts_at DESC LIMIT 1")
      .get(user.id) as CommercialSubscriptionRow | undefined;
    if (subRow) {
      const isTrialSub = subRow.billing_cycle === 'TRIAL' || subRow.status === 'TRIAL';
      const isExpired = Boolean(
        (subRow.expires_at && new Date(subRow.expires_at).getTime() <= Date.now()) ||
        (isTrialSub && user.trialExpiresAt && new Date(user.trialExpiresAt).getTime() <= Date.now())
      );
      if (!isExpired) {
        isSubActive = true;
      } else {
        try {
          db.prepare("UPDATE commercial_subscriptions SET status = 'EXPIRED' WHERE id = ?").run(subRow.id);
          db.prepare("UPDATE auth_users SET plan_id = 'plan_free' WHERE id = ?").run(user.id);
          syncCommercialMirrorFromAuthSqlite(db, user.id);
        } catch (err) {
          log.warn('Failed expiring trial subscription and reverting user to plan_free', {
            userId: user.id,
            subId: subRow.id,
            err: err instanceof Error ? err.message : String(err),
          });
        }
        user.planId = 'plan_free';
        isTrialActive = false;
      }
    } else if (user.trialExpiresAt && new Date(user.trialExpiresAt).getTime() <= Date.now() && user.planId !== 'plan_free') {
      const revertedFreeQuota = getApprovedReviewProfileQuotaFloor(db, user.id);
      try {
        db.prepare("UPDATE auth_users SET plan_id = 'plan_free', profile_quota = ? WHERE id = ?").run(
          revertedFreeQuota,
          user.id,
        );
        syncCommercialMirrorFromAuthSqlite(db, user.id);
      } catch (err) {
        log.warn('Failed reverting expired trial user without subscription to plan_free', {
          userId: user.id,
          err: err instanceof Error ? err.message : String(err),
        });
      }
      user.planId = 'plan_free';
      user.profileQuota = revertedFreeQuota;
      isTrialActive = false;
    }
  } else if (userId === 'LOCAL_CLIENT' || userId === 'SYSTEM_OWNER' || !userId) {
    isSubActive = hasValidLicense() || hasValidAccountSubscription();
  }

  const effectivePlan = (isSubActive || isTrialActive)
    ? (user ? (getCommercialPlanById(user.planId) || defaultFreePlan) : defaultFreePlan)
    : defaultFreePlan;

  const syntheticSub: CommercialSubscription = {
    id: '',
    userId,
    planId: effectivePlan.id,
    status: (isSubActive || isTrialActive) ? 'ACTIVE' : 'EXPIRED',
    billingCycle: 'MONTHLY',
    startsAt: '',
    expiresAt: null,
    createdAt: '',
  };
  const caps = resolveCapabilitiesForPlan(effectivePlan, syntheticSub);
  const isAllowed = Boolean(caps[capability]);

  if (!isAllowed) {
    return {
      allowed: false,
      entitled: false,
      reason: `The feature "${req.featureName}" requires the ${req.planName} plan (${req.requiredTier}) or higher. Please upgrade your plan to unlock this feature.`,
      requiredPlan: req.requiredTier,
      ...req,
    };
  }

  return {
    allowed: true,
    entitled: true,
    requiredPlan: req.requiredTier,
    ...req,
  };
}

/**
 * Asserts entitlement for a capability, throwing a structured error if not included.
 */
export function assertEntitled(userId: string, capability: FeatureCapability): void {
  const res = checkCapability(userId, capability);
  if (!res.entitled) {
    const err = Object.assign(
      new Error(res.reason || `Feature "${capability}" is not included in current plan.`),
      {
        code: 'FEATURE_NOT_INCLUDED',
        status: 403,
        capability,
        requiredPlan: res.requiredTier,
        requiredTier: res.requiredTier,
        planName: res.planName,
        featureName: res.featureName,
      }
    ) as EntitlementCapabilityError;
    throw err;
  }
}

/**
 * Validates whether the user can create another profile according to plan limits.
 */
export function canCreateProfile(userId: string): { allowed: boolean; message?: string } {
  const user = getUserById(userId);
  if (user && (user.status === 'SUSPENDED' || user.status === 'BANNED')) {
    return { allowed: false, message: `Account is ${user.status.toLowerCase()}.` };
  }

  const defaultFreePlan = DEFAULT_COMMERCIAL_PLANS[0];
  const plan = user ? (getCommercialPlanById(user.planId) || defaultFreePlan) : defaultFreePlan;

  const currentCount = getRealUserProfileCount(userId);
  if (currentCount >= plan.limits.maxProfiles) {
    return {
      allowed: false,
      message: `Profile creation limit reached (${currentCount}/${plan.limits.maxProfiles}) for plan "${plan.name}". Please upgrade your plan to add more profiles.`,
    };
  }

  return { allowed: true };
}

/**
 * Validates whether the user can launch another browser profile concurrently.
 */
export function canLaunchProfile(
  userId?: string,
  runningCountOverride?: number
): { allowed: boolean; message?: string } {
  const effectiveUserId = userId || resolveDefaultOwnerId();
  const user = getUserById(effectiveUserId);
  if (user && (user.status === 'SUSPENDED' || user.status === 'BANNED')) {
    return { allowed: false, message: `Account is ${user.status.toLowerCase()}.` };
  }

  const entitlements = evaluateUserEntitlements(effectiveUserId);
  const maxConcurrent =
    typeof entitlements.limits?.maxConcurrentRunning === 'number'
      ? entitlements.limits.maxConcurrentRunning
      : DEFAULT_COMMERCIAL_PLANS[0].limits.maxConcurrentRunning;

  const runningCount =
    typeof runningCountOverride === 'number'
      ? runningCountOverride
      : processManager.getRunningCount();
  if (maxConcurrent >= 0 && runningCount >= maxConcurrent) {
    return {
      allowed: false,
      message: `Concurrent running limit reached (${runningCount}/${maxConcurrent}). Please close an active profile or upgrade your plan.`,
    };
  }

  return { allowed: true };
}

/**
 * Activates a commercial license key for a user and binds the entitlement.
 */
export function activateCommercialLicenseForUser(
  userId: string,
  _rawKey: string,
  deviceId?: string,
  deviceName?: string
): { success: boolean; message: string; entitlements?: CommercialEntitlements } {
  const db = getDatabase();
  const user = getUserById(userId);
  if (!user) {
    return { success: false, message: 'User account not found.' };
  }

  validateCurrentLicense();

  // Check if a plan matches the license notes or upgrade to PRO
  const proPlan = getCommercialPlanById('plan_pro') || DEFAULT_COMMERCIAL_PLANS[1];
  db.prepare('UPDATE auth_users SET plan_id = ? WHERE id = ?').run(proPlan.id, user.id);
  syncCommercialMirrorFromAuthSqlite(db, user.id);

  const now = new Date().toISOString();
  const subExpiresAt = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare(`
    INSERT INTO commercial_subscriptions (
      id, user_id, plan_id, license_id, status, billing_cycle, starts_at, expires_at, payment_provider, created_at
    ) VALUES (?, ?, ?, ?, 'ACTIVE', 'ANNUAL', ?, ?, 'LICENSE_KEY', ?)
  `).run(`sub_${Date.now()}`, user.id, proPlan.id, null, now, subExpiresAt, now);

  const entitlements = evaluateUserEntitlements(user.id, deviceId, deviceName);
  return {
    success: true,
    message: `License successfully activated! Account upgraded to ${proPlan.name}.`,
    entitlements,
  };
}

/**
 * Activates a 7-day trial entitlement for an eligible account.
 * Enforces server-side trial status (one trial per eligible user).
 */
export function activateUserTrial(
  userId: string,
  targetPlanId = 'professional_50'
): { success: boolean; isTrialActive?: boolean; error?: string; message?: string; trialExpiresAt?: string; planId?: string } {
  const db = getDatabase();
  const user = getUserById(userId);
  if (!user) {
    return { success: false, error: 'USER_NOT_FOUND', message: 'User account not found.' };
  }

  const runActivation = () => {
    const userRow = db.prepare('SELECT trial_used, trial_expires_at FROM auth_users WHERE id = ?').get(userId) as TrialUserRow | undefined;
    const existingSub = db.prepare("SELECT id FROM commercial_subscriptions WHERE user_id = ? AND billing_cycle = 'TRIAL' LIMIT 1").get(userId) as { id: string } | undefined;

    if (userRow?.trial_used || existingSub) {
      return {
        success: false,
        error: 'TRIAL_ALREADY_USED',
        message: 'A 7-day trial has already been used for this account.',
      };
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const nowStr = now.toISOString();
    const expStr = expiresAt.toISOString();

    db.prepare(`
      UPDATE auth_users
      SET plan_id = ?, trial_started_at = ?, trial_expires_at = ?, trial_used = 1, updated_at = ?
      WHERE id = ?
    `).run(targetPlanId, nowStr, expStr, nowStr, userId);

    syncCommercialMirrorFromAuthSqlite(db, userId);

    // Create active trial subscription record
    const subId = `sub_trial_${Date.now()}`;
    db.prepare(`
      INSERT INTO commercial_subscriptions (
        id, user_id, plan_id, license_id, status, billing_cycle, starts_at, expires_at, payment_provider, created_at
      ) VALUES (?, ?, ?, NULL, 'ACTIVE', 'TRIAL', ?, ?, 'DIRECT_TRIAL', ?)
    `).run(subId, userId, targetPlanId, nowStr, expStr, nowStr);

    return {
      success: true,
      isTrialActive: true,
      message: `7-day trial activated for ${targetPlanId}!`,
      trialExpiresAt: expStr,
      planId: targetPlanId,
    };
  };

  const dbTx = db as unknown as SqliteDbWithTransaction;
  if (typeof dbTx.transaction === 'function') {
    return dbTx.transaction(runActivation)();
  }
  return runActivation();
}

/**
 * Checks server-side trial eligibility and status for a user.
 */
export function getUserTrialStatus(userId: string): {
  isEligibleForTrial: boolean;
  isTrialActive: boolean;
  trialStartedAt?: string;
  trialExpiresAt?: string;
  daysRemaining?: number;
  planId?: string;
} {
  const user = getUserById(userId);
  if (!user) {
    return { isEligibleForTrial: false, isTrialActive: false };
  }

  const trialUsed = Boolean(user.trialUsed);
  const trialExpiresAt = user.trialExpiresAt;
  const isTrialActive = Boolean(
    trialExpiresAt && new Date(trialExpiresAt).getTime() > Date.now()
  );

  let daysRemaining = 0;
  if (isTrialActive && trialExpiresAt) {
    const diffMs = new Date(trialExpiresAt).getTime() - Date.now();
    daysRemaining = Math.max(0, Math.ceil(diffMs / (24 * 60 * 60 * 1000)));
  }

  return {
    isEligibleForTrial: !trialUsed,
    isTrialActive,
    trialStartedAt: user.trialStartedAt,
    trialExpiresAt: user.trialExpiresAt,
    daysRemaining,
    planId: user.planId,
  };
}

function resolveEntitlementPlanSpec(planId: string): CommercialPlan | null {
  const plan = getCommercialPlanById(planId);
  if (plan) return plan;
  const normalized = (planId || '').toLowerCase().trim();
  return (
    DEFAULT_COMMERCIAL_PLANS.find(
      (p) => p.id === planId || p.id.toLowerCase() === normalized || p.tier.toLowerCase() === normalized
    ) || null
  );
}

export interface AuthoritativeEntitlementResolution {
  entitlements: CommercialEntitlements;
  centralUser: AuthUser | null;
  commUser: CommercialUser | null;
  trialStatus: ReturnType<typeof getUserTrialStatus>;
  effectivePlanId: string;
  resolvedQuota: number;
  pgPaidPlan: string | null;
  pgAuthIsPaid: boolean;
  expiredTrialNoPaidPg: boolean;
}

const COMMERCIAL_PG_MODELS = [
  'auth_users',
  'commercial_users',
  'commercial_subscriptions',
  'licenses',
  'commercial_devices',
  'review_reward_claims',
  'commercial_plans',
] as const;

function applyFeatureOverridesToCapabilities(
  capabilities: Record<FeatureCapability, boolean>,
  featureOverrides?: CommercialUser['featureOverrides'],
): Record<FeatureCapability, boolean> {
  if (!featureOverrides) return capabilities;
  const merged = { ...capabilities };
  if (featureOverrides.qunkong) merged['automation.synchronizer'] = true;
  if (featureOverrides.multiCore) merged['stealth.multiCore'] = true;
  if (featureOverrides.apiDaemon) merged['api.localDaemon'] = true;
  if (featureOverrides.rpa) merged['automation.rpa'] = true;
  return merged;
}

function buildCapabilityCheckResult(
  capability: FeatureCapability,
  entitled: boolean,
  reason?: string,
) {
  const req = CAPABILITY_REQUIREMENTS[capability] || {
    requiredTier: 'PRO' as CommercialPlanTier,
    planName: 'Professional',
    featureName: capability,
  };
  return {
    allowed: entitled,
    entitled,
    ...(reason ? { reason } : {}),
    requiredPlan: req.requiredTier,
    ...req,
  };
}

function buildTrialStatusFromUser(user: CommercialUser | null) {
  if (!user) {
    return { isEligibleForTrial: false, isTrialActive: false };
  }
  const trialUsed = Boolean(user.trialUsed);
  const trialExpiresAt = user.trialExpiresAt;
  const isTrialActive = Boolean(
    trialExpiresAt && new Date(trialExpiresAt).getTime() > Date.now(),
  );
  let daysRemaining = 0;
  if (isTrialActive && trialExpiresAt) {
    const diffMs = new Date(trialExpiresAt).getTime() - Date.now();
    daysRemaining = Math.max(0, Math.ceil(diffMs / (24 * 60 * 60 * 1000)));
  }
  return {
    isEligibleForTrial: !trialUsed,
    isTrialActive,
    trialStartedAt: user.trialStartedAt,
    trialExpiresAt: user.trialExpiresAt,
    daysRemaining,
    planId: user.planId,
  };
}

function isFreePlanIdStrict(planId: string | null | undefined): boolean {
  const norm = (planId || '').toLowerCase().trim();
  return !norm || norm === 'plan_free' || norm === 'free';
}

function extractPlanIdFromNotes(notes: string | null | undefined): string | null {
  if (!notes) return null;
  const match = notes.match(/Plan:\s*([a-zA-Z0-9_-]+)/i);
  return match?.[1]?.trim() || null;
}

async function resolvePgOnlyAuthoritativeEntitlementsAsync(
  pg: PrismaClient,
  userId: string,
  targetDeviceId?: string,
  targetDeviceName?: string,
  legacyDeviceId?: string,
): Promise<AuthoritativeEntitlementResolution> {
  await syncCommercialPlansWithPostgresAsync().catch((err) => {
    log.debug('Plan sync before PG entitlement evaluation warning', {
      err: err instanceof Error ? err.message : String(err),
    });
  });

  const currentDeviceId = targetDeviceId || getDeviceId();
  const currentDeviceName = targetDeviceName || getDeviceName();
  const defaultFreePlan = DEFAULT_COMMERCIAL_PLANS[0];
  const runningCount = processManager.getRunningCount();

  let profilesCount = 0;
  try {
    if (pg.cloud_profiles && typeof pg.cloud_profiles.count === 'function') {
      profilesCount = await pg.cloud_profiles.count({ where: { owner_id: userId } });
    }
  } catch {
    profilesCount = 0;
  }

  const [user, centralUser] = await Promise.all([
    getUserByIdAsync(userId),
    getCentralUserByIdAsync(userId).catch(() => null),
  ]);

  if (!user) {
    const capabilities = resolveCapabilitiesForPlan(defaultFreePlan);
    const entitlements: CommercialEntitlements = {
      allowed: true,
      planId: 'free',
      maxProfiles: defaultFreePlan.limits.maxProfiles,
      isTrialActive: false,
      user: {
        id: userId || 'LOCAL_CLIENT',
        email: centralUser?.email || 'unknown@mahibrowser.local',
        name: centralUser?.name || centralUser?.email?.split('@')[0] || 'User',
        role: 'USER',
        status: 'ACTIVE',
        planId: defaultFreePlan.id,
      },
      plan: defaultFreePlan,
      device: {
        deviceId: currentDeviceId,
        status: 'ACTIVE',
        isAuthorized: true,
      },
      limits: {
        ...defaultFreePlan.limits,
        maxProfiles: defaultFreePlan.limits.maxProfiles,
      },
      capabilities,
      features: {
        ...capabilities,
        uniqueFingerprints: true,
        cloudSync: true,
      } as unknown as Record<FeatureCapability, boolean>,
      usage: {
        profilesCount,
        runningProfilesCount: runningCount,
        activeDevicesCount: 1,
      },
    };
    return {
      entitlements,
      centralUser,
      commUser: null,
      trialStatus: { isEligibleForTrial: false, isTrialActive: false },
      effectivePlanId: 'free',
      resolvedQuota: defaultFreePlan.limits.maxProfiles,
      pgPaidPlan: null,
      pgAuthIsPaid: false,
      expiredTrialNoPaidPg: false,
    };
  }

  const trialStatus = buildTrialStatusFromUser(user);

  if (user.status === 'BANNED' || user.status === 'SUSPENDED') {
    const reason =
      user.status === 'BANNED'
        ? 'Account has been banned by an administrator.'
        : 'Account is currently suspended.';
    const freeCaps = resolveCapabilitiesForCanonicalPlan('free');
    const entitlements: CommercialEntitlements = {
      allowed: false,
      reason,
      planId: 'free',
      maxProfiles: 0,
      isTrialActive: false,
      user,
      plan: defaultFreePlan,
      device: {
        deviceId: currentDeviceId,
        status: 'REVOKED',
        isAuthorized: false,
      },
      limits: { ...defaultFreePlan.limits, maxProfiles: 0, maxConcurrentRunning: 0 },
      capabilities: freeCaps,
      features: { ...freeCaps } as unknown as Record<FeatureCapability, boolean>,
      usage: { profilesCount: 0, runningProfilesCount: 0, activeDevicesCount: 0 },
    };
    return {
      entitlements,
      centralUser,
      commUser: user,
      trialStatus,
      effectivePlanId: 'plan_free',
      resolvedQuota: 0,
      pgPaidPlan: null,
      pgAuthIsPaid: false,
      expiredTrialNoPaidPg: false,
    };
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const [rawSubs, rawLics, approvedReviewClaim] = await Promise.all([
    pg.commercial_subscriptions.findMany({
      where: { user_id: user.id, status: { in: ['ACTIVE', 'TRIAL'] } },
      orderBy: { starts_at: 'desc' },
    }),
    pg.licenses.findMany({
      where: { account_id: user.id, status: 'ACTIVE' },
      orderBy: { created_at: 'desc' },
    }),
    pg.review_reward_claims.findFirst({
      where: { user_id: user.id, status: 'APPROVED', reward_type: 'PROFILE_QUOTA_5' },
    }),
  ]);

  const approvedReviewFloor = approvedReviewClaim ? 20 : 15;
  const expiredSubsToMark: string[] = [];
  const activeSubs: CommercialSubscription[] = [];
  let lastExpiredSub: CommercialSubscription | undefined;

  for (const row of rawSubs) {
    const isTrialSub = row.billing_cycle === 'TRIAL' || row.status === 'TRIAL';
    const expMs = row.expires_at ? new Date(row.expires_at).getTime() : NaN;
    const trialExpMs = user.trialExpiresAt ? new Date(user.trialExpiresAt).getTime() : NaN;
    const isExpired = Boolean(
      (Number.isFinite(expMs) && expMs <= nowMs) ||
        (isTrialSub && Number.isFinite(trialExpMs) && trialExpMs <= nowMs),
    );
    const mapped: CommercialSubscription = {
      id: row.id,
      userId: row.user_id,
      planId: row.plan_id,
      licenseId: row.license_id || undefined,
      status: isExpired ? 'EXPIRED' : (row.status as CommercialSubscription['status']),
      billingCycle: row.billing_cycle as CommercialSubscription['billingCycle'],
      startsAt: row.starts_at,
      expiresAt: row.expires_at,
      paymentProvider: row.payment_provider || undefined,
      externalSubId: row.external_sub_id || undefined,
      createdAt: row.created_at,
    };
    if (isExpired) {
      expiredSubsToMark.push(row.id);
      if (!lastExpiredSub) lastExpiredSub = mapped;
    } else {
      activeSubs.push(mapped);
    }
  }

  activeSubs.sort((a, b) => {
    const aTrial = a.billingCycle === 'TRIAL' || a.status === 'TRIAL' ? 1 : 0;
    const bTrial = b.billingCycle === 'TRIAL' || b.status === 'TRIAL' ? 1 : 0;
    if (aTrial !== bTrial) return aTrial - bTrial;
    const rankDiff = getEntitlementPlanRank(b.planId) - getEntitlementPlanRank(a.planId);
    if (rankDiff !== 0) return rankDiff;
    return String(b.startsAt || '').localeCompare(String(a.startsAt || ''));
  });

  const activeLics = rawLics
    .filter((lic) => !lic.expires_at || new Date(lic.expires_at).getTime() > nowMs)
    .map((lic) => ({
      row: lic,
      extractedPlanId: extractPlanIdFromNotes(lic.notes) || (!isFreePlanIdStrict(user.planId) ? user.planId : 'plan_pro'),
    }))
    .sort((a, b) => {
      const rankDiff = getEntitlementPlanRank(b.extractedPlanId) - getEntitlementPlanRank(a.extractedPlanId);
      if (rankDiff !== 0) return rankDiff;
      return String(b.row.created_at || '').localeCompare(String(a.row.created_at || ''));
    });

  const topSub = activeSubs[0];
  const topLic = activeLics[0];

  if (expiredSubsToMark.length > 0) {
    await pg.commercial_subscriptions
      .updateMany({
        where: { id: { in: expiredSubsToMark } },
        data: { status: 'EXPIRED', updated_at: nowIso },
      })
      .catch((err) => {
        log.warn('Failed marking expired PG subscriptions EXPIRED', {
          userId: user.id,
          err: err instanceof Error ? err.message : String(err),
        });
      });
  }

  const isTrialActive = trialStatus.isTrialActive;
  const trialPlanMatch = Boolean(
    user.planId === 'plan_trial' ||
      user.planId === 'trial_50' ||
      user.planId === 'trial' ||
      (user.planId === 'professional_50' &&
        (user.signupIntent === 'trial' || topSub?.billingCycle === 'TRIAL' || lastExpiredSub?.billingCycle === 'TRIAL')),
  );
  const hasExpiredTrialPlanOnly = Boolean(user.trialExpiresAt && !isTrialActive && trialPlanMatch);

  if (!topSub && !topLic && ((expiredSubsToMark.length > 0 && isFreePlanIdStrict(user.planId) === false && lastExpiredSub?.billingCycle === 'TRIAL') || hasExpiredTrialPlanOnly)) {
    user.planId = 'plan_free';
    user.profileQuota = approvedReviewFloor;
    await pg.auth_users
      .update({
        where: { id: user.id },
        data: { plan_id: 'plan_free', profile_quota: approvedReviewFloor, updated_at: nowIso },
      })
      .catch((err) => {
        log.warn('Failed downgrading expired PG trial auth_user to plan_free', {
          userId: user.id,
          err: err instanceof Error ? err.message : String(err),
        });
      });
    await pg.commercial_users
      .updateMany({
        where: { id: user.id },
        data: { plan_id: 'plan_free', updated_at: nowIso },
      })
      .catch(() => {});
  }

  let effectiveSub: CommercialSubscription | undefined = topSub || lastExpiredSub;
  let licenseInfo: CommercialEntitlements['license'] | undefined;

  if (!topSub && topLic) {
    const lic = topLic.row;
    const licPlanId = topLic.extractedPlanId;
    effectiveSub = {
      id: `sub_lic_${lic.id}`,
      userId: user.id,
      planId: licPlanId,
      licenseId: lic.id,
      status: 'ACTIVE',
      billingCycle:
        lic.duration_type === 'LIFETIME'
          ? 'LIFETIME'
          : lic.duration_type === '365_DAYS'
            ? 'ANNUAL'
            : 'MONTHLY',
      startsAt: lic.starts_at || lic.created_at,
      expiresAt: lic.expires_at ?? null,
      paymentProvider: 'ADMIN_LICENSE',
      createdAt: lic.created_at,
    };
    licenseInfo = {
      id: lic.id,
      keyMasked: lic.key_masked,
      status: lic.status as LicenseStatus,
      expiresAt: lic.expires_at ?? null,
    };
    if (isFreePlanIdStrict(user.planId)) {
      user.planId = licPlanId;
    }
  } else if (topSub?.licenseId) {
    const linkedLic = rawLics.find((l) => l.id === topSub.licenseId);
    if (linkedLic) {
      licenseInfo = {
        id: linkedLic.id,
        keyMasked: linkedLic.key_masked,
        status: linkedLic.status as LicenseStatus,
        expiresAt: linkedLic.expires_at ?? null,
      };
    }
  }

  const paidSubActive = Boolean(
    topSub && !(topSub.billingCycle === 'TRIAL' || topSub.status === 'TRIAL') && !isFreePlanIdStrict(topSub.planId),
  );
  const pgEntitlementPlan = paidSubActive
    ? topSub?.planId || null
    : topLic
      ? topLic.extractedPlanId
      : null;
  const pgAuthIsPaid = Boolean(!hasExpiredTrialPlanOnly && !isFreePlanIdStrict(user.planId));
  const isTrialUser = Boolean(
    isTrialActive &&
      (user.signupIntent === 'trial' || topSub?.billingCycle === 'TRIAL' || topSub?.status === 'TRIAL'),
  );
  const pgPaidPlan =
    !hasExpiredTrialPlanOnly && !(isTrialActive && !paidSubActive && !topLic && trialPlanMatch)
      ? (pgAuthIsPaid ? user.planId : pgEntitlementPlan) || null
      : null;
  const effectiveSubOrDirectActive = Boolean(topSub || topLic || pgAuthIsPaid);

  const chosenPlanId = pgPaidPlan || (isTrialUser ? 'professional_50' : effectiveSubOrDirectActive ? user.planId : 'plan_free');
  const effectivePlanObj =
    !isTrialUser && !effectiveSubOrDirectActive
      ? defaultFreePlan
      : resolveEntitlementPlanSpec(chosenPlanId) || defaultFreePlan;

  const baseCaps = resolveCapabilitiesForPlan(effectivePlanObj, effectiveSub);
  const capabilities = applyFeatureOverridesToCapabilities(baseCaps, user.featureOverrides);

  const devReg = await registerOrUpdateDeviceAsync({
    userId: user.id,
    licenseId: effectiveSub?.licenseId,
    deviceId: currentDeviceId,
    legacyDeviceId,
    deviceName: currentDeviceName,
    maxAllowedDevices: effectivePlanObj.limits.maxDevices,
  });
  const userDevices = await getUserDevicesAsync(user.id);
  const activeDevCount = userDevices.filter((d) => d.status === 'ACTIVE').length;
  const isDeviceAuthorized = devReg.success;

  const displayPlanId =
    isTrialUser && isTrialActive && !paidSubActive && !topLic
      ? 'trial_50'
      : effectivePlanObj.id.replace('plan_', '') || 'free';
  const bonusProfiles = user.bonusProfiles || 0;
  const planBaseMaxProfiles =
    isTrialUser && isTrialActive && !paidSubActive && !topLic
      ? 50
      : effectivePlanObj.limits.maxProfiles;
  const isLifetimePlan = Boolean(
    (topSub && topSub.expiresAt === null) ||
      (topLic && (topLic.row.duration_type === 'LIFETIME' || !topLic.row.expires_at)),
  );
  const hasExpiredTrialHistory = Boolean(
    user.trialUsed || (user.trialExpiresAt && new Date(user.trialExpiresAt).getTime() <= nowMs),
  );

  let baseMaxProfiles = planBaseMaxProfiles;
  if (isLifetimePlan || effectiveSubOrDirectActive) {
    baseMaxProfiles = Math.max(planBaseMaxProfiles, user.profileQuota || 0);
  } else {
    baseMaxProfiles = hasExpiredTrialHistory
      ? Math.max(planBaseMaxProfiles, approvedReviewFloor)
      : Math.max(planBaseMaxProfiles, user.profileQuota || 0, approvedReviewFloor);
  }
  const effectiveMaxProfiles = baseMaxProfiles + bonusProfiles;
  const effectivePlanId = isTrialUser && !paidSubActive && !topLic ? user.planId : effectivePlanObj.id;

  const entitlements: CommercialEntitlements = {
    allowed: isDeviceAuthorized,
    reason: isDeviceAuthorized ? undefined : devReg.message,
    planId: displayPlanId,
    maxProfiles: effectiveMaxProfiles,
    isTrialActive,
    user,
    plan: effectivePlanObj,
    subscription: effectiveSub,
    license: licenseInfo,
    device: {
      deviceId: currentDeviceId,
      status: isDeviceAuthorized ? 'ACTIVE' : 'REVOKED',
      isAuthorized: isDeviceAuthorized,
    },
    limits: {
      ...effectivePlanObj.limits,
      maxProfiles: effectiveMaxProfiles,
    },
    capabilities,
    features: {
      ...capabilities,
      uniqueFingerprints: true,
      cloudSync: true,
    } as unknown as Record<FeatureCapability, boolean>,
    usage: {
      profilesCount,
      runningProfilesCount: runningCount,
      activeDevicesCount: activeDevCount,
    },
  };

  return {
    entitlements,
    centralUser,
    commUser: user,
    trialStatus,
    effectivePlanId,
    resolvedQuota: effectiveMaxProfiles,
    pgPaidPlan,
    pgAuthIsPaid,
    expiredTrialNoPaidPg: hasExpiredTrialPlanOnly && !paidSubActive && !topLic,
  };
}

/**
 * Resolves user entitlements with PostgreSQL `auth_users`, `commercial_subscriptions`,
 * and `licenses` taking precedence over potentially stale SQLite rows.
 */
export async function resolveAuthoritativeEntitlementsAsync(
  userId: string,
  targetDeviceId?: string,
  targetDeviceName?: string,
  legacyDeviceId?: string
): Promise<AuthoritativeEntitlementResolution> {
  const fullPg = resolvePgClient(COMMERCIAL_PG_MODELS, 'CommercialEntitlementService');
  if (fullPg) {
    return resolvePgOnlyAuthoritativeEntitlementsAsync(
      fullPg,
      userId,
      targetDeviceId,
      targetDeviceName,
      legacyDeviceId,
    );
  }

  const baseEntitlements = evaluateUserEntitlements(userId, targetDeviceId, targetDeviceName, legacyDeviceId);
  const trialStatus = getUserTrialStatus(userId);
  const commUser = getUserById(userId);

  let centralUser: AuthUser | null = null;
  try {
    centralUser = await getCentralUserByIdAsync(userId);
  } catch (err) {
    log.debug('Skipped central PG user fetch during entitlement resolution', {
      userId,
      err: err instanceof Error ? err.message : String(err),
    });
  }

  const pgEntitlement = await fetchActivePgEntitlementAsync(userId);
  const expiredTrialNoPaidPg = isCentralUserExpiredTrialWithoutPaidPg(centralUser, pgEntitlement, baseEntitlements);
  const pgAuthPlan = centralUser?.planId;
  const pgAuthIsPaid = Boolean(pgAuthPlan && pgAuthPlan !== 'plan_free' && pgAuthPlan !== 'free');
  const isTrialWithUnbumpedQuota = Boolean(
    (trialStatus.isTrialActive || baseEntitlements?.isTrialActive) &&
      !pgEntitlement.hasAuthoritativePaid &&
      (pgAuthPlan === 'professional_50' || pgAuthPlan === 'trial_50' || pgAuthPlan === 'trial')
  );
  const pgPaidPlan =
    !expiredTrialNoPaidPg && !isTrialWithUnbumpedQuota
      ? (pgAuthIsPaid ? pgAuthPlan : pgEntitlement.authoritativePlanId) || null
      : null;

  const isBannedOrSuspended =
    (centralUser?.status as string | undefined) === 'BANNED' ||
    centralUser?.status === 'SUSPENDED' ||
    baseEntitlements?.user?.status === 'BANNED' ||
    baseEntitlements?.user?.status === 'SUSPENDED';

  const sqlitePlanOrFree = expiredTrialNoPaidPg
    ? 'plan_free'
    : baseEntitlements?.planId || commUser?.planId || centralUser?.planId || 'plan_free';
  const effectivePlanId = isBannedOrSuspended ? 'plan_free' : pgPaidPlan || sqlitePlanOrFree;
  const isFree = effectivePlanId === 'plan_free' || effectivePlanId === 'free';
  const pgPlanSpec = !isBannedOrSuspended && pgPaidPlan ? resolveEntitlementPlanSpec(pgPaidPlan) : null;

  const resolvedQuota = isBannedOrSuspended
    ? 0
    : isFree
      ? Math.max(
          15,
          baseEntitlements?.maxProfiles || 15,
          isPostgresConfigured() && !expiredTrialNoPaidPg ? centralUser?.profileQuota || 0 : 0
        )
      : pgPaidPlan
        ? pgAuthIsPaid
          ? centralUser?.profileQuota || pgPlanSpec?.limits?.maxProfiles || baseEntitlements?.maxProfiles || 15
          : pgPlanSpec?.limits?.maxProfiles || baseEntitlements?.maxProfiles || centralUser?.profileQuota || 15
        : baseEntitlements?.maxProfiles || centralUser?.profileQuota || 15;

  let effectiveEntitlements = baseEntitlements;
  const entitlementsNeedPgSync = Boolean(
    !isBannedOrSuspended &&
      pgPaidPlan &&
      pgPlanSpec &&
      (baseEntitlements?.planId !== pgPlanSpec.id ||
        (baseEntitlements?.maxProfiles || 0) < resolvedQuota ||
        getEntitlementPlanRank(pgPaidPlan) > getEntitlementPlanRank(baseEntitlements?.planId))
  );

  if (isBannedOrSuspended) {
    const freePlan = DEFAULT_COMMERCIAL_PLANS[0];
    const freeCaps = resolveCapabilitiesForCanonicalPlan('free');
    effectiveEntitlements = {
      ...baseEntitlements,
      allowed: false,
      planId: 'free',
      maxProfiles: 0,
      plan: freePlan,
      limits: { ...freePlan.limits, maxProfiles: 0, maxConcurrentRunning: 0 },
      capabilities: freeCaps,
      features: { ...freeCaps } as unknown as Record<FeatureCapability, boolean>,
    };
  } else if (entitlementsNeedPgSync && pgPlanSpec) {
    const capabilities = resolveCapabilitiesForPlan(pgPlanSpec);
    effectiveEntitlements = {
      ...baseEntitlements,
      planId: pgPlanSpec.id,
      maxProfiles: resolvedQuota,
      plan: pgPlanSpec,
      limits: { ...pgPlanSpec.limits, maxProfiles: resolvedQuota },
      capabilities,
      features: { ...capabilities } as unknown as Record<FeatureCapability, boolean>,
    };
  } else if (expiredTrialNoPaidPg && baseEntitlements?.planId !== 'free') {
    const freePlan = DEFAULT_COMMERCIAL_PLANS[0];
    const freeCaps = resolveCapabilitiesForCanonicalPlan('free');
    effectiveEntitlements = {
      ...baseEntitlements,
      planId: 'free',
      maxProfiles: resolvedQuota,
      isTrialActive: false,
      plan: freePlan,
      limits: { ...freePlan.limits, maxProfiles: resolvedQuota },
      capabilities: freeCaps,
      features: { ...freeCaps } as unknown as Record<FeatureCapability, boolean>,
    };
  } else if (isFree && resolvedQuota > (baseEntitlements?.maxProfiles || 0)) {
    effectiveEntitlements = {
      ...baseEntitlements,
      maxProfiles: resolvedQuota,
      limits: { ...baseEntitlements.limits, maxProfiles: resolvedQuota },
    };
  }

  return {
    entitlements: effectiveEntitlements,
    centralUser,
    commUser,
    trialStatus,
    effectivePlanId,
    resolvedQuota,
    pgPaidPlan: isBannedOrSuspended ? null : pgPaidPlan,
    pgAuthIsPaid,
    expiredTrialNoPaidPg,
  };
}

export async function evaluateUserEntitlementsAsync(
  userId: string,
  targetDeviceId?: string,
  targetDeviceName?: string,
  legacyDeviceId?: string
): Promise<CommercialEntitlements> {
  const resolved = await resolveAuthoritativeEntitlementsAsync(
    userId,
    targetDeviceId,
    targetDeviceName,
    legacyDeviceId
  );
  return resolved.entitlements;
}

export async function checkCapabilityAsync(
  userId: string,
  capability: FeatureCapability,
) {
  const fullPg = resolvePgClient(COMMERCIAL_PG_MODELS, 'checkCapabilityAsync');
  if (!fullPg) {
    return checkCapability(userId, capability);
  }
  const { entitlements } = await resolveAuthoritativeEntitlementsAsync(userId);
  if (entitlements.user?.status === 'SUSPENDED' || entitlements.user?.status === 'BANNED') {
    return buildCapabilityCheckResult(capability, false, 'Account access is suspended or unauthorized.');
  }
  const isAllowed = Boolean(entitlements.capabilities?.[capability]);
  const req = CAPABILITY_REQUIREMENTS[capability] || {
    requiredTier: 'PRO' as CommercialPlanTier,
    planName: 'Professional',
    featureName: capability,
  };
  if (!isAllowed) {
    return buildCapabilityCheckResult(
      capability,
      false,
      `The feature "${req.featureName}" requires the ${req.planName} plan (${req.requiredTier}) or higher. Please upgrade your plan to unlock this feature.`,
    );
  }
  return buildCapabilityCheckResult(capability, true);
}

export async function assertEntitledAsync(userId: string, capability: FeatureCapability): Promise<void> {
  const res = await checkCapabilityAsync(userId, capability);
  if (!res.entitled) {
    const err = Object.assign(
      new Error(res.reason || `Feature "${capability}" is not included in current plan.`),
      {
        code: 'FEATURE_NOT_INCLUDED',
        status: 403,
        capability,
        requiredPlan: res.requiredTier,
        requiredTier: res.requiredTier,
        planName: res.planName,
        featureName: res.featureName,
      },
    ) as EntitlementCapabilityError;
    throw err;
  }
}

export async function canCreateProfileAsync(userId: string): Promise<{ allowed: boolean; message?: string }> {
  const fullPg = resolvePgClient(COMMERCIAL_PG_MODELS, 'canCreateProfileAsync');
  if (!fullPg) {
    return canCreateProfile(userId);
  }
  const { entitlements } = await resolveAuthoritativeEntitlementsAsync(userId);
  if (entitlements.user?.status === 'SUSPENDED' || entitlements.user?.status === 'BANNED') {
    return { allowed: false, message: `Account is ${entitlements.user.status.toLowerCase()}.` };
  }
  const currentCount = entitlements.usage.profilesCount;
  const maxProfiles = entitlements.limits.maxProfiles;
  if (currentCount >= maxProfiles) {
    return {
      allowed: false,
      message: `Profile creation limit reached (${currentCount}/${maxProfiles}) for plan "${entitlements.plan.name}". Please upgrade your plan to add more profiles.`,
    };
  }
  return { allowed: true };
}

export async function canLaunchProfileAsync(
  userId?: string,
  runningCountOverride?: number,
): Promise<{ allowed: boolean; message?: string }> {
  const fullPg = resolvePgClient(COMMERCIAL_PG_MODELS, 'canLaunchProfileAsync');
  if (!fullPg) {
    return canLaunchProfile(userId, runningCountOverride);
  }
  const effectiveUserId = userId || resolveDefaultOwnerId();
  const { entitlements } = await resolveAuthoritativeEntitlementsAsync(effectiveUserId);
  if (entitlements.user?.status === 'SUSPENDED' || entitlements.user?.status === 'BANNED') {
    return { allowed: false, message: `Account is ${entitlements.user.status.toLowerCase()}.` };
  }
  const maxConcurrent =
    typeof entitlements.limits?.maxConcurrentRunning === 'number'
      ? entitlements.limits.maxConcurrentRunning
      : DEFAULT_COMMERCIAL_PLANS[0].limits.maxConcurrentRunning;
  const runningCount =
    typeof runningCountOverride === 'number'
      ? runningCountOverride
      : processManager.getRunningCount();
  if (maxConcurrent >= 0 && runningCount >= maxConcurrent) {
    return {
      allowed: false,
      message: `Concurrent running limit reached (${runningCount}/${maxConcurrent}). Please close an active profile or upgrade your plan.`,
    };
  }
  return { allowed: true };
}

export async function activateCommercialLicenseForUserAsync(
  userId: string,
  rawKey: string,
  deviceId?: string,
  deviceName?: string,
): Promise<{ success: boolean; message: string; entitlements?: CommercialEntitlements }> {
  const pg = resolvePgClient(COMMERCIAL_PG_MODELS, 'activateCommercialLicenseForUserAsync');
  if (!pg) {
    return activateCommercialLicenseForUser(userId, rawKey, deviceId, deviceName);
  }

  const user = await getUserByIdAsync(userId);
  if (!user) {
    return { success: false, message: 'User account not found.' };
  }

  const normalized = normalizeLicenseKey(rawKey || '');
  if (!normalized) {
    return { success: false, message: 'Invalid license key format.' };
  }
  const keyHash = hashLicenseKey(normalized);
  const licRow = await pg.licenses.findUnique({
    where: { license_key_hash: keyHash },
  });
  if (!licRow) {
    return { success: false, message: 'License key not found.' };
  }
  if (licRow.account_id && licRow.account_id !== user.id) {
    return { success: false, message: 'License key is already bound to another account.' };
  }

  const evaluatedStatus = evaluateServerStatus(
    licRow.status as LicenseStatus,
    licRow.expires_at,
    licRow.revoked_at,
  );
  if (evaluatedStatus !== 'ACTIVE' && evaluatedStatus !== 'NOT_ACTIVATED') {
    return { success: false, message: `License key cannot be activated (status: ${evaluatedStatus}).` };
  }

  await syncCommercialPlansWithPostgresAsync().catch(() => {});
  const targetPlanId = extractPlanIdFromNotes(licRow.notes) || 'plan_pro';
  const targetPlan = resolveEntitlementPlanSpec(targetPlanId) || getCommercialPlanById('plan_pro') || DEFAULT_COMMERCIAL_PLANS[1];
  const nowIso = new Date().toISOString();
  const subExpiresAt =
    licRow.duration_type === 'LIFETIME'
      ? null
      : licRow.expires_at || new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString();
  const billingCycle =
    licRow.duration_type === 'LIFETIME'
      ? 'LIFETIME'
      : licRow.duration_type === '365_DAYS'
        ? 'ANNUAL'
        : 'MONTHLY';

  await ensurePgCommercialMirror(pg, user.id);
  await pg.licenses.update({
    where: { id: licRow.id },
    data: {
      account_id: user.id,
      status: 'ACTIVE',
      last_validation_at: nowIso,
    },
  });
  await pg.auth_users.update({
    where: { id: user.id },
    data: {
      plan_id: targetPlan.id,
      profile_quota: targetPlan.limits.maxProfiles,
      updated_at: nowIso,
    },
  });
  await pg.commercial_users.updateMany({
    where: { id: user.id },
    data: {
      plan_id: targetPlan.id,
      updated_at: nowIso,
    },
  });
  await pg.commercial_subscriptions.create({
    data: {
      id: `sub_${Date.now()}`,
      user_id: user.id,
      plan_id: targetPlan.id,
      license_id: licRow.id,
      status: 'ACTIVE',
      billing_cycle: billingCycle,
      starts_at: nowIso,
      expires_at: subExpiresAt,
      payment_provider: 'LICENSE_KEY',
      created_at: nowIso,
    },
  });

  const entitlements = await evaluateUserEntitlementsAsync(user.id, deviceId, deviceName);
  return {
    success: true,
    message: `License successfully activated! Account upgraded to ${targetPlan.name}.`,
    entitlements,
  };
}

export async function activateUserTrialAsync(
  userId: string,
  targetPlanId = 'professional_50',
): Promise<{
  success: boolean;
  isTrialActive?: boolean;
  error?: string;
  message?: string;
  trialExpiresAt?: string;
  planId?: string;
}> {
  const pg = resolvePgClient(
    ['auth_users', 'commercial_users', 'commercial_subscriptions'],
    'activateUserTrialAsync',
  );
  if (!pg) {
    return activateUserTrial(userId, targetPlanId);
  }

  const runActivation = async (tx: PrismaClient) => {
    const [authRow, existingTrialSub] = await Promise.all([
      tx.auth_users.findUnique({
        where: { id: userId },
        select: { id: true, trial_used: true, trial_expires_at: true },
      }),
      tx.commercial_subscriptions.findFirst({
        where: { user_id: userId, billing_cycle: 'TRIAL' },
        select: { id: true },
      }),
    ]);

    if (!authRow) {
      return { success: false, error: 'USER_NOT_FOUND', message: 'User account not found.' };
    }
    if (authRow.trial_used || existingTrialSub) {
      return {
        success: false,
        error: 'TRIAL_ALREADY_USED',
        message: 'A 7-day trial has already been used for this account.',
      };
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const nowStr = now.toISOString();
    const expStr = expiresAt.toISOString();

    await ensurePgCommercialMirror(tx, userId);
    const claimed = await tx.auth_users.updateMany({
      where: { id: userId, trial_used: 0 },
      data: {
        plan_id: targetPlanId,
        trial_started_at: nowStr,
        trial_expires_at: expStr,
        trial_used: 1,
        updated_at: nowStr,
      },
    });
    if (claimed.count === 0) {
      return {
        success: false,
        error: 'TRIAL_ALREADY_USED',
        message: 'A 7-day trial has already been used for this account.',
      };
    }

    await tx.commercial_users.updateMany({
      where: { id: userId },
      data: {
        plan_id: targetPlanId,
        trial_started_at: nowStr,
        trial_expires_at: expStr,
        trial_used: 1,
        updated_at: nowStr,
      },
    });

    await tx.commercial_subscriptions.create({
      data: {
        id: `sub_trial_${Date.now()}`,
        user_id: userId,
        plan_id: targetPlanId,
        license_id: null,
        status: 'ACTIVE',
        billing_cycle: 'TRIAL',
        starts_at: nowStr,
        expires_at: expStr,
        payment_provider: 'DIRECT_TRIAL',
        created_at: nowStr,
      },
    });

    return {
      success: true,
      isTrialActive: true,
      message: `7-day trial activated for ${targetPlanId}!`,
      trialExpiresAt: expStr,
      planId: targetPlanId,
    };
  };

  if (typeof pg.$transaction === 'function') {
    return pg.$transaction(async (tx) => runActivation(tx as PrismaClient));
  }
  return runActivation(pg);
}

export async function getUserTrialStatusAsync(userId: string): Promise<{
  isEligibleForTrial: boolean;
  isTrialActive: boolean;
  trialStartedAt?: string;
  trialExpiresAt?: string;
  daysRemaining?: number;
  planId?: string;
}> {
  const pg = resolvePgClient(['auth_users', 'commercial_users'], 'getUserTrialStatusAsync');
  if (!pg) {
    return getUserTrialStatus(userId);
  }
  const user = await getUserByIdAsync(userId);
  return buildTrialStatusFromUser(user);
}
