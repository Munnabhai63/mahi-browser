import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MS_PER_DAY,
  TRUSTPILOT_EVALUATE_URL,
  getReviewRewardSummary,
  isReviewTriggerEligible,
  shouldShowReviewHeaderBadge,
} from '../../01_UI/utils/review-reward-utils.js';
import {
  closeDatabase,
  getDatabase,
  initSqlEngine,
  setCustomDatabasePath,
} from '../../06_DATABASE/connection.js';
import { initializeDatabase } from '../../06_DATABASE/schema.js';
import { handleCommercialAPIRequest } from '../../07_BACKEND/commercial/commercial-api-router.js';
import { getUserById, registerUser, signToken } from '../../07_BACKEND/commercial/commercial-auth-service.js';
import { evaluateUserEntitlements } from '../../07_BACKEND/commercial/commercial-entitlement-service.js';
import {
  type PgReviewTxClient,
  approveReviewClaim,
  getReviewClaimStatusForUser,
  listReviewClaimsAdmin,
  normalizeReviewerNameOrUrl,
  rejectReviewClaim,
  submitReviewClaim,
} from '../../07_BACKEND/commercial/review-reward-service.js';
import { getWebAdminTemplateHtml } from '../../07_BACKEND/server/templates/web-admin.template.js';
import {
  clearEncryptedSession,
  fetchAndCacheStatus,
  saveEncryptedSession,
} from '../../08_SECURITY/account-service.js';
import { assertCanCreateProfile, getPlanLimitsInfo } from '../../08_SECURITY/freemium-guard.js';
import { resetHwidCacheForTesting } from '../../08_SECURITY/license-service.js';

function createMockHttpRequest(
  method: string,
  url: string,
  bodyObj?: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  const rawBody = bodyObj ? Buffer.from(JSON.stringify(bodyObj)) : Buffer.alloc(0);
  const req = new http.IncomingMessage(null as never);
  Object.assign(req, {
    method,
    url,
    headers: {
      'content-type': 'application/json',
      'content-length': String(rawBody.length),
      ...headers,
    },
    socket: {
      remoteAddress: '127.0.0.1',
    },
  });

  let resData = '';
  let statusCode = 200;
  const res = new http.ServerResponse(req);
  Object.assign(res, {
    writeHead: (code: number) => {
      statusCode = code;
      return res;
    },
    setHeader: () => res,
    end: (chunk?: string | Buffer) => {
      if (chunk) resData += chunk.toString();
      return res;
    },
  });

  process.nextTick(() => {
    if (rawBody.length > 0) req.emit('data', rawBody);
    req.emit('end');
  });

  return {
    req,
    res,
    getResult: () => ({
      statusCode,
      json: resData ? (JSON.parse(resData) as Record<string, unknown>) : null,
    }),
  };
}

describe('Trustpilot Review & Reward System (E2E Backend, Entitlements, Admin & Desktop Trigger)', () => {
  const testDir = path.join(os.tmpdir(), `mahi-test-review-rewards-${process.pid}-${Date.now()}`);
  const dbPath = path.join(testDir, 'review_rewards.sqlite');
  const origAppData = process.env.APPDATA;
  const origAdminUrl = process.env.MAHI_ADMIN_URL;
  const origTestDbPath = process.env.MAHI_TEST_DB_PATH;

  const adminActor = {
    id: 'admin_review_verifier',
    name: 'Trustpilot Admin',
    role: 'SUPER_ADMIN' as const,
  };

  beforeAll(async () => {
    fs.mkdirSync(testDir, { recursive: true });
    process.env.APPDATA = path.join(testDir, 'appdata');
    process.env.MAHI_TEST_DB_PATH = dbPath;
    setCustomDatabasePath(dbPath);
    await initSqlEngine();
    await initializeDatabase();
  });

  afterAll(() => {
    closeDatabase();
    if (origAppData !== undefined) process.env.APPDATA = origAppData;
    else delete process.env.APPDATA;
    if (origAdminUrl !== undefined) process.env.MAHI_ADMIN_URL = origAdminUrl;
    else delete process.env.MAHI_ADMIN_URL;
    if (origTestDbPath !== undefined) process.env.MAHI_TEST_DB_PATH = origTestDbPath;
    else delete process.env.MAHI_TEST_DB_PATH;
    try {
      fs.rmSync(testDir, { recursive: true, force: true });
    } catch {
      // ignore Windows cleanup race
    }
  });

  beforeEach(() => {
    clearEncryptedSession();
    resetHwidCacheForTesting();
  });

  afterEach(() => {
    clearEncryptedSession();
    vi.restoreAllMocks();
  });

  describe('1. 1-Claim-Per-User Enforcement, Validation & Resubmission', () => {
    it('normalizes Trustpilot URLs and rejects unsafe schemes or non-Trustpilot domains', () => {
      expect(normalizeReviewerNameOrUrl('trustpilot.com/reviews/67890abc')).toBe(
        'https://trustpilot.com/reviews/67890abc',
      );
      expect(normalizeReviewerNameOrUrl('Alex M.')).toBe('Alex M.');
      expect(() => normalizeReviewerNameOrUrl('javascript:alert(1)')).toThrow(/Invalid Trustpilot/);
      expect(() => normalizeReviewerNameOrUrl('https://evil.example.com/reviews/1')).toThrow(
        /must point to trustpilot\.com/,
      );
      expect(() => normalizeReviewerNameOrUrl('a')).toThrow(/display name or review URL/);
    });

    it('enforces 1 claim per user while PENDING/APPROVED, allows updating rejected claims, and credits +5 Free profile quota atomically', async () => {
      const reg = registerUser({
        email: `free_reviewer_${Date.now()}@example.com`,
        password: 'StrongPassword123!',
        name: 'Free Reviewer',
      });
      expect(reg.success).toBe(true);
      const userId = reg.user!.id;

      const initialStatus = await getReviewClaimStatusForUser(userId);
      expect(initialStatus.success).toBe(true);
      expect(initialStatus.canSubmit).toBe(true);
      expect(initialStatus.hasClaimed).toBe(false);
      expect(initialStatus.isPaidUser).toBe(false);
      expect(initialStatus.recommendedRewardType).toBe('PROFILE_QUOTA_5');

      const submit1 = await submitReviewClaim(userId, {
        platform: 'trustpilot',
        reviewerNameOrUrl: 'trustpilot.com/reviews/first123',
      });
      expect(submit1.resubmitted).toBe(false);
      expect(submit1.claim.status).toBe('PENDING');
      expect(submit1.claim.reviewerNameOrUrl).toBe('https://trustpilot.com/reviews/first123');
      expect(submit1.claim.rewardType).toBe('PROFILE_QUOTA_5');

      // Second submit while PENDING must return 409 conflict
      await expect(
        submitReviewClaim(userId, {
          platform: 'trustpilot',
          reviewerNameOrUrl: 'Duplicate Attempt',
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      // Admin rejects with typo reason -> user can update same row back to PENDING
      const rej = await rejectReviewClaim(submit1.claim.id, adminActor, 'Typo in review URL');
      expect(rej.claim.status).toBe('REJECTED');
      expect(rej.claim.rejectionReason).toBe('Typo in review URL');

      const afterRejectStatus = await getReviewClaimStatusForUser(userId);
      expect(afterRejectStatus.canSubmit).toBe(true);
      expect(afterRejectStatus.hasClaimed).toBe(false);
      expect(afterRejectStatus.claim?.status).toBe('REJECTED');

      const submit2 = await submitReviewClaim(userId, {
        platform: 'trustpilot',
        reviewerNameOrUrl: 'https://www.trustpilot.com/reviews/corrected456',
      });
      expect(submit2.resubmitted).toBe(true);
      expect(submit2.claim.id).toBe(submit1.claim.id);
      expect(submit2.claim.status).toBe('PENDING');
      expect(submit2.claim.rejectionReason).toBeNull();

      // Admin approves -> Free user profile_quota jumps from 15 to 20 (+5) and writes audit log
      const approved = await approveReviewClaim(submit2.claim.id, adminActor);
      expect(approved.appliedRewardType).toBe('PROFILE_QUOTA_5');
      expect(approved.newProfileQuota).toBe(20);
      expect(approved.claim.status).toBe('APPROVED');

      const refreshedUser = getUserById(userId);
      expect(refreshedUser?.profileQuota).toBe(20);

      const entitlements = evaluateUserEntitlements(userId);
      expect(entitlements.limits.maxProfiles).toBe(20);

      const db = getDatabase();
      const auditRow = db
        .prepare("SELECT action, result FROM commercial_audit_logs WHERE target_id = ? AND action = 'REVIEW_CLAIM_APPROVED'")
        .get(submit2.claim.id) as { action: string; result: string } | undefined;
      expect(auditRow).toBeDefined();
      expect(auditRow?.result).toBe('SUCCESS');

      // Resubmit after APPROVED is strictly blocked forever (409)
      await expect(
        submitReviewClaim(userId, {
          platform: 'trustpilot',
          reviewerNameOrUrl: 'Second Reward Attempt',
        }),
      ).rejects.toMatchObject({ statusCode: 409 });

      // Double approve on same claim is blocked (409)
      await expect(approveReviewClaim(submit2.claim.id, adminActor)).rejects.toMatchObject({
        statusCode: 409,
      });
    });
  });

  describe('2. Free 20-Profile Quota Across Gateway /v1/account/status & freemium-guard.ts', () => {
    it('reflects approved +5 Free quota (20 profiles) in /v1/account/status, getPlanLimitsInfo, and assertCanCreateProfile', async () => {
      const reg = registerUser({
        email: `quota20_${Date.now()}@example.com`,
        password: 'StrongPassword123!',
        name: 'Quota Twenty User',
      });
      expect(reg.success).toBe(true);
      const userId = reg.user!.id;

      const claim = await submitReviewClaim(userId, {
        platform: 'trustpilot',
        reviewerNameOrUrl: 'Quota20 Reviewer',
      });
      await approveReviewClaim(claim.claim.id, adminActor);

      let observedRawStatusLimit: number | undefined;
      let observedRawStatusPlan: string | undefined;

      // Start temporary local HTTP gateway server delegating to handleCommercialAPIRequest
      const server = http.createServer((req, res) => {
        let chunks = '';
        const origWriteHead = res.writeHead.bind(res);
        const origEnd = res.end.bind(res);
        let capturedStatus = 200;
        let capturedHeaders: http.OutgoingHttpHeaders | undefined;

        res.writeHead = ((code: number, headers?: http.OutgoingHttpHeaders) => {
          capturedStatus = code;
          capturedHeaders = headers;
          return res;
        }) as typeof res.writeHead;
        res.end = ((chunk?: unknown) => {
          if (chunk) chunks += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
          let payloadToSend = chunks;
          try {
            const parsed = JSON.parse(chunks) as Record<string, unknown>;
            if (req.url?.startsWith('/v1/account/status')) {
              observedRawStatusLimit = Number(parsed.profile_limit);
              observedRawStatusPlan = String(parsed.plan || '');
              if (!parsed.sig) {
                parsed.sig = 'mock_sig_gateway_test';
                payloadToSend = JSON.stringify(parsed);
              }
            }
          } catch {
            // keep original body
          }
          origWriteHead(capturedStatus, capturedHeaders);
          return origEnd(payloadToSend);
        }) as typeof res.end;

        void handleCommercialAPIRequest(req, res).then((handled) => {
          if (!handled && !res.writableEnded) {
            origWriteHead(404);
            origEnd();
          }
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as { port: number }).port;
      process.env.MAHI_ADMIN_URL = `http://127.0.0.1:${port}`;

      try {
        const token = signToken({
          userId,
          email: reg.user!.email,
          role: 'USER',
          plan: 'free',
        });

        saveEncryptedSession({
          token,
          account_id: userId,
          email: reg.user!.email,
          name: reg.user!.name,
          plan: 'free',
          profile_quota: 15,
          sync_key: null,
          saved_at: new Date().toISOString(),
        });

        const statusFromServer = await fetchAndCacheStatus();
        expect(observedRawStatusPlan).toBe('free');
        expect(observedRawStatusLimit).toBe(20);
        expect(statusFromServer).not.toBeNull();
        expect(statusFromServer?.plan).toBe('free');
        expect(statusFromServer?.profile_limit).toBe(20);

        const limits = getPlanLimitsInfo();
        expect(limits.tier).toBe('FREE');
        expect(limits.maxProfiles).toBe(20);

        // Insert 19 profiles for this owner -> assertCanCreateProfile still allows #20!
        const db = getDatabase();
        const now = new Date().toISOString();
        const insertStmt = db.prepare(`
          INSERT INTO profiles (id, name, owner_id, status, storage_path, created_at, updated_at)
          VALUES (?, ?, ?, 'ready', ?, ?, ?)
        `);
        for (let i = 1; i <= 19; i++) {
          insertStmt.run(`prof_q20_${i}`, `Profile ${i}`, userId, `/tmp/q20_${i}`, now, now);
        }

        expect(() => assertCanCreateProfile()).not.toThrow();

        // Insert profile #20 -> assertCanCreateProfile throws Free quota limit of 20
        insertStmt.run('prof_q20_20', 'Profile 20', userId, '/tmp/q20_20', now, now);
        expect(() => assertCanCreateProfile()).toThrow(/20 profiles/);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  describe('3. Paid Subscription (+7 Days), Timed License-Only (+7 Days), & Lifetime (+5 Profiles)', () => {
    it('extends active commercial_subscriptions.expires_at and synced licenses.expires_at by +7 days', async () => {
      const db = getDatabase();
      const reg = registerUser({
        email: `paid_sub_${Date.now()}@example.com`,
        password: 'StrongPassword123!',
        name: 'Paid Subscriber',
      });
      const userId = reg.user!.id;
      const nowIso = new Date().toISOString();
      const baseExpiryMs = Date.now() + 30 * MS_PER_DAY;
      const baseExpiryIso = new Date(baseExpiryMs).toISOString();
      const licId = `lic_sub_${Date.now()}`;
      const subId = `sub_tp_${Date.now()}`;

      db.prepare(`UPDATE auth_users SET plan_id = 'plan_pro', profile_quota = 100 WHERE id = ?`).run(userId);
      db.prepare(`
        INSERT INTO licenses (id, license_key_hash, key_masked, customer_name, account_id, status, duration_type, max_devices, starts_at, expires_at, created_at)
        VALUES (?, ?, 'MAHI-****-TP', 'Paid Subscriber', ?, 'ACTIVE', 'MONTHLY', 3, ?, ?, ?)
      `).run(licId, crypto.createHash('sha256').update(`MAHI-TP-${Date.now()}`).digest('hex'), userId, nowIso, baseExpiryIso, nowIso);
      db.prepare(`
        INSERT INTO commercial_subscriptions (id, user_id, plan_id, license_id, status, billing_cycle, starts_at, expires_at, created_at, updated_at)
        VALUES (?, ?, 'plan_pro', ?, 'ACTIVE', 'MONTHLY', ?, ?, ?, ?)
      `).run(subId, userId, licId, nowIso, baseExpiryIso, nowIso, nowIso);

      const status = await getReviewClaimStatusForUser(userId);
      expect(status.isPaidUser).toBe(true);
      expect(status.recommendedRewardType).toBe('SUBSCRIPTION_DAYS_7');

      const submitted = await submitReviewClaim(userId, {
        platform: 'trustpilot',
        reviewerNameOrUrl: 'Paid Sub Reviewer',
      });
      const approved = await approveReviewClaim(submitted.claim.id, adminActor);
      expect(approved.appliedRewardType).toBe('SUBSCRIPTION_DAYS_7');

      const expectedIso = new Date(baseExpiryMs + 7 * MS_PER_DAY).toISOString();
      expect(approved.newExpiresAt).toBe(expectedIso);

      const subAfter = db
        .prepare('SELECT expires_at FROM commercial_subscriptions WHERE id = ?')
        .get(subId) as { expires_at: string };
      const licAfter = db
        .prepare('SELECT expires_at FROM licenses WHERE id = ?')
        .get(licId) as { expires_at: string };
      expect(subAfter.expires_at).toBe(expectedIso);
      expect(licAfter.expires_at).toBe(expectedIso);
    });

    it('extends timed licenses row by +7 days when no commercial_subscriptions row exists, and awards +5 profiles for Lifetime', async () => {
      const db = getDatabase();
      const nowIso = new Date().toISOString();

      // Case A: Timed license-only paid user
      const timedReg = registerUser({
        email: `paid_lic_${Date.now()}@example.com`,
        password: 'StrongPassword123!',
        name: 'Timed License User',
      });
      const timedUserId = timedReg.user!.id;
      const baseMs = Date.now() + 14 * MS_PER_DAY;
      const baseIso = new Date(baseMs).toISOString();
      const timedLicId = `lic_only_${Date.now()}`;

      db.prepare(`UPDATE auth_users SET plan_id = 'plan_starter', profile_quota = 25 WHERE id = ?`).run(
        timedUserId,
      );
      db.prepare(`
        INSERT INTO licenses (id, license_key_hash, key_masked, customer_name, account_id, status, duration_type, max_devices, starts_at, expires_at, created_at)
        VALUES (?, ?, 'MAHI-****-LIC', 'Timed License User', ?, 'ACTIVE', 'MONTHLY', 1, ?, ?, ?)
      `).run(timedLicId, crypto.createHash('sha256').update(`MAHI-LIC-${Date.now()}`).digest('hex'), timedUserId, nowIso, baseIso, nowIso);

      const timedClaim = await submitReviewClaim(timedUserId, {
        platform: 'trustpilot',
        reviewerNameOrUrl: 'Timed License Reviewer',
      });
      const timedApproved = await approveReviewClaim(timedClaim.claim.id, adminActor);
      expect(timedApproved.appliedRewardType).toBe('SUBSCRIPTION_DAYS_7');
      expect(timedApproved.newExpiresAt).toBe(new Date(baseMs + 7 * MS_PER_DAY).toISOString());

      // Case B: Lifetime paid user (expires_at IS NULL) -> gets +5 profile_quota
      const lifeReg = registerUser({
        email: `lifetime_${Date.now()}@example.com`,
        password: 'StrongPassword123!',
        name: 'Lifetime Pro User',
      });
      const lifeUserId = lifeReg.user!.id;
      db.prepare(`UPDATE auth_users SET plan_id = 'plan_pro', profile_quota = 100 WHERE id = ?`).run(lifeUserId);
      db.prepare(`
        INSERT INTO commercial_subscriptions (id, user_id, plan_id, license_id, status, billing_cycle, starts_at, expires_at, created_at, updated_at)
        VALUES (?, ?, 'plan_pro', NULL, 'ACTIVE', 'LIFETIME', ?, NULL, ?, ?)
      `).run(`sub_life_${Date.now()}`, lifeUserId, nowIso, nowIso, nowIso);

      const lifeStatus = await getReviewClaimStatusForUser(lifeUserId);
      expect(lifeStatus.isPaidUser).toBe(true);
      expect(lifeStatus.recommendedRewardType).toBe('PROFILE_QUOTA_5');

      const lifeClaim = await submitReviewClaim(lifeUserId, {
        platform: 'trustpilot',
        reviewerNameOrUrl: 'Lifetime Reviewer',
      });
      const lifeApproved = await approveReviewClaim(lifeClaim.claim.id, adminActor);
      expect(lifeApproved.appliedRewardType).toBe('PROFILE_QUOTA_5');
      expect(lifeApproved.newProfileQuota).toBe(105);
      expect(getUserById(lifeUserId)?.profileQuota).toBe(105);
    });
  });

  describe('4. PostgreSQL $transaction Atomic Execution & Rollback Safety', () => {
    it('executes FOR UPDATE locking inside $transaction and rolls back quota changes if audit insert fails', async () => {
      const store = {
        claim: {
          id: 'claim_pg_1',
          user_id: 'usr_pg_1',
          platform: 'trustpilot',
          reviewer_name_or_url: 'PG Reviewer',
          status: 'PENDING',
          reward_type: 'PROFILE_QUOTA_5',
          reviewed_by: null as string | null,
          rejection_reason: null as string | null,
          created_at: new Date().toISOString(),
          reviewed_at: null as string | null,
        },
        user: {
          id: 'usr_pg_1',
          email: 'pguser@example.com',
          name: 'PG User',
          plan_id: 'plan_free',
          status: 'ACTIVE',
          profile_quota: 15,
        },
        auditLogs: [] as unknown[],
      };

      let sawForUpdateLock = false;
      let shouldFailAudit = true;

      const makePgMock = (): PgReviewTxClient => ({
        $transaction: async <T>(fn: (tx: PgReviewTxClient) => Promise<T>): Promise<T> => {
          const snapshotClaim = { ...store.claim };
          const snapshotUser = { ...store.user };
          const snapshotAuditLen = store.auditLogs.length;

          const txClient: PgReviewTxClient = {
            $queryRaw: async <R = unknown>(strings: TemplateStringsArray): Promise<R> => {
              const sql = strings.join(' ');
              if (sql.includes('FOR UPDATE')) sawForUpdateLock = true;
              if (sql.includes('FROM review_reward_claims')) return [{ ...store.claim }] as R;
              if (sql.includes('FROM auth_users')) return [{ ...store.user }] as R;
              if (sql.includes('UPDATE review_reward_claims')) {
                store.claim.status = 'APPROVED';
                store.claim.reviewed_by = adminActor.id;
                store.claim.reviewed_at = new Date().toISOString();
                return [{ ...store.claim }] as R;
              }
              return [] as R;
            },
            $executeRaw: async (strings: TemplateStringsArray): Promise<unknown> => {
              const sql = strings.join(' ');
              if (sql.includes('UPDATE auth_users') && sql.includes('profile_quota')) {
                store.user.profile_quota = Math.max(store.user.profile_quota || 15, 15) + 5;
              }
              return 1;
            },
            commercial_subscriptions: {
              findMany: async () => [],
              update: async () => undefined,
            },
            licenses: {
              findMany: async () => [],
              update: async () => undefined,
            },
            commercial_audit_logs: {
              create: async (args) => {
                if (shouldFailAudit) {
                  throw new Error('Simulated PG audit write failure');
                }
                store.auditLogs.push(args.data);
                return args.data;
              },
            },
          };

          try {
            return await fn(txClient);
          } catch (err) {
            store.claim = snapshotClaim;
            store.user = snapshotUser;
            store.auditLogs.length = snapshotAuditLen;
            throw err;
          }
        },
        review_reward_claims: {
          findUnique: async () => ({ ...store.claim }),
          findMany: async () => [],
          create: async (args) => args.data,
          update: async () => ({ ...store.claim }),
        },
        auth_users: {
          findUnique: async () => ({ ...store.user }),
          findMany: async () => [],
          update: async () => undefined,
        },
      });

      const pgMock = makePgMock();

      // Failing mid-transaction leaves profile_quota = 15 and claim PENDING
      await expect(approveReviewClaim('claim_pg_1', adminActor, { pgClientOverride: pgMock })).rejects.toThrow(
        /Simulated PG audit write failure/,
      );
      expect(sawForUpdateLock).toBe(true);
      expect(store.user.profile_quota).toBe(15);
      expect(store.claim.status).toBe('PENDING');

      // Succeeding commits quota = 20, status = APPROVED, and audit log atomically
      shouldFailAudit = false;
      const res = await approveReviewClaim('claim_pg_1', adminActor, { pgClientOverride: pgMock });
      expect(res.claim.status).toBe('APPROVED');
      expect(res.newProfileQuota).toBe(20);
      expect(store.user.profile_quota).toBe(20);
      expect(store.auditLogs).toHaveLength(1);
    });

    it('computes accurate total PG pendingCount even when paginated with limit/offset', async () => {
      const pendingRows = [
        {
          id: 'claim_pg_p1',
          user_id: 'u_pg_1',
          platform: 'trustpilot',
          reviewer_name_or_url: 'Alice Reviewer',
          reward_type: 'PROFILE_QUOTA_5',
          reward_amount: 5,
          status: 'PENDING',
          reviewed_by_admin_id: null,
          reviewed_at: null,
          rejection_reason: null,
          ip_address: null,
          created_at: '2026-11-29T10:00:00.000Z',
          updated_at: '2026-11-29T10:00:00.000Z',
        },
        {
          id: 'claim_pg_p2',
          user_id: 'u_pg_2',
          platform: 'trustpilot',
          reviewer_name_or_url: 'Bob Reviewer',
          reward_type: 'PROFILE_QUOTA_5',
          reward_amount: 5,
          status: 'PENDING',
          reviewed_by_admin_id: null,
          reviewed_at: null,
          rejection_reason: null,
          ip_address: null,
          created_at: '2026-11-29T09:00:00.000Z',
          updated_at: '2026-11-29T09:00:00.000Z',
        },
      ];

      const pgPaginatedMock = {
        $transaction: async <T>(fn: (tx: PgReviewTxClient) => Promise<T>) =>
          fn({
            $queryRawUnsafe: async () => [],
            review_reward_claims: {
              findUnique: async () => null,
              findMany: async () => [],
              create: async (args) => args.data,
              update: async (args) => ({ ...pendingRows[0], ...args.data }),
            },
            auth_users: {
              findUnique: async () => null,
              findMany: async () => [],
              update: async () => undefined,
            },
            commercial_subscriptions: {
              findFirst: async () => null,
              update: async () => ({ id: 's', expires_at: null }),
            },
            licenses: { findFirst: async () => null },
            commercial_audit_logs: { create: async (args) => args.data },
          }),
        review_reward_claims: {
          findUnique: async () => null,
          findMany: async (args?: { take?: number; skip?: number }) => {
            if (typeof args?.take === 'number') {
              const start = args.skip ?? 0;
              return pendingRows.slice(start, start + args.take);
            }
            return pendingRows;
          },
          create: async (args) => args.data,
          update: async (args) => ({ ...pendingRows[0], ...args.data }),
        },
        auth_users: {
          findUnique: async () => null,
          findMany: async () => [
            { id: 'u_pg_1', email: 'alice@example.com', name: 'Alice', plan_id: 'plan_free' },
            { id: 'u_pg_2', email: 'bob@example.com', name: 'Bob', plan_id: 'plan_free' },
          ],
          update: async () => undefined,
        },
      };

      const paged = await listReviewClaimsAdmin(
        { status: 'PENDING', limit: 1, offset: 0 },
        { pgClientOverride: pgPaginatedMock },
      );
      expect(paged.items).toHaveLength(1);
      expect(paged.pendingCount).toBe(2);
    });
  });

  describe('5. HTTP Endpoints, Admin Controls, CSP & Support Feedback Flow', () => {
    it('enforces auth, 1-claim-per-user HTTP flow, non-staff 404 admin concealment, and /admin Review Claims UI', async () => {
      const userReg = registerUser({
        email: `http_user_${Date.now()}@example.com`,
        password: 'StrongPassword123!',
        name: 'HTTP Reviewer',
      });
      const userId = userReg.user!.id;
      const userHeaders = {
        authorization: `Bearer ${signToken({ userId, email: userReg.user!.email, role: 'USER' })}`,
      };
      const adminHeaders = {
        authorization: `Bearer ${signToken({ userId: adminActor.id, email: 'admin@mahibrowser.com', role: 'SUPER_ADMIN' })}`,
      };

      // Unauthenticated -> 401
      const unauthStatus = createMockHttpRequest('GET', '/api/v1/account/review-claim/status');
      await handleCommercialAPIRequest(unauthStatus.req, unauthStatus.res);
      expect(unauthStatus.getResult().statusCode).toBe(401);

      // Submit claim -> 201
      const submitReq = createMockHttpRequest(
        'POST',
        '/api/v1/account/review-claim',
        { platform: 'trustpilot', reviewerNameOrUrl: 'HTTP Trustpilot User' },
        userHeaders,
      );
      await handleCommercialAPIRequest(submitReq.req, submitReq.res);
      const submitRes = submitReq.getResult();
      expect(submitRes.statusCode).toBe(201);
      expect(submitRes.json?.success).toBe(true);
      const claimId = (submitRes.json?.claim as { id: string }).id;

      // Duplicate submit -> 409
      const dupReq = createMockHttpRequest(
        'POST',
        '/api/v1/account/review-claim',
        { platform: 'trustpilot', reviewerNameOrUrl: 'Duplicate User' },
        userHeaders,
      );
      await handleCommercialAPIRequest(dupReq.req, dupReq.res);
      expect(dupReq.getResult().statusCode).toBe(409);

      // Non-staff calling admin review-claims -> 404 (concealed admin endpoint)
      const nonStaffAdminReq = createMockHttpRequest('GET', '/api/v1/admin/review-claims', undefined, userHeaders);
      await handleCommercialAPIRequest(nonStaffAdminReq.req, nonStaffAdminReq.res);
      expect(nonStaffAdminReq.getResult().statusCode).toBe(404);

      // Admin lists pending review claims
      const listReq = createMockHttpRequest(
        'GET',
        '/api/v1/admin/review-claims?status=PENDING',
        undefined,
        adminHeaders,
      );
      await handleCommercialAPIRequest(listReq.req, listReq.res);
      const listRes = listReq.getResult();
      expect(listRes.statusCode).toBe(200);
      const claims = (listRes.json?.claims as Array<{ id: string }>) || [];
      expect(claims.some((c) => c.id === claimId)).toBe(true);

      // Admin approves via HTTP
      const approveReq = createMockHttpRequest(
        'POST',
        `/api/v1/admin/review-claims/${claimId}/approve`,
        {},
        adminHeaders,
      );
      await handleCommercialAPIRequest(approveReq.req, approveReq.res);
      expect(approveReq.getResult().statusCode).toBe(200);
      expect(getUserById(userId)?.profileQuota).toBe(20);

      // Verify service listReviewClaimsAdmin returns APPROVED count & items cleanly
      const approvedList = await listReviewClaimsAdmin({ status: 'APPROVED' });
      expect(approvedList.items.some((c) => c.id === claimId)).toBe(true);

      // Unhappy user support modal endpoint -> POST /api/v1/support/chat
      const supportReq = createMockHttpRequest(
        'POST',
        '/api/v1/support/chat',
        {
          message: '[Desktop Feedback: Bug / Crash Report] Proxy timed out on startup',
          userEmail: userReg.user!.email,
          source: 'desktop_review_support_flow',
          accountOrPlan: 'plan_free',
        },
        userHeaders,
      );
      await handleCommercialAPIRequest(supportReq.req, supportReq.res);
      expect(supportReq.getResult().statusCode).toBe(200);
      expect(supportReq.getResult().json?.success).toBe(true);

      // Verify /admin template + externalized JS strict CSP compliance & Review Claims presence
      const adminHtml = getWebAdminTemplateHtml();
      expect(adminHtml).toContain('id="nav-review_claims"');
      expect(adminHtml).toContain('id="nav-review-claims-count"');
      expect(adminHtml).not.toMatch(/<script(?![^>]*\bsrc=)/i);
      expect(adminHtml).not.toMatch(/\son[a-z]+\s*=/i);

      const webAdminJs = fs.readFileSync(
        path.resolve(process.cwd(), '07_BACKEND/server/assets/web-admin.js'),
        'utf8',
      );
      expect(webAdminJs).toContain('renderReviewClaims');
      expect(webAdminJs).toContain('approve-review-claim');
      expect(webAdminJs).toContain('reject-review-claim');
      expect(webAdminJs).toContain('resolveSafeTrustpilotVerifyUrl');
      expect(webAdminJs).not.toContain('javascript:');
    });
  });

  describe('6. Desktop Smart Trigger Logic & Trustpilot Policy Compliance', () => {
    it('triggers only after 3+ days OR 5+ launches, respects 14-day cooldown, and hides after approval', () => {
      const now = Date.UTC(2026, 10, 29, 12, 0, 0);

      // New user (<3 days and <5 launches) -> false
      expect(
        isReviewTriggerEligible({
          firstSeenAtMs: now - 2 * MS_PER_DAY,
          successfulLaunchCount: 4,
          dismissedAtMs: null,
          claimStatus: 'NONE',
          nowMs: now,
        }),
      ).toBe(false);

      // 3+ days active -> true
      expect(
        isReviewTriggerEligible({
          firstSeenAtMs: now - 3 * MS_PER_DAY,
          successfulLaunchCount: 1,
          dismissedAtMs: null,
          claimStatus: 'NONE',
          nowMs: now,
        }),
      ).toBe(true);

      // 5+ successful profile launches -> true (even on day 1)
      expect(
        isReviewTriggerEligible({
          firstSeenAtMs: now - 1000,
          successfulLaunchCount: 5,
          dismissedAtMs: null,
          claimStatus: 'NONE',
          nowMs: now,
        }),
      ).toBe(true);

      // Dismissed within 14 days -> suppressed
      expect(
        isReviewTriggerEligible({
          firstSeenAtMs: now - 5 * MS_PER_DAY,
          successfulLaunchCount: 12,
          dismissedAtMs: now - 13 * MS_PER_DAY,
          claimStatus: 'NONE',
          nowMs: now,
        }),
      ).toBe(false);

      // Cooldown expired (>=14 days) -> eligible again
      expect(
        isReviewTriggerEligible({
          firstSeenAtMs: now - 20 * MS_PER_DAY,
          successfulLaunchCount: 12,
          dismissedAtMs: now - 14 * MS_PER_DAY,
          claimStatus: 'NONE',
          nowMs: now,
        }),
      ).toBe(true);

      // Already APPROVED -> never triggers floating card or header badge
      expect(
        isReviewTriggerEligible({
          firstSeenAtMs: now - 20 * MS_PER_DAY,
          successfulLaunchCount: 25,
          dismissedAtMs: null,
          claimStatus: 'APPROVED',
          nowMs: now,
        }),
      ).toBe(false);
      expect(
        shouldShowReviewHeaderBadge({
          firstSeenAtMs: now - 20 * MS_PER_DAY,
          successfulLaunchCount: 25,
          dismissedAtMs: null,
          claimStatus: 'APPROVED',
          nowMs: now,
        }),
      ).toBe(false);

      // Rejected claim remains resubmittable via Header badge and floating prompt
      expect(
        shouldShowReviewHeaderBadge({
          firstSeenAtMs: now - 1 * MS_PER_DAY,
          successfulLaunchCount: 1,
          dismissedAtMs: now - 1 * MS_PER_DAY,
          claimStatus: 'REJECTED',
          nowMs: now,
        }),
      ).toBe(true);

      expect(getReviewRewardSummary(false).headline).toBe('+5 Bonus Profiles');
      expect(getReviewRewardSummary(true, false).headline).toBe('+7 Extra Subscription Days');
      expect(getReviewRewardSummary(true, true).headline).toBe('+5 Bonus Profiles');
      expect(TRUSTPILOT_EVALUATE_URL).toBe('https://www.trustpilot.com/evaluate/mahibrowser.com');
    });

    it('strictly avoids Trustpilot policy violations (no "5 stars" / positive-only solicitation) in UI copy', () => {
      const cardSource = fs.readFileSync(
        path.resolve(process.cwd(), '01_UI/components/TrustpilotReviewCard.tsx'),
        'utf8',
      );
      expect(cardSource).toContain('How is your experience with MAHI Browser?');
      expect(cardSource).toContain('Needs Improvement / Issue');
      expect(cardSource).toContain('Loving It!');
      expect(cardSource).toContain('honest review');
      expect(cardSource).not.toMatch(/\b5[\s-]?stars?\b/i);
      expect(cardSource).not.toMatch(/five[\s-]?stars?/i);
      expect(cardSource).not.toMatch(/positive review/i);
      expect(cardSource).not.toMatch(/good review/i);
    });
  });
});
