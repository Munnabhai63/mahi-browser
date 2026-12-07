import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getProfileStoragePath } from './profile-service.js';
import {
  type DecryptedCookieRecord,
  readDecryptedCookiesFromProfileDir,
  readDecryptedCookiesFromProfileDirSync,
} from './chromium-os-crypt.js';
import type {
  CookieItem,
  CookieFilterOptions,
  CookieExportOptions,
  CookieImportResult,
} from '../../10_CONFIG/shared/types/cookie.js';
import { logActivity } from '../../07_BACKEND/services/audit-service.js';
import { createLogger } from '../../07_BACKEND/utils/logger.js';

const log = createLogger('cookie-service');

function getProfileCookieDbPath(profileId: string): string | null {
  const base = getProfileStoragePath(profileId);
  const candidate1 = path.join(base, 'Default', 'Network', 'Cookies');
  const candidate2 = path.join(base, 'Default', 'Cookies');

  if (fs.existsSync(candidate1)) return candidate1;
  if (fs.existsSync(candidate2)) return candidate2;

  return null;
}

function getMahiCustomCookiesPath(profileId: string): string {
  const base = getProfileStoragePath(profileId);
  return path.join(base, 'mahi_cookies.json');
}

function loadMahiCustomCookies(profileId: string): CookieItem[] {
  const filePath = getMahiCustomCookiesPath(profileId);
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

function saveMahiCustomCookies(profileId: string, cookies: CookieItem[]): void {
  const filePath = getMahiCustomCookiesPath(profileId);
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(cookies, null, 2), 'utf8');
}

function mapDecryptedRecordsToCookieItems(
  profileId: string,
  records: DecryptedCookieRecord[]
): CookieItem[] {
  const sameSiteMap: Record<DecryptedCookieRecord['sameSite'], CookieItem['sameSite']> = {
    no_restriction: 'None',
    lax: 'Lax',
    strict: 'Strict',
    unspecified: 'Lax',
  };

  return records.map((r, idx) => {
    const expiresUnix = r.expiresUtc > 0
      ? Math.floor(r.expiresUtc / 1000000) - 11644473600
      : 0;
    return {
      id: `chromium-${idx}-${r.hostKey}-${r.name}`,
      profileId,
      domain: r.hostKey,
      name: r.name,
      value: r.value,
      path: r.path,
      expires: expiresUnix > 0 ? expiresUnix : undefined,
      secure: r.isSecure,
      httpOnly: r.isHttpOnly,
      sameSite: sameSiteMap[r.sameSite] || 'Lax',
    };
  });
}

function loadChromiumCookies(profileId: string): CookieItem[] {
  try {
    const res = readDecryptedCookiesFromProfileDirSync(getProfileStoragePath(profileId));
    return mapDecryptedRecordsToCookieItems(profileId, res.cookies);
  } catch (err) {
    log.debug('cookie-service sync Chromium cookie read skipped', {
      profileId,
      err: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

async function loadChromiumCookiesAsync(profileId: string): Promise<CookieItem[]> {
  try {
    const res = await readDecryptedCookiesFromProfileDir(getProfileStoragePath(profileId));
    return mapDecryptedRecordsToCookieItems(profileId, res.cookies);
  } catch (err) {
    log.debug('cookie-service async Chromium cookie read skipped', {
      profileId,
      err: err instanceof Error ? err.message : String(err),
    });
    return [];
  }
}

function mergeAndFilterCookies(
  mahiCookies: CookieItem[],
  chromiumCookies: CookieItem[],
  options: CookieFilterOptions
): CookieItem[] {
  const { searchQuery, domain } = options;
  const seen = new Set<string>();
  const merged: CookieItem[] = [];

  for (const c of mahiCookies) {
    const key = `${c.domain}|${c.name}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(c);
    }
  }
  for (const c of chromiumCookies) {
    const key = `${c.domain}|${c.name}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(c);
    }
  }

  return merged.filter((c) => {
    if (domain && !c.domain.toLowerCase().includes(domain.toLowerCase())) return false;
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      return c.name.toLowerCase().includes(q) || c.domain.toLowerCase().includes(q);
    }
    return true;
  });
}

export function getCookies(options: CookieFilterOptions): CookieItem[] {
  const mahiCookies = loadMahiCustomCookies(options.profileId);
  const chromiumCookies = loadChromiumCookies(options.profileId);
  return mergeAndFilterCookies(mahiCookies, chromiumCookies, options);
}

export async function getCookiesDecryptedAsync(options: CookieFilterOptions): Promise<CookieItem[]> {
  const mahiCookies = loadMahiCustomCookies(options.profileId);
  const chromiumCookies = await loadChromiumCookiesAsync(options.profileId);
  return mergeAndFilterCookies(mahiCookies, chromiumCookies, options);
}

export function deleteCookie(profileId: string, cookieId: string): boolean {
  const current = loadMahiCustomCookies(profileId);
  const updated = current.filter((c) => c.id !== cookieId);
  saveMahiCustomCookies(profileId, updated);
  logActivity('COOKIE', 'INFO', 'Delete Cookie', `Deleted cookie from profile`, profileId);
  return true;
}

export function deleteAllCookies(profileId: string): boolean {
  saveMahiCustomCookies(profileId, []);
  const dbPath = getProfileCookieDbPath(profileId);
  if (dbPath && fs.existsSync(dbPath)) {
    try {
      fs.unlinkSync(dbPath);
    } catch (err) {
      log.warn('cookie-service sqlite cookie DB deletion failed', { profileId, dbPath, err });
    }
  }
  logActivity('COOKIE', 'WARNING', 'Clear Cookies', `Cleared all cookies for profile`, profileId);
  return true;
}

export function parseNetscapeCookies(content: string, profileId: string): CookieItem[] {
  const lines = content.split('\n');
  const cookies: CookieItem[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('# HttpOnly_') || trimmed.startsWith('#')) {
      if (trimmed.startsWith('# HttpOnly_')) {
        // Netscape format with httpOnly prefix
        const parts = trimmed.substring(11).split('\t');
        if (parts.length >= 7) {
          cookies.push({
            id: crypto.randomUUID(),
            profileId,
            domain: parts[0],
            secure: parts[3].toLowerCase() === 'true',
            path: parts[2],
            expires: parseInt(parts[4], 10) || undefined,
            name: parts[5],
            value: parts[6],
            httpOnly: true,
          });
        }
      }
      continue;
    }

    const parts = trimmed.split('\t');
    if (parts.length >= 7) {
      cookies.push({
        id: crypto.randomUUID(),
        profileId,
        domain: parts[0],
        secure: parts[3].toLowerCase() === 'true',
        path: parts[2],
        expires: parseInt(parts[4], 10) || undefined,
        name: parts[5],
        value: parts[6],
        httpOnly: false,
      });
    }
  }

  return cookies;
}

export function importCookies(profileId: string, content: string): CookieImportResult {
  const errors: string[] = [];
  let parsedCookies: CookieItem[] = [];

  // Try JSON format first
  try {
    const raw = JSON.parse(content);
    if (Array.isArray(raw)) {
      parsedCookies = raw.map((item) => ({
        id: item.id || crypto.randomUUID(),
        profileId,
        domain: item.domain || item.host || '',
        name: item.name || '',
        value: item.value || '',
        path: item.path || '/',
        expires: item.expires || item.expirationDate,
        httpOnly: Boolean(item.httpOnly),
        secure: Boolean(item.secure),
        sameSite: item.sameSite || 'Lax',
      }));
    }
  } catch {
    // If not JSON, parse as Netscape
    parsedCookies = parseNetscapeCookies(content, profileId);
  }

  if (parsedCookies.length === 0) {
    return { importedCount: 0, failedCount: 1, errors: ['Could not parse any cookies from provided data'] };
  }

  const existing = loadMahiCustomCookies(profileId);
  const combined = [...existing, ...parsedCookies];
  saveMahiCustomCookies(profileId, combined);

  logActivity('COOKIE', 'SUCCESS', 'Import Cookies', `Imported ${parsedCookies.length} cookies into profile`, profileId);

  return {
    importedCount: parsedCookies.length,
    failedCount: errors.length,
    errors,
  };
}

function formatCookiesExportOutput(cookies: CookieItem[], options: CookieExportOptions): string {
  logActivity('COOKIE', 'INFO', 'Export Cookies', `Exported ${cookies.length} cookies (${options.format.toUpperCase()})`, options.profileId);

  if (options.format === 'json') {
    return JSON.stringify(cookies, null, 2);
  }

  const lines = ['# Netscape HTTP Cookie File', '# Created by MAHI BROWSER', ''];
  for (const c of cookies) {
    const prefix = c.httpOnly ? '# HttpOnly_' : '';
    const secureFlag = c.secure ? 'TRUE' : 'FALSE';
    const expires = c.expires || 2147483647;
    lines.push(`${prefix}${c.domain}\tTRUE\t${c.path}\t${secureFlag}\t${expires}\t${c.name}\t${c.value}`);
  }
  return lines.join('\n');
}

export function exportCookies(options: CookieExportOptions): string {
  const cookies = getCookies({ profileId: options.profileId });
  return formatCookiesExportOutput(cookies, options);
}

export async function exportCookiesDecryptedAsync(options: CookieExportOptions): Promise<string> {
  const cookies = await getCookiesDecryptedAsync({ profileId: options.profileId });
  return formatCookiesExportOutput(cookies, options);
}
