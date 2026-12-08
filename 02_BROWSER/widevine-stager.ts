import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import {
  CHROMIUM_PRODUCTION_VERSION,
} from '../10_CONFIG/engine-config.js';
import {
  WIDEVINE_COMPONENT_APP_ID,
  getWidevineUpdateUrl,
} from '../10_CONFIG/shared/network-endpoints.js';
import { getEnginesBaseDir } from './managed-engine.js';
import { detectSystemBrowsers } from './detector.js';
import { extractSafeZipBuffer } from './services/extension-service.js';
import { createLogger } from '../07_BACKEND/utils/logger.js';

const log = createLogger('widevine-stager');

const DEFAULT_WIDEVINE_STAGE_TIMEOUT_MS = 2500;
const WIDEVINE_MAX_PACKAGE_BYTES = 64 * 1024 * 1024;
const WIDEVINE_CRX3_MAX_HEADER_BYTES = 1024 * 1024;
const WIDEVINE_RECHECK_MS = 5 * 3600 * 1000;
const CRX3_ZIP_SMUGGLE_MARKERS = [
  Buffer.from([0x50, 0x4b, 0x05, 0x06]),
  Buffer.from([0x50, 0x4b, 0x06, 0x07]),
  Buffer.from([0x50, 0x4b, 0x06, 0x06]),
];

export interface WidevineUpdateOffer {
  version: string;
  urls: string[];
  sha256: string;
  size: number;
}

export interface WidevineValidationResult {
  valid: boolean;
  version?: string;
  libPath?: string;
}

export interface WidevineCandidateSource {
  sourceDir: string;
  version: string;
  libPath: string;
}

export interface WidevineStageOptions {
  executablePath: string;
  storageDir?: string;
  extraSearchDirs?: string[];
  platform?: NodeJS.Platform;
  skipSystemScan?: boolean;
  preferProfileFallback?: boolean;
  timeoutMs?: number;
  allowRemoteDownload?: boolean;
  chromeVersion?: string;
  remoteCacheDir?: string;
  updateUrl?: string;
  allowLoopbackTestUrls?: boolean;
}

export interface WidevineStageResult {
  status: 'already_staged' | 'staged' | 'unavailable' | 'error';
  version?: string;
  targetPath?: string;
  targetScope?: 'engine' | 'profile';
  sourceDir?: string;
  reason?: string;
}

/**
 * Returns expected native Widevine CDM shared library filenames for a platform.
 */
export function getPlatformWidevineLibNames(platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'win32') return ['widevinecdm.dll'];
  if (platform === 'darwin') return ['libwidevinecdm.dylib'];
  return ['libwidevinecdm.so'];
}

export function compareWidevineVersions(a: string, b: string): number {
  const partsA = a.split('.').map((p) => Number.parseInt(p, 10) || 0);
  const partsB = b.split('.').map((p) => Number.parseInt(p, 10) || 0);
  const maxLen = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < maxLen; i++) {
    const va = partsA[i] ?? 0;
    const vb = partsB[i] ?? 0;
    if (va !== vb) return va > vb ? 1 : -1;
  }
  return 0;
}

function findWidevineLibRecursive(dir: string, libNames: string[], depth = 0): string | null {
  if (depth > 3 || !fs.existsSync(dir)) return null;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && libNames.includes(entry.name.toLowerCase())) {
      return full;
    }
    if (entry.isDirectory()) {
      const found = findWidevineLibRecursive(full, libNames, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Checks whether a directory contains a valid Widevine CDM manifest + native platform library.
 */
export function validateWidevineCdmDir(
  cdmDir: string,
  platform: NodeJS.Platform = process.platform
): WidevineValidationResult {
  if (!cdmDir || !fs.existsSync(cdmDir)) {
    return { valid: false };
  }
  const manifestPath = path.join(cdmDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return { valid: false };
  }

  let version = '';
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { version?: unknown };
    version = typeof parsed?.version === 'string' ? parsed.version.trim() : '';
  } catch {
    return { valid: false };
  }
  if (!version) {
    return { valid: false };
  }

  const libNames = getPlatformWidevineLibNames(platform).map((n) => n.toLowerCase());
  const libPath = findWidevineLibRecursive(cdmDir, libNames);
  if (!libPath) {
    return { valid: false };
  }

  return { valid: true, version, libPath };
}

/**
 * Checks whether Widevine CDM is already staged next to the Chromium binary or inside the profile directory.
 */
export function hasStagedWidevineCdm(
  executablePath: string,
  storageDir?: string,
  platform: NodeJS.Platform = process.platform
): { staged: boolean; location?: string; version?: string; scope?: 'engine' | 'profile' } {
  if (executablePath) {
    const engineWidevine = path.join(path.dirname(executablePath), 'WidevineCdm');
    const engineCheck = validateWidevineCdmDir(engineWidevine, platform);
    if (engineCheck.valid) {
      return {
        staged: true,
        location: engineWidevine,
        version: engineCheck.version,
        scope: 'engine',
      };
    }
  }

  if (storageDir) {
    const profileWidevineRoot = path.join(storageDir, 'WidevineCdm');
    const directCheck = validateWidevineCdmDir(profileWidevineRoot, platform);
    if (directCheck.valid) {
      return {
        staged: true,
        location: profileWidevineRoot,
        version: directCheck.version,
        scope: 'profile',
      };
    }

    if (fs.existsSync(profileWidevineRoot)) {
      try {
        const subdirs = fs
          .readdirSync(profileWidevineRoot, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => validateWidevineCdmDir(path.join(profileWidevineRoot, d.name), platform))
          .filter((res): res is WidevineValidationResult & { valid: true; version: string } => res.valid && Boolean(res.version))
          .sort((a, b) => compareWidevineVersions(b.version, a.version));
        if (subdirs.length > 0 && subdirs[0].libPath) {
          return {
            staged: true,
            location: path.join(profileWidevineRoot, subdirs[0].version),
            version: subdirs[0].version,
            scope: 'profile',
          };
        }
      } catch {
        // ignore scan error
      }
    }
  }

  return { staged: false };
}

function collectCandidateRoots(
  platform: NodeJS.Platform,
  extraSearchDirs: string[] = [],
  skipSystemScan = false
): string[] {
  const roots: string[] = [];

  for (const extra of extraSearchDirs) {
    if (extra?.trim()) roots.push(extra.trim());
  }

  const envCache = process.env.MAHI_WIDEVINE_CACHE_DIR;
  if (envCache?.trim()) {
    roots.push(envCache.trim());
  }

  try {
    const engineCache = path.join(getEnginesBaseDir(), 'widevine-cdm-cache');
    roots.push(engineCache);
  } catch {
    // ignore in isolated tests if runtime path unavailable
  }

  if (!skipSystemScan) {
    try {
      const detected = detectSystemBrowsers();
      for (const b of detected) {
        if (!b.path) continue;
        const appDir = path.dirname(b.path);
        roots.push(path.join(appDir, 'WidevineCdm'));
        // Windows Chrome/Edge stores versioned folders right beside chrome.exe / msedge.exe
        if (fs.existsSync(appDir)) {
          try {
            for (const entry of fs.readdirSync(appDir, { withFileTypes: true })) {
              if (entry.isDirectory() && /^\d+\./.test(entry.name)) {
                roots.push(path.join(appDir, entry.name, 'WidevineCdm'));
              }
            }
          } catch {
            // ignore inaccessible system subdirs
          }
        }
        if (platform === 'darwin') {
          const frameworksDir = path.resolve(appDir, '..', 'Frameworks');
          if (fs.existsSync(frameworksDir)) {
            roots.push(path.join(frameworksDir, 'Google Chrome Framework.framework', 'Versions', 'Current', 'Libraries', 'WidevineCdm'));
            roots.push(path.join(frameworksDir, 'Microsoft Edge Framework.framework', 'Versions', 'Current', 'Libraries', 'WidevineCdm'));
          }
        }
      }
    } catch {
      // ignore system browser probe failures
    }

    if (platform === 'win32' && process.env.LOCALAPPDATA) {
      roots.push(path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'User Data', 'WidevineCdm'));
      roots.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'Edge', 'User Data', 'WidevineCdm'));
    } else if (platform === 'darwin' && process.env.HOME) {
      roots.push(path.join(process.env.HOME, 'Library', 'Application Support', 'Google', 'Chrome', 'WidevineCdm'));
      roots.push(path.join(process.env.HOME, 'Library', 'Application Support', 'Microsoft Edge', 'WidevineCdm'));
    } else if (platform === 'linux' && process.env.HOME) {
      roots.push('/opt/google/chrome/WidevineCdm');
      roots.push('/opt/microsoft/msedge/WidevineCdm');
      roots.push(path.join(process.env.HOME, '.config', 'google-chrome', 'WidevineCdm'));
    }
  }

  return Array.from(new Set(roots));
}

/**
 * Discovers valid local Widevine CDM directories (cached or host Chrome/Edge), ordered newest version first.
 */
export function discoverLocalWidevineSources(options?: {
  platform?: NodeJS.Platform;
  extraSearchDirs?: string[];
  skipSystemScan?: boolean;
}): WidevineCandidateSource[] {
  const platform = options?.platform ?? process.platform;
  const candidateRoots = collectCandidateRoots(
    platform,
    options?.extraSearchDirs,
    options?.skipSystemScan === true
  );

  const validSources: WidevineCandidateSource[] = [];
  const seenDirs = new Set<string>();

  const probeDir = (dir: string) => {
    const resolved = path.resolve(dir);
    if (seenDirs.has(resolved) || !fs.existsSync(resolved)) return;
    seenDirs.add(resolved);

    const directCheck = validateWidevineCdmDir(resolved, platform);
    if (directCheck.valid && directCheck.version && directCheck.libPath) {
      validSources.push({
        sourceDir: resolved,
        version: directCheck.version,
        libPath: directCheck.libPath,
      });
      return;
    }

    // Component updater caches store versioned subdirectories (<root>/<version>/manifest.json)
    try {
      for (const entry of fs.readdirSync(resolved, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const sub = path.join(resolved, entry.name);
        if (seenDirs.has(sub)) continue;
        seenDirs.add(sub);
        const subCheck = validateWidevineCdmDir(sub, platform);
        if (subCheck.valid && subCheck.version && subCheck.libPath) {
          validSources.push({
            sourceDir: sub,
            version: subCheck.version,
            libPath: subCheck.libPath,
          });
        }
      }
    } catch {
      // ignore unreadable cache root
    }
  };

  for (const root of candidateRoots) {
    probeDir(root);
  }

  validSources.sort((a, b) => compareWidevineVersions(b.version, a.version));
  return validSources;
}

async function copyWidevineAtomic(sourceDir: string, targetDir: string): Promise<void> {
  const parent = path.dirname(targetDir);
  await fs.promises.mkdir(parent, { recursive: true });
  const stagingDir = `${targetDir}.staging.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    await fs.promises.rm(stagingDir, { recursive: true, force: true });
    await fs.promises.cp(sourceDir, stagingDir, { recursive: true, force: true });
    await fs.promises.rm(targetDir, { recursive: true, force: true });
    await fs.promises.rename(stagingDir, targetDir);
  } catch (err) {
    try {
      await fs.promises.rm(stagingDir, { recursive: true, force: true });
    } catch {
      // ignore staging cleanup failure
    }
    throw err;
  }
}

export function buildWidevineUpdateRequestBody(opts?: {
  chromeVersion?: string;
  installedVersion?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  osVersion?: string;
  background?: boolean;
}): {
  request: {
    '@os': string;
    '@updater': string;
    acceptformat: string;
    apps: Array<Record<string, unknown>>;
    arch: string;
    dedup: string;
    ismachine: boolean;
    os: { arch: string; platform: string; version: string };
    prodchannel: string;
    prodversion: string;
    protocol: string;
    requestid: string;
    sessionid: string;
    updaterchannel: string;
    updaterversion: string;
  };
} {
  const plat = opts?.platform ?? process.platform;
  const arch = opts?.arch ?? process.arch;
  const chrome = (opts?.chromeVersion || CHROMIUM_PRODUCTION_VERSION).trim();
  const isArm = arch === 'arm64' || arch === 'aarch64';

  const osMap =
    plat === 'darwin'
      ? { tag: 'mac', name: 'Mac OS X', cpu: isArm ? 'arm64' : 'x64', osArch: isArm ? 'arm64' : 'x86_64' }
      : plat === 'linux'
        ? { tag: 'linux', name: 'Linux', cpu: isArm ? 'arm64' : 'x64', osArch: isArm ? 'aarch64' : 'x86_64' }
        : { tag: 'win', name: 'Windows', cpu: isArm ? 'arm64' : 'x64', osArch: isArm ? 'arm64' : 'x86_64' };

  const rawOsVer = (opts?.osVersion || os.release() || '10.0.19045').trim();
  const osVer = /^\d+(?:\.\d+)*$/.test(rawOsVer) ? rawOsVer : '10.0.19045';

  return {
    request: {
      '@os': osMap.tag,
      '@updater': 'chrome',
      acceptformat: 'crx3,download,puff,run,xz,zucc',
      apps: [
        {
          appid: WIDEVINE_COMPONENT_APP_ID,
          enabled: true,
          installsource: opts?.background ? '' : 'ondemand',
          ping: { r: -2 },
          updatecheck: {},
          version: opts?.installedVersion || '0.0.0.0',
        },
      ],
      arch: osMap.cpu,
      dedup: 'cr',
      ismachine: false,
      os: { arch: osMap.osArch, platform: osMap.name, version: osVer },
      prodchannel: 'stable',
      prodversion: chrome,
      protocol: '4.0',
      requestid: `{${crypto.randomUUID()}}`,
      sessionid: `{${crypto.randomUUID()}}`,
      updaterchannel: 'stable',
      updaterversion: chrome,
    },
  };
}

function isAllowedWidevineDownloadUrl(rawUrl: string, allowLoopbackTestUrls = false): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:') return true;
    if (
      allowLoopbackTestUrls &&
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === '::1' || parsed.hostname === 'localhost')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function parseWidevineUpdateOffer(
  rawResponseText: string,
  options?: { allowLoopbackTestUrls?: boolean }
): WidevineUpdateOffer | null {
  const cleaned = rawResponseText.replace(/^\)\]\}'\s*/, '').trim();
  if (!cleaned) {
    throw new Error('Widevine update server returned empty body');
  }
  const parsed = JSON.parse(cleaned) as {
    response?: {
      apps?: Array<{
        status?: string;
        updatecheck?: {
          status?: string;
          nextversion?: string;
          pipelines?: Array<{
            operations?: Array<{
              type?: string;
              size?: number;
              out?: { sha256?: string };
              urls?: Array<{ url?: string }>;
            }>;
          }>;
        };
      }>;
    };
  };

  const appEntry = parsed?.response?.apps?.[0];
  const check = appEntry?.updatecheck;
  if (check?.status === 'noupdate') {
    return null;
  }
  if (check?.status !== 'ok') {
    throw new Error(`Widevine update status invalid: ${String(check?.status || appEntry?.status || 'unknown')}`);
  }

  const version = typeof check.nextversion === 'string' ? check.nextversion.trim() : '';
  const ops = check.pipelines?.[0]?.operations;
  const dl = Array.isArray(ops) ? ops.find((op) => op.type === 'download') : undefined;
  if (!version || !dl) {
    throw new Error('Widevine update offer missing nextversion or download operation');
  }

  const sha256 = typeof dl.out?.sha256 === 'string' ? dl.out.sha256.trim() : '';
  const size = typeof dl.size === 'number' ? dl.size : 0;
  const allowLoopback = Boolean(options?.allowLoopbackTestUrls);
  const urls = Array.isArray(dl.urls)
    ? dl.urls
        .map((u) => (typeof u.url === 'string' ? u.url.trim() : ''))
        .filter((u) => u.length > 0 && isAllowedWidevineDownloadUrl(u, allowLoopback))
    : [];

  if (!sha256 || size <= 0 || urls.length === 0) {
    throw new Error('Widevine update offer missing valid hash, size, or download URLs');
  }

  return { version, urls, sha256, size };
}

/**
 * Verifies CRX3 header structure, SHA-256 digest, size, and extracts the ZIP payload offset.
 */
export function verifyAndExtractCrx3ZipBuffer(
  crxBuffer: Buffer,
  expectedSha256?: string,
  expectedSize?: number
): Buffer {
  if (typeof expectedSize === 'number' && crxBuffer.length !== expectedSize) {
    throw new Error(`CRX3 size mismatch: expected ${expectedSize} bytes, got ${crxBuffer.length}`);
  }

  if (expectedSha256) {
    const actualSha = crypto.createHash('sha256').update(crxBuffer).digest('hex');
    if (actualSha.toLowerCase() !== expectedSha256.trim().toLowerCase()) {
      throw new Error(`CRX3 SHA-256 hash mismatch: expected ${expectedSha256}, got ${actualSha}`);
    }
  }

  if (
    crxBuffer.length < 12 ||
    crxBuffer.subarray(0, 4).toString('ascii') !== 'Cr24' ||
    crxBuffer.readUInt32LE(4) !== 3
  ) {
    throw new Error('Invalid CRX3 container header magic or version');
  }

  const headerSize = crxBuffer.readUInt32LE(8);
  if (headerSize > WIDEVINE_CRX3_MAX_HEADER_BYTES || 12 + headerSize >= crxBuffer.length) {
    throw new Error(`Invalid CRX3 header size: ${headerSize}`);
  }

  const headerSlice = crxBuffer.subarray(12, 12 + headerSize);
  for (const marker of CRX3_ZIP_SMUGGLE_MARKERS) {
    if (headerSlice.includes(marker)) {
      throw new Error('CRX3 header contains forbidden ZIP marker');
    }
  }

  const zipPayload = crxBuffer.subarray(12 + headerSize);
  if (zipPayload.length < 4 || zipPayload[0] !== 0x50 || zipPayload[1] !== 0x4b || zipPayload[2] !== 0x03 || zipPayload[3] !== 0x04) {
    throw new Error('CRX3 payload does not begin with a ZIP archive signature');
  }

  return zipPayload;
}

function httpRequestBuffer(
  method: 'GET' | 'POST',
  urlStr: string,
  opts?: { body?: string; headers?: Record<string, string>; timeoutMs?: number; maxRedirects?: number; allowLoopbackTestUrls?: boolean }
): Promise<{ statusCode: number; body: Buffer }> {
  const maxRedirects = opts?.maxRedirects ?? 4;
  const timeoutMs = opts?.timeoutMs ?? 8000;
  return new Promise((resolve, reject) => {
    if (maxRedirects < 0) {
      reject(new Error('Too many redirects fetching Widevine package'));
      return;
    }
    if (!isAllowedWidevineDownloadUrl(urlStr, Boolean(opts?.allowLoopbackTestUrls))) {
      reject(new Error(`Blocked non-HTTPS Widevine URL: ${urlStr}`));
      return;
    }

    const parsed = new URL(urlStr);
    const client = parsed.protocol === 'https:' ? https : http;
    const req = client.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || undefined,
        path: parsed.pathname + parsed.search,
        method,
        headers: opts?.headers,
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, urlStr).toString();
          httpRequestBuffer('GET', nextUrl, {
            ...opts,
            body: undefined,
            maxRedirects: maxRedirects - 1,
          })
            .then(resolve)
            .catch(reject);
          return;
        }

        const contentLen = Number.parseInt(String(res.headers['content-length'] || '0'), 10);
        if (contentLen > WIDEVINE_MAX_PACKAGE_BYTES) {
          res.destroy();
          reject(new Error(`Widevine package exceeds size limit (${contentLen} bytes)`));
          return;
        }

        const chunks: Buffer[] = [];
        let received = 0;
        res.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > WIDEVINE_MAX_PACKAGE_BYTES) {
            res.destroy(new Error('Widevine response exceeded maximum package size'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve({ statusCode: status, body: Buffer.concat(chunks) }));
        res.on('error', reject);
      }
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`Widevine request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    if (opts?.body) {
      req.write(opts.body);
    }
    req.end();
  });
}

async function fetchRemoteWidevineToCache(options: {
  cacheDir: string;
  chromeVersion?: string;
  platform: NodeJS.Platform;
  updateUrl?: string;
  allowLoopbackTestUrls?: boolean;
  timeoutMs?: number;
}): Promise<string | null> {
  const checkedStamp = `${options.cacheDir}.checked`;
  const existing = validateWidevineCdmDir(options.cacheDir, options.platform);
  if (existing.valid && fs.existsSync(checkedStamp)) {
    try {
      const ageMs = Date.now() - fs.statSync(checkedStamp).mtimeMs;
      if (ageMs < WIDEVINE_RECHECK_MS) {
        return existing.version || null;
      }
    } catch {
      // ignore stat failure
    }
  }

  const updateUrl = (options.updateUrl || getWidevineUpdateUrl()).trim();
  const chromeVer = (options.chromeVersion || CHROMIUM_PRODUCTION_VERSION).trim();
  const reqBody = JSON.stringify(
    buildWidevineUpdateRequestBody({
      chromeVersion: chromeVer,
      installedVersion: existing.valid ? existing.version : undefined,
      platform: options.platform,
      background: Boolean(existing.valid),
    })
  );

  const major = chromeVer.split('.')[0] || '138';
  const checkRes = await httpRequestBuffer('POST', updateUrl, {
    body: reqBody,
    timeoutMs: options.timeoutMs ?? 8000,
    allowLoopbackTestUrls: options.allowLoopbackTestUrls,
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': `Mozilla/5.0 Chrome/${major}.0.0.0`,
      'X-Goog-Update-AppId': WIDEVINE_COMPONENT_APP_ID,
      'X-Goog-Update-Interactivity': existing.valid ? 'bg' : 'fg',
      'X-Goog-Update-Updater': `chrome-${chromeVer}`,
    },
  });

  if (checkRes.statusCode !== 200) {
    throw new Error(`Widevine update check failed with HTTP ${checkRes.statusCode}`);
  }

  const offer = parseWidevineUpdateOffer(checkRes.body.toString('utf8'), {
    allowLoopbackTestUrls: options.allowLoopbackTestUrls,
  });
  if (!offer || offer.size > WIDEVINE_MAX_PACKAGE_BYTES) {
    return null;
  }

  for (const dlUrl of offer.urls) {
    try {
      const pkgRes = await httpRequestBuffer('GET', dlUrl, {
        timeoutMs: options.timeoutMs ?? 12000,
        allowLoopbackTestUrls: options.allowLoopbackTestUrls,
        headers: { 'User-Agent': `Mozilla/5.0 Chrome/${major}.0.0.0` },
      });
      if (pkgRes.statusCode !== 200) continue;

      const zipBuf = verifyAndExtractCrx3ZipBuffer(pkgRes.body, offer.sha256, offer.size);
      const stagingDir = `${options.cacheDir}.incoming.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
      try {
        extractSafeZipBuffer(zipBuf, stagingDir);
        const validated = validateWidevineCdmDir(stagingDir, options.platform);
        if (!validated.valid || validated.version !== offer.version) {
          throw new Error(`Unpacked Widevine CDM validation/version mismatch (got ${validated.version})`);
        }
        await fs.promises.rm(options.cacheDir, { recursive: true, force: true });
        await fs.promises.mkdir(path.dirname(options.cacheDir), { recursive: true });
        await fs.promises.rename(stagingDir, options.cacheDir);
        await fs.promises.writeFile(checkedStamp, String(Date.now()), 'utf8');
        return offer.version;
      } catch (unpackErr) {
        await fs.promises.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
        throw unpackErr;
      }
    } catch (attemptErr) {
      log.debug('Widevine CRX3 download attempt failed, trying next mirror if available', {
        dlUrl,
        err: attemptErr instanceof Error ? attemptErr.message : String(attemptErr),
      });
    }
  }

  return null;
}

async function stageWidevineCore(options: WidevineStageOptions): Promise<WidevineStageResult> {
  const platform = options.platform ?? process.platform;
  const existing = hasStagedWidevineCdm(options.executablePath, options.storageDir, platform);
  if (existing.staged) {
    return {
      status: 'already_staged',
      version: existing.version,
      targetPath: existing.location,
      targetScope: existing.scope,
    };
  }

  const searchDirs = [...(options.extraSearchDirs || [])];
  if (options.remoteCacheDir) {
    searchDirs.push(options.remoteCacheDir);
  }

  let sources = discoverLocalWidevineSources({
    platform,
    extraSearchDirs: searchDirs,
    skipSystemScan: options.skipSystemScan,
  });

  if (sources.length === 0 && options.allowRemoteDownload) {
    const cacheDir = options.remoteCacheDir || path.join(getEnginesBaseDir(), 'widevine-cdm-cache');
    try {
      const downloadedVer = await fetchRemoteWidevineToCache({
        cacheDir,
        chromeVersion: options.chromeVersion,
        platform,
        updateUrl: options.updateUrl,
        allowLoopbackTestUrls: options.allowLoopbackTestUrls,
        timeoutMs: options.timeoutMs,
      });
      if (downloadedVer) {
        searchDirs.push(cacheDir);
        sources = discoverLocalWidevineSources({
          platform,
          extraSearchDirs: searchDirs,
          skipSystemScan: options.skipSystemScan,
        });
      }
    } catch (remoteErr) {
      log.debug('Remote Widevine CDM fetch fell back gracefully', {
        err: remoteErr instanceof Error ? remoteErr.message : String(remoteErr),
      });
    }
  }

  if (sources.length === 0) {
    return {
      status: 'unavailable',
      reason: 'no_local_widevine_source_found',
    };
  }

  const best = sources[0];
  const engineTarget = path.join(path.dirname(options.executablePath), 'WidevineCdm');

  if (!options.preferProfileFallback) {
    try {
      await copyWidevineAtomic(best.sourceDir, engineTarget);
      if (validateWidevineCdmDir(engineTarget, platform).valid) {
        return {
          status: 'staged',
          version: best.version,
          targetPath: engineTarget,
          targetScope: 'engine',
          sourceDir: best.sourceDir,
        };
      }
    } catch (engineCopyErr) {
      log.debug('Engine WidevineCdm copy unavailable, falling back to profile storage if provided', {
        engineTarget,
        err: engineCopyErr instanceof Error ? engineCopyErr.message : String(engineCopyErr),
      });
    }
  }

  if (options.storageDir) {
    const profileWidevineBase = path.join(options.storageDir, 'WidevineCdm');
    const profileTarget = path.join(profileWidevineBase, best.version);
    try {
      await copyWidevineAtomic(best.sourceDir, profileTarget);
      await fs.promises.writeFile(
        path.join(profileWidevineBase, 'latest-component-updated-widevine-cdm'),
        JSON.stringify({ Path: profileTarget }),
        'utf8'
      );
      if (validateWidevineCdmDir(profileTarget, platform).valid) {
        return {
          status: 'staged',
          version: best.version,
          targetPath: profileTarget,
          targetScope: 'profile',
          sourceDir: best.sourceDir,
        };
      }
    } catch (profileCopyErr) {
      log.debug('Profile WidevineCdm fallback copy failed silently', {
        profileTarget,
        err: profileCopyErr instanceof Error ? profileCopyErr.message : String(profileCopyErr),
      });
    }
  }

  return {
    status: 'unavailable',
    reason: 'widevine_staging_not_writable',
  };
}

/**
 * Safely stages Widevine CDM before Chromium launch without blocking or throwing on missing/locked hosts.
 */
export async function stageWidevineCdmIfMissing(options: WidevineStageOptions): Promise<WidevineStageResult> {
  const timeoutMs = typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_WIDEVINE_STAGE_TIMEOUT_MS;
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<WidevineStageResult>((resolve) => {
      timer = setTimeout(() => {
        resolve({ status: 'unavailable', reason: 'stage_timeout' });
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
    });
    const res = await Promise.race([stageWidevineCore(options), timeoutPromise]);
    if (timer) clearTimeout(timer);
    return res;
  } catch (err) {
    log.debug('Widevine CDM staging failed gracefully (non-blocking)', {
      err: err instanceof Error ? err.message : String(err),
    });
    return {
      status: 'error',
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}
