import crypto from 'node:crypto';
import { getDatabase, type SqliteWrapper } from '../../06_DATABASE/connection.js';
import { isPostgresConfigured } from '../../06_DATABASE/central-repository.js';
import { getPrismaClient } from '../../06_DATABASE/prisma-client.js';
import { stripCentralUserPrefix, syncCommercialMirrorFromAuthSqlite } from '../../05_AUTH/user-model-unifier.js';
import { FREE_PROFILE_LIMIT } from '../../10_CONFIG/freemium-limits.js';
import type {
  CommercialRole,
  ReviewClaimStatus,
  ReviewClaimStatusResponse,
  ReviewRewardClaimRecord,
  ReviewRewardType,
} from '../../10_CONFIG/shared/types/commercial.js';
import { getCommercialPlanById } from './commercial-plan-service.js';
import { AppError } from '../utils/app-error.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('review-reward-service');

export const TRUSTPILOT_EVALUATE_URL = 'https://www.trustpilot.com/evaluate/mahibrowser.com';
export const FREE_REVIEW_BASE_QUOTA = FREE_PROFILE_LIMIT > 0 ? FREE_PROFILE_LIMIT : 15;
export const FREE_REVIEW_PROFILE_BONUS = 5;
export const PAID_REVIEW_DAYS_BONUS = 7;

interface ReviewClaimDbRow {
  id: string;
  user_id: string;
  platform: string;
  reviewer_name_or_url: string;
  status: string;
  reward_type: string;
  reviewed_by: string | null;
  rejection_reason: string | null;
  created_at: string;
  reviewed_at: string | null;
}

interface AuthUserSummaryRow {
  id: string;
  email: string;
  name: string;
  plan_id: string;
  status: string;
  profile_quota: number;
}

interface SubscriptionTargetRow {
  id: string;
  user_id: string;
  plan_id: string;
  license_id: string | null;
  status: string;
  billing_cycle: string;
  expires_at: string | null;
  created_at: string;
}

interface LicenseTargetRow {
  id: string;
  account_id: string | null;
  status: string;
  expires_at: string | null;
  notes: string | null;
  created_at: string;
}

export interface PgReviewTxClient {
  review_reward_claims?: {
    findUnique: (args: { where: { user_id?: string; id?: string } }) => Promise<ReviewClaimDbRow | null>;
    findMany: (args: {
      where?: { status?: string };
      orderBy?: { created_at: 'asc' | 'desc' };
      take?: number;
      skip?: number;
    }) => Promise<ReviewClaimDbRow[]>;
    create: (args: { data: Omit<ReviewClaimDbRow, never> }) => Promise<ReviewClaimDbRow>;
    update: (args: { where: { id: string }; data: Partial<ReviewClaimDbRow> }) => Promise<ReviewClaimDbRow>;
  };
  auth_users?: {
    findUnique: (args: { where: { id: string } }) => Promise<AuthUserSummaryRow | null>;
    findMany: (args: {
      where: { id: { in: string[] } };
      select: { id: true; email: true; name: true; plan_id: true };
    }) => Promise<Array<{ id: string; email: string; name: string; plan_id: string }>>;
    update: (args: { where: { id: string }; data: { profile_quota?: number; updated_at?: string } }) => Promise<unknown>;
  };
  commercial_subscriptions?: {
    findMany: (args: {
      where: { user_id: string; status: string };
      orderBy?: { created_at: 'asc' | 'desc' };
    }) => Promise<SubscriptionTargetRow[]>;
    update: (args: { where: { id: string }; data: { expires_at: string; updated_at?: string } }) => Promise<unknown>;
  };
  licenses?: {
    findMany: (args: {
      where: { account_id: string; status: string };
      orderBy?: { created_at: 'asc' | 'desc' };
    }) => Promise<LicenseTargetRow[]>;
    update: (args: { where: { id: string }; data: { expires_at: string } }) => Promise<unknown>;
  };
  commercial_audit_logs?: {
    create: (args: {
      data: {
        id: string;
        actor_id: string;
        actor_name: string;
        actor_role: string;
        action: string;
        target_type: string;
        target_id: string;
        details: string;
        ip_address: string | null;
        result: string;
        created_at: string;
      };
    }) => Promise<unknown>;
  };
  $queryRaw?: <T = unknown>(query: TemplateStringsArray, ...values: unknown[]) => Promise<T>;
  $executeRaw?: (query: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>;
  $transaction?: <T>(fn: (tx: PgReviewTxClient) => Promise<T>) => Promise<T>;
}

type RewardTarget =
  | {
      kind: 'PAID_SUBSCRIPTION';
      rewardType: 'SUBSCRIPTION_DAYS_7';
      subscription: SubscriptionTargetRow;
      currentExpiresAt: string;
      linkedLicenses: LicenseTargetRow[];
    }
  | {
      kind: 'PAID_LICENSE';
      rewardType: 'SUBSCRIPTION_DAYS_7';
      license: LicenseTargetRow;
      currentExpiresAt: string;
    }
  | {
      kind: 'FREE_OR_LIFETIME';
      rewardType: 'PROFILE_QUOTA_5';
      baselineQuota: number;
      currentQuota: number;
    };

export interface ReviewRewardServiceOptions {
  pgClientOverride?: PgReviewTxClient | null;
  ipAddress?: string;
}

function isPgUniqueConstraint(err: unknown): boolean {
  const record = err as { code?: unknown; message?: unknown } | null;
  const msg = String(record?.message || '').toLowerCase();
  return (
    record?.code === 'P2002' ||
    record?.code === '23505' ||
    msg.includes('unique constraint') ||
    msg.includes('duplicate key')
  );
}

function isFutureIso(iso: string | null | undefined, nowMs: number): boolean {
  if (!iso) return false;
  const parsed = new Date(iso).getTime();
  return Number.isFinite(parsed) && parsed > nowMs;
}

function addDaysFromNowOrExpiry(currentExpiresAt: string, days: number, nowMs: number): string {
  const parsedMs = new Date(currentExpiresAt).getTime();
  const baseMs = Number.isFinite(parsedMs) && parsedMs > nowMs ? parsedMs : nowMs;
  return new Date(baseMs + days * 24 * 60 * 60 * 1000).toISOString();
}

function isFreePlanId(planId: string | null | undefined): boolean {
  const norm = (planId || '').trim().toLowerCase();
  return !norm || norm === 'plan_free' || norm === 'free';
}

function mapClaimRow(
  row: ReviewClaimDbRow,
  user?: { email?: string; name?: string; plan_id?: string } | null
): ReviewRewardClaimRecord {
  return {
    id: row.id,
    userId: row.user_id,
    userEmail: user?.email,
    userName: user?.name,
    userPlanId: user?.plan_id,
    platform: 'trustpilot',
    reviewerNameOrUrl: row.reviewer_name_or_url,
    status: (row.status || 'PENDING').toUpperCase() as ReviewClaimStatus,
    rewardType: (row.reward_type || 'PROFILE_QUOTA_5') as ReviewRewardType,
    reviewedBy: row.reviewed_by ?? null,
    rejectionReason: row.rejection_reason ?? null,
    createdAt: row.created_at,
    reviewedAt: row.reviewed_at ?? null,
  };
}

/** Validates and normalizes a Trustpilot reviewer name or review URL. */
export function normalizeReviewerNameOrUrl(raw: string): string {
  const withoutControls = Array.from(String(raw || ''), (ch) => {
    const code = ch.charCodeAt(0);
    return code < 32 || code === 127 ? ' ' : ch;
  }).join('');
  const cleaned = withoutControls.replace(/\s+/g, ' ').trim();
  if (cleaned.length < 2) {
    throw new AppError('VALIDATION_ERROR', 'Please enter your Trustpilot display name or review URL.', 400);
  }
  if (cleaned.length > 500) {
    throw new AppError('VALIDATION_ERROR', 'Trustpilot name or review URL must be 500 characters or fewer.', 400);
  }
  if (/^(?:javascript|data|vbscript|file):/i.test(cleaned) || /[<>]/.test(cleaned)) {
    throw new AppError('VALIDATION_ERROR', 'Invalid Trustpilot display name or review URL.', 400);
  }

  const looksLikeUrl =
    /^https?:\/\//i.test(cleaned) ||
    cleaned.includes('://') ||
    /^(?:www\.)?trustpilot\.com(?:\/|$)/i.test(cleaned);

  if (looksLikeUrl) {
    const candidate = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      throw new AppError('VALIDATION_ERROR', 'Invalid Trustpilot review URL.', 400);
    }
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new AppError('VALIDATION_ERROR', 'Invalid Trustpilot review URL protocol.', 400);
    }
    if (host !== 'trustpilot.com' && !host.endsWith('.trustpilot.com')) {
      throw new AppError('VALIDATION_ERROR', 'Review URL must point to trustpilot.com.', 400);
    }
    parsed.protocol = 'https:';
    return parsed.toString();
  }

  return cleaned;
}

function requireModel<T>(model: T | undefined, name: string): T {
  if (!model) {
    throw new AppError('INTERNAL_ERROR', `Database delegate ${name} is unavailable.`, 500);
  }
  return model;
}

function resolvePgReviewClient(options?: ReviewRewardServiceOptions): PgReviewTxClient | null {
  if (options && 'pgClientOverride' in options) {
    return options.pgClientOverride ?? null;
  }
  if (!isPostgresConfigured()) return null;
  const prisma = getPrismaClient() as unknown as PgReviewTxClient | null;
  if (!prisma?.review_reward_claims || !prisma.auth_users) {
    return null;
  }
  return prisma;
}

async function withReviewPgTx<T>(
  client: PgReviewTxClient,
  fn: (tx: PgReviewTxClient) => Promise<T>
): Promise<T> {
  if (typeof client.$transaction === 'function') {
    return client.$transaction(async (tx) => fn(tx));
  }
  return fn(client);
}

function runSqliteTx<T>(db: SqliteWrapper, fn: () => T): T {
  if (typeof db.transaction === 'function') {
    return db.transaction(fn)();
  }
  return fn();
}

function resolveTargetFromRecords(params: {
  user: AuthUserSummaryRow;
  subscriptions: SubscriptionTargetRow[];
  licenses: LicenseTargetRow[];
  nowMs: number;
}): RewardTarget {
  const { user, subscriptions, licenses, nowMs } = params;

  const activePaidSubs = subscriptions.filter((sub) => {
    if ((sub.status || '').toUpperCase() !== 'ACTIVE') return false;
    if ((sub.billing_cycle || '').toUpperCase() === 'TRIAL') return false;
    if (isFreePlanId(sub.plan_id)) return false;
    return !sub.expires_at || isFutureIso(sub.expires_at, nowMs);
  });

  const timedPaidSub = activePaidSubs.find((sub) => Boolean(sub.expires_at) && isFutureIso(sub.expires_at, nowMs));
  const activeTimedLicenses = licenses.filter(
    (lic) => (lic.status || '').toUpperCase() === 'ACTIVE' && Boolean(lic.expires_at) && isFutureIso(lic.expires_at, nowMs)
  );

  if (timedPaidSub?.expires_at) {
    const linked = activeTimedLicenses.filter(
      (lic) =>
        (timedPaidSub.license_id && lic.id === timedPaidSub.license_id) ||
        Boolean(lic.notes?.includes(timedPaidSub.id))
    );
    return {
      kind: 'PAID_SUBSCRIPTION',
      rewardType: 'SUBSCRIPTION_DAYS_7',
      subscription: timedPaidSub,
      currentExpiresAt: timedPaidSub.expires_at,
      linkedLicenses: linked.length > 0 ? linked : activeTimedLicenses.slice(0, 1),
    };
  }

  // User has a Lifetime subscription (expires_at === null) -> falls through to +5 profile_quota unless a timed license applies
  const hasLifetimeSub = activePaidSubs.some((sub) => sub.expires_at === null);
  const hasLifetimeLicense = licenses.some(
    (lic) => (lic.status || '').toUpperCase() === 'ACTIVE' && lic.expires_at === null
  );

  if (!hasLifetimeSub && activeTimedLicenses.length > 0 && activeTimedLicenses[0].expires_at) {
    return {
      kind: 'PAID_LICENSE',
      rewardType: 'SUBSCRIPTION_DAYS_7',
      license: activeTimedLicenses[0],
      currentExpiresAt: activeTimedLicenses[0].expires_at,
    };
  }

  const plan = !isFreePlanId(user.plan_id) ? getCommercialPlanById(user.plan_id) : null;
  const baselineQuota =
    (hasLifetimeSub || hasLifetimeLicense) && plan?.limits?.maxProfiles && plan.limits.maxProfiles > 0
      ? plan.limits.maxProfiles
      : FREE_REVIEW_BASE_QUOTA;

  return {
    kind: 'FREE_OR_LIFETIME',
    rewardType: 'PROFILE_QUOTA_5',
    baselineQuota,
    currentQuota: Number(user.profile_quota || 0),
  };
}

/** Returns review reward claim status and recommended reward type for an authenticated user. */
export async function getReviewClaimStatusForUser(
  rawUserId: string,
  options?: ReviewRewardServiceOptions
): Promise<ReviewClaimStatusResponse> {
  const userId = stripCentralUserPrefix(rawUserId);
  if (!userId) {
    throw new AppError('UNAUTHORIZED', 'Authenticated user ID is required.', 401);
  }

  const nowMs = Date.now();
  const pg = resolvePgReviewClient(options);

  if (pg) {
    const authUsers = requireModel(pg.auth_users, 'auth_users');
    const reviewClaims = requireModel(pg.review_reward_claims, 'review_reward_claims');
    const user = await authUsers.findUnique({ where: { id: userId } });
    if (!user) {
      throw new AppError('NOT_FOUND', 'User not found.', 404);
    }

    const [claim, subscriptions, licenses] = await Promise.all([
      reviewClaims.findUnique({ where: { user_id: userId } }),
      pg.commercial_subscriptions?.findMany({
        where: { user_id: userId, status: 'ACTIVE' },
        orderBy: { created_at: 'desc' },
      }) ?? Promise.resolve([]),
      pg.licenses?.findMany({
        where: { account_id: userId, status: 'ACTIVE' },
        orderBy: { created_at: 'desc' },
      }) ?? Promise.resolve([]),
    ]);

    const target = resolveTargetFromRecords({ user, subscriptions, licenses, nowMs });
    const status = claim ? ((claim.status || 'PENDING').toUpperCase() as ReviewClaimStatus) : null;
    const canSubmit = !status || status === 'REJECTED';
    const hasClaimed = Boolean(status && status !== 'REJECTED');

    return {
      success: true,
      eligible: user.status !== 'BANNED' && user.status !== 'SUSPENDED',
      hasClaimed,
      canSubmit,
      recommendedRewardType: target.rewardType,
      isPaidUser: target.rewardType === 'SUBSCRIPTION_DAYS_7' || !isFreePlanId(user.plan_id),
      claim: claim ? mapClaimRow(claim, user) : null,
    };
  }

  const db = getDatabase();
  const user = db
    .prepare('SELECT id, email, name, plan_id, status, profile_quota FROM auth_users WHERE id = ?')
    .get(userId) as AuthUserSummaryRow | undefined;
  if (!user) {
    throw new AppError('NOT_FOUND', 'User not found.', 404);
  }

  const claim = db
    .prepare('SELECT * FROM review_reward_claims WHERE user_id = ?')
    .get(userId) as ReviewClaimDbRow | undefined;
  const subscriptions = db
    .prepare("SELECT * FROM commercial_subscriptions WHERE user_id = ? AND status = 'ACTIVE' ORDER BY created_at DESC")
    .all(userId) as unknown as SubscriptionTargetRow[];
  const licenses = db
    .prepare("SELECT * FROM licenses WHERE account_id = ? AND status = 'ACTIVE' ORDER BY created_at DESC")
    .all(userId) as unknown as LicenseTargetRow[];

  const target = resolveTargetFromRecords({ user, subscriptions, licenses, nowMs });
  const status = claim ? ((claim.status || 'PENDING').toUpperCase() as ReviewClaimStatus) : null;
  const canSubmit = !status || status === 'REJECTED';
  const hasClaimed = Boolean(status && status !== 'REJECTED');

  return {
    success: true,
    eligible: user.status !== 'BANNED' && user.status !== 'SUSPENDED',
    hasClaimed,
    canSubmit,
    recommendedRewardType: target.rewardType,
    isPaidUser: target.rewardType === 'SUBSCRIPTION_DAYS_7' || !isFreePlanId(user.plan_id),
    claim: claim ? mapClaimRow(claim, user) : null,
  };
}

/** Submits a new Trustpilot review reward claim, or resubmits a previously REJECTED claim back to PENDING. */
export async function submitReviewClaim(
  rawUserId: string,
  params: { platform?: 'trustpilot'; reviewerNameOrUrl: string },
  options?: ReviewRewardServiceOptions
): Promise<{ claim: ReviewRewardClaimRecord; resubmitted: boolean }> {
  const userId = stripCentralUserPrefix(rawUserId);
  if (!userId) {
    throw new AppError('UNAUTHORIZED', 'Authenticated user ID is required.', 401);
  }
  const cleanReviewer = normalizeReviewerNameOrUrl(params.reviewerNameOrUrl);
  const now = new Date().toISOString();
  const nowMs = Date.now();

  const pg = resolvePgReviewClient(options);
  if (pg) {
    return withReviewPgTx(pg, async (tx) => {
      const authUsers = requireModel(tx.auth_users, 'auth_users');
      const reviewClaims = requireModel(tx.review_reward_claims, 'review_reward_claims');
      const user = await authUsers.findUnique({ where: { id: userId } });
      if (!user) {
        throw new AppError('NOT_FOUND', 'User not found.', 404);
      }
      if (user.status === 'BANNED' || user.status === 'SUSPENDED') {
        throw new AppError('FORBIDDEN', 'Account is restricted from submitting review claims.', 403);
      }

      const [subscriptions, licenses] = await Promise.all([
        tx.commercial_subscriptions?.findMany({
          where: { user_id: userId, status: 'ACTIVE' },
          orderBy: { created_at: 'desc' },
        }) ?? Promise.resolve([]),
        tx.licenses?.findMany({
          where: { account_id: userId, status: 'ACTIVE' },
          orderBy: { created_at: 'desc' },
        }) ?? Promise.resolve([]),
      ]);
      const target = resolveTargetFromRecords({ user, subscriptions, licenses, nowMs });

      let existing: ReviewClaimDbRow | null = null;
      if (typeof tx.$queryRaw === 'function') {
        const locked = (await tx.$queryRaw`
          SELECT * FROM review_reward_claims WHERE user_id = ${userId} LIMIT 1 FOR UPDATE
        `) as ReviewClaimDbRow[];
        existing = locked?.[0] ?? null;
      } else {
        existing = await reviewClaims.findUnique({ where: { user_id: userId } });
      }

      if (existing) {
        const status = (existing.status || 'PENDING').toUpperCase();
        if (status === 'APPROVED') {
          throw new AppError(
            'CONFLICT',
            'REVIEW_CLAIM_ALREADY_APPROVED: You have already claimed your review reward.',
            409
          );
        }
        if (status === 'PENDING') {
          throw new AppError(
            'CONFLICT',
            'REVIEW_CLAIM_ALREADY_EXISTS: Your review claim is already pending review.',
            409
          );
        }
        const updated = await reviewClaims.update({
          where: { id: existing.id },
          data: {
            platform: 'trustpilot',
            reviewer_name_or_url: cleanReviewer,
            status: 'PENDING',
            reward_type: target.rewardType,
            reviewed_by: null,
            rejection_reason: null,
            created_at: now,
            reviewed_at: null,
          },
        });
        return { claim: mapClaimRow(updated, user), resubmitted: true };
      }

      const claimId = `rev_${crypto.randomUUID()}`;
      try {
        const created = await reviewClaims.create({
          data: {
            id: claimId,
            user_id: userId,
            platform: 'trustpilot',
            reviewer_name_or_url: cleanReviewer,
            status: 'PENDING',
            reward_type: target.rewardType,
            reviewed_by: null,
            rejection_reason: null,
            created_at: now,
            reviewed_at: null,
          },
        });
        return { claim: mapClaimRow(created, user), resubmitted: false };
      } catch (err: unknown) {
        if (isPgUniqueConstraint(err)) {
          throw new AppError(
            'CONFLICT',
            'REVIEW_CLAIM_ALREADY_EXISTS: A review claim already exists for this account.',
            409
          );
        }
        throw err;
      }
    });
  }

  const db = getDatabase();
  return runSqliteTx(db, () => {
    const user = db
      .prepare('SELECT id, email, name, plan_id, status, profile_quota FROM auth_users WHERE id = ?')
      .get(userId) as AuthUserSummaryRow | undefined;
    if (!user) {
      throw new AppError('NOT_FOUND', 'User not found.', 404);
    }
    if (user.status === 'BANNED' || user.status === 'SUSPENDED') {
      throw new AppError('FORBIDDEN', 'Account is restricted from submitting review claims.', 403);
    }

    const subscriptions = db
      .prepare("SELECT * FROM commercial_subscriptions WHERE user_id = ? AND status = 'ACTIVE' ORDER BY created_at DESC")
      .all(userId) as unknown as SubscriptionTargetRow[];
    const licenses = db
      .prepare("SELECT * FROM licenses WHERE account_id = ? AND status = 'ACTIVE' ORDER BY created_at DESC")
      .all(userId) as unknown as LicenseTargetRow[];
    const target = resolveTargetFromRecords({ user, subscriptions, licenses, nowMs });

    const existing = db
      .prepare('SELECT * FROM review_reward_claims WHERE user_id = ?')
      .get(userId) as ReviewClaimDbRow | undefined;

    if (existing) {
      const status = (existing.status || 'PENDING').toUpperCase();
      if (status === 'APPROVED') {
        throw new AppError(
          'CONFLICT',
          'REVIEW_CLAIM_ALREADY_APPROVED: You have already claimed your review reward.',
          409
        );
      }
      if (status === 'PENDING') {
        throw new AppError(
          'CONFLICT',
          'REVIEW_CLAIM_ALREADY_EXISTS: Your review claim is already pending review.',
          409
        );
      }

      db.prepare(`
        UPDATE review_reward_claims
        SET platform = 'trustpilot',
            reviewer_name_or_url = ?,
            status = 'PENDING',
            reward_type = ?,
            reviewed_by = NULL,
            rejection_reason = NULL,
            created_at = ?,
            reviewed_at = NULL
        WHERE id = ?
      `).run(cleanReviewer, target.rewardType, now, existing.id);

      const updated = db
        .prepare('SELECT * FROM review_reward_claims WHERE id = ?')
        .get(existing.id) as ReviewClaimDbRow;
      return { claim: mapClaimRow(updated, user), resubmitted: true };
    }

    const claimId = `rev_${crypto.randomUUID()}`;
    try {
      db.prepare(`
        INSERT INTO review_reward_claims (
          id, user_id, platform, reviewer_name_or_url, status, reward_type,
          reviewed_by, rejection_reason, created_at, reviewed_at
        ) VALUES (?, ?, 'trustpilot', ?, 'PENDING', ?, NULL, NULL, ?, NULL)
      `).run(claimId, userId, cleanReviewer, target.rewardType, now);
    } catch (err: unknown) {
      if (isPgUniqueConstraint(err)) {
        throw new AppError(
          'CONFLICT',
          'REVIEW_CLAIM_ALREADY_EXISTS: A review claim already exists for this account.',
          409
        );
      }
      throw err;
    }

    const created = db
      .prepare('SELECT * FROM review_reward_claims WHERE id = ?')
      .get(claimId) as ReviewClaimDbRow;
    return { claim: mapClaimRow(created, user), resubmitted: false };
  });
}

/** Lists review reward claims for the Admin Panel, ordered newest-first with user details. */
export async function listReviewClaimsAdmin(
  filter?: { status?: string; limit?: number; offset?: number },
  options?: ReviewRewardServiceOptions
): Promise<{ items: ReviewRewardClaimRecord[]; pendingCount: number }> {
  const normalizedStatus = filter?.status ? filter.status.trim().toUpperCase() : undefined;
  const limit = Math.min(200, Math.max(1, filter?.limit ?? 100));
  const offset = Math.max(0, filter?.offset ?? 0);

  const pg = resolvePgReviewClient(options);
  if (pg) {
    const reviewClaims = requireModel(pg.review_reward_claims, 'review_reward_claims');
    const authUsers = requireModel(pg.auth_users, 'auth_users');
    const whereClause = normalizedStatus && normalizedStatus !== 'ALL' ? { status: normalizedStatus } : undefined;
    const rows = await reviewClaims.findMany({
      where: whereClause,
      orderBy: { created_at: 'desc' },
      take: limit,
      skip: offset,
    });
    const userIds = Array.from(new Set(rows.map((r) => r.user_id)));
    const users =
      userIds.length > 0
        ? await authUsers.findMany({
            where: { id: { in: userIds } },
            select: { id: true, email: true, name: true, plan_id: true },
          })
        : [];
    const userMap = new Map(users.map((u) => [u.id, u]));
    const items = rows.map((r) => mapClaimRow(r, userMap.get(r.user_id) ?? null));
    const pendingCount =
      normalizedStatus === 'PENDING' && rows.length < limit && offset === 0
        ? rows.length
        : (await reviewClaims.findMany({ where: { status: 'PENDING' }, orderBy: { created_at: 'desc' } })).length;
    return { items, pendingCount };
  }

  const db = getDatabase();
  const params: Array<string | number> = [];
  let sql = `
    SELECT c.*, u.email AS user_email, u.name AS user_name, u.plan_id AS user_plan_id
    FROM review_reward_claims c
    LEFT JOIN auth_users u ON u.id = c.user_id
    WHERE 1=1
  `;
  if (normalizedStatus && normalizedStatus !== 'ALL') {
    sql += ' AND c.status = ?';
    params.push(normalizedStatus);
  }
  sql += ' ORDER BY c.created_at DESC LIMIT ? OFFSET ?';
  params.push(limit, offset);

  const rows = db.prepare(sql).all(...params) as unknown as Array<
    ReviewClaimDbRow & { user_email?: string | null; user_name?: string | null; user_plan_id?: string | null }
  >;
  const countRow = db
    .prepare("SELECT COUNT(*) AS count FROM review_reward_claims WHERE status = 'PENDING'")
    .get() as { count?: number } | undefined;

  return {
    items: rows.map((r) =>
      mapClaimRow(r, {
        email: r.user_email ?? undefined,
        name: r.user_name ?? undefined,
        plan_id: r.user_plan_id ?? undefined,
      })
    ),
    pendingCount: Number(countRow?.count ?? 0),
  };
}

/**
 * Approves a PENDING Trustpilot review claim atomically inside a transaction:
 * - Free (or Lifetime without expiry): +5 profile_quota (baseline >= 15 -> 20)
 * - Paid with active timed subscription: +7 days to commercial_subscriptions.expires_at (and synced licenses)
 * - Paid with timed license only: +7 days to licenses.expires_at
 * - Appends a commercial_audit_logs record in the same transaction
 */
export async function approveReviewClaim(
  claimId: string,
  actor: { id: string; name: string; role: CommercialRole },
  options?: ReviewRewardServiceOptions
): Promise<{
  claim: ReviewRewardClaimRecord;
  appliedRewardType: ReviewRewardType;
  newProfileQuota?: number;
  newExpiresAt?: string;
}> {
  const cleanId = (claimId || '').trim();
  if (!cleanId) {
    throw new AppError('VALIDATION_ERROR', 'Claim ID is required.', 400);
  }

  const now = new Date().toISOString();
  const nowMs = Date.now();
  const pg = resolvePgReviewClient(options);

  if (pg) {
    return withReviewPgTx(pg, async (tx) => {
      let claim: ReviewClaimDbRow | null = null;
      if (typeof tx.$queryRaw === 'function') {
        const lockedClaims = (await tx.$queryRaw`
          SELECT * FROM review_reward_claims WHERE id = ${cleanId} LIMIT 1 FOR UPDATE
        `) as ReviewClaimDbRow[];
        claim = lockedClaims?.[0] ?? null;
      } else {
        claim = await requireModel(tx.review_reward_claims, 'review_reward_claims').findUnique({
          where: { id: cleanId },
        });
      }

      if (!claim) {
        throw new AppError('NOT_FOUND', 'REVIEW_CLAIM_NOT_FOUND: Review claim not found.', 404);
      }
      if ((claim.status || '').toUpperCase() !== 'PENDING') {
        throw new AppError(
          'CONFLICT',
          `REVIEW_CLAIM_NOT_PENDING: Review claim is already ${claim.status}.`,
          409
        );
      }

      let user: AuthUserSummaryRow | null = null;
      if (typeof tx.$queryRaw === 'function') {
        const lockedUsers = (await tx.$queryRaw`
          SELECT id, email, name, plan_id, status, profile_quota
          FROM auth_users
          WHERE id = ${claim.user_id}
          LIMIT 1 FOR UPDATE
        `) as AuthUserSummaryRow[];
        user = lockedUsers?.[0] ?? null;
      } else {
        user = await requireModel(tx.auth_users, 'auth_users').findUnique({ where: { id: claim.user_id } });
      }
      if (!user) {
        throw new AppError('NOT_FOUND', 'Target user not found.', 404);
      }

      const [subscriptions, licenses] = await Promise.all([
        tx.commercial_subscriptions?.findMany({
          where: { user_id: user.id, status: 'ACTIVE' },
          orderBy: { created_at: 'desc' },
        }) ?? Promise.resolve([]),
        tx.licenses?.findMany({
          where: { account_id: user.id, status: 'ACTIVE' },
          orderBy: { created_at: 'desc' },
        }) ?? Promise.resolve([]),
      ]);
      const target = resolveTargetFromRecords({ user, subscriptions, licenses, nowMs });

      let newProfileQuota: number | undefined;
      let newExpiresAt: string | undefined;
      let auditDetails = '';

      if (target.kind === 'PAID_SUBSCRIPTION') {
        newExpiresAt = addDaysFromNowOrExpiry(target.currentExpiresAt, PAID_REVIEW_DAYS_BONUS, nowMs);
        await requireModel(tx.commercial_subscriptions, 'commercial_subscriptions').update({
          where: { id: target.subscription.id },
          data: { expires_at: newExpiresAt, updated_at: now },
        });
        for (const lic of target.linkedLicenses) {
          if (tx.licenses?.update) {
            await tx.licenses.update({
              where: { id: lic.id },
              data: { expires_at: newExpiresAt },
            });
          }
        }
        auditDetails = `Approved Trustpilot review claim ${cleanId} for ${user.email}: +${PAID_REVIEW_DAYS_BONUS} days on subscription ${target.subscription.id} (expires_at -> ${newExpiresAt})`;
      } else if (target.kind === 'PAID_LICENSE') {
        newExpiresAt = addDaysFromNowOrExpiry(target.currentExpiresAt, PAID_REVIEW_DAYS_BONUS, nowMs);
        await requireModel(tx.licenses, 'licenses').update({
          where: { id: target.license.id },
          data: { expires_at: newExpiresAt },
        });
        auditDetails = `Approved Trustpilot review claim ${cleanId} for ${user.email}: +${PAID_REVIEW_DAYS_BONUS} days on license ${target.license.id} (expires_at -> ${newExpiresAt})`;
      } else {
        const baseline = target.baselineQuota;
        const nextQuota = Math.max(baseline, target.currentQuota) + FREE_REVIEW_PROFILE_BONUS;
        newProfileQuota = nextQuota;
        if (typeof tx.$executeRaw === 'function') {
          await tx.$executeRaw`
            UPDATE auth_users
            SET profile_quota = GREATEST(COALESCE(profile_quota, ${baseline}), ${baseline}) + ${FREE_REVIEW_PROFILE_BONUS},
                updated_at = ${now}
            WHERE id = ${user.id}
          `;
        } else {
          await requireModel(tx.auth_users, 'auth_users').update({
            where: { id: user.id },
            data: { profile_quota: nextQuota, updated_at: now },
          });
        }
        auditDetails = `Approved Trustpilot review claim ${cleanId} for ${user.email}: +${FREE_REVIEW_PROFILE_BONUS} profile_quota (profile_quota -> ${nextQuota})`;
      }

      let updatedClaim: ReviewClaimDbRow | null = null;
      if (typeof tx.$queryRaw === 'function') {
        const rows = (await tx.$queryRaw`
          UPDATE review_reward_claims
          SET status = 'APPROVED',
              reward_type = ${target.rewardType},
              reviewed_by = ${actor.id},
              rejection_reason = NULL,
              reviewed_at = ${now}
          WHERE id = ${cleanId} AND status = 'PENDING'
          RETURNING *
        `) as ReviewClaimDbRow[];
        updatedClaim = rows?.[0] ?? null;
      } else {
        updatedClaim = await requireModel(tx.review_reward_claims, 'review_reward_claims').update({
          where: { id: cleanId },
          data: {
            status: 'APPROVED',
            reward_type: target.rewardType,
            reviewed_by: actor.id,
            rejection_reason: null,
            reviewed_at: now,
          },
        });
      }

      if (!updatedClaim) {
        throw new AppError('CONFLICT', 'REVIEW_CLAIM_NOT_PENDING: Review claim was already processed.', 409);
      }

      if (tx.commercial_audit_logs?.create) {
        await tx.commercial_audit_logs.create({
          data: {
            id: crypto.randomUUID(),
            actor_id: actor.id,
            actor_name: actor.name,
            actor_role: actor.role,
            action: 'REVIEW_CLAIM_APPROVED',
            target_type: 'REVIEW_CLAIM',
            target_id: cleanId,
            details: auditDetails,
            ip_address: options?.ipAddress ?? null,
            result: 'SUCCESS',
            created_at: now,
          },
        });
      }

      log.info('Approved Trustpilot review claim in PostgreSQL transaction', {
        claimId: cleanId,
        userId: user.id,
        rewardType: target.rewardType,
      });

      return {
        claim: mapClaimRow(updatedClaim, user),
        appliedRewardType: target.rewardType,
        newProfileQuota,
        newExpiresAt,
      };
    });
  }

  const db = getDatabase();
  return runSqliteTx(db, () => {
    const claim = db
      .prepare('SELECT * FROM review_reward_claims WHERE id = ?')
      .get(cleanId) as ReviewClaimDbRow | undefined;
    if (!claim) {
      throw new AppError('NOT_FOUND', 'REVIEW_CLAIM_NOT_FOUND: Review claim not found.', 404);
    }
    if ((claim.status || '').toUpperCase() !== 'PENDING') {
      throw new AppError(
        'CONFLICT',
        `REVIEW_CLAIM_NOT_PENDING: Review claim is already ${claim.status}.`,
        409
      );
    }

    const user = db
      .prepare('SELECT id, email, name, plan_id, status, profile_quota FROM auth_users WHERE id = ?')
      .get(claim.user_id) as AuthUserSummaryRow | undefined;
    if (!user) {
      throw new AppError('NOT_FOUND', 'Target user not found.', 404);
    }

    const subscriptions = db
      .prepare("SELECT * FROM commercial_subscriptions WHERE user_id = ? AND status = 'ACTIVE' ORDER BY created_at DESC")
      .all(user.id) as unknown as SubscriptionTargetRow[];
    const licenses = db
      .prepare("SELECT * FROM licenses WHERE account_id = ? AND status = 'ACTIVE' ORDER BY created_at DESC")
      .all(user.id) as unknown as LicenseTargetRow[];
    const target = resolveTargetFromRecords({ user, subscriptions, licenses, nowMs });

    let newProfileQuota: number | undefined;
    let newExpiresAt: string | undefined;
    let auditDetails = '';

    if (target.kind === 'PAID_SUBSCRIPTION') {
      newExpiresAt = addDaysFromNowOrExpiry(target.currentExpiresAt, PAID_REVIEW_DAYS_BONUS, nowMs);
      db.prepare('UPDATE commercial_subscriptions SET expires_at = ?, updated_at = ? WHERE id = ?').run(
        newExpiresAt,
        now,
        target.subscription.id
      );
      for (const lic of target.linkedLicenses) {
        db.prepare('UPDATE licenses SET expires_at = ? WHERE id = ?').run(newExpiresAt, lic.id);
      }
      auditDetails = `Approved Trustpilot review claim ${cleanId} for ${user.email}: +${PAID_REVIEW_DAYS_BONUS} days on subscription ${target.subscription.id} (expires_at -> ${newExpiresAt})`;
    } else if (target.kind === 'PAID_LICENSE') {
      newExpiresAt = addDaysFromNowOrExpiry(target.currentExpiresAt, PAID_REVIEW_DAYS_BONUS, nowMs);
      db.prepare('UPDATE licenses SET expires_at = ? WHERE id = ?').run(newExpiresAt, target.license.id);
      auditDetails = `Approved Trustpilot review claim ${cleanId} for ${user.email}: +${PAID_REVIEW_DAYS_BONUS} days on license ${target.license.id} (expires_at -> ${newExpiresAt})`;
    } else {
      const baseline = target.baselineQuota;
      const nextQuota = Math.max(baseline, target.currentQuota) + FREE_REVIEW_PROFILE_BONUS;
      newProfileQuota = nextQuota;
      db.prepare(`
        UPDATE auth_users
        SET profile_quota = MAX(COALESCE(profile_quota, ?), ?) + ?,
            updated_at = ?
        WHERE id = ?
      `).run(baseline, baseline, FREE_REVIEW_PROFILE_BONUS, now, user.id);
      syncCommercialMirrorFromAuthSqlite(db, user.id);
      auditDetails = `Approved Trustpilot review claim ${cleanId} for ${user.email}: +${FREE_REVIEW_PROFILE_BONUS} profile_quota (profile_quota -> ${nextQuota})`;
    }

    const updateRes = db.prepare(`
      UPDATE review_reward_claims
      SET status = 'APPROVED',
          reward_type = ?,
          reviewed_by = ?,
          rejection_reason = NULL,
          reviewed_at = ?
      WHERE id = ? AND status = 'PENDING'
    `).run(target.rewardType, actor.id, now, cleanId);

    if (updateRes.changes !== 1) {
      throw new AppError('CONFLICT', 'REVIEW_CLAIM_NOT_PENDING: Review claim was already processed.', 409);
    }

    db.prepare(`
      INSERT INTO commercial_audit_logs (
        id, actor_id, actor_name, actor_role, action,
        target_type, target_id, details, ip_address, result, created_at
      ) VALUES (?, ?, ?, ?, 'REVIEW_CLAIM_APPROVED', 'REVIEW_CLAIM', ?, ?, ?, 'SUCCESS', ?)
    `).run(
      crypto.randomUUID(),
      actor.id,
      actor.name,
      actor.role,
      cleanId,
      auditDetails,
      options?.ipAddress || '127.0.0.1',
      now
    );

    const updatedClaim = db
      .prepare('SELECT * FROM review_reward_claims WHERE id = ?')
      .get(cleanId) as ReviewClaimDbRow;

    return {
      claim: mapClaimRow(updatedClaim, user),
      appliedRewardType: target.rewardType,
      newProfileQuota,
      newExpiresAt,
    };
  });
}

/** Rejects a PENDING Trustpilot review claim atomically and records an audit entry. */
export async function rejectReviewClaim(
  claimId: string,
  actor: { id: string; name: string; role: CommercialRole },
  reason?: string,
  options?: ReviewRewardServiceOptions
): Promise<{ claim: ReviewRewardClaimRecord }> {
  const cleanId = (claimId || '').trim();
  if (!cleanId) {
    throw new AppError('VALIDATION_ERROR', 'Claim ID is required.', 400);
  }
  const cleanReason =
    (reason || '').trim().slice(0, 500) || 'Trustpilot review could not be verified. Please check your link and resubmit.';
  const now = new Date().toISOString();
  const pg = resolvePgReviewClient(options);

  if (pg) {
    return withReviewPgTx(pg, async (tx) => {
      let claim: ReviewClaimDbRow | null = null;
      if (typeof tx.$queryRaw === 'function') {
        const locked = (await tx.$queryRaw`
          SELECT * FROM review_reward_claims WHERE id = ${cleanId} LIMIT 1 FOR UPDATE
        `) as ReviewClaimDbRow[];
        claim = locked?.[0] ?? null;
      } else {
        claim = await requireModel(tx.review_reward_claims, 'review_reward_claims').findUnique({
          where: { id: cleanId },
        });
      }
      if (!claim) {
        throw new AppError('NOT_FOUND', 'REVIEW_CLAIM_NOT_FOUND: Review claim not found.', 404);
      }
      if ((claim.status || '').toUpperCase() !== 'PENDING') {
        throw new AppError(
          'CONFLICT',
          `REVIEW_CLAIM_NOT_PENDING: Review claim is already ${claim.status}.`,
          409
        );
      }

      let updatedClaim: ReviewClaimDbRow | null = null;
      if (typeof tx.$queryRaw === 'function') {
        const rows = (await tx.$queryRaw`
          UPDATE review_reward_claims
          SET status = 'REJECTED',
              reviewed_by = ${actor.id},
              rejection_reason = ${cleanReason},
              reviewed_at = ${now}
          WHERE id = ${cleanId} AND status = 'PENDING'
          RETURNING *
        `) as ReviewClaimDbRow[];
        updatedClaim = rows?.[0] ?? null;
      } else {
        updatedClaim = await requireModel(tx.review_reward_claims, 'review_reward_claims').update({
          where: { id: cleanId },
          data: {
            status: 'REJECTED',
            reviewed_by: actor.id,
            rejection_reason: cleanReason,
            reviewed_at: now,
          },
        });
      }
      if (!updatedClaim) {
        throw new AppError('CONFLICT', 'REVIEW_CLAIM_NOT_PENDING: Review claim was already processed.', 409);
      }

      const user = await tx.auth_users?.findUnique({ where: { id: updatedClaim.user_id } });
      if (tx.commercial_audit_logs?.create) {
        await tx.commercial_audit_logs.create({
          data: {
            id: crypto.randomUUID(),
            actor_id: actor.id,
            actor_name: actor.name,
            actor_role: actor.role,
            action: 'REVIEW_CLAIM_REJECTED',
            target_type: 'REVIEW_CLAIM',
            target_id: cleanId,
            details: `Rejected Trustpilot review claim ${cleanId} for ${user?.email || updatedClaim.user_id}: ${cleanReason}`,
            ip_address: options?.ipAddress ?? null,
            result: 'WARNING',
            created_at: now,
          },
        });
      }

      return { claim: mapClaimRow(updatedClaim, user ?? null) };
    });
  }

  const db = getDatabase();
  return runSqliteTx(db, () => {
    const claim = db
      .prepare('SELECT * FROM review_reward_claims WHERE id = ?')
      .get(cleanId) as ReviewClaimDbRow | undefined;
    if (!claim) {
      throw new AppError('NOT_FOUND', 'REVIEW_CLAIM_NOT_FOUND: Review claim not found.', 404);
    }
    if ((claim.status || '').toUpperCase() !== 'PENDING') {
      throw new AppError(
        'CONFLICT',
        `REVIEW_CLAIM_NOT_PENDING: Review claim is already ${claim.status}.`,
        409
      );
    }

    const updateRes = db.prepare(`
      UPDATE review_reward_claims
      SET status = 'REJECTED',
          reviewed_by = ?,
          rejection_reason = ?,
          reviewed_at = ?
      WHERE id = ? AND status = 'PENDING'
    `).run(actor.id, cleanReason, now, cleanId);
    if (updateRes.changes !== 1) {
      throw new AppError('CONFLICT', 'REVIEW_CLAIM_NOT_PENDING: Review claim was already processed.', 409);
    }

    const user = db
      .prepare('SELECT id, email, name, plan_id FROM auth_users WHERE id = ?')
      .get(claim.user_id) as { id: string; email: string; name: string; plan_id: string } | undefined;

    db.prepare(`
      INSERT INTO commercial_audit_logs (
        id, actor_id, actor_name, actor_role, action,
        target_type, target_id, details, ip_address, result, created_at
      ) VALUES (?, ?, ?, ?, 'REVIEW_CLAIM_REJECTED', 'REVIEW_CLAIM', ?, ?, ?, 'WARNING', ?)
    `).run(
      crypto.randomUUID(),
      actor.id,
      actor.name,
      actor.role,
      cleanId,
      `Rejected Trustpilot review claim ${cleanId} for ${user?.email || claim.user_id}: ${cleanReason}`,
      options?.ipAddress || '127.0.0.1',
      now
    );

    const updatedClaim = db
      .prepare('SELECT * FROM review_reward_claims WHERE id = ?')
      .get(cleanId) as ReviewClaimDbRow;
    return { claim: mapClaimRow(updatedClaim, user ?? null) };
  });
}
