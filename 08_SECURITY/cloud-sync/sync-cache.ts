import fs from 'node:fs';
import path from 'node:path';
import { createLogger } from '../../07_BACKEND/utils/logger.js';

const log = createLogger('sync-cache');

export const PROFILE_CACHE_FILENAME = 'mahi-profile-cache.json';

export interface ProfileCacheMetadata {
  profileId: string;
  cloudProfileId?: string;
  lastCached: number;
  timestamp: string;
  cloudVersion?: number;
  manifestHash?: string;
}

export function getProfileCacheMetadataPath(storageDir: string): string {
  return path.join(storageDir, PROFILE_CACHE_FILENAME);
}

export function normalizeEpochMs(value: string | number | Date | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    // Normalize Unix seconds (< year 3000 threshold in ms) to milliseconds
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const numeric = Number(trimmed);
      if (Number.isFinite(numeric) && numeric > 0) {
        return numeric < 1e12 ? Math.round(numeric * 1000) : Math.round(numeric);
      }
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function readProfileCacheMetadata(storageDir: string): ProfileCacheMetadata | null {
  try {
    const metaPath = getProfileCacheMetadataPath(storageDir);
    if (!fs.existsSync(metaPath)) return null;
    const raw = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as Partial<ProfileCacheMetadata>;
    if (typeof raw?.lastCached !== 'number' || !Number.isFinite(raw.lastCached)) {
      return null;
    }
    return {
      profileId: String(raw.profileId || ''),
      cloudProfileId: typeof raw.cloudProfileId === 'string' ? raw.cloudProfileId : undefined,
      lastCached: raw.lastCached,
      timestamp: typeof raw.timestamp === 'string' ? raw.timestamp : new Date(raw.lastCached).toISOString(),
      cloudVersion: typeof raw.cloudVersion === 'number' ? raw.cloudVersion : undefined,
      manifestHash: typeof raw.manifestHash === 'string' ? raw.manifestHash : undefined,
    };
  } catch (err) {
    log.debug('Failed reading profile cache metadata', { storageDir, err });
    return null;
  }
}

export async function readProfileCacheMetadataAsync(storageDir: string): Promise<ProfileCacheMetadata | null> {
  try {
    const metaPath = getProfileCacheMetadataPath(storageDir);
    if (!fs.existsSync(metaPath)) return null;
    const raw = JSON.parse(await fs.promises.readFile(metaPath, 'utf8')) as Partial<ProfileCacheMetadata>;
    if (typeof raw?.lastCached !== 'number' || !Number.isFinite(raw.lastCached)) {
      return null;
    }
    return {
      profileId: String(raw.profileId || ''),
      cloudProfileId: typeof raw.cloudProfileId === 'string' ? raw.cloudProfileId : undefined,
      lastCached: raw.lastCached,
      timestamp: typeof raw.timestamp === 'string' ? raw.timestamp : new Date(raw.lastCached).toISOString(),
      cloudVersion: typeof raw.cloudVersion === 'number' ? raw.cloudVersion : undefined,
      manifestHash: typeof raw.manifestHash === 'string' ? raw.manifestHash : undefined,
    };
  } catch (err) {
    log.debug('Failed reading profile cache metadata asynchronously', { storageDir, err });
    return null;
  }
}

export function writeProfileCacheMetadata(
  storageDir: string,
  meta: Omit<ProfileCacheMetadata, 'timestamp'> & { timestamp?: string }
): ProfileCacheMetadata | null {
  try {
    if (!fs.existsSync(storageDir)) {
      fs.mkdirSync(storageDir, { recursive: true });
    }
    const existing = readProfileCacheMetadata(storageDir);
    const record: ProfileCacheMetadata = {
      profileId: meta.profileId || existing?.profileId || '',
      ...(meta.cloudProfileId ?? existing?.cloudProfileId
        ? { cloudProfileId: meta.cloudProfileId ?? existing?.cloudProfileId }
        : {}),
      lastCached: meta.lastCached,
      timestamp: meta.timestamp || new Date(meta.lastCached).toISOString(),
      ...(meta.cloudVersion !== undefined
        ? { cloudVersion: meta.cloudVersion }
        : existing?.cloudVersion !== undefined
          ? { cloudVersion: existing.cloudVersion }
          : {}),
      ...(meta.manifestHash ?? existing?.manifestHash
        ? { manifestHash: meta.manifestHash ?? existing?.manifestHash }
        : {}),
    };
    fs.writeFileSync(getProfileCacheMetadataPath(storageDir), JSON.stringify(record, null, 2), 'utf8');
    return record;
  } catch (err) {
    log.warn('Failed writing profile cache metadata', { storageDir, err });
    return null;
  }
}

export async function writeProfileCacheMetadataAsync(
  storageDir: string,
  meta: Omit<ProfileCacheMetadata, 'timestamp'> & { timestamp?: string }
): Promise<ProfileCacheMetadata | null> {
  try {
    await fs.promises.mkdir(storageDir, { recursive: true });
    const existing = await readProfileCacheMetadataAsync(storageDir);
    const record: ProfileCacheMetadata = {
      profileId: meta.profileId || existing?.profileId || '',
      ...(meta.cloudProfileId ?? existing?.cloudProfileId
        ? { cloudProfileId: meta.cloudProfileId ?? existing?.cloudProfileId }
        : {}),
      lastCached: meta.lastCached,
      timestamp: meta.timestamp || new Date(meta.lastCached).toISOString(),
      ...(meta.cloudVersion !== undefined
        ? { cloudVersion: meta.cloudVersion }
        : existing?.cloudVersion !== undefined
          ? { cloudVersion: existing.cloudVersion }
          : {}),
      ...(meta.manifestHash ?? existing?.manifestHash
        ? { manifestHash: meta.manifestHash ?? existing?.manifestHash }
        : {}),
    };
    await fs.promises.writeFile(getProfileCacheMetadataPath(storageDir), JSON.stringify(record, null, 2), 'utf8');
    return record;
  } catch (err) {
    log.warn('Failed writing profile cache metadata asynchronously', { storageDir, err });
    return null;
  }
}

/**
 * Determines if local cached profile data is already at least as fresh as cloud lastDate/version,
 * avoiding redundant archive download & extraction when Default/Preferences exists locally.
 */
export function isLocalProfileCacheFresh(
  storageDir: string,
  cloudLastDate?: string | number | Date | null,
  cloudVersion?: number
): boolean {
  if (!storageDir) return false;
  const prefsPath = path.join(storageDir, 'Default', 'Preferences');
  if (!fs.existsSync(prefsPath)) return false;

  const meta = readProfileCacheMetadata(storageDir);
  if (!meta) return false;

  if (
    typeof cloudVersion === 'number' &&
    typeof meta.cloudVersion === 'number' &&
    cloudVersion > meta.cloudVersion
  ) {
    return false;
  }

  const cloudMs = normalizeEpochMs(cloudLastDate);
  if (cloudMs !== null) {
    return meta.lastCached >= cloudMs;
  }

  return typeof cloudVersion === 'number' && typeof meta.cloudVersion === 'number'
    ? meta.cloudVersion >= cloudVersion
    : true;
}
