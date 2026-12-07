import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { SqlJsStatic } from 'sql.js';
import { initSqlEngine, getCachedSqlEngine } from '../../06_DATABASE/connection.js';
import { createLogger } from '../../07_BACKEND/utils/logger.js';

const execFileAsync = promisify(execFile);
const log = createLogger('chromium-os-crypt');

export const PORTABLE_SECRETS_ARCHIVE_FILENAME = 'mahi-portable-secrets.json';

const SQLITE_MAGIC_HEADER = Buffer.from('SQLite format 3\0', 'ascii');
const DPAPI_PREFIX = Buffer.from('DPAPI', 'ascii');
const V10_PREFIX = Buffer.from('v10', 'ascii');
const V11_PREFIX = Buffer.from('v11', 'ascii');
const V20_PREFIX = Buffer.from('v20', 'ascii');
const POSIX_CBC_IV = Buffer.alloc(16, 0x20); // 16 ASCII space bytes (Chromium POSIX OS crypt IV)
const CHROMIUM_SALT = 'saltysalt';

export const CANDIDATE_COOKIE_DB_REL_PATHS = [
  'Default/Network/Cookies',
  'Default/Cookies',
  'Network/Cookies',
  'Cookies',
] as const;

export const CANDIDATE_LOGIN_DB_REL_PATHS = [
  'Default/Login Data',
  'Default/Login Data For Account',
  'Login Data',
  'Login Data For Account',
] as const;

export type ChromiumOsKind = 'win32' | 'darwin' | 'linux';

export interface DpapiBridge {
  protect(plainKey: Buffer): Promise<Buffer>;
  unprotect(encryptedKey: Buffer): Promise<Buffer>;
}

export interface OsCryptKeyOptions {
  platform?: ChromiumOsKind;
  dpapi?: DpapiBridge;
  /** Optional macOS Chromium Safe Storage password (Keychain `v10`) */
  macSafeStoragePassword?: string;
  /** Optional Linux Secret Service / KWallet v11 password */
  linuxKeyringPassword?: string;
}

export interface PortableCookieSecret {
  dbRelPath: string;
  hostKey: string;
  name: string;
  path: string;
  value: string;
  expiresUtc?: number;
  isSecure?: number;
  isHttpOnly?: number;
  samesite?: number;
  priority?: number;
  sourceScheme?: number;
  sourcePort?: number;
  isPersistent?: number;
}

export interface PortableLoginSecret {
  dbRelPath: string;
  originUrl: string;
  usernameValue: string;
  password: string;
}

export interface PortableProfileSecrets {
  version: 1;
  sourcePlatform: NodeJS.Platform;
  exportedAt: string;
  cookies: PortableCookieSecret[];
  logins: PortableLoginSecret[];
  skippedV20Count: number;
  skippedMalformedCount: number;
}

export interface DecryptedCookieRecord {
  hostKey: string;
  name: string;
  value: string;
  path: string;
  expiresUtc: number;
  isSecure: boolean;
  isHttpOnly: boolean;
  sameSite: 'no_restriction' | 'lax' | 'strict' | 'unspecified';
  dbRelPath: string;
  encryptionScheme: 'plaintext' | 'v10' | 'v11' | 'v20_locked' | 'malformed';
}

export interface ResealResult {
  resealedCookies: number;
  resealedLogins: number;
  skippedV20Count: number;
  skippedMalformedCount: number;
  generatedNewLocalStateKey: boolean;
}

export type DecryptSecretResult =
  | { status: 'ok'; value: string; scheme: 'plaintext' | 'v10' | 'v11' }
  | { status: 'v20_skipped'; value: ''; scheme: 'v20' }
  | { status: 'malformed'; value: ''; scheme: 'v10' | 'v11' };

// In-memory cache mapping DPAPI encrypted blob base64 -> unprotected 32-byte key (builtin bridge only).
const builtinDpapiUnprotectCache = new Map<string, Buffer>();

function encodePowerShellScript(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

const PS_DPAPI_PROTECT_ENCODED = encodePowerShellScript(
  [
    'Add-Type -AssemblyName System.Security',
    '$raw = [Convert]::FromBase64String($env:MAHI_DPAPI_INPUT_B64)',
    '$enc = [System.Security.Cryptography.ProtectedData]::Protect($raw, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($enc))',
  ].join('; ')
);

const PS_DPAPI_UNPROTECT_ENCODED = encodePowerShellScript(
  [
    'Add-Type -AssemblyName System.Security',
    '$enc = [Convert]::FromBase64String($env:MAHI_DPAPI_INPUT_B64)',
    '$raw = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($raw))',
  ].join('; ')
);

async function runWindowsDpapiPowerShell(encodedCommand: string, input: Buffer): Promise<Buffer> {
  if (process.platform !== 'win32') {
    throw new Error('Windows DPAPI is only available on win32 hosts');
  }
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodedCommand],
    {
      env: {
        ...process.env,
        MAHI_DPAPI_INPUT_B64: input.toString('base64'),
      },
      timeout: 15000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    }
  );
  const trimmed = String(stdout || '').trim();
  if (!trimmed) {
    throw new Error('Windows DPAPI returned empty output');
  }
  return Buffer.from(trimmed, 'base64');
}

const defaultWindowsDpapiBridge: DpapiBridge = {
  async protect(plainKey: Buffer): Promise<Buffer> {
    const protectedBlob = await runWindowsDpapiPowerShell(PS_DPAPI_PROTECT_ENCODED, plainKey);
    builtinDpapiUnprotectCache.set(protectedBlob.toString('base64'), Buffer.from(plainKey));
    return protectedBlob;
  },
  async unprotect(encryptedKey: Buffer): Promise<Buffer> {
    const cacheKey = encryptedKey.toString('base64');
    const cached = builtinDpapiUnprotectCache.get(cacheKey);
    if (cached) {
      return Buffer.from(cached);
    }
    const plain = await runWindowsDpapiPowerShell(PS_DPAPI_UNPROTECT_ENCODED, encryptedKey);
    builtinDpapiUnprotectCache.set(cacheKey, Buffer.from(plain));
    return plain;
  },
};

export function createWindowsDpapiBridge(): DpapiBridge {
  return defaultWindowsDpapiBridge;
}

export function resolveChromiumOsKind(platform?: NodeJS.Platform): ChromiumOsKind {
  const target = platform ?? process.platform;
  if (target === 'win32') return 'win32';
  if (target === 'darwin') return 'darwin';
  return 'linux';
}

function sha256Buffer(text: string): Buffer {
  return crypto.createHash('sha256').update(text, 'utf8').digest();
}

function deriveLinuxKey(password: string): Buffer {
  return crypto.pbkdf2Sync(password, CHROMIUM_SALT, 1, 16, 'sha1');
}

function deriveMacKey(password: string): Buffer {
  return crypto.pbkdf2Sync(password, CHROMIUM_SALT, 1003, 16, 'sha1');
}

function resolveInsideDir(baseDir: string, relPath: string): string | null {
  if (!relPath || relPath.includes('\0') || path.isAbsolute(relPath) || /^[A-Za-z]:/.test(relPath)) {
    return null;
  }
  const normalizedBase = path.resolve(baseDir);
  const resolved = path.resolve(normalizedBase, relPath);
  if (resolved !== normalizedBase && !resolved.startsWith(normalizedBase + path.sep)) {
    return null;
  }
  return resolved;
}

function atomicWriteBuffer(targetPath: string, data: Buffer): void {
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmpPath = `${targetPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, data);
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore temp cleanup failure
    }
    throw err;
  }
}

function isValidSqliteFile(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const header = Buffer.alloc(16);
      const bytesRead = fs.readSync(fd, header, 0, 16, 0);
      return bytesRead === 16 && header.equals(SQLITE_MAGIC_HEADER);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

/**
 * Strips machine-bound `os_crypt` section from a Chromium `Local State` JSON buffer IN MEMORY.
 * Never throws or destroys malformed JSON (returns untouched bytes with `stripped: false`).
 */
export function stripOsCryptFromLocalStateBuffer(buf: Buffer): { buffer: Buffer; stripped: boolean } {
  try {
    const parsed = JSON.parse(buf.toString('utf8')) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { buffer: buf, stripped: false };
    }
    if (!Object.hasOwn(parsed, 'os_crypt')) {
      return { buffer: buf, stripped: false };
    }
    delete parsed.os_crypt;
    return {
      buffer: Buffer.from(JSON.stringify(parsed), 'utf8'),
      stripped: true,
    };
  } catch {
    return { buffer: buf, stripped: false };
  }
}

/**
 * Removes machine-bound `os_crypt` from `Local State` on disk atomically.
 * Safe no-op when missing or corrupt JSON.
 */
export async function stripOsCryptFromLocalStateFile(localStatePath: string): Promise<boolean> {
  if (!fs.existsSync(localStatePath)) return false;
  try {
    const raw = fs.readFileSync(localStatePath);
    const { buffer, stripped } = stripOsCryptFromLocalStateBuffer(raw);
    if (!stripped) return false;
    atomicWriteBuffer(localStatePath, buffer);
    return true;
  } catch (err) {
    log.warn('Failed stripping os_crypt from Local State file', {
      localStatePath,
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Reads the Chromium OS encryption key for a User Data Directory (`Local State` DPAPI on Windows,
 * Keychain/PEANUTS fallback on macOS/Linux). Returns `null` when missing or unreadable.
 */
export async function readOsCryptKey(
  userDataDir: string,
  options: OsCryptKeyOptions = {}
): Promise<Buffer | null> {
  const kind = resolveChromiumOsKind(options.platform);
  if (kind === 'linux') {
    return deriveLinuxKey('peanuts');
  }
  if (kind === 'darwin') {
    return deriveMacKey(options.macSafeStoragePassword || 'mock_password');
  }

  // Windows: read Local State os_crypt.encrypted_key ("DPAPI" || CryptProtectData(key32))
  const localStatePath = path.join(userDataDir, 'Local State');
  if (!fs.existsSync(localStatePath)) {
    return null;
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(fs.readFileSync(localStatePath, 'utf8')) as Record<string, unknown>;
  } catch (err) {
    log.warn('Local State JSON is unreadable or corrupt; skipping DPAPI read', {
      localStatePath,
      err: err instanceof Error ? err.message : String(err),
    });
    return null;
  }

  const osCrypt = parsed?.os_crypt as Record<string, unknown> | undefined;
  const encKeyB64 = typeof osCrypt?.encrypted_key === 'string' ? osCrypt.encrypted_key : '';
  if (!encKeyB64) {
    return null;
  }

  const rawBlob = Buffer.from(encKeyB64, 'base64');
  if (rawBlob.length <= DPAPI_PREFIX.length || !rawBlob.subarray(0, DPAPI_PREFIX.length).equals(DPAPI_PREFIX)) {
    log.warn('Local State os_crypt.encrypted_key missing DPAPI prefix', { localStatePath });
    return null;
  }

  const bridge = options.dpapi ?? defaultWindowsDpapiBridge;
  try {
    const key = await bridge.unprotect(rawBlob.subarray(DPAPI_PREFIX.length));
    if (key.length !== 32) {
      log.warn('DPAPI unprotected key has unexpected length', { length: key.length });
      return null;
    }
    return key;
  } catch (err) {
    log.warn('Windows DPAPI unprotect failed (likely foreign machine key)', {
      localStatePath,
      err: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Synchronous lookup from the in-memory builtin DPAPI cache (win32) or deterministic POSIX key.
 * Returns `null` on Windows when the Local State key has not yet been unwrapped asynchronously.
 */
export function readCachedOsCryptKeySync(
  userDataDir: string,
  options: OsCryptKeyOptions = {}
): Buffer | null {
  const kind = resolveChromiumOsKind(options.platform);
  if (kind === 'linux') return deriveLinuxKey('peanuts');
  if (kind === 'darwin') return deriveMacKey(options.macSafeStoragePassword || 'mock_password');

  const localStatePath = path.join(userDataDir, 'Local State');
  if (!fs.existsSync(localStatePath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(localStatePath, 'utf8')) as Record<string, unknown>;
    const osCrypt = parsed?.os_crypt as Record<string, unknown> | undefined;
    const encKeyB64 = typeof osCrypt?.encrypted_key === 'string' ? osCrypt.encrypted_key : '';
    if (!encKeyB64) return null;
    const rawBlob = Buffer.from(encKeyB64, 'base64');
    if (rawBlob.length <= DPAPI_PREFIX.length || !rawBlob.subarray(0, DPAPI_PREFIX.length).equals(DPAPI_PREFIX)) {
      return null;
    }
    const cached = builtinDpapiUnprotectCache.get(rawBlob.subarray(DPAPI_PREFIX.length).toString('base64'));
    return cached ? Buffer.from(cached) : null;
  } catch {
    return null;
  }
}

/**
 * Reads an existing usable OS crypt key, or mints a fresh 32-byte Windows DPAPI key in `Local State`.
 * Throws if existing `Local State` contains corrupt non-JSON data (so corrupt files are never overwritten).
 */
export async function ensureOsCryptKey(
  userDataDir: string,
  options: OsCryptKeyOptions = {}
): Promise<{ key: Buffer; created: boolean }> {
  const kind = resolveChromiumOsKind(options.platform);
  if (kind === 'linux') {
    return { key: deriveLinuxKey('peanuts'), created: false };
  }
  if (kind === 'darwin') {
    return { key: deriveMacKey(options.macSafeStoragePassword || 'mock_password'), created: false };
  }

  const localStatePath = path.join(userDataDir, 'Local State');
  let baseJson: Record<string, unknown> = {};

  if (fs.existsSync(localStatePath)) {
    const existingText = fs.readFileSync(localStatePath, 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(existingText);
    } catch (err) {
      throw new Error(
        `Refusing to overwrite malformed Local State JSON at ${localStatePath}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`Refusing to overwrite non-object Local State JSON at ${localStatePath}`);
    }
    baseJson = parsed as Record<string, unknown>;

    const existingKey = await readOsCryptKey(userDataDir, options);
    if (existingKey) {
      return { key: existingKey, created: false };
    }
  }

  const newKey = crypto.randomBytes(32);
  const bridge = options.dpapi ?? defaultWindowsDpapiBridge;
  const encKey = await bridge.protect(newKey);
  const fullBlob = Buffer.concat([DPAPI_PREFIX, encKey]);

  const prevOsCrypt =
    baseJson.os_crypt && typeof baseJson.os_crypt === 'object' && !Array.isArray(baseJson.os_crypt)
      ? (baseJson.os_crypt as Record<string, unknown>)
      : {};
  baseJson.os_crypt = {
    ...prevOsCrypt,
    encrypted_key: fullBlob.toString('base64'),
  };

  atomicWriteBuffer(localStatePath, Buffer.from(JSON.stringify(baseJson), 'utf8'));
  return { key: newKey, created: true };
}

export function encryptCookieValueV10(
  masterKey: Buffer,
  hostKey: string,
  plaintext: string,
  options: { includeHostDigest?: boolean } = {}
): Buffer {
  if (masterKey.length !== 32) {
    throw new Error(`Windows v10 AES-256-GCM requires a 32-byte key (got ${masterKey.length})`);
  }
  const body = Buffer.from(plaintext, 'utf8');
  const payload = options.includeHostDigest === false ? body : Buffer.concat([sha256Buffer(hostKey), body]);
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, nonce);
  const ct = Buffer.concat([cipher.update(payload), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([V10_PREFIX, nonce, ct, tag]);
}

export function encryptLoginPasswordV10(masterKey: Buffer, password: string): Buffer {
  if (masterKey.length !== 32) {
    throw new Error(`Windows v10 AES-256-GCM requires a 32-byte key (got ${masterKey.length})`);
  }
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', masterKey, nonce);
  const ct = Buffer.concat([cipher.update(Buffer.from(password, 'utf8')), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([V10_PREFIX, nonce, ct, tag]);
}

function encryptPosixV10(masterKey: Buffer, payload: Buffer): Buffer {
  if (masterKey.length !== 16) {
    throw new Error(`POSIX v10 AES-128-CBC requires a 16-byte key (got ${masterKey.length})`);
  }
  const cipher = crypto.createCipheriv('aes-128-cbc', masterKey, POSIX_CBC_IV);
  const ct = Buffer.concat([cipher.update(payload), cipher.final()]);
  return Buffer.concat([V10_PREFIX, ct]);
}

export function encryptCookieValueForPlatform(
  masterKey: Buffer,
  hostKey: string,
  plaintext: string,
  options: { platform?: ChromiumOsKind; includeHostDigest?: boolean } = {}
): Buffer {
  const kind = resolveChromiumOsKind(options.platform);
  if (kind === 'win32') {
    return encryptCookieValueV10(masterKey, hostKey, plaintext, options);
  }
  const body = Buffer.from(plaintext, 'utf8');
  const payload = options.includeHostDigest === false ? body : Buffer.concat([sha256Buffer(hostKey), body]);
  return encryptPosixV10(masterKey, payload);
}

export function encryptLoginPasswordForPlatform(
  masterKey: Buffer,
  password: string,
  options: { platform?: ChromiumOsKind } = {}
): Buffer {
  const kind = resolveChromiumOsKind(options.platform);
  if (kind === 'win32') {
    return encryptLoginPasswordV10(masterKey, password);
  }
  return encryptPosixV10(masterKey, Buffer.from(password, 'utf8'));
}

function decryptSecretInternal(
  encryptedValue: Buffer,
  masterKey: Buffer | null,
  hostKey: string | null,
  options: OsCryptKeyOptions
): DecryptSecretResult {
  if (encryptedValue.length === 0) {
    return { status: 'ok', value: '', scheme: 'plaintext' };
  }

  const prefix = encryptedValue.subarray(0, 3);
  if (prefix.equals(V20_PREFIX)) {
    return { status: 'v20_skipped', value: '', scheme: 'v20' };
  }

  const isV10 = prefix.equals(V10_PREFIX);
  const isV11 = prefix.equals(V11_PREFIX);
  if (!isV10 && !isV11) {
    return { status: 'ok', value: encryptedValue.toString('utf8'), scheme: 'plaintext' };
  }

  const scheme: 'v10' | 'v11' = isV11 ? 'v11' : 'v10';
  const kind = resolveChromiumOsKind(options.platform);

  // Windows AES-256-GCM (v10)
  if (kind === 'win32' || (masterKey && masterKey.length === 32 && isV10)) {
    if (!masterKey) {
      return { status: 'malformed', value: '', scheme };
    }
    if (masterKey.length !== 32 || encryptedValue.length < 3 + 12 + 16) {
      return { status: 'malformed', value: '', scheme };
    }
    const nonce = encryptedValue.subarray(3, 15);
    const tag = encryptedValue.subarray(encryptedValue.length - 16);
    const ct = encryptedValue.subarray(15, encryptedValue.length - 16);
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey, nonce);
      decipher.setAuthTag(tag);
      let pt = Buffer.concat([decipher.update(ct), decipher.final()]);
      if (hostKey !== null && pt.length >= 32 && pt.subarray(0, 32).equals(sha256Buffer(hostKey))) {
        pt = pt.subarray(32);
      }
      return { status: 'ok', value: pt.toString('utf8'), scheme };
    } catch {
      return { status: 'malformed', value: '', scheme };
    }
  }

  // POSIX AES-128-CBC (Linux v10/v11, macOS v10/v11)
  let cbcKey: Buffer;
  if (kind === 'linux') {
    if (isV11) {
      cbcKey = deriveLinuxKey(options.linuxKeyringPassword || 'peanuts');
    } else {
      cbcKey = masterKey && masterKey.length === 16 ? masterKey : deriveLinuxKey('peanuts');
    }
  } else {
    if (isV11) {
      cbcKey = deriveMacKey('pepper');
    } else {
      cbcKey =
        masterKey && masterKey.length === 16
          ? masterKey
          : deriveMacKey(options.macSafeStoragePassword || 'mock_password');
    }
  }

  const ciphertext = encryptedValue.subarray(3);
  if (ciphertext.length === 0 || ciphertext.length % 16 !== 0) {
    return { status: 'malformed', value: '', scheme };
  }
  try {
    const decipher = crypto.createDecipheriv('aes-128-cbc', cbcKey, POSIX_CBC_IV);
    let pt = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (hostKey !== null && pt.length >= 32 && pt.subarray(0, 32).equals(sha256Buffer(hostKey))) {
      pt = pt.subarray(32);
    }
    return { status: 'ok', value: pt.toString('utf8'), scheme };
  } catch {
    return { status: 'malformed', value: '', scheme };
  }
}

export function decryptCookieValue(
  encryptedValue: Buffer,
  masterKey: Buffer | null,
  hostKey: string,
  options: OsCryptKeyOptions = {}
): DecryptSecretResult {
  return decryptSecretInternal(encryptedValue, masterKey, hostKey, options);
}

export function decryptLoginPassword(
  encryptedValue: Buffer,
  masterKey: Buffer | null,
  options: OsCryptKeyOptions = {}
): DecryptSecretResult {
  return decryptSecretInternal(encryptedValue, masterKey, null, options);
}

function getTableColumns(db: InstanceType<SqlJsStatic['Database']>, tableName: string): Set<string> {
  const cols = new Set<string>();
  const stmt = db.prepare(`PRAGMA table_info(${tableName});`);
  try {
    while (stmt.step()) {
      const row = stmt.getAsObject() as { name?: unknown };
      if (typeof row.name === 'string') {
        cols.add(row.name.toLowerCase());
      }
    }
  } finally {
    stmt.free();
  }
  return cols;
}

function hasTable(db: InstanceType<SqlJsStatic['Database']>, tableName: string): boolean {
  const stmt = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?;");
  try {
    stmt.bind([tableName]);
    return stmt.step();
  } finally {
    stmt.free();
  }
}

function normalizeSameSite(raw: unknown): DecryptedCookieRecord['sameSite'] {
  if (raw === 0) return 'no_restriction';
  if (raw === 1) return 'lax';
  if (raw === 2) return 'strict';
  return 'unspecified';
}

function readCookiesFromDbInstance(
  db: InstanceType<SqlJsStatic['Database']>,
  dbRelPath: string,
  masterKey: Buffer | null,
  options: OsCryptKeyOptions
): {
  decryptedRecords: DecryptedCookieRecord[];
  portableSecrets: PortableCookieSecret[];
  skippedV20Count: number;
  skippedMalformedCount: number;
} {
  const decryptedRecords: DecryptedCookieRecord[] = [];
  const portableSecrets: PortableCookieSecret[] = [];
  let skippedV20Count = 0;
  let skippedMalformedCount = 0;

  if (!hasTable(db, 'cookies')) {
    return { decryptedRecords, portableSecrets, skippedV20Count, skippedMalformedCount };
  }

  const cols = getTableColumns(db, 'cookies');
  if (!cols.has('host_key') || !cols.has('name')) {
    return { decryptedRecords, portableSecrets, skippedV20Count, skippedMalformedCount };
  }

  const selectCols = [
    'host_key',
    'name',
    cols.has('path') ? 'path' : "'/' AS path",
    cols.has('value') ? 'value' : "'' AS value",
    cols.has('encrypted_value') ? 'encrypted_value' : "X'' AS encrypted_value",
    cols.has('expires_utc') ? 'expires_utc' : '0 AS expires_utc',
    cols.has('is_secure') ? 'is_secure' : '0 AS is_secure',
    cols.has('is_httponly') ? 'is_httponly' : '0 AS is_httponly',
    cols.has('samesite') ? 'samesite' : '-1 AS samesite',
    cols.has('priority') ? 'priority' : '1 AS priority',
    cols.has('source_scheme') ? 'source_scheme' : '2 AS source_scheme',
    cols.has('source_port') ? 'source_port' : '443 AS source_port',
    cols.has('is_persistent') ? 'is_persistent' : '1 AS is_persistent',
  ];

  const stmt = db.prepare(`SELECT ${selectCols.join(', ')} FROM cookies;`);
  try {
    while (stmt.step()) {
      const row = stmt.getAsObject() as Record<string, unknown>;
      const hostKey = String(row.host_key || '');
      const name = String(row.name || '');
      const cookiePath = String(row.path || '/');
      const plainVal = typeof row.value === 'string' ? row.value : '';
      const rawEnc = row.encrypted_value;
      const encBuf = rawEnc instanceof Uint8Array ? Buffer.from(rawEnc) : Buffer.alloc(0);

      let resolvedValue = plainVal;
      let scheme: DecryptedCookieRecord['encryptionScheme'] = 'plaintext';

      if (encBuf.length > 0) {
        const dec = decryptCookieValue(encBuf, masterKey, hostKey, options);
        if (dec.status === 'v20_skipped') {
          skippedV20Count++;
          decryptedRecords.push({
            hostKey,
            name,
            value: plainVal || '[App-Bound v20 Encrypted]',
            path: cookiePath,
            expiresUtc: Number(row.expires_utc || 0),
            isSecure: row.is_secure === 1,
            isHttpOnly: row.is_httponly === 1,
            sameSite: normalizeSameSite(row.samesite),
            dbRelPath,
            encryptionScheme: 'v20_locked',
          });
          continue;
        }
        if (dec.status === 'malformed') {
          if (plainVal) {
            resolvedValue = plainVal;
            scheme = 'plaintext';
          } else {
            skippedMalformedCount++;
            decryptedRecords.push({
              hostKey,
              name,
              value: '[Encrypted Cookie]',
              path: cookiePath,
              expiresUtc: Number(row.expires_utc || 0),
              isSecure: row.is_secure === 1,
              isHttpOnly: row.is_httponly === 1,
              sameSite: normalizeSameSite(row.samesite),
              dbRelPath,
              encryptionScheme: 'malformed',
            });
            continue;
          }
        } else {
          resolvedValue = dec.value;
          scheme = dec.scheme;
        }
      }

      decryptedRecords.push({
        hostKey,
        name,
        value: resolvedValue,
        path: cookiePath,
        expiresUtc: Number(row.expires_utc || 0),
        isSecure: row.is_secure === 1,
        isHttpOnly: row.is_httponly === 1,
        sameSite: normalizeSameSite(row.samesite),
        dbRelPath,
        encryptionScheme: scheme,
      });

      portableSecrets.push({
        dbRelPath,
        hostKey,
        name,
        path: cookiePath,
        value: resolvedValue,
        expiresUtc: Number(row.expires_utc || 0),
        isSecure: Number(row.is_secure || 0),
        isHttpOnly: Number(row.is_httponly || 0),
        samesite: Number(row.samesite ?? 0),
        priority: Number(row.priority ?? 1),
        sourceScheme: Number(row.source_scheme ?? 2),
        sourcePort: Number(row.source_port ?? 443),
        isPersistent: Number(row.is_persistent ?? 1),
      });
    }
  } finally {
    stmt.free();
  }

  return { decryptedRecords, portableSecrets, skippedV20Count, skippedMalformedCount };
}

/**
 * Synchronous cookie reader using cached `sql.js` engine and cached/POSIX OS key.
 * Falls back cleanly to placeholder text if DPAPI key is not yet in RAM cache.
 */
export function readDecryptedCookiesFromProfileDirSync(
  userDataDir: string,
  options: OsCryptKeyOptions = {}
): { cookies: DecryptedCookieRecord[]; skippedV20Count: number; skippedMalformedCount: number } {
  const Sql = getCachedSqlEngine();
  if (!Sql || !fs.existsSync(userDataDir)) {
    return { cookies: [], skippedV20Count: 0, skippedMalformedCount: 0 };
  }

  const masterKey = readCachedOsCryptKeySync(userDataDir, options);
  const allCookies: DecryptedCookieRecord[] = [];
  let skippedV20Count = 0;
  let skippedMalformedCount = 0;

  for (const relPath of CANDIDATE_COOKIE_DB_REL_PATHS) {
    const fullPath = resolveInsideDir(userDataDir, relPath);
    if (!fullPath || !fs.existsSync(fullPath) || !isValidSqliteFile(fullPath)) continue;

    let db: InstanceType<SqlJsStatic['Database']> | null = null;
    try {
      db = new Sql.Database(fs.readFileSync(fullPath));
      const res = readCookiesFromDbInstance(db, relPath, masterKey, options);
      allCookies.push(...res.decryptedRecords);
      skippedV20Count += res.skippedV20Count;
      skippedMalformedCount += res.skippedMalformedCount;
      if (res.decryptedRecords.length > 0) {
        // Primary cookie DB found (Default/Network/Cookies takes precedence over fallback copies)
        break;
      }
    } catch (err) {
      log.warn('Failed reading Chromium cookie SQLite synchronously', {
        fullPath,
        err: err instanceof Error ? err.message : String(err),
      });
    } finally {
      try {
        db?.close();
      } catch {
        // ignore close failure
      }
    }
  }

  return { cookies: allCookies, skippedV20Count, skippedMalformedCount };
}

export async function readDecryptedCookiesFromProfileDir(
  userDataDir: string,
  options: OsCryptKeyOptions = {}
): Promise<{ cookies: DecryptedCookieRecord[]; skippedV20Count: number; skippedMalformedCount: number }> {
  if (!fs.existsSync(userDataDir)) {
    return { cookies: [], skippedV20Count: 0, skippedMalformedCount: 0 };
  }
  const Sql = await initSqlEngine();
  const masterKey = await readOsCryptKey(userDataDir, options);

  const allCookies: DecryptedCookieRecord[] = [];
  let skippedV20Count = 0;
  let skippedMalformedCount = 0;

  for (const relPath of CANDIDATE_COOKIE_DB_REL_PATHS) {
    const fullPath = resolveInsideDir(userDataDir, relPath);
    if (!fullPath || !fs.existsSync(fullPath) || !isValidSqliteFile(fullPath)) continue;

    let db: InstanceType<SqlJsStatic['Database']> | null = null;
    try {
      db = new Sql.Database(fs.readFileSync(fullPath));
      const res = readCookiesFromDbInstance(db, relPath, masterKey, options);
      allCookies.push(...res.decryptedRecords);
      skippedV20Count += res.skippedV20Count;
      skippedMalformedCount += res.skippedMalformedCount;
      if (res.decryptedRecords.length > 0) {
        break;
      }
    } catch (err) {
      log.warn('Failed reading Chromium cookie SQLite async', {
        fullPath,
        err: err instanceof Error ? err.message : String(err),
      });
    } finally {
      try {
        db?.close();
      } catch {
        // ignore close failure
      }
    }
  }

  return { cookies: allCookies, skippedV20Count, skippedMalformedCount };
}

/**
 * Exports all decryptable Chromium cookies and saved logins into a portable structure
 * for encrypted Cloud Sync payloads. Never modifies source SQLite or `Local State` files.
 */
export async function exportPortableProfileSecrets(
  userDataDir: string,
  options: OsCryptKeyOptions = {}
): Promise<PortableProfileSecrets> {
  const kind = resolveChromiumOsKind(options.platform);
  const secrets: PortableProfileSecrets = {
    version: 1,
    sourcePlatform: kind,
    exportedAt: new Date().toISOString(),
    cookies: [],
    logins: [],
    skippedV20Count: 0,
    skippedMalformedCount: 0,
  };

  if (!fs.existsSync(userDataDir)) {
    return secrets;
  }

  const Sql = await initSqlEngine();
  const masterKey = await readOsCryptKey(userDataDir, options);

  for (const relPath of CANDIDATE_COOKIE_DB_REL_PATHS) {
    const fullPath = resolveInsideDir(userDataDir, relPath);
    if (!fullPath || !fs.existsSync(fullPath) || !isValidSqliteFile(fullPath)) continue;

    let db: InstanceType<SqlJsStatic['Database']> | null = null;
    try {
      db = new Sql.Database(fs.readFileSync(fullPath));
      const res = readCookiesFromDbInstance(db, relPath, masterKey, options);
      secrets.cookies.push(...res.portableSecrets);
      secrets.skippedV20Count += res.skippedV20Count;
      secrets.skippedMalformedCount += res.skippedMalformedCount;
    } catch (err) {
      log.warn('Skipping unreadable Chromium cookie DB during portable export', {
        relPath,
        err: err instanceof Error ? err.message : String(err),
      });
    } finally {
      try {
        db?.close();
      } catch {
        // ignore close failure
      }
    }
  }

  for (const relPath of CANDIDATE_LOGIN_DB_REL_PATHS) {
    const fullPath = resolveInsideDir(userDataDir, relPath);
    if (!fullPath || !fs.existsSync(fullPath) || !isValidSqliteFile(fullPath)) continue;

    let db: InstanceType<SqlJsStatic['Database']> | null = null;
    try {
      db = new Sql.Database(fs.readFileSync(fullPath));
      if (!hasTable(db, 'logins')) continue;

      const cols = getTableColumns(db, 'logins');
      if (!cols.has('password_value')) continue;

      const selectCols = [
        cols.has('origin_url') ? 'origin_url' : "'' AS origin_url",
        cols.has('username_value') ? 'username_value' : "'' AS username_value",
        'password_value',
      ];
      const stmt = db.prepare(`SELECT ${selectCols.join(', ')} FROM logins;`);
      try {
        while (stmt.step()) {
          const row = stmt.getAsObject() as Record<string, unknown>;
          const rawPwd = row.password_value;
          const encBuf = rawPwd instanceof Uint8Array ? Buffer.from(rawPwd) : Buffer.alloc(0);
          if (encBuf.length === 0) continue;

          const dec = decryptLoginPassword(encBuf, masterKey, options);
          if (dec.status === 'v20_skipped') {
            secrets.skippedV20Count++;
            continue;
          }
          if (dec.status === 'malformed') {
            secrets.skippedMalformedCount++;
            continue;
          }
          secrets.logins.push({
            dbRelPath: relPath,
            originUrl: String(row.origin_url || ''),
            usernameValue: String(row.username_value || ''),
            password: dec.value,
          });
        }
      } finally {
        stmt.free();
      }
    } catch (err) {
      log.warn('Skipping unreadable Chromium Login Data DB during portable export', {
        relPath,
        err: err instanceof Error ? err.message : String(err),
      });
    } finally {
      try {
        db?.close();
      } catch {
        // ignore close failure
      }
    }
  }

  if (secrets.skippedV20Count > 0) {
    log.info('Portable profile export left App-Bound v20 entries untouched', {
      skippedV20Count: secrets.skippedV20Count,
      exportedCookies: secrets.cookies.length,
      exportedLogins: secrets.logins.length,
    });
  }

  return secrets;
}

function buildCookieRowKey(hostKey: string, name: string, cookiePath: string): string {
  return `${hostKey}\0${name}\0${cookiePath}`;
}

function isV20Blob(raw: unknown): boolean {
  if (!(raw instanceof Uint8Array)) return false;
  return raw.length >= 3 && raw[0] === 0x76 && raw[1] === 0x32 && raw[2] === 0x30;
}

function resealCookiesDbBuffer(
  Sql: SqlJsStatic,
  dbBuf: Buffer,
  cookies: PortableCookieSecret[],
  masterKey: Buffer,
  kind: ChromiumOsKind
): { updatedBuffer: Buffer; resealedCount: number; skippedV20Count: number } {
  const db = new Sql.Database(dbBuf);
  let resealedCount = 0;
  let skippedV20Count = 0;

  try {
    if (!hasTable(db, 'cookies')) {
      return { updatedBuffer: dbBuf, resealedCount: 0, skippedV20Count: 0 };
    }

    const cols = getTableColumns(db, 'cookies');
    if (!cols.has('host_key') || !cols.has('name') || !cols.has('encrypted_value')) {
      return { updatedBuffer: dbBuf, resealedCount: 0, skippedV20Count: 0 };
    }

    const existingRows = new Map<string, Array<{ rowid: number; isV20: boolean }>>();
    const pathExpr = cols.has('path') ? 'path' : "'/' AS path";
    const scanStmt = db.prepare(`SELECT rowid AS _rowid_, host_key, name, ${pathExpr}, encrypted_value FROM cookies;`);
    try {
      while (scanStmt.step()) {
        const row = scanStmt.getAsObject() as Record<string, unknown>;
        const key = buildCookieRowKey(
          String(row.host_key || ''),
          String(row.name || ''),
          String(row.path || '/')
        );
        const rowIdVal = Number(row._rowid_);
        if (!Number.isFinite(rowIdVal)) continue;
        const list = existingRows.get(key) ?? [];
        list.push({
          rowid: rowIdVal,
          isV20: isV20Blob(row.encrypted_value),
        });
        existingRows.set(key, list);
      }
    } finally {
      scanStmt.free();
    }

    for (const secret of cookies) {
      const sealedBlob = encryptCookieValueForPlatform(masterKey, secret.hostKey, secret.value, {
        platform: kind,
        includeHostDigest: true,
      });
      const lookupKey = buildCookieRowKey(secret.hostKey, secret.name, secret.path || '/');
      const matches = existingRows.get(lookupKey);

      if (matches && matches.length > 0) {
        let updatedAny = false;
        for (const match of matches) {
          if (match.isV20) {
            skippedV20Count++;
            continue;
          }
          if (cols.has('value')) {
            db.run('UPDATE cookies SET value = ?, encrypted_value = ? WHERE rowid = ?;', [
              '',
              sealedBlob,
              match.rowid,
            ]);
          } else {
            db.run('UPDATE cookies SET encrypted_value = ? WHERE rowid = ?;', [sealedBlob, match.rowid]);
          }
          if (db.getRowsModified() > 0) {
            updatedAny = true;
          }
        }
        if (updatedAny) resealedCount++;
      }
    }

    if (resealedCount === 0) {
      return { updatedBuffer: dbBuf, resealedCount: 0, skippedV20Count };
    }
    return {
      updatedBuffer: Buffer.from(db.export()),
      resealedCount,
      skippedV20Count,
    };
  } finally {
    db.close();
  }
}

function buildLoginRowKey(originUrl: string, usernameValue: string): string {
  return `${originUrl}\0${usernameValue}`;
}

function resealLoginsDbBuffer(
  Sql: SqlJsStatic,
  dbBuf: Buffer,
  logins: PortableLoginSecret[],
  masterKey: Buffer,
  kind: ChromiumOsKind
): { updatedBuffer: Buffer; resealedCount: number; skippedV20Count: number } {
  const db = new Sql.Database(dbBuf);
  let resealedCount = 0;
  let skippedV20Count = 0;

  try {
    if (!hasTable(db, 'logins')) {
      return { updatedBuffer: dbBuf, resealedCount: 0, skippedV20Count: 0 };
    }

    const cols = getTableColumns(db, 'logins');
    if (!cols.has('password_value')) {
      return { updatedBuffer: dbBuf, resealedCount: 0, skippedV20Count: 0 };
    }

    const existingRows = new Map<string, Array<{ rowid: number; isV20: boolean }>>();
    const originExpr = cols.has('origin_url') ? 'origin_url' : "'' AS origin_url";
    const userExpr = cols.has('username_value') ? 'username_value' : "'' AS username_value";
    const scanStmt = db.prepare(`SELECT rowid AS _rowid_, ${originExpr}, ${userExpr}, password_value FROM logins;`);
    try {
      while (scanStmt.step()) {
        const row = scanStmt.getAsObject() as Record<string, unknown>;
        const rowIdVal = Number(row._rowid_);
        if (!Number.isFinite(rowIdVal)) continue;
        const key = buildLoginRowKey(String(row.origin_url || ''), String(row.username_value || ''));
        const list = existingRows.get(key) ?? [];
        list.push({
          rowid: rowIdVal,
          isV20: isV20Blob(row.password_value),
        });
        existingRows.set(key, list);
      }
    } finally {
      scanStmt.free();
    }

    for (const secret of logins) {
      const sealedBlob = encryptLoginPasswordForPlatform(masterKey, secret.password, { platform: kind });
      const matches = existingRows.get(buildLoginRowKey(secret.originUrl, secret.usernameValue));
      if (!matches || matches.length === 0) continue;

      let updatedAny = false;
      for (const match of matches) {
        if (match.isV20) {
          skippedV20Count++;
          continue;
        }
        db.run('UPDATE logins SET password_value = ? WHERE rowid = ?;', [sealedBlob, match.rowid]);
        if (db.getRowsModified() > 0) {
          updatedAny = true;
        }
      }
      if (updatedAny) resealedCount++;
    }

    if (resealedCount === 0) {
      return { updatedBuffer: dbBuf, resealedCount: 0, skippedV20Count };
    }
    return {
      updatedBuffer: Buffer.from(db.export()),
      resealedCount,
      skippedV20Count,
    };
  } finally {
    db.close();
  }
}

/**
 * Re-seals portable cookies and logins into target machine Chromium SQLite databases
 * using the current machine's OS crypt key (`v10` Windows DPAPI AES-256-GCM or POSIX AES-128-CBC).
 * Preserves any `v20` App-Bound rows byte-for-byte untouched.
 */
export async function resealPortableProfileSecrets(
  userDataDir: string,
  secrets: PortableProfileSecrets,
  options: OsCryptKeyOptions = {}
): Promise<ResealResult> {
  const result: ResealResult = {
    resealedCookies: 0,
    resealedLogins: 0,
    skippedV20Count: 0,
    skippedMalformedCount: secrets.skippedMalformedCount || 0,
    generatedNewLocalStateKey: false,
  };

  if (!fs.existsSync(userDataDir)) {
    return result;
  }
  if ((!secrets.cookies || secrets.cookies.length === 0) && (!secrets.logins || secrets.logins.length === 0)) {
    return result;
  }

  const kind = resolveChromiumOsKind(options.platform);
  let masterKey: Buffer;
  try {
    const ensured = await ensureOsCryptKey(userDataDir, options);
    masterKey = ensured.key;
    result.generatedNewLocalStateKey = ensured.created;
  } catch (err) {
    log.warn('Skipping portable profile re-seal because target Local State key could not be prepared', {
      userDataDir,
      err: err instanceof Error ? err.message : String(err),
    });
    return result;
  }

  const Sql = await initSqlEngine();

  // Group cookies by DB relative path
  const cookiesByDb = new Map<string, PortableCookieSecret[]>();
  for (const c of secrets.cookies || []) {
    const dbRel = c.dbRelPath || 'Default/Network/Cookies';
    const list = cookiesByDb.get(dbRel) ?? [];
    list.push(c);
    cookiesByDb.set(dbRel, list);
  }

  for (const [relPath, cookieList] of cookiesByDb.entries()) {
    const targetDbPath = resolveInsideDir(userDataDir, relPath);
    if (!targetDbPath || !fs.existsSync(targetDbPath) || !isValidSqliteFile(targetDbPath)) continue;

    try {
      const dbBuf = fs.readFileSync(targetDbPath);
      const res = resealCookiesDbBuffer(Sql, dbBuf, cookieList, masterKey, kind);
      result.resealedCookies += res.resealedCount;
      result.skippedV20Count += res.skippedV20Count;
      if (res.resealedCount > 0) {
        atomicWriteBuffer(targetDbPath, res.updatedBuffer);
      }
    } catch (err) {
      log.warn('Failed re-sealing Chromium Cookie DB', {
        relPath,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Group logins by DB relative path
  const loginsByDb = new Map<string, PortableLoginSecret[]>();
  for (const l of secrets.logins || []) {
    const dbRel = l.dbRelPath || 'Default/Login Data';
    const list = loginsByDb.get(dbRel) ?? [];
    list.push(l);
    loginsByDb.set(dbRel, list);
  }

  for (const [relPath, loginList] of loginsByDb.entries()) {
    const targetDbPath = resolveInsideDir(userDataDir, relPath);
    if (!targetDbPath || !fs.existsSync(targetDbPath) || !isValidSqliteFile(targetDbPath)) continue;

    try {
      const dbBuf = fs.readFileSync(targetDbPath);
      const res = resealLoginsDbBuffer(Sql, dbBuf, loginList, masterKey, kind);
      result.resealedLogins += res.resealedCount;
      result.skippedV20Count += res.skippedV20Count;
      if (res.resealedCount > 0) {
        atomicWriteBuffer(targetDbPath, res.updatedBuffer);
      }
    } catch (err) {
      log.warn('Failed re-sealing Chromium Login Data DB', {
        relPath,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (result.skippedV20Count > 0) {
    log.info('Portable profile re-seal preserved existing v20 App-Bound entries', {
      skippedV20Count: result.skippedV20Count,
      resealedCookies: result.resealedCookies,
      resealedLogins: result.resealedLogins,
    });
  }

  return result;
}
