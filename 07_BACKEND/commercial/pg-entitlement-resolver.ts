/**
 * MAHI Browser — PostgreSQL Authoritative Entitlement Resolver
 *
 * Reads active non-expired subscriptions and licenses from PostgreSQL so
 * /v1/account/status, /api/v1/auth/me, and login reconciliation never let
 * stale or empty SQLite rows override a paid PG account.
 */

import type { PrismaClient } from '@prisma/client';
import { isPostgresConfigured } from '../../06_DATABASE/central-repository.js';
import { getPrismaClient } from '../../06_DATABASE/prisma-client.js';
import { CANONICAL_PLAN_CATALOG, legacyPlanIdToCanonical } from './canonical-plan-catalog.js';
import { LEGACY_DEFAULT_PAID_PLAN_ID, isTrialPlanId } from '../../10_CONFIG/shared/plans.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('pg-entitlement-resolver');

interface PgSubscriptionRow {
  id: string;
  user_id: string;
  plan_id: string;
  status: string;
  billing_cycle?: string | null;
  starts_at?: string | null;
  expires_at?: string | Date | null;
}

interface PgLicenseRow {
  id: string;
  account_id: string | null;
  status: string;
  duration_type?: string | null;
  expires_at?: string | Date | null;
  notes?: string | null;
  created_at?: string | null;
}

interface PrismaEntitlementClient {
  commercial_subscriptions?: {
    findMany?: (args: unknown) => Promise<PgSubscriptionRow[]>;
  };
  licenses?: {
    findMany?: (args: unknown) => Promise<PgLicenseRow[]>;
  };
}

export interface ActivePgEntitlement {
  hasActiveSub: boolean;
  activeSubPlanId: string | null;
  activeSubExpiresAt: string | null;
  hasActiveLicense: boolean;
  activeLicensePlanId: string | null;
  activeLicenseExpiresAt: string | null;
  hasLifetimeLicense: boolean;
  authoritativePlanId: string | null;
  authoritativeExpiresAt: string | null;
  hasAuthoritativePaid: boolean;
}

const EMPTY_PG_ENTITLEMENT: ActivePgEntitlement = {
  hasActiveSub: false,
  activeSubPlanId: null,
  activeSubExpiresAt: null,
  hasActiveLicense: false,
  activeLicensePlanId: null,
  activeLicenseExpiresAt: null,
  hasLifetimeLicense: false,
  authoritativePlanId: null,
  authoritativeExpiresAt: null,
  hasAuthoritativePaid: false,
};

function toIsoOrNull(raw: unknown): string | null {
  if (raw == null) return null;
  if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.toISOString();
  const s = String(raw).trim();
  return s ? s : null;
}

function isFutureOrLifetime(expiresAtIso: string | null, nowMs: number): boolean {
  if (!expiresAtIso) return true;
  const ts = new Date(expiresAtIso).getTime();
  return Number.isNaN(ts) || ts > nowMs;
}

function isFreePlanId(planId: string | null | undefined): boolean {
  const norm = (planId || '').toLowerCase().trim();
  return !norm || norm === 'free' || norm === 'plan_free';
}

export function getEntitlementPlanRank(planId: string | null | undefined): number {
  if (!planId) return 0;
  const norm = planId.toLowerCase().trim();
  const canonicalId = legacyPlanIdToCanonical(norm);
  if (canonicalId && CANONICAL_PLAN_CATALOG[canonicalId]) {
    return CANONICAL_PLAN_CATALOG[canonicalId].tierRank;
  }
  if (norm === 'plan_free' || norm === 'free') return 0;
  if (norm.includes('starter')) return 25;
  if (norm.includes('pro')) return 100;
  if (norm.includes('growth') || norm.includes('business')) return 200;
  if (norm.includes('ultimate') || norm.includes('enterprise')) return 1000;
  return 10;
}

function extractPlanIdFromLicenseNotes(notes: string | null | undefined): string | null {
  if (!notes) return null;
  const match = notes.match(/Plan:\s*([a-zA-Z0-9_-]+)/i);
  return match?.[1]?.trim() || null;
}

/**
 * Fetches active non-expired commercial subscriptions and licenses for a user from PostgreSQL.
 * Returns an empty non-paid summary when PostgreSQL is unconfigured or unavailable (e.g. unit tests).
 */
export async function fetchActivePgEntitlementAsync(userId: string): Promise<ActivePgEntitlement> {
  if (!userId || !isPostgresConfigured()) {
    return EMPTY_PG_ENTITLEMENT;
  }

  let prisma: (Partial<PrismaClient> & PrismaEntitlementClient) | null = null;
  try {
    prisma = getPrismaClient() as (Partial<PrismaClient> & PrismaEntitlementClient) | null;
  } catch {
    return EMPTY_PG_ENTITLEMENT;
  }
  if (!prisma) {
    return EMPTY_PG_ENTITLEMENT;
  }

  const nowMs = Date.now();
  let activeSubs: Array<PgSubscriptionRow & { isoExpires: string | null }> = [];
  let activeLics: Array<PgLicenseRow & { isoExpires: string | null; extractedPlanId: string }> = [];

  if (typeof prisma.commercial_subscriptions?.findMany === 'function') {
    try {
      const rows = await prisma.commercial_subscriptions.findMany({
        where: { user_id: userId, status: { in: ['ACTIVE', 'TRIAL'] } },
        orderBy: { starts_at: 'desc' },
      });
      activeSubs = (rows || [])
        .map((r) => ({ ...r, isoExpires: toIsoOrNull(r.expires_at) }))
        .filter((r) => isFutureOrLifetime(r.isoExpires, nowMs) && !isFreePlanId(r.plan_id))
        .sort((a, b) => {
          // Prefer paid non-trial sub, then highest tier rank, then latest starts_at
          const aTrial = a.billing_cycle === 'TRIAL' || a.status === 'TRIAL' ? 1 : 0;
          const bTrial = b.billing_cycle === 'TRIAL' || b.status === 'TRIAL' ? 1 : 0;
          if (aTrial !== bTrial) return aTrial - bTrial;
          const rankDiff = getEntitlementPlanRank(b.plan_id) - getEntitlementPlanRank(a.plan_id);
          if (rankDiff !== 0) return rankDiff;
          return String(b.starts_at || '').localeCompare(String(a.starts_at || ''));
        });
    } catch (err) {
      log.debug('Skipped PG commercial_subscriptions lookup', {
        userId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (typeof prisma.licenses?.findMany === 'function') {
    try {
      const rows = await prisma.licenses.findMany({
        where: { account_id: userId, status: 'ACTIVE' },
        orderBy: { created_at: 'desc' },
      });
      activeLics = (rows || [])
        .map((l) => ({
          ...l,
          isoExpires: toIsoOrNull(l.expires_at),
          extractedPlanId: extractPlanIdFromLicenseNotes(l.notes) || LEGACY_DEFAULT_PAID_PLAN_ID,
        }))
        .filter((l) => isFutureOrLifetime(l.isoExpires, nowMs))
        .sort((a, b) => {
          const rankDiff = getEntitlementPlanRank(b.extractedPlanId) - getEntitlementPlanRank(a.extractedPlanId);
          if (rankDiff !== 0) return rankDiff;
          return String(b.created_at || '').localeCompare(String(a.created_at || ''));
        });
    } catch (err) {
      log.debug('Skipped PG licenses lookup', {
        userId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const topSub = activeSubs[0] || null;
  const topLic = activeLics[0] || null;
  const hasLifetimeLicense = activeLics.some((l) => l.duration_type === 'LIFETIME' || l.isoExpires === null);
  const authoritativePlanId = topSub?.plan_id || topLic?.extractedPlanId || null;

  let authoritativeExpiresAt: string | null = null;
  if (topSub) {
    authoritativeExpiresAt = topSub.isoExpires;
  } else if (topLic) {
    authoritativeExpiresAt = topLic.duration_type === 'LIFETIME' ? null : topLic.isoExpires;
  }

  return {
    hasActiveSub: Boolean(topSub),
    activeSubPlanId: topSub?.plan_id || null,
    activeSubExpiresAt: topSub?.isoExpires || null,
    hasActiveLicense: Boolean(topLic),
    activeLicensePlanId: topLic?.extractedPlanId || null,
    activeLicenseExpiresAt: topLic?.isoExpires || null,
    hasLifetimeLicense,
    authoritativePlanId,
    authoritativeExpiresAt,
    hasAuthoritativePaid: Boolean(topSub || topLic),
  };
}

/**
 * Resolves whether a central PG `auth_users` record reflects an expired trial
 * (without any active paid PG subscription or license backing it).
 */
export function isCentralUserExpiredTrialWithoutPaidPg(
  centralUser: { planId?: string | null; trialExpiresAt?: string | null; trialUsed?: boolean | number | null } | null,
  pgEntitlement: ActivePgEntitlement,
  sqliteEntitlements?: { isTrialActive?: boolean; subscription?: { status?: string; billingCycle?: string } } | null
): boolean {
  if (!centralUser || pgEntitlement.hasAuthoritativePaid) return false;
  if (!isTrialPlanId(centralUser.planId)) {
    return false;
  }
  const pgTrialExpMs = centralUser.trialExpiresAt ? new Date(centralUser.trialExpiresAt).getTime() : NaN;
  if (Number.isFinite(pgTrialExpMs) && pgTrialExpMs <= Date.now()) {
    return true;
  }
  if (
    sqliteEntitlements &&
    !sqliteEntitlements.isTrialActive &&
    sqliteEntitlements.subscription?.status === 'EXPIRED' &&
    sqliteEntitlements.subscription?.billingCycle === 'TRIAL'
  ) {
    return true;
  }
  return false;
}
