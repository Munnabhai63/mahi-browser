import crypto from 'node:crypto';
import { getDatabase } from '../06_DATABASE/connection.js';
import { resolvePgClient } from '../06_DATABASE/prisma-client.js';
import { getMasterAdminSecret } from '../08_SECURITY/install-secrets.js';
import { constantTimeEqualStrings } from '../07_BACKEND/utils/http-security.js';
import { createLogger } from '../07_BACKEND/utils/logger.js';
const log = createLogger('admin-auth');

const PG_OWNER_PIN_FLAG_KEY = 'owner_pin';

/**
 * Hashes a PIN or password using scrypt-v1 (N=16384, r=8, p=1, keylen=64).
 * Returns: scrypt$N=16384,r=8,p=1$<salt_hex>$<hash_hex>
 */
export function hashPinScrypt(pin: string, saltHex?: string): string {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pin, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$N=16384,r=8,p=1$${salt}$${derived.toString('hex')}`;
}

/**
 * Verifies a PIN against a scrypt-v1 formatted hash using constant-time comparison.
 */
export function verifyPinScrypt(pin: string, storedFormatted: string): boolean {
  if (!storedFormatted?.startsWith('scrypt$')) return false;
  const parts = storedFormatted.split('$');
  if (parts.length < 4) return false;
  const saltHex = parts[2];
  const expectedHashHex = parts[3];

  const derived = crypto.scryptSync(pin, saltHex, 64, { N: 16384, r: 8, p: 1 });
  const derivedHex = derived.toString('hex');

  const bufA = Buffer.from(derivedHex, 'hex');
  const bufB = Buffer.from(expectedHashHex, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function buildScryptPinValueJson(pin: string, now = new Date().toISOString()): string {
  const upgraded = hashPinScrypt(pin);
  return JSON.stringify({
    pinHash: upgraded,
    salt: upgraded.split('$')[2],
    format: 'scrypt-v1',
    updatedAt: now,
  });
}

function matchesMasterSecret(providedSecretOrKey: string, masterSecret: string): boolean {
  const provBuf = Buffer.from(providedSecretOrKey);
  const mastBuf = Buffer.from(masterSecret);
  if (provBuf.length === mastBuf.length && crypto.timingSafeEqual(provBuf, mastBuf)) {
    return true;
  }
  const defaultHash = crypto.createHash('sha256').update(masterSecret).digest('hex');
  const providedHash = crypto.createHash('sha256').update(providedSecretOrKey).digest('hex');
  const hA = Buffer.from(providedHash, 'hex');
  const hB = Buffer.from(defaultHash, 'hex');
  return hA.length === hB.length && crypto.timingSafeEqual(hA, hB);
}

function verifyStoredPinRecord(
  providedSecretOrKey: string,
  valueJson: string,
  onUpgrade?: (upgradedJson: string, now: string) => void
): boolean {
  try {
    const parsed = JSON.parse(valueJson) as { pinHash?: unknown; hash?: unknown; salt?: unknown };
    const storedHash = parsed.pinHash || parsed.hash;

    if (typeof storedHash === 'string' && storedHash.startsWith('scrypt$')) {
      return verifyPinScrypt(providedSecretOrKey, storedHash);
    }

    if (typeof storedHash === 'string' && typeof parsed.salt === 'string' && parsed.salt) {
      const legacyHash = crypto.createHash('sha256').update(providedSecretOrKey + parsed.salt).digest('hex');
      const bufA = Buffer.from(legacyHash, 'hex');
      const bufB = Buffer.from(storedHash, 'hex');
      if (bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB)) {
        const now = new Date().toISOString();
        onUpgrade?.(buildScryptPinValueJson(providedSecretOrKey, now), now);
        return true;
      }
    }

    if (typeof storedHash === 'string' && constantTimeEqualStrings(storedHash, providedSecretOrKey)) {
      const now = new Date().toISOString();
      onUpgrade?.(buildScryptPinValueJson(providedSecretOrKey, now), now);
      return true;
    }
  } catch (err: unknown) {
    log.error('[AdminAuth] Error verifying owner_pin:', err instanceof Error ? err.message : String(err));
  }
  return false;
}

/**
 * Verifies if an admin token or secret is valid for Owner operations.
 * In Cloud Gateway PostgreSQL mode, checks master secret synchronously (async callers use verifyAdminAccessAsync).
 */
export function verifyAdminAccess(providedSecretOrKey: string): boolean {
  if (!providedSecretOrKey) return false;

  const masterSecret = getMasterAdminSecret();
  if (!masterSecret) return false;

  if (matchesMasterSecret(providedSecretOrKey, masterSecret)) {
    return true;
  }

  const pg = resolvePgClient(['system_runtime_flags'], 'AdminAuth');
  if (pg) {
    return false;
  }

  const db = getDatabase();
  const setting = db.prepare("SELECT value_json FROM app_settings WHERE key = 'owner_pin'").get() as { value_json: string } | undefined;
  if (!setting) {
    return false;
  }

  return verifyStoredPinRecord(providedSecretOrKey, setting.value_json, (newValueJson, now) => {
    db.prepare("UPDATE app_settings SET value_json = ?, updated_at = ? WHERE key = 'owner_pin'").run(newValueJson, now);
  });
}

/**
 * Async Owner/Admin secret verification backed by PostgreSQL system_runtime_flags when configured.
 */
export async function verifyAdminAccessAsync(providedSecretOrKey: string): Promise<boolean> {
  if (!providedSecretOrKey) return false;

  const masterSecret = getMasterAdminSecret();
  if (!masterSecret) return false;

  if (matchesMasterSecret(providedSecretOrKey, masterSecret)) {
    return true;
  }

  const pg = resolvePgClient(['system_runtime_flags'], 'AdminAuth');
  if (!pg) {
    return verifyAdminAccess(providedSecretOrKey);
  }

  const flag = await pg.system_runtime_flags.findUnique({ where: { flag_key: PG_OWNER_PIN_FLAG_KEY } });
  if (!flag?.value_json) {
    return false;
  }

  let upgradedPayload: { json: string; now: string } | null = null;
  const verified = verifyStoredPinRecord(providedSecretOrKey, flag.value_json, (newJson, now) => {
    upgradedPayload = { json: newJson, now };
  });

  if (verified && upgradedPayload) {
    const upgradeData = upgradedPayload as { json: string; now: string };
    await pg.system_runtime_flags.update({
      where: { flag_key: PG_OWNER_PIN_FLAG_KEY },
      data: { value_json: upgradeData.json, updated_by: 'SYSTEM_UPGRADE', updated_at: upgradeData.now },
    });
  }

  return verified;
}

/**
 * Sets or updates the custom Owner PIN/Password with scrypt-v1 hashing in PostgreSQL.
 */
export async function setOwnerAdminPinAsync(newPin: string, currentSecret: string): Promise<boolean> {
  if (!(await verifyAdminAccessAsync(currentSecret))) {
    return false;
  }
  if (!newPin || newPin.trim().length === 0) {
    return false;
  }

  const pg = resolvePgClient(['system_runtime_flags'], 'AdminAuth');
  if (!pg) {
    return setOwnerAdminPin(newPin, currentSecret);
  }

  const now = new Date().toISOString();
  const valueJson = buildScryptPinValueJson(newPin.trim(), now);
  await pg.system_runtime_flags.upsert({
    where: { flag_key: PG_OWNER_PIN_FLAG_KEY },
    update: { value_json: valueJson, updated_by: 'OWNER', updated_at: now },
    create: { flag_key: PG_OWNER_PIN_FLAG_KEY, value_json: valueJson, updated_by: 'OWNER', updated_at: now },
  });
  return true;
}

/**
 * Sets or updates the custom Owner PIN/Password with scrypt-v1 hashing.
 */
export function setOwnerAdminPin(newPin: string, currentSecret: string): boolean {
  if (!verifyAdminAccess(currentSecret)) {
    return false;
  }

  if (!newPin || newPin.trim().length === 0) {
    return false;
  }

  const db = getDatabase();
  const now = new Date().toISOString();
  const valueJson = buildScryptPinValueJson(newPin.trim(), now);

  const existing = db.prepare("SELECT key FROM app_settings WHERE key = 'owner_pin'").get();
  if (existing) {
    db.prepare("UPDATE app_settings SET value_json = ?, updated_at = ? WHERE key = 'owner_pin'").run(valueJson, now);
  } else {
    db.prepare("INSERT INTO app_settings (key, value_json, updated_at) VALUES ('owner_pin', ?, ?)").run(valueJson, now);
  }

  return true;
}
