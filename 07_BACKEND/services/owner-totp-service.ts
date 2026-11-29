/**
 * MAHI Platform — Owner TOTP Authentication Service (RFC 6238 / RFC 4648)
 * Pure node:crypto implementation with zero external dependencies.
 * Provides TOTP generation, verification, in-memory 30-min session manager,
 * and brute-force IP rate limiting for the Owner Zone step-up console.
 */

import crypto from 'node:crypto';
import { isRedisConfigured } from '../../08_SECURITY/redis-lock-service.js';
import {
  setDistributedKvAsync,
  getDistributedKvAsync,
  deleteDistributedKvAsync,
  checkAttemptLockoutAsync,
  recordFailedAttemptAsync,
  clearAttemptsAsync,
  clearLocalDistributedStateNamespace,
  clearDistributedStateNamespaceAsync,
} from '../../08_SECURITY/distributed-state-service.js';

const RFC4648_BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Decodes an RFC 4648 Base32 encoded string into a Buffer.
 * Ignores whitespace, hyphens, and padding '=' characters. Case-insensitive.
 */
export function base32Decode(input: string): Buffer {
  if (typeof input !== 'string') {
    throw new TypeError('Base32 input must be a string');
  }
  const clean = input.toUpperCase().replace(/[\s\-=]/g, '');
  if (clean.length === 0) {
    return Buffer.alloc(0);
  }

  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (let i = 0; i < clean.length; i++) {
    const char = clean[i];
    const val = RFC4648_BASE32_ALPHABET.indexOf(char);
    if (val === -1) {
      throw new Error(`Invalid Base32 character: ${char}`);
    }
    value = (value << 5) | val;
    bits += 5;

    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  return Buffer.from(bytes);
}

/**
 * Generates an RFC 6238 / RFC 4226 6-digit OTP from a secret buffer and a counter.
 * Uses HMAC-SHA1 and standard dynamic truncation.
 */
export function totpGenerate(secret: Buffer, counter: bigint | number): string {
  if (!Buffer.isBuffer(secret)) {
    throw new TypeError('Secret must be a Buffer');
  }
  const counterBigInt = typeof counter === 'bigint' ? counter : BigInt(Math.floor(counter));
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(counterBigInt);

  const hmac = crypto.createHmac('sha1', secret).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const otp = (binary % 1_000_000).toString().padStart(6, '0');
  return otp;
}

/**
 * Verifies a 6-digit TOTP code against a secret buffer within a time-step window.
 * Default time step: 30 seconds. Default window: +-1 time step.
 * Uses constant-time comparison to protect against timing attacks.
 */
export function totpVerify(
  secret: Buffer,
  token: string,
  window = 1,
  nowMs = Date.now()
): boolean {
  if (!token || typeof token !== 'string') return false;
  const cleanToken = token.trim();
  if (cleanToken.length !== 6 || !/^\d{6}$/.test(cleanToken)) {
    return false;
  }

  const currentCounter = Math.floor(nowMs / 1000 / 30);
  const tokenBuf = Buffer.from(cleanToken);

  for (let offset = -window; offset <= window; offset++) {
    const stepCounter = currentCounter + offset;
    if (stepCounter < 0) continue;
    const generated = totpGenerate(secret, stepCounter);
    const generatedBuf = Buffer.from(generated);
    if (generatedBuf.length === tokenBuf.length && crypto.timingSafeEqual(generatedBuf, tokenBuf)) {
      return true;
    }
  }

  return false;
}

// ---------------------------------------------------------------------------
// Config & Verification Helpers
// ---------------------------------------------------------------------------

function getConfiguredOwnerSecret(): string | undefined {
  const primary = process.env.MAHI_OWNER_TOTP_SECRET;
  if (primary && typeof primary === 'string' && primary.trim().length > 0) {
    return primary.trim();
  }
  const alias = process.env.OWNER_TOTP_SECRET;
  if (alias && typeof alias === 'string' && alias.trim().length > 0) {
    return alias.trim();
  }
  return undefined;
}

/**
 * Returns true if MAHI_OWNER_TOTP_SECRET (or OWNER_TOTP_SECRET) is configured and valid Base32.
 * Fails closed if absent, empty, or un-decodable.
 */
export function isOwnerConfigured(): boolean {
  const secret = getConfiguredOwnerSecret();
  if (!secret || secret.length < 16) {
    return false;
  }
  try {
    const buf = base32Decode(secret);
    return buf.length >= 10;
  } catch {
    return false;
  }
}

/**
 * Verifies a TOTP code using the environment secret.
 * Fails closed if owner console is not configured.
 */
export function verifyOwnerTotp(code: string, nowMs = Date.now()): boolean {
  const secret = getConfiguredOwnerSecret();
  if (!isOwnerConfigured() || !secret) return false;
  try {
    const secretBuf = base32Decode(secret);
    return totpVerify(secretBuf, code, 1, nowMs);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Initial Enrollment Setup Flow (Strictly Blocked Once Secret Is Configured)
// ---------------------------------------------------------------------------

interface PendingOwnerSetup {
  secret: string;
  exp: number;
}

let pendingOwnerSetup: PendingOwnerSetup | null = null;
const OWNER_SETUP_TTL_MS = 10 * 60 * 1000;

function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (let i = 0; i < buf.length; i++) {
    value = (value << 8) | buf[i];
    bits += 8;
    while (bits >= 5) {
      out += RFC4648_BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += RFC4648_BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

/** Generates a fresh temporary TOTP enrollment secret when Owner TOTP is not yet configured. */
export function beginOwnerTotpSetup(nowMs = Date.now()): {
  secret: string;
  otpauthUri: string;
  issuer: string;
  account: string;
} {
  if (isOwnerConfigured()) {
    throw new Error('Owner TOTP is already configured.');
  }
  const secret = base32Encode(crypto.randomBytes(20));
  pendingOwnerSetup = { secret, exp: nowMs + OWNER_SETUP_TTL_MS };
  const issuer = 'MAHI Browser';
  const account = 'Owner Console';
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const otpauthUri = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
  return { secret, otpauthUri, issuer, account };
}

/** Confirms initial TOTP setup with a live 6-digit code and activates it for the running gateway. */
export function confirmOwnerTotpSetup(
  code: string,
  nowMs = Date.now()
): { ok: true; envLine: string } | { ok: false; error: string } {
  if (isOwnerConfigured()) {
    return { ok: false, error: 'Owner TOTP is already configured.' };
  }
  if (!pendingOwnerSetup || pendingOwnerSetup.exp <= nowMs) {
    pendingOwnerSetup = null;
    return { ok: false, error: 'Setup secret expired. Generate a new Authenticator setup key.' };
  }
  try {
    const secretBuf = base32Decode(pendingOwnerSetup.secret);
    if (!totpVerify(secretBuf, code, 1, nowMs)) {
      return { ok: false, error: 'Invalid 6-digit verification code for the generated secret.' };
    }
    const activatedSecret = pendingOwnerSetup.secret;
    process.env.MAHI_OWNER_TOTP_SECRET = activatedSecret;
    pendingOwnerSetup = null;
    return { ok: true, envLine: `MAHI_OWNER_TOTP_SECRET=${activatedSecret}` };
  } catch {
    return { ok: false, error: 'Failed verifying TOTP setup secret.' };
  }
}

// ---------------------------------------------------------------------------
// In-Memory Session Manager (30-Minute TTL)
// ---------------------------------------------------------------------------

interface OwnerSession {
  exp: number;
}

const ownerSessionMap = new Map<string, OwnerSession>();
export const OWNER_SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes

/**
 * Creates a cryptographically random 32-byte hex session token valid for 30 minutes.
 */
export function createOwnerSession(nowMs = Date.now()): string {
  // Purge expired sessions
  for (const [key, session] of ownerSessionMap.entries()) {
    if (session.exp <= nowMs) {
      ownerSessionMap.delete(key);
    }
  }
  const token = crypto.randomBytes(32).toString('hex');
  ownerSessionMap.set(token, { exp: nowMs + OWNER_SESSION_TTL_MS });
  return token;
}

/**
 * Checks whether an owner session token is valid and unexpired.
 */
export function isOwnerSession(token: string | undefined | null, nowMs = Date.now()): boolean {
  if (!token || typeof token !== 'string') return false;
  const session = ownerSessionMap.get(token);
  if (!session) return false;
  if (session.exp <= nowMs) {
    ownerSessionMap.delete(token);
    return false;
  }
  return true;
}

/**
 * Revokes an owner session token immediately.
 */
export function revokeOwnerSession(token: string | undefined | null): void {
  if (token && typeof token === 'string') {
    ownerSessionMap.delete(token);
  }
}

export function clearAllOwnerSessions(): void {
  ownerSessionMap.clear();
  pendingOwnerSetup = null;
  clearLocalDistributedStateNamespace('owner_sess');
}

// ---------------------------------------------------------------------------
// IP Rate Limiting for Owner Verify (Max 5 Failed Attempts / 10 Minutes)
// ---------------------------------------------------------------------------

interface RateLimitRecord {
  attempts: number;
  firstAttemptAt: number;
}

const ownerVerifyRateLimitMap = new Map<string, RateLimitRecord>();
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
const RATE_LIMIT_MAX_ATTEMPTS = 5;

export function checkOwnerVerifyRateLimit(ip: string, nowMs = Date.now()): boolean {
  const record = ownerVerifyRateLimitMap.get(ip);
  if (!record) return true;
  if (nowMs - record.firstAttemptAt > RATE_LIMIT_WINDOW_MS) {
    ownerVerifyRateLimitMap.delete(ip);
    return true;
  }
  return record.attempts < RATE_LIMIT_MAX_ATTEMPTS;
}

export function recordFailedOwnerVerifyAttempt(ip: string, nowMs = Date.now()): void {
  const record = ownerVerifyRateLimitMap.get(ip);
  if (!record || nowMs - record.firstAttemptAt > RATE_LIMIT_WINDOW_MS) {
    ownerVerifyRateLimitMap.set(ip, { attempts: 1, firstAttemptAt: nowMs });
  } else {
    record.attempts += 1;
  }
}

export function recordSuccessfulOwnerVerifyAttempt(ip: string): void {
  ownerVerifyRateLimitMap.delete(ip);
}

export function clearOwnerVerifyRateLimits(): void {
  ownerVerifyRateLimitMap.clear();
  clearLocalDistributedStateNamespace('owner_verify_rl');
}

// ---------------------------------------------------------------------------
// Distributed Async Session & Verify Rate-Limit API (Redis / PG / SQLite)
// ---------------------------------------------------------------------------

function normalizeOwnerVerifyIp(ip: string): string {
  const clean = (ip || '').trim();
  if (!clean) return 'unknown';
  return clean.replace(/^::ffff:/i, '');
}

export async function createOwnerSessionAsync(nowMs?: number): Promise<string> {
  const token = crypto.randomBytes(32).toString('hex');
  const effectiveNow = nowMs ?? Date.now();
  await setDistributedKvAsync({
    namespace: 'owner_sess',
    key: token,
    value: { createdAt: effectiveNow },
    ttlMs: OWNER_SESSION_TTL_MS,
    nowMs,
  });

  // When Redis is disabled (e.g. local single-process mode/tests), keep local map in sync
  // so legacy synchronous assertions continue working. When Redis is enabled, distributed
  // Redis state is authoritative across all replicas.
  if (!isRedisConfigured() || nowMs !== undefined) {
    ownerSessionMap.set(token, { exp: effectiveNow + OWNER_SESSION_TTL_MS });
  }
  return token;
}

export async function isOwnerSessionAsync(
  token: string | undefined | null,
  nowMs?: number
): Promise<boolean> {
  if (!token || typeof token !== 'string') return false;
  const clean = token.trim();
  if (!clean) return false;

  const entry = await getDistributedKvAsync({
    namespace: 'owner_sess',
    key: clean,
    nowMs,
  });
  if (entry) {
    return true;
  }

  // Only consult local in-memory map if Redis is NOT configured (protects multi-replica
  // logout/revocation from hitting stale process-local cache).
  if (!isRedisConfigured()) {
    return isOwnerSession(clean, nowMs);
  }
  return false;
}

export async function revokeOwnerSessionAsync(token: string | undefined | null): Promise<void> {
  if (!token || typeof token !== 'string') return;
  const clean = token.trim();
  if (!clean) return;
  ownerSessionMap.delete(clean);
  await deleteDistributedKvAsync({
    namespace: 'owner_sess',
    key: clean,
  });
}

export async function clearAllOwnerSessionsAsync(): Promise<void> {
  ownerSessionMap.clear();
  await clearDistributedStateNamespaceAsync('owner_sess');
}

export async function checkOwnerVerifyRateLimitAsync(
  ip: string,
  nowMs?: number
): Promise<boolean> {
  const normalizedIp = normalizeOwnerVerifyIp(ip);
  const res = await checkAttemptLockoutAsync({
    namespace: 'owner_verify_rl',
    key: normalizedIp,
    maxAttempts: RATE_LIMIT_MAX_ATTEMPTS,
    windowMs: RATE_LIMIT_WINDOW_MS,
    nowMs,
  });
  return res.allowed;
}

export async function recordFailedOwnerVerifyAttemptAsync(
  ip: string,
  nowMs?: number
): Promise<void> {
  const normalizedIp = normalizeOwnerVerifyIp(ip);
  await recordFailedAttemptAsync({
    namespace: 'owner_verify_rl',
    key: normalizedIp,
    windowMs: RATE_LIMIT_WINDOW_MS,
    maxAttempts: RATE_LIMIT_MAX_ATTEMPTS,
    nowMs,
  });
}

export async function recordSuccessfulOwnerVerifyAttemptAsync(ip: string): Promise<void> {
  const normalizedIp = normalizeOwnerVerifyIp(ip);
  await clearAttemptsAsync({
    namespace: 'owner_verify_rl',
    key: normalizedIp,
  });
}

export async function clearOwnerVerifyRateLimitsAsync(): Promise<void> {
  ownerVerifyRateLimitMap.clear();
  await clearDistributedStateNamespaceAsync('owner_verify_rl');
}
