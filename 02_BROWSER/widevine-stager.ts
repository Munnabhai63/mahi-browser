import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getEnginesBaseDir } from './managed-engine.js';
import { detectSystemBrowsers } from './detector.js';
import { createLogger } from '../07_BACKEND/utils/logger.js';

const log = createLogger('widevine-stager');

const DEFAULT_WIDEVINE_STAGE_TIMEOUT_MS = 2000;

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

  const sources = discoverLocalWidevineSources({
    platform,
    extraSearchDirs: options.extraSearchDirs,
    skipSystemScan: options.skipSystemScan,
  });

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
