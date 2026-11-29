import { getDatabase } from '../../06_DATABASE/connection.js';
import { isPostgresConfigured } from '../../06_DATABASE/central-repository.js';
import { getCentralUserByIdAsync, type AuthUser } from '../../05_AUTH/central-auth-service.js';
import { syncCommercialMirrorFromAuthSqlite } from '../../05_AUTH/user-model-unifier.js';
import type {
  CommercialEntitlements,
  CommercialPlan,
  CommercialSubscription,
  CommercialUser,
  FeatureCapability,
  CommercialPlanTier,
} from '../../10_CONFIG/shared/types/commercial.js';
import { getUserById } from './commercial-auth-service.js';
import { getCommercialPlanById, DEFAULT_COMMERCIAL_PLANS } from './commercial-plan-service.js';
import { resolveCapabilitiesForCanonicalPlan } from './canonical-plan-catalog.js';
import {
  fetchActivePgEntitlementAsync,
  getEntitlementPlanRank,
  isCentralUserExpiredTrialWithoutPaidPg,
} from './pg-entitlement-resolver.js';
import { registerOrUpdateDevice, getUserDevices } from './commercial-device-service.js';
import { getDeviceId, getDeviceName } from '../../03_HARDWARE/device-id.js';
import { getRealUserProfileCount } from '../../02_BROWSER/services/starter-profiles-service.js';
import { processManager } from '../../02_BROWSER/process-manager.js';
import { validateCurrentLicense, getLicenseById } from '../../04_LICENSING/license-engine.js';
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
