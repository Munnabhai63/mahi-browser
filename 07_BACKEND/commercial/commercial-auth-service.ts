import crypto from 'node:crypto';
import { getDatabase } from '../../06_DATABASE/connection.js';
import { resolvePgClient } from '../../06_DATABASE/prisma-client.js';
import type {
  CommercialUser,
  CommercialRole,
  CommercialUserStatus,
  RegisterUserDTO,
  LoginUserDTO,
} from '../../10_CONFIG/shared/types/commercial.js';
import {
  FREE_PROFILE_LIMIT,
  TRIAL_DEFAULT_PLAN_ID,
  TRIAL_PROFILE_LIMIT,
} from '../../10_CONFIG/shared/plans.js';
import {
  ensurePgCommercialMirror,
  findAuthoritativeUserSqlite,
  stripCentralUserPrefix,
  syncCommercialMirrorFromAuthSqlite,
  type AuthUserUnifiedRow,
} from '../../05_AUTH/user-model-unifier.js';
import { logCommercialAudit, logCommercialAuditAsync } from './commercial-audit-service.js';
import { getJwtSecret } from '../../08_SECURITY/install-secrets.js';
import { createLogger } from '../utils/logger.js';
const log = createLogger('commercial-auth-service');

function mapUnifiedAuthRowToCommercialUser(row: AuthUserUnifiedRow): CommercialUser {
  let featureOverrides: Record<string, boolean> = {};
  if (row.feature_overrides) {
    try {
      featureOverrides = JSON.parse(row.feature_overrides) as Record<string, boolean>;
    } catch (parseErr) {
      log.warn('Failed parsing user feature_overrides JSON', {
        userId: row.id,
        err: parseErr instanceof Error ? parseErr.message : String(parseErr),
      });
    }
  }

  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role as CommercialRole,
    status: row.status as CommercialUserStatus,
    planId: row.plan_id || 'plan_free',
    profileQuota: row.profile_quota,
    bonusProfiles: row.bonus_profiles || 0,
    bonusProxyBytes: row.bonus_proxy_bytes || 0,
    featureOverrides,
    trialStartedAt: row.trial_started_at || undefined,
    trialExpiresAt: row.trial_expires_at || undefined,
    trialUsed: Boolean(row.trial_used),
    signupIntent: row.signup_intent || undefined,
    pendingPlanId: row.pending_plan_id || undefined,
    pendingBillingCycle: row.pending_billing_cycle || undefined,
    is_trial: Boolean(row.trial_expires_at && new Date(row.trial_expires_at) > new Date()),
    trial_started_at: row.trial_started_at || undefined,
    trial_expires_at: row.trial_expires_at || undefined,
    trial_used: Boolean(row.trial_used),
    signup_intent: row.signup_intent || undefined,
    pending_plan_id: row.pending_plan_id || undefined,
    pending_billing_cycle: row.pending_billing_cycle || undefined,
    googleSub: row.google_sub || undefined,
    avatarUrl: row.avatar_url || undefined,
    authProvider: row.auth_provider || 'LOCAL',
    acceptedTerms: row.accepted_terms === 1 ? true : row.accepted_terms === 0 ? false : undefined,
    termsVersion: row.terms_version || undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at || undefined,
  };
}

const JWT_EXPIRATION_HOURS = 24 * 7; // 7 days

export function hashPassword(password: string, salt: string): string {
  return crypto.pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('hex');
}

export function generateSalt(): string {
  return crypto.randomBytes(16).toString('hex');
}

export function signToken(payload: { userId: string; email: string; role: CommercialRole }): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + JWT_EXPIRATION_HOURS * 3600;
  const body = Buffer.from(JSON.stringify({ ...payload, exp })).toString('base64url');
  const signature = crypto.createHmac('sha256', getJwtSecret()).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

export function verifyToken(token: string): { userId: string; email: string; role: CommercialRole } | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts;

  const currentSecret = getJwtSecret();
  const expectedSig = crypto.createHmac('sha256', currentSecret).update(`${header}.${body}`).digest('base64url');

  const sigA = Buffer.from(signature);
  const sigB = Buffer.from(expectedSig);
  if (sigA.length !== sigB.length || !crypto.timingSafeEqual(sigA, sigB)) {
    return null;
  }

  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) {
      return null; // Expired
    }
    return {
      userId: payload.userId,
      email: payload.email,
      role: payload.role,
    };
  } catch {
    return null;
  }
}

export function registerUser(dto: RegisterUserDTO, ipAddress?: string, explicitId?: string): { success: boolean; user?: CommercialUser; token?: string; error?: string } {
  const db = getDatabase();
  const email = (dto.email || '').trim().toLowerCase();
  if (!email?.includes('@')) {
    return { success: false, error: 'A valid email address is required.' };
  }

  if (!dto.password || dto.password.length < 8) {
    return { success: false, error: 'Password must be at least 8 characters long.' };
  }

  const existing = db.prepare('SELECT id FROM auth_users WHERE normalized_email = ? OR email = ?').get(email, email) as
    | { id: string }
    | undefined;
  if (existing) {
    if (!explicitId || existing.id !== explicitId) {
      return { success: false, error: 'An account with this email address already exists.' };
    }
  }

  const id = explicitId || `usr_${crypto.randomUUID()}`;
  const salt = generateSalt();
  const passwordHash = hashPassword(dto.password, salt);
  const now = new Date().toISOString();
  const name = (dto.name || email.split('@')[0] || 'User').trim();
  const role: CommercialRole = 'USER';
  const status: CommercialUserStatus = 'ACTIVE';

  const intent = dto.intent || 'free';
  const isTrial = intent === 'trial';
  const targetPlan = intent === 'paid' ? 'plan_free' : (dto.planId || (isTrial ? TRIAL_DEFAULT_PLAN_ID : 'plan_free'));
  const profileQuota = targetPlan === 'plan_free' || targetPlan === 'free' ? FREE_PROFILE_LIMIT : TRIAL_PROFILE_LIMIT;
  const trialUsed = isTrial ? 1 : 0;
  const trialStartedAt = isTrial ? now : null;
  const trialExpiresAt = isTrial ? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() : null;
  const pendingPlanId = intent === 'paid' ? dto.planId || null : null;
  const pendingBillingCycle = intent === 'paid' ? dto.billingCycle || 'annual' : null;
  const acceptedTerms = typeof dto.acceptedTerms === 'boolean' ? (dto.acceptedTerms ? 1 : 0) : null;
  const termsVersion = dto.termsVersion ? String(dto.termsVersion).trim() : null;

  if (existing && existing.id === explicitId) {
    db.prepare(`
      UPDATE auth_users SET
        password_hash = ?, salt = ?, name = ?, plan_id = ?, profile_quota = ?,
        trial_started_at = ?, trial_expires_at = ?, trial_used = ?, signup_intent = ?,
        pending_plan_id = ?, pending_billing_cycle = ?,
        accepted_terms = COALESCE(?, accepted_terms),
        terms_version = COALESCE(?, terms_version),
        updated_at = ?
      WHERE id = ?
    `).run(
      passwordHash, salt, name, targetPlan, profileQuota,
      trialStartedAt, trialExpiresAt, trialUsed, intent,
      pendingPlanId, pendingBillingCycle,
      acceptedTerms, termsVersion,
      now, id
    );
  } else {
    db.prepare(`
      INSERT INTO auth_users (
        id, email, normalized_email, password_hash, salt, name, role, status,
        email_verified, email_verified_at, plan_id, profile_quota,
        trial_started_at, trial_expires_at, trial_used, signup_intent,
        pending_plan_id, pending_billing_cycle,
        accepted_terms, terms_version,
        created_at, updated_at, last_login_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, email, email, passwordHash, salt, name, role, status,
      now, targetPlan, profileQuota,
      trialStartedAt, trialExpiresAt, trialUsed, intent,
      pendingPlanId, pendingBillingCycle,
      acceptedTerms, termsVersion,
      now, now, now
    );
  }

  syncCommercialMirrorFromAuthSqlite(db, id);

  // If trial intent, initialize a real 7-day trial subscription
  if (isTrial) {
    const subId = `sub_${crypto.randomUUID()}`;
    db.prepare(`
      INSERT INTO commercial_subscriptions (
        id, user_id, plan_id, license_id, status, billing_cycle, starts_at, expires_at, payment_provider, created_at
      ) VALUES (?, ?, ?, ?, 'ACTIVE', 'TRIAL', ?, ?, 'DIRECT_TRIAL', ?)
    `).run(subId, id, targetPlan, null, now, trialExpiresAt, now);
  }

  logCommercialAudit({
    actorId: id,
    actorName: name,
    actorRole: 'USER',
    action: 'USER_REGISTER',
    targetType: 'USER',
    targetId: id,
    details: `New account registered: ${email}`,
    ipAddress,
    result: 'SUCCESS',
  });

  const user = getUserById(id);
  if (!user) {
    throw new Error(`Registered commercial user ${id} could not be retrieved`);
  }
  const token = signToken({ userId: user.id, email: user.email, role: user.role });

  return { success: true, user, token };
}

export function syncSupabaseUser(user: { id: string; email: string; name?: string }): { success: boolean } {
  const db = getDatabase();
  try {
    const cleanEmail = user.email.trim().toLowerCase();
    const existing = db.prepare('SELECT id FROM auth_users WHERE id = ? OR normalized_email = ?').get(user.id, cleanEmail);
    const now = new Date().toISOString();
    if (!existing) {
      db.prepare(`
        INSERT INTO auth_users (id, email, normalized_email, password_hash, salt, name, role, status, email_verified, plan_id, profile_quota, created_at, updated_at, last_login_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 15, ?, ?, ?)
      `).run(
        user.id,
        cleanEmail,
        cleanEmail,
        'SUPABASE_AUTH',
        'SUPABASE_AUTH',
        user.name || cleanEmail.split('@')[0],
        'USER',
        'ACTIVE',
        'plan_free',
        now,
        now,
        now
      );
    } else {
      db.prepare('UPDATE auth_users SET last_login_at = ?, updated_at = ? WHERE id = ?').run(now, now, user.id);
    }
    syncCommercialMirrorFromAuthSqlite(db, user.id);
    return { success: true };
  } catch (err: unknown) {
    log.error('syncSupabaseUser error:', err);
    return { success: false };
  }
}

export function loginUser(dto: LoginUserDTO, ipAddress?: string): { success: boolean; user?: CommercialUser; token?: string; error?: string } {
  const db = getDatabase();
  const email = (dto.email || '').trim().toLowerCase();
  if (!email || !dto.password) {
    return { success: false, error: 'Email and password are required.' };
  }

  const row = findAuthoritativeUserSqlite(db, email);
  if (!row) {
    logCommercialAudit({
      actorId: 'anonymous',
      actorName: email,
      actorRole: 'USER',
      action: 'LOGIN_FAILED',
      targetType: 'USER',
      details: `Failed login attempt for non-existing email: ${email}`,
      ipAddress,
      result: 'FAILURE',
    });
    return { success: false, error: 'Invalid email or password.' };
  }

  if (row.password_hash === 'OAUTH_GOOGLE' || (!row.password_hash && row.google_sub) || (row.auth_provider === 'GOOGLE' && row.password_hash === 'OAUTH_GOOGLE')) {
    return {
      success: false,
      error: 'This account was created with Google Sign-In and has no password set. Please use "Continue with Google" or reset your password.',
    };
  }

  const calculatedHash = hashPassword(dto.password, row.salt);
  if (calculatedHash !== row.password_hash) {
    logCommercialAudit({
      actorId: row.id,
      actorName: row.name,
      actorRole: row.role as CommercialRole,
      action: 'LOGIN_FAILED',
      targetType: 'USER',
      targetId: row.id,
      details: `Invalid password supplied for ${email}`,
      ipAddress,
      result: 'FAILURE',
    });
    return { success: false, error: 'Invalid email or password.' };
  }

  // Account Status Checks: ACTIVE, SUSPENDED, BANNED
  if (row.status === 'BANNED') {
    logCommercialAudit({
      actorId: row.id,
      actorName: row.name,
      actorRole: row.role as CommercialRole,
      action: 'LOGIN_BLOCKED',
      targetType: 'USER',
      targetId: row.id,
      details: `Banned user attempted login: ${email}`,
      ipAddress,
      result: 'FAILURE',
    });
    return { success: false, error: 'This account has been permanently banned by an administrator.' };
  }

  if (row.status === 'SUSPENDED') {
    logCommercialAudit({
      actorId: row.id,
      actorName: row.name,
      actorRole: row.role as CommercialRole,
      action: 'LOGIN_BLOCKED',
      targetType: 'USER',
      targetId: row.id,
      details: `Suspended user attempted login: ${email}`,
      ipAddress,
      result: 'FAILURE',
    });
    return { success: false, error: 'This account is currently suspended. Please contact support.' };
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE auth_users SET last_login_at = ?, updated_at = ? WHERE id = ?').run(now, now, row.id);
  syncCommercialMirrorFromAuthSqlite(db, row.id);

  logCommercialAudit({
    actorId: row.id,
    actorName: row.name,
    actorRole: row.role as CommercialRole,
    action: 'USER_LOGIN',
    targetType: 'USER',
    targetId: row.id,
    details: `User logged in successfully: ${email}`,
    ipAddress,
    result: 'SUCCESS',
  });

  const user = getUserById(row.id);
  if (!user) {
    throw new Error(`Authenticated user ${row.id} could not be retrieved`);
  }
  const token = signToken({ userId: user.id, email: user.email, role: user.role });

  return { success: true, user, token };
}

export function getUserById(userId: string): CommercialUser | null {
  const db = getDatabase();
  const row = findAuthoritativeUserSqlite(db, userId);
  return row ? mapUnifiedAuthRowToCommercialUser(row) : null;
}

export function getUserByEmail(email: string): CommercialUser | null {
  const db = getDatabase();
  const row = findAuthoritativeUserSqlite(db, (email || '').trim().toLowerCase());
  return row ? mapUnifiedAuthRowToCommercialUser(row) : null;
}

export function getAllUsers(filter?: { status?: string; role?: string; searchQuery?: string; limit?: number; offset?: number }): { users: CommercialUser[]; total: number } {
  const db = getDatabase();
  let query = 'SELECT * FROM auth_users WHERE 1=1';
  let countQuery = 'SELECT COUNT(*) as count FROM auth_users WHERE 1=1';
  const params: Array<string | number> = [];
  const countParams: Array<string | number> = [];

  if (filter?.status) {
    query += ' AND status = ?';
    countQuery += ' AND status = ?';
    params.push(filter.status);
    countParams.push(filter.status);
  }

  if (filter?.role) {
    query += ' AND role = ?';
    countQuery += ' AND role = ?';
    params.push(filter.role);
    countParams.push(filter.role);
  }

  if (filter?.searchQuery) {
    const term = `%${filter.searchQuery}%`;
    query += ' AND (email LIKE ? OR name LIKE ?)';
    countQuery += ' AND (email LIKE ? OR name LIKE ?)';
    params.push(term, term);
    countParams.push(term, term);
  }

  query += ' ORDER BY created_at DESC';
  const limit = Math.min(100, Math.max(1, filter?.limit || 50));
  const offset = Math.max(0, filter?.offset || 0);
  query += ' LIMIT ? OFFSET ?';
  params.push(limit, offset);

  const total = db.prepare(countQuery).get<{ count?: number }>(...countParams)?.count || 0;
  const rows = db.prepare(query).all<AuthUserUnifiedRow>(...params);

  const users = rows.map(mapUnifiedAuthRowToCommercialUser);

  return { users, total };
}

export function updateUserStatus(
  userId: string,
  status: CommercialUserStatus,
  actor: { id: string; name: string; role: CommercialRole },
  reason?: string
): boolean {
  const db = getDatabase();
  const cleanId = stripCentralUserPrefix(userId);
  const current = getUserById(cleanId);
  if (!current) return false;

  const now = new Date().toISOString();
  const res = db.prepare('UPDATE auth_users SET status = ?, updated_at = ? WHERE id = ?').run(status, now, current.id);

  if (res.changes > 0) {
    syncCommercialMirrorFromAuthSqlite(db, current.id);
    logCommercialAudit({
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: `USER_${status}`,
      targetType: 'USER',
      targetId: current.id,
      details: `Changed user status for ${current.email} from ${current.status} to ${status}.${reason ? ` Reason: ${reason}` : ''}`,
      result: 'WARNING',
    });
    return true;
  }
  return false;
}

export function updateUserPlan(
  userId: string,
  planId: string,
  actor: { id: string; name: string; role: CommercialRole }
): boolean {
  const db = getDatabase();
  const cleanId = stripCentralUserPrefix(userId);
  const current = getUserById(cleanId);
  if (!current) return false;

  const now = new Date().toISOString();
  const res = db.prepare('UPDATE auth_users SET plan_id = ?, updated_at = ? WHERE id = ?').run(planId, now, current.id);

  if (res.changes > 0) {
    syncCommercialMirrorFromAuthSqlite(db, current.id);
    logCommercialAudit({
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: 'USER_PLAN_CHANGE',
      targetType: 'USER',
      targetId: current.id,
      details: `Changed plan for ${current.email} to ${planId}`,
      result: 'SUCCESS',
    });
    return true;
  }
  return false;
}

/**
 * Phase 23: GoLogin-Style Instant Quota Booster
 * Grants immediate bonus profiles or proxy gigabytes without requiring a plan upgrade.
 */
export function boostUserQuota(
  userId: string,
  type: 'PROFILES' | 'PROXY_GB',
  amount: number,
  actor: { id: string; name: string; role: CommercialRole }
): { success: boolean; bonusProfiles?: number; bonusProxyBytes?: number; error?: string } {
  const db = getDatabase();
  const cleanId = stripCentralUserPrefix(userId);
  const current = getUserById(cleanId);
  if (!current) {
    return { success: false, error: 'User not found.' };
  }

  const now = new Date().toISOString();

  if (type === 'PROFILES') {
    const increment = Math.max(1, Math.floor(amount));
    db.prepare(`
      UPDATE auth_users 
      SET bonus_profiles = COALESCE(bonus_profiles, 0) + ?, updated_at = ? 
      WHERE id = ?
    `).run(increment, now, current.id);
    syncCommercialMirrorFromAuthSqlite(db, current.id);

    const updated = getUserById(current.id);
    logCommercialAudit({
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: 'USER_QUOTA_BOOST_PROFILES',
      targetType: 'USER',
      targetId: current.id,
      details: `Admin granted +${increment} bonus profiles to ${current.email}. Total bonus: ${updated?.bonusProfiles || 0}`,
      result: 'SUCCESS',
    });

    return {
      success: true,
      bonusProfiles: updated?.bonusProfiles || 0,
      bonusProxyBytes: updated?.bonusProxyBytes || 0,
    };
  }

  if (type === 'PROXY_GB') {
    const incrementGb = Math.max(1, Math.floor(amount));
    const incrementBytes = incrementGb * 1024 * 1024 * 1024;
    db.prepare(`
      UPDATE auth_users 
      SET bonus_proxy_bytes = COALESCE(bonus_proxy_bytes, 0) + ?, updated_at = ? 
      WHERE id = ?
    `).run(incrementBytes, now, current.id);
    syncCommercialMirrorFromAuthSqlite(db, current.id);

    const updated = getUserById(current.id);
    logCommercialAudit({
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: 'USER_QUOTA_BOOST_PROXY',
      targetType: 'USER',
      targetId: current.id,
      details: `Admin granted +${incrementGb} GB proxy data to ${current.email}.`,
      result: 'SUCCESS',
    });

    return {
      success: true,
      bonusProfiles: updated?.bonusProfiles || 0,
      bonusProxyBytes: updated?.bonusProxyBytes || 0,
    };
  }

  return { success: false, error: 'Invalid boost type. Expected PROFILES or PROXY_GB.' };
}

/**
 * Phase 23: MostLogin-Style Enterprise Feature Overrides
 * Grants or revokes specific enterprise features (Qunkong, Multi-Core, Bot Daemon, RPA)
 * directly per user account without changing their plan tier.
 */
export function setUserFeatureOverrides(
  userId: string,
  overrides: Record<string, boolean>,
  actor: { id: string; name: string; role: CommercialRole }
): { success: boolean; overrides?: Record<string, boolean>; error?: string } {
  const db = getDatabase();
  const cleanId = stripCentralUserPrefix(userId);
  const current = getUserById(cleanId);
  if (!current) {
    return { success: false, error: 'User not found.' };
  }

  const existingOverrides = current.featureOverrides || {};
  const merged = { ...existingOverrides, ...overrides };
  const json = JSON.stringify(merged);
  const now = new Date().toISOString();

  db.prepare(`
    UPDATE auth_users 
    SET feature_overrides = ?, updated_at = ? 
    WHERE id = ?
  `).run(json, now, current.id);
  syncCommercialMirrorFromAuthSqlite(db, current.id);

  logCommercialAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'USER_FEATURE_OVERRIDES_UPDATE',
    targetType: 'USER',
    targetId: current.id,
    details: `Updated enterprise feature overrides for ${current.email}: ${json}`,
    result: 'SUCCESS',
  });

  return { success: true, overrides: merged };
}

function mapPgAuthAndMirrorToCommercialUser(
  authRow: {
    id: string;
    email: string;
    name: string;
    role: string;
    status: string;
    plan_id: string;
    profile_quota: number;
    trial_started_at: string | null;
    trial_expires_at: string | null;
    trial_used: number;
    signup_intent: string | null;
    google_sub: string | null;
    avatar_url: string | null;
    auth_provider: string | null;
    accepted_terms: number | null;
    terms_version: string | null;
    created_at: string;
    updated_at: string;
    last_login_at: string | null;
  },
  mirror?: {
    plan_id: string;
    bonus_profiles: number;
    bonus_proxy_bytes: bigint;
    feature_overrides: string;
    pending_plan_id?: string | null;
    pending_billing_cycle?: string | null;
  } | null
): CommercialUser {
  let featureOverrides: Record<string, boolean> = {};
  if (mirror?.feature_overrides) {
    try {
      featureOverrides = JSON.parse(mirror.feature_overrides) as Record<string, boolean>;
    } catch (parseErr) {
      log.warn('Failed parsing PG user feature_overrides JSON', {
        userId: authRow.id,
        err: parseErr instanceof Error ? parseErr.message : String(parseErr),
      });
    }
  }

  return {
    id: authRow.id,
    email: authRow.email,
    name: authRow.name,
    role: authRow.role as CommercialRole,
    status: authRow.status as CommercialUserStatus,
    planId: authRow.plan_id || mirror?.plan_id || 'plan_free',
    profileQuota: authRow.profile_quota,
    bonusProfiles: mirror?.bonus_profiles ?? 0,
    bonusProxyBytes: mirror ? Number(mirror.bonus_proxy_bytes ?? 0n) : 0,
    featureOverrides,
    trialStartedAt: authRow.trial_started_at || undefined,
    trialExpiresAt: authRow.trial_expires_at || undefined,
    trialUsed: Boolean(authRow.trial_used),
    signupIntent: authRow.signup_intent || undefined,
    pendingPlanId: mirror?.pending_plan_id || undefined,
    pendingBillingCycle: mirror?.pending_billing_cycle || undefined,
    is_trial: Boolean(authRow.trial_expires_at && new Date(authRow.trial_expires_at) > new Date()),
    trial_started_at: authRow.trial_started_at || undefined,
    trial_expires_at: authRow.trial_expires_at || undefined,
    trial_used: Boolean(authRow.trial_used),
    signup_intent: authRow.signup_intent || undefined,
    pending_plan_id: mirror?.pending_plan_id || undefined,
    pending_billing_cycle: mirror?.pending_billing_cycle || undefined,
    googleSub: authRow.google_sub || undefined,
    avatarUrl: authRow.avatar_url || undefined,
    authProvider: authRow.auth_provider || 'LOCAL',
    acceptedTerms: authRow.accepted_terms === 1 ? true : authRow.accepted_terms === 0 ? false : undefined,
    termsVersion: authRow.terms_version || undefined,
    createdAt: authRow.created_at,
    updatedAt: authRow.updated_at,
    lastLoginAt: authRow.last_login_at || undefined,
  };
}

export async function getUserByIdAsync(userId: string): Promise<CommercialUser | null> {
  const pg = resolvePgClient(['auth_users', 'commercial_users'], 'CommercialAuthService');
  if (!pg) {
    return getUserById(userId);
  }

  const cleanId = stripCentralUserPrefix(userId);
  const authRow =
    (await pg.auth_users.findUnique({ where: { id: cleanId } })) ??
    (await pg.auth_users.findUnique({ where: { normalized_email: cleanId.toLowerCase() } }));
  if (!authRow) return null;

  const mirror = await ensurePgCommercialMirror(pg, authRow.id);
  return mapPgAuthAndMirrorToCommercialUser(authRow, mirror);
}

export async function getUserByEmailAsync(email: string): Promise<CommercialUser | null> {
  const pg = resolvePgClient(['auth_users', 'commercial_users'], 'CommercialAuthService');
  if (!pg) {
    return getUserByEmail(email);
  }

  const cleanEmail = (email || '').trim().toLowerCase();
  if (!cleanEmail) return null;

  const authRow = await pg.auth_users.findUnique({ where: { normalized_email: cleanEmail } });
  if (!authRow) return null;

  const mirror = await ensurePgCommercialMirror(pg, authRow.id);
  return mapPgAuthAndMirrorToCommercialUser(authRow, mirror);
}

export async function getAllUsersAsync(filter?: {
  status?: string;
  role?: string;
  searchQuery?: string;
  limit?: number;
  offset?: number;
}): Promise<{ users: CommercialUser[]; total: number }> {
  const pg = resolvePgClient(['auth_users', 'commercial_users'], 'CommercialAuthService');
  if (!pg) {
    return getAllUsers(filter);
  }

  const where: Record<string, unknown> = {};
  if (filter?.status) where.status = filter.status;
  if (filter?.role) where.role = filter.role;
  if (filter?.searchQuery) {
    where.OR = [
      { email: { contains: filter.searchQuery, mode: 'insensitive' } },
      { name: { contains: filter.searchQuery, mode: 'insensitive' } },
    ];
  }

  const limit = Math.min(100, Math.max(1, filter?.limit || 50));
  const offset = Math.max(0, filter?.offset || 0);

  const [total, authRows] = await Promise.all([
    pg.auth_users.count({ where }),
    pg.auth_users.findMany({
      where,
      orderBy: { created_at: 'desc' },
      take: limit,
      skip: offset,
    }),
  ]);

  const userIds = authRows.map((u) => u.id);
  const mirrors = userIds.length > 0
    ? await pg.commercial_users.findMany({ where: { id: { in: userIds } } })
    : [];
  const mirrorById = new Map(mirrors.map((m) => [m.id, m]));

  return {
    users: authRows.map((row) => mapPgAuthAndMirrorToCommercialUser(row, mirrorById.get(row.id) || null)),
    total,
  };
}

export async function registerUserAsync(
  dto: RegisterUserDTO,
  ipAddress?: string,
  explicitId?: string
): Promise<{ success: boolean; user?: CommercialUser; token?: string; error?: string }> {
  const pg = resolvePgClient(['auth_users', 'commercial_users'], 'CommercialAuthService');
  if (!pg) {
    return registerUser(dto, ipAddress, explicitId);
  }

  const email = (dto.email || '').trim().toLowerCase();
  if (!email?.includes('@')) {
    return { success: false, error: 'A valid email address is required.' };
  }
  if (!dto.password || dto.password.length < 8) {
    return { success: false, error: 'Password must be at least 8 characters long.' };
  }

  const existing = await pg.auth_users.findFirst({
    where: { OR: [{ normalized_email: email }, { email }] },
  });
  if (existing && (!explicitId || existing.id !== explicitId)) {
    return { success: false, error: 'An account with this email address already exists.' };
  }

  const id = explicitId || `usr_${crypto.randomUUID()}`;
  const salt = generateSalt();
  const passwordHash = hashPassword(dto.password, salt);
  const now = new Date().toISOString();
  const name = (dto.name || email.split('@')[0] || 'User').trim();
  const role: CommercialRole = 'USER';
  const status: CommercialUserStatus = 'ACTIVE';
  const intent = dto.intent || 'free';
  const isTrial = intent === 'trial';
  const targetPlan = intent === 'paid' ? 'plan_free' : dto.planId || (isTrial ? TRIAL_DEFAULT_PLAN_ID : 'plan_free');
  const profileQuota = targetPlan === 'plan_free' || targetPlan === 'free' ? FREE_PROFILE_LIMIT : TRIAL_PROFILE_LIMIT;
  const trialUsed = isTrial ? 1 : 0;
  const trialStartedAt = isTrial ? now : null;
  const trialExpiresAt = isTrial ? new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString() : null;
  const pendingPlanId = intent === 'paid' ? dto.planId || null : null;
  const pendingBillingCycle = intent === 'paid' ? dto.billingCycle || 'annual' : null;
  const acceptedTerms = typeof dto.acceptedTerms === 'boolean' ? (dto.acceptedTerms ? 1 : 0) : null;
  const termsVersion = dto.termsVersion ? String(dto.termsVersion).trim() : null;

  if (existing && existing.id === explicitId) {
    await pg.auth_users.update({
      where: { id },
      data: {
        password_hash: passwordHash,
        salt,
        name,
        plan_id: targetPlan,
        profile_quota: profileQuota,
        trial_started_at: trialStartedAt,
        trial_expires_at: trialExpiresAt,
        trial_used: trialUsed,
        signup_intent: intent,
        ...(acceptedTerms !== null ? { accepted_terms: acceptedTerms } : {}),
        ...(termsVersion !== null ? { terms_version: termsVersion } : {}),
        updated_at: now,
      },
    });
  } else {
    await pg.auth_users.create({
      data: {
        id,
        email,
        normalized_email: email,
        password_hash: passwordHash,
        salt,
        name,
        role,
        status,
        email_verified: 1,
        email_verified_at: now,
        plan_id: targetPlan,
        profile_quota: profileQuota,
        trial_started_at: trialStartedAt,
        trial_expires_at: trialExpiresAt,
        trial_used: trialUsed,
        signup_intent: intent,
        accepted_terms: acceptedTerms ?? 0,
        terms_version: termsVersion,
        created_at: now,
        updated_at: now,
        last_login_at: now,
      },
    });
  }

  await pg.commercial_users.upsert({
    where: { id },
    update: {
      password_hash: passwordHash,
      salt,
      name,
      plan_id: targetPlan,
      trial_started_at: trialStartedAt,
      trial_expires_at: trialExpiresAt,
      trial_used: trialUsed,
      signup_intent: intent,
      pending_plan_id: pendingPlanId,
      pending_billing_cycle: pendingBillingCycle,
      updated_at: now,
      last_login_at: now,
    },
    create: {
      id,
      email,
      password_hash: passwordHash,
      salt,
      name,
      role,
      status,
      plan_id: targetPlan,
      bonus_profiles: 0,
      bonus_proxy_bytes: 0n,
      feature_overrides: '{}',
      trial_started_at: trialStartedAt,
      trial_expires_at: trialExpiresAt,
      trial_used: trialUsed,
      signup_intent: intent,
      pending_plan_id: pendingPlanId,
      pending_billing_cycle: pendingBillingCycle,
      created_at: now,
      updated_at: now,
      last_login_at: now,
    },
  });

  if (isTrial && typeof pg.commercial_subscriptions?.create === 'function') {
    await pg.commercial_subscriptions.create({
      data: {
        id: `sub_${crypto.randomUUID()}`,
        user_id: id,
        plan_id: targetPlan,
        license_id: null,
        status: 'ACTIVE',
        billing_cycle: 'TRIAL',
        starts_at: now,
        expires_at: trialExpiresAt,
        payment_provider: 'DIRECT_TRIAL',
        created_at: now,
      },
    });
  }

  await logCommercialAuditAsync({
    actorId: id,
    actorName: name,
    actorRole: 'USER',
    action: 'USER_REGISTER',
    targetType: 'USER',
    targetId: id,
    details: `New account registered: ${email}`,
    ipAddress,
    result: 'SUCCESS',
  });

  const user = await getUserByIdAsync(id);
  if (!user) {
    throw new Error(`Registered commercial user ${id} could not be retrieved`);
  }
  const token = signToken({ userId: user.id, email: user.email, role: user.role });
  return { success: true, user, token };
}

export async function loginUserAsync(
  dto: LoginUserDTO,
  ipAddress?: string
): Promise<{ success: boolean; user?: CommercialUser; token?: string; error?: string }> {
  const pg = resolvePgClient(['auth_users', 'commercial_users'], 'CommercialAuthService');
  if (!pg) {
    return loginUser(dto, ipAddress);
  }

  const email = (dto.email || '').trim().toLowerCase();
  if (!email || !dto.password) {
    return { success: false, error: 'Email and password are required.' };
  }

  const row = await pg.auth_users.findUnique({ where: { normalized_email: email } });
  if (!row) {
    await logCommercialAuditAsync({
      actorId: 'anonymous',
      actorName: email,
      actorRole: 'USER',
      action: 'LOGIN_FAILED',
      targetType: 'USER',
      details: `Failed login attempt for non-existing email: ${email}`,
      ipAddress,
      result: 'FAILURE',
    });
    return { success: false, error: 'Invalid email or password.' };
  }

  if (
    row.password_hash === 'OAUTH_GOOGLE' ||
    (!row.password_hash && row.google_sub) ||
    (row.auth_provider === 'GOOGLE' && row.password_hash === 'OAUTH_GOOGLE')
  ) {
    return {
      success: false,
      error:
        'This account was created with Google Sign-In and has no password set. Please use "Continue with Google" or reset your password.',
    };
  }

  const calculatedHash = hashPassword(dto.password, row.salt);
  if (calculatedHash !== row.password_hash) {
    await logCommercialAuditAsync({
      actorId: row.id,
      actorName: row.name,
      actorRole: row.role as CommercialRole,
      action: 'LOGIN_FAILED',
      targetType: 'USER',
      targetId: row.id,
      details: `Invalid password supplied for ${email}`,
      ipAddress,
      result: 'FAILURE',
    });
    return { success: false, error: 'Invalid email or password.' };
  }

  if (row.status === 'BANNED') {
    await logCommercialAuditAsync({
      actorId: row.id,
      actorName: row.name,
      actorRole: row.role as CommercialRole,
      action: 'LOGIN_BLOCKED',
      targetType: 'USER',
      targetId: row.id,
      details: `Banned user attempted login: ${email}`,
      ipAddress,
      result: 'FAILURE',
    });
    return { success: false, error: 'This account has been permanently banned by an administrator.' };
  }

  if (row.status === 'SUSPENDED') {
    await logCommercialAuditAsync({
      actorId: row.id,
      actorName: row.name,
      actorRole: row.role as CommercialRole,
      action: 'LOGIN_BLOCKED',
      targetType: 'USER',
      targetId: row.id,
      details: `Suspended user attempted login: ${email}`,
      ipAddress,
      result: 'FAILURE',
    });
    return { success: false, error: 'This account is currently suspended. Please contact support.' };
  }

  const now = new Date().toISOString();
  await pg.auth_users.update({
    where: { id: row.id },
    data: { last_login_at: now, updated_at: now },
  });
  await ensurePgCommercialMirror(pg, row.id);
  await pg.commercial_users.update({
    where: { id: row.id },
    data: { last_login_at: now, updated_at: now },
  });

  await logCommercialAuditAsync({
    actorId: row.id,
    actorName: row.name,
    actorRole: row.role as CommercialRole,
    action: 'USER_LOGIN',
    targetType: 'USER',
    targetId: row.id,
    details: `User logged in successfully: ${email}`,
    ipAddress,
    result: 'SUCCESS',
  });

  const user = await getUserByIdAsync(row.id);
  if (!user) {
    throw new Error(`Authenticated user ${row.id} could not be retrieved`);
  }
  const token = signToken({ userId: user.id, email: user.email, role: user.role });
  return { success: true, user, token };
}

export async function updateUserStatusAsync(
  userId: string,
  status: CommercialUserStatus,
  actor: { id: string; name: string; role: CommercialRole },
  reason?: string
): Promise<boolean> {
  const pg = resolvePgClient(['auth_users', 'commercial_users'], 'CommercialAuthService');
  if (!pg) {
    return updateUserStatus(userId, status, actor, reason);
  }

  const cleanId = stripCentralUserPrefix(userId);
  const current = await getUserByIdAsync(cleanId);
  if (!current) return false;

  const now = new Date().toISOString();
  await pg.auth_users.update({
    where: { id: current.id },
    data: { status, updated_at: now },
  });
  await ensurePgCommercialMirror(pg, current.id);
  await pg.commercial_users.update({
    where: { id: current.id },
    data: { status, updated_at: now },
  });

  await logCommercialAuditAsync({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: `USER_${status}`,
    targetType: 'USER',
    targetId: current.id,
    details: `Changed user status for ${current.email} from ${current.status} to ${status}.${reason ? ` Reason: ${reason}` : ''}`,
    result: 'WARNING',
  });
  return true;
}

export async function updateUserPlanAsync(
  userId: string,
  planId: string,
  actor: { id: string; name: string; role: CommercialRole }
): Promise<boolean> {
  const pg = resolvePgClient(['auth_users', 'commercial_users'], 'CommercialAuthService');
  if (!pg) {
    return updateUserPlan(userId, planId, actor);
  }

  const cleanId = stripCentralUserPrefix(userId);
  const current = await getUserByIdAsync(cleanId);
  if (!current) return false;

  const now = new Date().toISOString();
  await pg.auth_users.update({
    where: { id: current.id },
    data: { plan_id: planId, updated_at: now },
  });
  await ensurePgCommercialMirror(pg, current.id);
  await pg.commercial_users.update({
    where: { id: current.id },
    data: { plan_id: planId, updated_at: now },
  });

  await logCommercialAuditAsync({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'USER_PLAN_CHANGE',
    targetType: 'USER',
    targetId: current.id,
    details: `Changed plan for ${current.email} to ${planId}`,
    result: 'SUCCESS',
  });
  return true;
}

export async function boostUserQuotaAsync(
  userId: string,
  type: 'PROFILES' | 'PROXY_GB',
  amount: number,
  actor: { id: string; name: string; role: CommercialRole }
): Promise<{ success: boolean; bonusProfiles?: number; bonusProxyBytes?: number; error?: string }> {
  const pg = resolvePgClient(['auth_users', 'commercial_users'], 'CommercialAuthService');
  if (!pg) {
    return boostUserQuota(userId, type, amount, actor);
  }

  const cleanId = stripCentralUserPrefix(userId);
  const current = await getUserByIdAsync(cleanId);
  if (!current) {
    return { success: false, error: 'User not found.' };
  }

  const now = new Date().toISOString();
  await ensurePgCommercialMirror(pg, current.id);

  if (type === 'PROFILES') {
    const increment = Math.max(1, Math.floor(amount));
    const nextBonus = (current.bonusProfiles || 0) + increment;
    await pg.commercial_users.update({
      where: { id: current.id },
      data: { bonus_profiles: nextBonus, updated_at: now },
    });
    await pg.auth_users.update({
      where: { id: current.id },
      data: { updated_at: now },
    });
    const updated = await getUserByIdAsync(current.id);
    await logCommercialAuditAsync({
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: 'USER_QUOTA_BOOST_PROFILES',
      targetType: 'USER',
      targetId: current.id,
      details: `Admin granted +${increment} bonus profiles to ${current.email}. Total bonus: ${updated?.bonusProfiles || 0}`,
      result: 'SUCCESS',
    });
    return {
      success: true,
      bonusProfiles: updated?.bonusProfiles || 0,
      bonusProxyBytes: updated?.bonusProxyBytes || 0,
    };
  }

  if (type === 'PROXY_GB') {
    const incrementGb = Math.max(1, Math.floor(amount));
    const incrementBytes = BigInt(incrementGb) * 1024n * 1024n * 1024n;
    const nextBytes = BigInt(current.bonusProxyBytes || 0) + incrementBytes;
    await pg.commercial_users.update({
      where: { id: current.id },
      data: { bonus_proxy_bytes: nextBytes, updated_at: now },
    });
    await pg.auth_users.update({
      where: { id: current.id },
      data: { updated_at: now },
    });
    const updated = await getUserByIdAsync(current.id);
    await logCommercialAuditAsync({
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: 'USER_QUOTA_BOOST_PROXY',
      targetType: 'USER',
      targetId: current.id,
      details: `Admin granted +${incrementGb} GB proxy data to ${current.email}.`,
      result: 'SUCCESS',
    });
    return {
      success: true,
      bonusProfiles: updated?.bonusProfiles || 0,
      bonusProxyBytes: updated?.bonusProxyBytes || 0,
    };
  }

  return { success: false, error: 'Invalid boost type. Expected PROFILES or PROXY_GB.' };
}

export async function setUserFeatureOverridesAsync(
  userId: string,
  overrides: Record<string, boolean>,
  actor: { id: string; name: string; role: CommercialRole }
): Promise<{ success: boolean; overrides?: Record<string, boolean>; error?: string }> {
  const pg = resolvePgClient(['auth_users', 'commercial_users'], 'CommercialAuthService');
  if (!pg) {
    return setUserFeatureOverrides(userId, overrides, actor);
  }

  const cleanId = stripCentralUserPrefix(userId);
  const current = await getUserByIdAsync(cleanId);
  if (!current) {
    return { success: false, error: 'User not found.' };
  }

  const merged = { ...(current.featureOverrides || {}), ...overrides };
  const json = JSON.stringify(merged);
  const now = new Date().toISOString();

  await ensurePgCommercialMirror(pg, current.id);
  await pg.commercial_users.update({
    where: { id: current.id },
    data: { feature_overrides: json, updated_at: now },
  });
  await pg.auth_users.update({
    where: { id: current.id },
    data: { updated_at: now },
  });

  await logCommercialAuditAsync({
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: 'USER_FEATURE_OVERRIDES_UPDATE',
    targetType: 'USER',
    targetId: current.id,
    details: `Updated enterprise feature overrides for ${current.email}: ${json}`,
    result: 'SUCCESS',
  });

  return { success: true, overrides: merged };
}

