import crypto from 'node:crypto';
import { getDatabase } from '../../06_DATABASE/connection.js';
import { resolvePgClient } from '../../06_DATABASE/prisma-client.js';
import type { ApiKeyRecord } from '../../10_CONFIG/shared/types/platform.js';
import { logActivity, logActivityAsync } from './audit-service.js';

export function hashApiKey(secretToken: string): string {
  return crypto.createHash('sha256').update(secretToken).digest('hex');
}

export function generateApiKey(
  name: string,
  userId = 'owner',
  scopes = ['profiles:read', 'profiles:write', 'profiles:launch', 'proxies:read']
): { keyRecord: ApiKeyRecord; secretKey: string } {
  const db = getDatabase();
  const id = crypto.randomUUID();
  const rawHex = crypto.randomBytes(24).toString('hex');
  const secretKey = `mahi_live_${rawHex}`;
  const keyPrefix = secretKey.substring(0, 14);
  const keyHash = hashApiKey(secretKey);
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO api_keys_v2 (
      id, user_id, name, key_prefix, key_hash, scopes_json,
      rate_limit_per_min, requests_count_month, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(id, userId, name, keyPrefix, keyHash, JSON.stringify(scopes), 120, now);

  const keyRecord: ApiKeyRecord = {
    id,
    userId,
    name,
    keyPrefix,
    keyHash,
    scopes,
    rateLimitPerMin: 120,
    requestsCountMonth: 0,
    createdAt: now,
  };

  logActivity('API', 'INFO', 'Generate API Key', `Created API Key "${name}" (${keyPrefix}...)`);

  return { keyRecord, secretKey };
}

interface SqliteApiKeyV2Row {
  id: string;
  user_id: string;
  name: string;
  key_prefix: string;
  key_hash: string;
  scopes_json: string | null;
  rate_limit_per_min: number | null;
  requests_count_month: number | null;
  last_used_at: string | null;
  expires_at: string | null;
  created_at: string;
  revoked_at: string | null;
}

function mapApiKeyRow(r: SqliteApiKeyV2Row): ApiKeyRecord {
  return {
    id: r.id,
    userId: r.user_id,
    name: r.name,
    keyPrefix: r.key_prefix,
    keyHash: r.key_hash,
    scopes: JSON.parse(r.scopes_json || '[]'),
    rateLimitPerMin: r.rate_limit_per_min || 60,
    requestsCountMonth: r.requests_count_month || 0,
    lastUsedAt: r.last_used_at ?? undefined,
    expiresAt: r.expires_at ?? undefined,
    createdAt: r.created_at,
    revokedAt: r.revoked_at ?? undefined,
  };
}

export function getApiKeys(userId?: string): ApiKeyRecord[] {
  const db = getDatabase();
  const rows = userId
    ? db.prepare('SELECT * FROM api_keys_v2 WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC').all<SqliteApiKeyV2Row>(userId)
    : db.prepare('SELECT * FROM api_keys_v2 WHERE revoked_at IS NULL ORDER BY created_at DESC').all<SqliteApiKeyV2Row>();

  return rows.map(mapApiKeyRow);
}

export function getApiKeyById(keyId: string): ApiKeyRecord | null {
  if (!keyId) return null;
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM api_keys_v2 WHERE id = ? AND revoked_at IS NULL').get<SqliteApiKeyV2Row>(keyId);
  return row ? mapApiKeyRow(row) : null;
}

export function validateApiKey(secretKey: string): ApiKeyRecord | null {
  if (!secretKey) return null;
  const hash = hashApiKey(secretKey);
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM api_keys_v2 WHERE key_hash = ? AND revoked_at IS NULL').get<SqliteApiKeyV2Row>(hash);
  if (!row) return null;

  // Increment usage count and update last used
  const now = new Date().toISOString();
  db.prepare('UPDATE api_keys_v2 SET requests_count_month = requests_count_month + 1, last_used_at = ? WHERE id = ?').run(now, row.id);

  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    keyPrefix: row.key_prefix,
    keyHash: row.key_hash,
    scopes: JSON.parse(row.scopes_json || '[]'),
    rateLimitPerMin: row.rate_limit_per_min || 60,
    requestsCountMonth: (row.requests_count_month || 0) + 1,
    lastUsedAt: now,
    expiresAt: row.expires_at ?? undefined,
    createdAt: row.created_at,
    revokedAt: row.revoked_at ?? undefined,
  };
}

export function revokeApiKey(keyId: string, ownerUserId?: string): boolean {
  const db = getDatabase();
  const now = new Date().toISOString();
  const info = ownerUserId
    ? db.prepare('UPDATE api_keys_v2 SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL').run(now, keyId, ownerUserId)
    : db.prepare('UPDATE api_keys_v2 SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(now, keyId);
  if ((info?.changes ?? 0) === 0) {
    return false;
  }
  logActivity('API', 'WARNING', 'Revoke API Key', `Revoked API Key ID: ${keyId}`);
  return true;
}

export async function generateApiKeyAsync(
  name: string,
  userId = 'owner',
  scopes = ['profiles:read', 'profiles:write', 'profiles:launch', 'proxies:read']
): Promise<{ keyRecord: ApiKeyRecord; secretKey: string }> {
  const pg = resolvePgClient(['api_keys_v2'], 'ApiV2Service');
  if (!pg) return generateApiKey(name, userId, scopes);

  const id = crypto.randomUUID();
  const rawHex = crypto.randomBytes(24).toString('hex');
  const secretKey = `mahi_live_${rawHex}`;
  const keyPrefix = secretKey.substring(0, 14);
  const keyHash = hashApiKey(secretKey);
  const now = new Date().toISOString();

  await pg.api_keys_v2.create({
    data: {
      id,
      user_id: userId,
      name,
      key_prefix: keyPrefix,
      key_hash: keyHash,
      scopes_json: JSON.stringify(scopes),
      rate_limit_per_min: 120,
      requests_count_month: 0,
      created_at: now,
    },
  });

  await logActivityAsync('API', 'INFO', 'Generate API Key', `Created API Key "${name}" (${keyPrefix}...)`);
  return {
    keyRecord: {
      id,
      userId,
      name,
      keyPrefix,
      keyHash,
      scopes,
      rateLimitPerMin: 120,
      requestsCountMonth: 0,
      createdAt: now,
    },
    secretKey,
  };
}

export async function getApiKeysAsync(userId?: string): Promise<ApiKeyRecord[]> {
  const pg = resolvePgClient(['api_keys_v2'], 'ApiV2Service');
  if (!pg) return getApiKeys(userId);

  const rows = await pg.api_keys_v2.findMany({
    where: userId ? { user_id: userId, revoked_at: null } : { revoked_at: null },
    orderBy: { created_at: 'desc' },
  });
  return rows.map(mapApiKeyRow);
}

export async function getApiKeyByIdAsync(keyId: string): Promise<ApiKeyRecord | null> {
  if (!keyId) return null;
  const pg = resolvePgClient(['api_keys_v2'], 'ApiV2Service');
  if (!pg) return getApiKeyById(keyId);

  const row = await pg.api_keys_v2.findFirst({
    where: { id: keyId, revoked_at: null },
  });
  return row ? mapApiKeyRow(row) : null;
}

export async function validateApiKeyAsync(secretKey: string): Promise<ApiKeyRecord | null> {
  if (!secretKey) return null;
  const pg = resolvePgClient(['api_keys_v2'], 'ApiV2Service');
  if (!pg) return validateApiKey(secretKey);

  const hash = hashApiKey(secretKey);
  const row = await pg.api_keys_v2.findFirst({
    where: { key_hash: hash, revoked_at: null },
  });
  if (!row) return null;

  const now = new Date().toISOString();
  const updated = await pg.api_keys_v2.update({
    where: { id: row.id },
    data: {
      requests_count_month: { increment: 1 },
      last_used_at: now,
    },
  });
  return mapApiKeyRow(updated);
}

export async function revokeApiKeyAsync(keyId: string, ownerUserId?: string): Promise<boolean> {
  const pg = resolvePgClient(['api_keys_v2'], 'ApiV2Service');
  if (!pg) return revokeApiKey(keyId, ownerUserId);

  const now = new Date().toISOString();
  const res = await pg.api_keys_v2.updateMany({
    where: ownerUserId
      ? { id: keyId, user_id: ownerUserId, revoked_at: null }
      : { id: keyId, revoked_at: null },
    data: { revoked_at: now },
  });
  if (res.count === 0) return false;

  await logActivityAsync('API', 'WARNING', 'Revoke API Key', `Revoked API Key ID: ${keyId}`);
  return true;
}
