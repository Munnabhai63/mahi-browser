import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import https from 'node:https';
import http from 'node:http';
import { exec, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { app } from '../08_SECURITY/electron-bridge.js';
import {
  MANAGED_ENGINE_VERSION,
  MANAGED_ENGINE_SHA256,
  MANAGED_ENGINE_DOWNLOAD_URL,
  MANAGED_ENGINE_FALLBACK_URL,
  GOOGLE_CFT_MANIFEST_URL,
  MANAGED_ENGINE_REQUIRED_DISK_SPACE_BYTES,
  getPlatformEngineConfig,
  CURRENT_ENGINE_DISTRIBUTION,
  CHROMIUM_PRODUCTION_CONFIG,
  CHROMIUM_PRODUCTION_VERSION,
  CHROMIUM_PRODUCTION_SHA256,
  CHROMIUM_PRODUCTION_DOWNLOAD_URL,
  DEFAULT_MAHI_ENGINE_MANIFEST,
  getEngineManifestUrl,
  type MahiEngineManifest,
  type RemoteEngineManifest,
} from '../10_CONFIG/engine-config.js';
import { getWritableUserDataDir } from '../07_BACKEND/utils/runtime-paths.js';
import { getDatabase } from '../06_DATABASE/connection.js';
import { createLogger } from '../07_BACKEND/utils/logger.js';
const log = createLogger('managed-engine');

const execAsync = promisify(exec);

export type ManagedEngineStage =
  | 'IDLE'
  | 'CHECKING'
  | 'DOWNLOADING'
  | 'VERIFYING'
  | 'EXTRACTING'
  | 'READY'
  | 'ERROR';

export interface ManagedEngineProgress {
  stage: ManagedEngineStage;
  percent: number;
  downloadedBytes: number;
  totalBytes: number;
  error?: string;
  version: string;
}

export type ProgressListener = (progress: ManagedEngineProgress) => void;

const listeners: Set<ProgressListener> = new Set();
let currentProgress: ManagedEngineProgress = {
  stage: 'IDLE',
  percent: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  version: MANAGED_ENGINE_VERSION,
};

let inFlightDownloadPromise: Promise<string> | null = null;

interface CftDownloadEntry {
  platform: string;
  url: string;
}

interface CftManifestVersionEntry {
  version: string;
  downloads?: {
    chrome?: CftDownloadEntry[];
  };
}

interface CftManifestResponse {
  versions?: CftManifestVersionEntry[];
}

function debugLog(msg: string) {
  const fn = (globalThis as typeof globalThis & { __mahiDebugLog?: (message: string) => void }).__mahiDebugLog;
  if (fn) fn(msg);
  else log.info(msg);
}

export function addManagedEngineProgressListener(listener: ProgressListener): () => void {
  listeners.add(listener);
  // Send current status immediately
  try {
    listener(currentProgress);
  } catch (err) {
    log.debug('Progress listener callback threw on subscribe', {
      err: err instanceof Error ? err.message : String(err),
    });
  }
  return () => {
    listeners.delete(listener);
  };
}

export function getManagedEngineCurrentProgress(): ManagedEngineProgress {
  return { ...currentProgress };
}

function broadcastProgress(update: Partial<ManagedEngineProgress>) {
  currentProgress = {
    ...currentProgress,
    ...update,
    version: CHROMIUM_PRODUCTION_VERSION,
  };
  for (const l of listeners) {
    try {
      l(currentProgress);
    } catch (err) {
      log.debug('Progress listener callback threw on broadcast', {
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/**
 * Resolves the root user data directory for MAHI BROWSER.
 * Uses Electron app.getPath('userData') in runtime, or %APPDATA%/mahi-browser fallback.
 */
export function getUserDataPath(): string {
  return getWritableUserDataDir();
}

/**
 * Root directory where all managed engines are housed.
 */
export function getEnginesBaseDir(): string {
  return process.env.MAHI_ENGINES_DIR || path.join(getUserDataPath(), 'engines');
}

export interface EnginePlatformLayout {
  platformKey: string;
  archiveSubdir: string;
  executableName: string;
}

export function resolveEnginePlatformLayout(
  platform: string = process.platform,
  arch: string = process.arch
): EnginePlatformLayout {
  if (platform === 'win32') {
    return {
      platformKey: 'win64',
      archiveSubdir: 'chrome-win',
      executableName: 'chrome.exe',
    };
  } else if (platform === 'darwin') {
    const isArm = arch === 'arm64';
    return {
      platformKey: isArm ? 'mac-arm64' : 'mac-x64',
      archiveSubdir: isArm ? 'chrome-mac-arm64' : 'chrome-mac-x64',
      executableName: 'chrome',
    };
  } else {
    // Linux
    return {
      platformKey: 'linux64',
      archiveSubdir: 'chrome-linux',
      executableName: 'chrome',
    };
  }
}

/**
 * Resolves the bundled Chromium engine path if running inside a packaged Electron application.
 */
export function getBundledEngineExecutablePath(
  version: string = CHROMIUM_PRODUCTION_VERSION,
  targetPlatform: string = process.platform,
  targetArch: string = process.arch
): string | null {
  const layout = resolveEnginePlatformLayout(targetPlatform, targetArch);
  const archiveSubdir = layout.archiveSubdir;
  const executableName = layout.executableName;

  const candidates: string[] = [];

  // 1. process.resourcesPath (canonical Electron packaged resources folder: <install-dir>\resources)
  try {
    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    if (resourcesPath && typeof resourcesPath === 'string') {
      candidates.push(path.join(resourcesPath, 'engines', version, archiveSubdir, executableName));
    }
  } catch (err) {
    log.debug('Skipped process.resourcesPath bundled engine probe', {
      err: err instanceof Error ? err.message : String(err),
    });
  }

  // 2. Relative to process.execPath (Windows installed app: <install-dir>\resources\engines\...)
  try {
    if (process.execPath && typeof process.execPath === 'string') {
      const installDir = path.dirname(process.execPath);
      candidates.push(path.join(installDir, 'resources', 'engines', version, archiveSubdir, executableName));
    }
  } catch (err) {
    log.debug('Skipped process.execPath bundled engine probe', {
      err: err instanceof Error ? err.message : String(err),
    });
  }

  // 3. app.getAppPath() (when running inside app.asar: <install-dir>\resources\app.asar)
  try {
    if (app && typeof app.getAppPath === 'function') {
      const appPath = app.getAppPath();
      candidates.push(path.join(path.dirname(appPath), 'engines', version, archiveSubdir, executableName));
      candidates.push(path.join(path.dirname(appPath), 'resources', 'engines', version, archiveSubdir, executableName));
    }
  } catch (err) {
    log.debug('Skipped app.getAppPath bundled engine probe', {
      err: err instanceof Error ? err.message : String(err),
    });
  }

  // 4. Standard Windows local programs install location fallback
  if (process.env.LOCALAPPDATA && targetPlatform === 'win32') {
    candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'MAHI Browser', 'resources', 'engines', version, archiveSubdir, executableName));
  }

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch (err) {
      log.debug('Failed checking bundled engine candidate path', {
        candidate,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return null;
}

/**
 * Returns the exact absolute path to the production unbranded Chromium binary.
 * Prioritizes bundled installer resources (zero-setup), falling back to application-managed directory.
 */
export function getProductionChromiumExecutablePath(
  targetPlatform: string = process.platform,
  targetArch: string = process.arch
): string {
  const layout = resolveEnginePlatformLayout(targetPlatform, targetArch);

  // 1. Check bundled application resources first (Zero-setup installer bundle) unless MAHI_ENGINES_DIR is explicitly overridden
  if (!process.env.MAHI_ENGINES_DIR) {
    const bundledPath = getBundledEngineExecutablePath(CHROMIUM_PRODUCTION_VERSION, targetPlatform, targetArch);
    if (bundledPath && fs.existsSync(bundledPath)) {
      return bundledPath;
    }
  }

  // 2. Check application-managed user engines directory (AppData/Roaming/mahi-browser/engines or MAHI_ENGINES_DIR)
  const baseDir = path.join(getEnginesBaseDir(), CHROMIUM_PRODUCTION_VERSION);
  const primaryCandidate = path.join(baseDir, layout.archiveSubdir, layout.executableName);

  if (fs.existsSync(primaryCandidate)) {
    return primaryCandidate;
  }

  // Fallback candidate checks for linux64 / mac layout variants if they exist on disk
  if (targetPlatform === 'linux') {
    const linux64Candidate = path.join(baseDir, 'chrome-linux64', 'chrome');
    if (fs.existsSync(linux64Candidate)) return linux64Candidate;
  } else if (targetPlatform === 'darwin') {
    const macAppCandidate = path.join(baseDir, layout.archiveSubdir, 'Chromium.app', 'Contents', 'MacOS', 'Chromium');
    if (fs.existsSync(macAppCandidate)) return macAppCandidate;
    const macDirectCandidate = path.join(baseDir, layout.archiveSubdir, 'chrome');
    if (fs.existsSync(macDirectCandidate)) return macDirectCandidate;
  }

  // 3. Check workspace directory (.mahi_data/engines) for dev/standalone runtime (only if MAHI_ENGINES_DIR is not overridden)
  if (!process.env.MAHI_ENGINES_DIR) {
    const localDevCandidate = path.join(
      process.cwd(),
      '.mahi_data',
      'engines',
      CHROMIUM_PRODUCTION_VERSION,
      layout.archiveSubdir,
      layout.executableName
    );
    if (fs.existsSync(localDevCandidate)) {
      return localDevCandidate;
    }
  }

  // 4. Return canonical user-managed target path (where repair / provisioning will install if needed)
  return primaryCandidate;
}

/**
 * Checks whether the production unbranded Chromium binary exists on disk and is executable.
 */
export function isProductionChromiumInstalled(
  targetPlatform: string = process.platform,
  targetArch: string = process.arch
): boolean {
  const exePath = getProductionChromiumExecutablePath(targetPlatform, targetArch);
  return fs.existsSync(exePath);
}

/**
 * Returns the exact absolute path to the managed browser binary for a specific version and platform.
 */
export function getManagedEngineExecutablePath(
  version: string = MANAGED_ENGINE_VERSION,
  targetPlatform: string = process.platform,
  targetArch: string = process.arch
): string {
  if (version === CHROMIUM_PRODUCTION_VERSION) {
    return getProductionChromiumExecutablePath(targetPlatform, targetArch);
  }
  const baseDir = path.join(getEnginesBaseDir(), version);
  if (targetPlatform === 'win32') {
    return path.join(baseDir, 'chrome-win64', 'chrome.exe');
  } else if (targetPlatform === 'darwin') {
    const macSubdir = targetArch === 'arm64' ? 'chrome-mac-arm64' : 'chrome-mac-x64';
    const appPath = path.join(baseDir, macSubdir, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing');
    if (fs.existsSync(appPath)) return appPath;
    const fallbackPath = path.join(baseDir, macSubdir, 'chrome');
    return fs.existsSync(fallbackPath) ? fallbackPath : appPath;
  } else {
    // Linux
    return path.join(baseDir, 'chrome-linux64', 'chrome');
  }
}

/**
 * Checks whether the managed browser engine binary exists on disk and is ready to launch.
 */
export function isManagedEngineInstalled(
  version: string = MANAGED_ENGINE_VERSION,
  targetPlatform: string = process.platform,
  targetArch: string = process.arch
): boolean {
  if (version === CHROMIUM_PRODUCTION_VERSION) {
    return isProductionChromiumInstalled(targetPlatform, targetArch);
  }
  const exePath = getManagedEngineExecutablePath(version, targetPlatform, targetArch);
  return fs.existsSync(exePath);
}

/**
 * Validates available disk space on the target installation drive.
 * If the engine is already installed or bundled, required additional disk space is 0.
 * Otherwise requires realistic buffer (450 MB).
 */
export function checkDiskSpace(
  targetDir: string = getEnginesBaseDir(),
  requiredBytes: number = MANAGED_ENGINE_REQUIRED_DISK_SPACE_BYTES
): { ok: boolean; freeBytes: number } {
  // If engine is already installed, zero additional disk space is required to operate
  if (isProductionChromiumInstalled()) {
    try {
      const stat = fs.statfsSync(targetDir);
      const freeBytes = Number(BigInt(stat.bavail) * BigInt(stat.bsize));
      return { ok: true, freeBytes };
    } catch {
      return { ok: true, freeBytes: requiredBytes * 2 };
    }
  }

  try {
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }
    const stat = fs.statfsSync(targetDir);
    const freeBytes = Number(BigInt(stat.bavail) * BigInt(stat.bsize));
    return { ok: freeBytes >= requiredBytes, freeBytes };
  } catch {
    try {
      const root = path.parse(path.resolve(targetDir)).root || 'C:\\';
      const stat = fs.statfsSync(root);
      const freeBytes = Number(BigInt(stat.bavail) * BigInt(stat.bsize));
      return { ok: freeBytes >= requiredBytes, freeBytes };
    } catch {
      return { ok: true, freeBytes: requiredBytes * 2 };
    }
  }
}

/**
 * Validates Google's official known-good manifest to ensure the version is authentic
 * and returns the official win64 download URL.
 */
export async function verifyManifestDownloadUrl(version: string = MANAGED_ENGINE_VERSION): Promise<string> {
  const res = await fetch(GOOGLE_CFT_MANIFEST_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch Google Chrome for Testing manifest (HTTP ${res.status}).`);
  }
  const data = (await res.json()) as CftManifestResponse;
  const entry = data?.versions?.find((v) => v.version === version);
  if (!entry) {
    throw new Error(`Version ${version} was not found in Google Chrome for Testing official manifest.`);
  }

  const win64Download = entry.downloads?.chrome?.find((d) => d.platform === 'win64');
  if (!win64Download?.url) {
    throw new Error(`Official win64 download URL for version ${version} not found in manifest.`);
  }

  return win64Download.url;
}

/**
 * Helper to download a URL with redirect handling and progress tracking.
 */
export function downloadFileWithProgress(
  url: string,
  destinationPath: string,
  onProgress?: (received: number, total: number) => void,
  label?: string
): Promise<string> {
  return new Promise((resolve, reject) => {
    function makeRequest(currentUrl: string, redirectCount = 0) {
      if (redirectCount > 5) {
        reject(new Error('Too many HTTP redirects encountered while downloading browser engine.'));
        return;
      }

      const client = currentUrl.startsWith('https') ? https : http;
      client
        .get(currentUrl, (response) => {
          if (
            response.statusCode &&
            response.statusCode >= 300 &&
            response.statusCode < 400 &&
            response.headers.location
          ) {
            response.resume();
            makeRequest(response.headers.location, redirectCount + 1);
            return;
          }

          if (response.statusCode !== 200) {
            response.resume();
            let host = 'remote server';
            try {
              host = new URL(currentUrl).hostname;
            } catch (urlErr) {
              log.debug('Could not parse engine download hostname for error message', {
                err: urlErr instanceof Error ? urlErr.message : String(urlErr),
              });
            }
            reject(
              new Error(
                `Failed to download ${label || 'engine'} from ${host}: HTTP ${response.statusCode} (${response.statusMessage})`
              )
            );
            return;
          }

          const totalBytes = parseInt(response.headers['content-length'] || '0', 10);
          let receivedBytes = 0;

          const fileStream = fs.createWriteStream(destinationPath);
          const hash = crypto.createHash('sha256');

          response.on('data', (chunk: Buffer) => {
            receivedBytes += chunk.length;
            hash.update(chunk);
            if (onProgress && totalBytes > 0) {
              onProgress(receivedBytes, totalBytes);
            }
          });

          response.on('error', (err) => {
            fileStream.close();
            try {
              fs.unlinkSync(destinationPath);
            } catch (unlinkErr) {
              log.debug('Failed unlinking partial engine download on response error', {
                destinationPath,
                err: unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr),
              });
            }
            reject(err);
          });

          fileStream.on('error', (err) => {
            fileStream.close();
            try {
              fs.unlinkSync(destinationPath);
            } catch (unlinkErr) {
              log.debug('Failed unlinking partial engine download on stream error', {
                destinationPath,
                err: unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr),
              });
            }
            reject(err);
          });

          fileStream.on('finish', () => {
            fileStream.close(() => {
              const computedSha = hash.digest('hex');
              resolve(computedSha);
            });
          });

          response.pipe(fileStream);
        })
        .on('error', (err) => {
          try {
            fs.unlinkSync(destinationPath);
          } catch (unlinkErr) {
            log.debug('Failed unlinking partial engine download on request error', {
              destinationPath,
              err: unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr),
            });
          }
          reject(err);
        });
    }

    makeRequest(url);
  });
}

/**
 * Extracts a zip archive to a destination directory using system tar (bsdtar), unzip, or PowerShell.
 */
export async function extractZipArchive(zipPath: string, destDir: string): Promise<void> {
  if (!fs.existsSync(destDir)) {
    fs.mkdirSync(destDir, { recursive: true });
  }

  try {
    // bsdtar is built into Windows 10/11, macOS, and Linux
    await execAsync(`tar -xf "${zipPath}" -C "${destDir}"`);
  } catch (tarErr) {
    if (process.platform === 'win32') {
      debugLog(`[ManagedEngine] Native tar extraction failed, falling back to PowerShell: ${tarErr}`);
      await execAsync(
        `powershell -NoProfile -NonInteractive -Command "Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${destDir}' -Force"`
      );
    } else {
      debugLog(`[ManagedEngine] Native tar extraction failed, falling back to unzip: ${tarErr}`);
      await execAsync(`unzip -q -o "${zipPath}" -d "${destDir}"`);
    }
  }
}

function collectProfileReferencedEngineVersionsSafe(): Set<string> {
  const referenced = new Set<string>();
  try {
    const db = getDatabase();
    if (!db) return referenced;
    const rows = db
      .prepare('SELECT ps.settings_json FROM profile_settings ps JOIN profiles p ON p.id = ps.profile_id WHERE p.deleted_at IS NULL')
      .all() as Array<{ settings_json?: string }>;
    for (const row of rows) {
      try {
        const s = row.settings_json ? JSON.parse(row.settings_json) : null;
        if (s?.browser?.version) referenced.add(String(s.browser.version));
      } catch (parseErr) {
        log.debug('Skipped malformed profile settings_json during engine GC check', {
          err: parseErr instanceof Error ? parseErr.message : String(parseErr),
        });
      }
    }
    try {
      const execRows = db
        .prepare('SELECT custom_executable_path FROM profiles WHERE deleted_at IS NULL AND custom_executable_path IS NOT NULL')
        .all() as Array<{ custom_executable_path?: string }>;
      for (const r of execRows) {
        const match = (r.custom_executable_path || '').match(/engines[\\/](\d+\.\d+\.\d+\.\d+)[\\/]/i);
        if (match?.[1]) referenced.add(match[1]);
      }
    } catch (colErr) {
      // Optional column in older test schemas
      log.debug('Skipped optional custom_executable_path query during engine GC check', {
        err: colErr instanceof Error ? colErr.message : String(colErr),
      });
    }
  } catch (dbErr) {
    // Headless/unit test without active SQLite DB
    log.debug('Skipped profile DB query during engine GC check', {
      err: dbErr instanceof Error ? dbErr.message : String(dbErr),
    });
  }
  return referenced;
}

function compareSemverDesc(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const diff = (pb[i] || 0) - (pa[i] || 0);
    if (diff !== 0) return diff;
  }
  return b.localeCompare(a);
}

/**
 * Safely cleans up stale `.tmp-*` engine directories and old unreferenced versions.
 * Never deletes versions referenced by existing profiles, active pinned versions,
 * or the 2 newest installed versions.
 */
export function cleanOldEngineVersions(keepVersion: string = MANAGED_ENGINE_VERSION): void {
  try {
    const enginesDir = getEnginesBaseDir();
    if (!fs.existsSync(enginesDir)) return;

    const protectedVersions = new Set<string>([
      keepVersion,
      CHROMIUM_PRODUCTION_VERSION,
      MANAGED_ENGINE_VERSION,
      'camoufox',
    ]);
    for (const refVer of collectProfileReferencedEngineVersionsSafe()) {
      protectedVersions.add(refVer);
    }

    const entries = fs.readdirSync(enginesDir, { withFileTypes: true }).filter((e) => e.isDirectory());
    const installedVersionDirs: string[] = [];

    for (const entry of entries) {
      const folderName = entry.name;
      if (folderName.includes('.tmp-')) {
        debugLog(`[ManagedEngine] Removing stale temp engine directory: ${folderName}`);
        try {
          fs.rmSync(path.join(enginesDir, folderName), { recursive: true, force: true });
        } catch (err) {
          debugLog(`[ManagedEngine] Warning: Could not remove temp engine folder ${folderName}: ${err}`);
        }
        continue;
      }
      if (/^\d+(?:\.\d+)+/.test(folderName)) {
        installedVersionDirs.push(folderName);
      }
    }

    // Always retain the 2 newest installed version directories for rollback safety
    const sortedNewest = [...installedVersionDirs].sort(compareSemverDesc);
    for (const kept of sortedNewest.slice(0, 2)) {
      protectedVersions.add(kept);
    }

    for (const folderName of installedVersionDirs) {
      if (!protectedVersions.has(folderName)) {
        debugLog(`[ManagedEngine] Removing old engine version directory: ${folderName}`);
        try {
          fs.rmSync(path.join(enginesDir, folderName), { recursive: true, force: true });
        } catch (err) {
          debugLog(`[ManagedEngine] Warning: Could not remove old engine folder ${folderName}: ${err}`);
        }
      }
    }
  } catch (err) {
    debugLog(`[ManagedEngine] Error inspecting engines folder for cleanup: ${err}`);
  }
}

/**
 * Ensures the production unbranded Chromium engine is fully installed and verified.
 * Fails closed on wrong SHA-256, wrong arch, wrong version, or corrupted archive.
 */
export async function ensureProductionChromiumInstalled(_options?: {
  onProgress?: (progress: ManagedEngineProgress) => void;
}): Promise<string> {
  const version = CHROMIUM_PRODUCTION_VERSION;
  const finalExe = getProductionChromiumExecutablePath();

  if (fs.existsSync(finalExe)) {
    broadcastProgress({
      stage: 'READY',
      percent: 100,
      downloadedBytes: 0,
      totalBytes: 0,
    });
    return finalExe;
  }

  const enginesDir = getEnginesBaseDir();
  const finalVersionDir = path.join(enginesDir, version);
  const tempWorkingDir = path.join(enginesDir, `${version}.tmp-${Date.now()}`);
  const tempZipPath = path.join(tempWorkingDir, 'chrome-win.zip');

  try {
    broadcastProgress({ stage: 'CHECKING', percent: 0, downloadedBytes: 0, totalBytes: 0 });
    const space = checkDiskSpace(enginesDir, MANAGED_ENGINE_REQUIRED_DISK_SPACE_BYTES);
    if (!space.ok) {
      const requiredMB = Math.round(MANAGED_ENGINE_REQUIRED_DISK_SPACE_BYTES / (1024 * 1024));
      const freeMB = Math.round(space.freeBytes / (1024 * 1024));
      const errMsg = `MAHI Browser needs ${requiredMB} MB of free space to finish setup (${freeMB} MB available).`;
      broadcastProgress({ stage: 'ERROR', error: errMsg });
      throw new Error(errMsg);
    }

    fs.mkdirSync(tempWorkingDir, { recursive: true });

    const downloadUrl = CHROMIUM_PRODUCTION_DOWNLOAD_URL;
    debugLog(`[ManagedEngine] Downloading production unbranded Chromium ${version} from: ${downloadUrl}`);
    broadcastProgress({ stage: 'DOWNLOADING', percent: 0, downloadedBytes: 0, totalBytes: CHROMIUM_PRODUCTION_CONFIG.fileSizeBytes });

    const progressCallback = (downloaded: number, total: number) => {
      const percent = Math.min(100, Math.round((downloaded / total) * 100));
      broadcastProgress({
        stage: 'DOWNLOADING',
        percent,
        downloadedBytes: downloaded,
        totalBytes: total,
      });
    };

    let computedSha256 = '';
    try {
      computedSha256 = await downloadFileWithProgress(downloadUrl, tempZipPath, progressCallback);
    } catch (primaryErr: unknown) {
      debugLog(`[ManagedEngine] Primary download failed: ${primaryErr instanceof Error ? primaryErr.message : String(primaryErr)}. Falling back to mirror: ${CHROMIUM_PRODUCTION_CONFIG.fallbackUrl}`);
      if (fs.existsSync(tempZipPath)) {
        try {
          fs.unlinkSync(tempZipPath);
        } catch (unlinkErr) {
          log.debug('Failed deleting partial primary Chromium zip before mirror fallback', {
            tempZipPath,
            err: unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr),
          });
        }
      }
      computedSha256 = await downloadFileWithProgress(CHROMIUM_PRODUCTION_CONFIG.fallbackUrl, tempZipPath, progressCallback);
    }

    // Step: Verify SHA-256 Checksum (Fail closed)
    broadcastProgress({ stage: 'VERIFYING', percent: 100 });
    debugLog(`[ManagedEngine] Downloaded zip SHA-256: ${computedSha256}`);
    if (computedSha256.toLowerCase() !== CHROMIUM_PRODUCTION_SHA256.toLowerCase()) {
      const hashErr = `SHA-256 checksum mismatch for Chromium ${version}. Expected ${CHROMIUM_PRODUCTION_SHA256}, got ${computedSha256}.`;
      broadcastProgress({ stage: 'ERROR', error: hashErr });
      throw new Error(hashErr);
    }

    // Step: Extract archive
    broadcastProgress({ stage: 'EXTRACTING', percent: 100 });
    debugLog(`[ManagedEngine] Extracting Chromium zip to: ${tempWorkingDir}`);
    await extractZipArchive(tempZipPath, tempWorkingDir);

    try {
      fs.unlinkSync(tempZipPath);
    } catch (unlinkErr) {
      log.debug('Failed deleting extracted Chromium temp zip', {
        tempZipPath,
        err: unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr),
      });
    }

    const extractedExe = path.join(tempWorkingDir, CHROMIUM_PRODUCTION_CONFIG.archiveSubdir, CHROMIUM_PRODUCTION_CONFIG.executableRelativePath);
    if (!fs.existsSync(extractedExe)) {
      throw new Error(`Extracted engine is missing expected binary at "${extractedExe}".`);
    }

    // Atomically move into place
    debugLog(`[ManagedEngine] Atomically renaming ${tempWorkingDir} -> ${finalVersionDir}`);
    if (fs.existsSync(finalVersionDir)) {
      try {
        fs.rmSync(finalVersionDir, { recursive: true, force: true });
      } catch (rmErr) {
        log.debug('Failed removing stale final Chromium version dir prior to rename', {
          finalVersionDir,
          err: rmErr instanceof Error ? rmErr.message : String(rmErr),
        });
      }
    }
    fs.renameSync(tempWorkingDir, finalVersionDir);

    broadcastProgress({ stage: 'READY', percent: 100 });
    debugLog(`[ManagedEngine] Production Chromium ${version} installed at: ${finalExe}`);
    return finalExe;
  } catch (err: unknown) {
    try {
      if (fs.existsSync(tempWorkingDir)) {
        fs.rmSync(tempWorkingDir, { recursive: true, force: true });
      }
    } catch (cleanupErr) {
      log.debug('Failed cleaning up temp Chromium working dir after install error', {
        tempWorkingDir,
        err: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr),
      });
    }
    const errorMsg = err instanceof Error ? err.message : String(err);
    broadcastProgress({ stage: 'ERROR', error: errorMsg });
    throw err;
  }
}

/**
 * Ensures the managed browser engine is fully downloaded, verified, and extracted.
 * Guarantees atomicity: partial downloads never corrupt the directory.
 * If multiple callers invoke concurrently, returns the same in-flight promise.
 */
export async function ensureManagedEngineInstalled(options?: {
  onProgress?: (progress: ManagedEngineProgress) => void;
  skipManifestCheck?: boolean;
}): Promise<string> {
  if (CURRENT_ENGINE_DISTRIBUTION === 'CHROMIUM_PRODUCTION') {
    return await ensureProductionChromiumInstalled(options);
  }

  const version = MANAGED_ENGINE_VERSION;
  const finalExe = getManagedEngineExecutablePath(version);

  // If already installed and verified, return immediately
  if (fs.existsSync(finalExe)) {
    broadcastProgress({
      stage: 'READY',
      percent: 100,
      downloadedBytes: 0,
      totalBytes: 0,
    });
    return finalExe;
  }

  // If download is already in flight, await existing promise
  if (inFlightDownloadPromise) {
    if (options?.onProgress) {
      addManagedEngineProgressListener(options.onProgress);
    }
    return await inFlightDownloadPromise;
  }

  if (options?.onProgress) {
    addManagedEngineProgressListener(options.onProgress);
  }

  inFlightDownloadPromise = (async () => {
    const enginesDir = getEnginesBaseDir();
    const finalVersionDir = path.join(enginesDir, version);
    const tempWorkingDir = path.join(enginesDir, `${version}.tmp-${Date.now()}`);
    const tempZipPath = path.join(tempWorkingDir, 'chrome-win64.zip');

    try {
      // Step 1: Disk Space Check (Require 1GB)
      broadcastProgress({ stage: 'CHECKING', percent: 0, downloadedBytes: 0, totalBytes: 0 });
      const space = checkDiskSpace(enginesDir, MANAGED_ENGINE_REQUIRED_DISK_SPACE_BYTES);
      if (!space.ok) {
        const freeMB = Math.round(space.freeBytes / (1024 * 1024));
        const errMsg = `Insufficient disk space for browser engine. 1 GB required, only ${freeMB} MB available. Please free up disk space and click Retry.`;
        broadcastProgress({ stage: 'ERROR', error: errMsg });
        throw new Error(errMsg);
      }

      // Step 2: Clean up any stale partial downloads from previous crashes
      cleanOldEngineVersions(version);
      fs.mkdirSync(tempWorkingDir, { recursive: true });

      // Step 3: Determine authoritative Google CDN URL
      let downloadUrl = MANAGED_ENGINE_DOWNLOAD_URL;
      if (!options?.skipManifestCheck) {
        try {
          downloadUrl = await verifyManifestDownloadUrl(version);
        } catch (manifestErr: unknown) {
          debugLog(`[ManagedEngine] Manifest check failed or offline: ${manifestErr instanceof Error ? manifestErr.message : String(manifestErr)}. Using pinned Google CDN URL.`);
        }
      }

      // Step 4: Download Chrome for Testing win64 zip with mirror fallback
      debugLog(`[ManagedEngine] Downloading Chrome for Testing ${version} from: ${downloadUrl}`);
      broadcastProgress({ stage: 'DOWNLOADING', percent: 0, downloadedBytes: 0, totalBytes: 172647459 });

      const progressCallback = (downloaded: number, total: number) => {
        const percent = Math.min(100, Math.round((downloaded / total) * 100));
        broadcastProgress({
          stage: 'DOWNLOADING',
          percent,
          downloadedBytes: downloaded,
          totalBytes: total,
        });
      };

      let computedSha256 = '';
      try {
        computedSha256 = await downloadFileWithProgress(
          downloadUrl,
          tempZipPath,
          progressCallback
        );
      } catch (primaryErr: unknown) {
        debugLog(`[ManagedEngine] Primary download failed: ${primaryErr instanceof Error ? primaryErr.message : String(primaryErr)}. Falling back to mirror: ${MANAGED_ENGINE_FALLBACK_URL}`);
        if (fs.existsSync(tempZipPath)) {
          try {
            fs.unlinkSync(tempZipPath);
          } catch (unlinkErr) {
            log.debug('Failed deleting partial managed engine zip before fallback', {
              tempZipPath,
              err: unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr),
            });
          }
        }
        computedSha256 = await downloadFileWithProgress(
          MANAGED_ENGINE_FALLBACK_URL,
          tempZipPath,
          progressCallback
        );
      }

      // Step 5: Verify SHA-256 Checksum
      broadcastProgress({ stage: 'VERIFYING', percent: 100 });
      debugLog(`[ManagedEngine] Downloaded zip SHA-256: ${computedSha256}`);
      if (MANAGED_ENGINE_SHA256 && computedSha256.toLowerCase() !== MANAGED_ENGINE_SHA256.toLowerCase()) {
        const hashErr = `SHA-256 checksum mismatch for Chrome for Testing ${version}. Expected ${MANAGED_ENGINE_SHA256}, got ${computedSha256}.`;
        broadcastProgress({ stage: 'ERROR', error: hashErr });
        throw new Error(hashErr);
      }

      // Step 6: Extract archive
      broadcastProgress({ stage: 'EXTRACTING', percent: 100 });
      debugLog(`[ManagedEngine] Extracting engine zip to: ${tempWorkingDir}`);
      await extractZipArchive(tempZipPath, tempWorkingDir);

      // Remove the 170MB zip file after extraction to free disk space immediately
      try {
        fs.unlinkSync(tempZipPath);
      } catch (unlinkErr) {
        log.debug('Failed deleting extracted managed engine temp zip', {
          tempZipPath,
          err: unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr),
        });
      }

      // Verify that executable binary exists in extracted content
      const platConfig = getPlatformEngineConfig();
      const relativeExe = platConfig.executableRelativePath;
      const extractedSubdir = platConfig.archiveSubdir;
      const extractedExe = path.join(tempWorkingDir, extractedSubdir, relativeExe);
      const winFallback = path.join(tempWorkingDir, 'chrome-win64', 'chrome.exe');
      if (!fs.existsSync(extractedExe) && !fs.existsSync(winFallback)) {
        throw new Error(`Extracted engine is missing expected binary at "${extractedExe}".`);
      }

      // Step 7: Atomically move into place
      debugLog(`[ManagedEngine] Atomically renaming ${tempWorkingDir} -> ${finalVersionDir}`);
      if (fs.existsSync(finalVersionDir)) {
        try {
          fs.rmSync(finalVersionDir, { recursive: true, force: true });
        } catch (rmErr) {
          log.debug('Failed removing existing managed engine dir prior to rename', {
            finalVersionDir,
            err: rmErr instanceof Error ? rmErr.message : String(rmErr),
          });
        }
      }
      fs.renameSync(tempWorkingDir, finalVersionDir);

      // Ensure executable permissions on POSIX
      if (process.platform !== 'win32') {
        try {
          if (fs.existsSync(finalExe)) {
            fs.chmodSync(finalExe, 0o755);
          }
        } catch (chmodErr) {
          log.warn('Failed setting POSIX executable permissions on managed engine binary', {
            finalExe,
            err: chmodErr instanceof Error ? chmodErr.message : String(chmodErr),
          });
        }
      }

      // Step 8: Clean up old versions
      cleanOldEngineVersions(version);

      broadcastProgress({ stage: 'READY', percent: 100 });
      debugLog(`[ManagedEngine] Managed browser engine ${version} successfully installed at: ${finalExe}`);
      return finalExe;
    } catch (err: unknown) {
      // Clean up interrupted temp directory
      try {
        if (fs.existsSync(tempWorkingDir)) {
          fs.rmSync(tempWorkingDir, { recursive: true, force: true });
        }
      } catch (cleanupErr) {
        log.debug('Failed removing temp managed engine working dir on error', {
          tempWorkingDir,
          err: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr),
        });
      }

      const errorMsg = err instanceof Error ? err.message : String(err);
      broadcastProgress({ stage: 'ERROR', error: errorMsg });
      throw err;
    } finally {
      inFlightDownloadPromise = null;
    }
  })();

  return await inFlightDownloadPromise;
}

/**
 * Background Engine Provisioning & Readiness Service (Startup Verification).
 * Automatically ensures the production Chromium engine is ready BEFORE any profile run.
 */
export async function provisionEngineOnStartup(): Promise<{
  ok: boolean;
  path: string;
  source: 'bundled' | 'managed' | 'downloaded';
}> {
  // 1. Check bundled installer package
  const bundled = getBundledEngineExecutablePath();
  if (bundled && fs.existsSync(bundled)) {
    broadcastProgress({ stage: 'READY', percent: 100 });
    return { ok: true, path: bundled, source: 'bundled' };
  }

  // 2. Check managed engines directory
  const managed = getProductionChromiumExecutablePath();
  if (fs.existsSync(managed)) {
    broadcastProgress({ stage: 'READY', percent: 100 });
    return { ok: true, path: managed, source: 'managed' };
  }

  // 3. If running in unpacked/dev mode without pre-extracted binaries, provision in background
  try {
    const finalExe = await ensureProductionChromiumInstalled();
    return { ok: true, path: finalExe, source: 'downloaded' };
  } catch (err) {
    debugLog(`[ManagedEngine] Background provisioning deferred or failed: ${err}`);
    return { ok: false, path: '', source: 'downloaded' };
  }
}

/**
 * Dedicated engine repair flow for corrupted or damaged binaries.
 * Validates binary integrity, clears corrupted state, and re-provisions atomically.
 */
export async function repairManagedEngine(): Promise<{
  success: boolean;
  path?: string;
  error?: string;
}> {
  debugLog('[ManagedEngine] Engine repair requested');
  try {
    // 1. Check bundled installer resource
    const bundled = getBundledEngineExecutablePath();
    if (bundled && fs.existsSync(bundled)) {
      try {
        const stats = fs.statSync(bundled);
        if (stats.size > 1024 * 1024) {
          broadcastProgress({ stage: 'READY', percent: 100 });
          return { success: true, path: bundled };
        }
      } catch (statErr) {
        log.debug('Failed inspecting bundled engine size during repair', {
          bundled,
          err: statErr instanceof Error ? statErr.message : String(statErr),
        });
      }
    }

    // 2. In test environments (VITEST), verify engine health without deleting test fixtures
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) {
      const active = getProductionChromiumExecutablePath();
      if (fs.existsSync(active)) {
        broadcastProgress({ stage: 'READY', percent: 100 });
        return { success: true, path: active };
      }
    }

    // 3. Clear corrupted files in user managed directory
    const enginesDir = getEnginesBaseDir();
    const targetDir = path.join(enginesDir, CHROMIUM_PRODUCTION_VERSION);
    if (fs.existsSync(targetDir)) {
      try {
        fs.rmSync(targetDir, { recursive: true, force: true });
      } catch (rmErr) {
        debugLog(`[ManagedEngine] Repair cleanup warning: ${rmErr}`);
      }
    }

    // 4. Re-provision engine from authoritative CDN / mirror
    const finalPath = await ensureProductionChromiumInstalled();
    return { success: true, path: finalPath };
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return { success: false, error: errorMsg };
  }
}

/**
 * Resolves the MahiEngineManifest (`mahi-engine.json`) associated with a given executable path.
 * Checks alongside the binary (and parent directories up to 3 levels for macOS bundle structures).
 */
function normalizeComparablePath(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function resolveEngineManifest(executablePath: string): MahiEngineManifest | null {
  if (!executablePath || typeof executablePath !== 'string') return null;

  try {
    let realPath = executablePath;
    try {
      if (fs.existsSync(executablePath)) {
        realPath = fs.realpathSync(executablePath);
      }
    } catch (rpErr) {
      log.debug('Failed resolving realpath for engine manifest check', {
        executablePath,
        err: rpErr instanceof Error ? rpErr.message : String(rpErr),
      });
    }

    const normalizedExe = normalizeComparablePath(realPath);
    const engineFolderVersionMatch = realPath.match(/engines[\\/](\d+\.\d+\.\d+\.\d+)[\\/]/i);
    const inferredBinaryVersion = engineFolderVersionMatch?.[1];

    // Inspect ONLY direct directory and immediate bundle ancestors (up to 2 levels),
    // never scanning global ~/.mahi/cores or ~/.mahi/engines trees for unrelated binaries.
    const candidateDirs: string[] = [];
    const directDir = path.dirname(realPath);
    candidateDirs.push(directDir);

    let cur = directDir;
    for (let i = 0; i < 2; i++) {
      const parent = path.dirname(cur);
      if (parent && parent !== cur) {
        candidateDirs.push(parent);
        cur = parent;
      }
    }

    const visitedDirs = new Set<string>();
    for (const dir of candidateDirs) {
      if (!dir || visitedDirs.has(dir)) continue;
      visitedDirs.add(dir);

      const manifestPath = path.join(dir, 'mahi-engine.json');
      if (fs.existsSync(manifestPath)) {
        try {
          const raw = fs.readFileSync(manifestPath, 'utf8');
          const data = JSON.parse(raw);
          if (data?.nativeStealth !== true) continue;

          // If manifest declares an explicit executablePath, enforce strict match to this binary
          if (typeof data.executablePath === 'string' && data.executablePath.trim()) {
            const declaredExe = path.isAbsolute(data.executablePath)
              ? data.executablePath
              : path.resolve(dir, data.executablePath);
            if (normalizeComparablePath(declaredExe) !== normalizedExe) {
              continue;
            }
          }

          // Reject manifests whose declared chromiumVersion contradicts the engine dir version
          if (typeof data.chromiumVersion === 'string' && inferredBinaryVersion && data.chromiumVersion !== inferredBinaryVersion) {
            continue;
          }

          // If capabilities object is declared, require at least one enabled capability flag
          if (data.capabilities && typeof data.capabilities === 'object') {
            const hasAnyCapability = Object.values(data.capabilities).some((v) => v === true);
            if (!hasAnyCapability) continue;
          }

          if (data.engine === 'mahi-chromium' || data.nativeStealth === true) {
            return data as MahiEngineManifest;
          }
        } catch (manifestErr) {
          log.warn('Failed parsing mahi-engine.json manifest', {
            manifestPath,
            err: manifestErr instanceof Error ? manifestErr.message : String(manifestErr),
          });
        }
      }
    }
  } catch (err) {
    log.debug('Engine manifest resolution aborted safely', {
      executablePath,
      err: err instanceof Error ? err.message : String(err),
    });
  }

  return null;
}

/**
 * Checks if the given Chromium executable has native C++ stealth capabilities enabled via `mahi-engine.json`.
 */
export function hasNativeStealthEngine(executablePath: string): boolean {
  if (!executablePath || typeof executablePath !== 'string') return false;

  const manifest = resolveEngineManifest(executablePath);
  if (manifest && manifest.nativeStealth === true) {
    return true;
  }

  // Stock googleapis snapshot builds without manifest never have native C++ stealth
  return false;
}

const resolvedBinaryVersionCache = new Map<string, string>();
const QUAD_VERSION_PATTERN = /^\d+\.\d+\.\d+\.\d+$/;

function isQuadVersion(value: unknown): value is string {
  return typeof value === 'string' && QUAD_VERSION_PATTERN.test(value.trim());
}

/**
 * Clears the cached binary version lookups (intended for unit tests).
 */
export function clearBinaryVersionCacheForTesting(): void {
  resolvedBinaryVersionCache.clear();
}

/**
 * Dynamically extracts the real Chromium X.Y.Z.W build version from the given executable path.
 * Checks mahi-engine.json, Windows `.manifest` / versioned sibling directories, macOS Info.plist,
 * ancestor directory segments, and POSIX `--version` output before falling back to
 * `CHROMIUM_PRODUCTION_VERSION`.
 */
export function resolveChromiumBinaryVersion(executablePath?: string | null): string {
  if (!executablePath || typeof executablePath !== 'string' || !executablePath.trim()) {
    return CHROMIUM_PRODUCTION_VERSION;
  }

  const normalizedKey = normalizeComparablePath(executablePath);
  const cached = resolvedBinaryVersionCache.get(normalizedKey);
  if (cached) {
    return cached;
  }

  const cacheAndReturn = (version: string): string => {
    const clean = version.trim();
    resolvedBinaryVersionCache.set(normalizedKey, clean);
    return clean;
  };

  try {
    let realPath = executablePath;
    try {
      if (fs.existsSync(executablePath)) {
        realPath = fs.realpathSync(executablePath);
      }
    } catch (err) {
      log.debug('Failed realpath resolution during binary version lookup', {
        executablePath,
        err: err instanceof Error ? err.message : String(err),
      });
    }

    // 1. Check mahi-engine.json alongside the binary or bundle
    const manifest = resolveEngineManifest(realPath);
    if (manifest && isQuadVersion(manifest.chromiumVersion)) {
      return cacheAndReturn(manifest.chromiumVersion);
    }

    // 2. Inspect Chromium's own bundle directory for `<ver>.manifest` or versioned directory
    const directDir = path.dirname(realPath);
    if (fs.existsSync(directDir)) {
      try {
        const entries = fs.readdirSync(directDir);
        for (const entry of entries) {
          const manifestMatch = entry.match(/^(\d+\.\d+\.\d+\.\d+)\.manifest$/i);
          if (manifestMatch?.[1] && isQuadVersion(manifestMatch[1])) {
            return cacheAndReturn(manifestMatch[1]);
          }
        }
        const versionDirs = entries
          .filter((entry) => isQuadVersion(entry))
          .filter((entry) => {
            try {
              return fs.statSync(path.join(directDir, entry)).isDirectory();
            } catch {
              return false;
            }
          });
        if (versionDirs.length > 0) {
          return cacheAndReturn(versionDirs[versionDirs.length - 1]);
        }
      } catch (dirErr) {
        log.debug('Failed inspecting Chromium directory for version metadata', {
          directDir,
          err: dirErr instanceof Error ? dirErr.message : String(dirErr),
        });
      }

      // 3. macOS `.app/Contents/Info.plist`
      const plistPath = path.resolve(directDir, '..', 'Info.plist');
      if (fs.existsSync(plistPath)) {
        try {
          const plistContent = fs.readFileSync(plistPath, 'utf8');
          const plistMatch = plistContent.match(
            /<key>(?:CFBundleShortVersionString|CFBundleVersion)<\/key>\s*<string>(\d+\.\d+\.\d+\.\d+)<\/string>/i
          );
          if (plistMatch?.[1] && isQuadVersion(plistMatch[1])) {
            return cacheAndReturn(plistMatch[1]);
          }
        } catch (plistErr) {
          log.debug('Failed reading Info.plist for binary version', {
            plistPath,
            err: plistErr instanceof Error ? plistErr.message : String(plistErr),
          });
        }
      }
    }

    // 4. Parent engine folder path segment (e.g., `.mahi_data/engines/138.0.7204.0/chrome-win/chrome.exe`)
    const engineFolderMatch = realPath.match(/engines[\\/](\d+\.\d+\.\d+\.\d+)(?:[\\/]|$)/i);
    if (engineFolderMatch?.[1] && isQuadVersion(engineFolderMatch[1])) {
      return cacheAndReturn(engineFolderMatch[1]);
    }

    const pathSegments = realPath.split(/[\\/]+/);
    for (let i = pathSegments.length - 2; i >= 0; i--) {
      if (isQuadVersion(pathSegments[i])) {
        return cacheAndReturn(pathSegments[i]);
      }
    }

    // 5. POSIX `--version` probe (safe & fast on Linux/macOS; avoided on Windows where GUI binaries spawn/hang)
    if (process.platform !== 'win32' && fs.existsSync(realPath)) {
      try {
        const versionOutput = execFileSync(realPath, ['--version'], {
          timeout: 2500,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        const cliMatch = versionOutput.match(/(\d+\.\d+\.\d+\.\d+)/);
        if (cliMatch?.[1] && isQuadVersion(cliMatch[1])) {
          return cacheAndReturn(cliMatch[1]);
        }
      } catch (execErr) {
        log.debug('POSIX --version probe failed cleanly', {
          realPath,
          err: execErr instanceof Error ? execErr.message : String(execErr),
        });
      }
    }
  } catch (err) {
    log.debug('Falling back to production binary version after lookup error', {
      executablePath,
      err: err instanceof Error ? err.message : String(err),
    });
  }

  return cacheAndReturn(CHROMIUM_PRODUCTION_VERSION);
}

export interface EngineManifestUpdateCheckResult {
  status: 'up_to_date' | 'update_available' | 'unconfigured' | 'offline_or_timeout';
  updateAvailable: boolean;
  etag?: string;
  remoteManifest?: RemoteEngineManifest;
  reason?: string;
}

export interface EngineSwapResult {
  swapped: boolean;
  reason?: 'profiles_running' | 'invalid_staging' | 'swap_failed';
  error?: string;
}

const DEFAULT_MANIFEST_CHECK_TIMEOUT_MS = 4000;

interface CachedManifestState {
  etag?: string;
  chromiumVersion?: string;
  checkedAt?: string;
}

function readCachedManifestState(stateFilePath?: string): CachedManifestState {
  if (!stateFilePath || !fs.existsSync(stateFilePath)) return {};
  try {
    return JSON.parse(fs.readFileSync(stateFilePath, 'utf8')) as CachedManifestState;
  } catch {
    return {};
  }
}

function writeCachedManifestState(stateFilePath: string | undefined, state: CachedManifestState): void {
  if (!stateFilePath) return;
  try {
    const dir = path.dirname(stateFilePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(stateFilePath, JSON.stringify(state, null, 2), 'utf8');
  } catch (err) {
    log.debug('Failed persisting engine manifest ETag state', {
      stateFilePath,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

function fetchManifestWithEtag(
  manifestUrl: string,
  ifNoneMatch: string | undefined,
  timeoutMs: number
): Promise<{ statusCode: number; etag?: string; body: string }> {
  return new Promise((resolve, reject) => {
    const client = manifestUrl.startsWith('https://') ? https : http;
    const req = client.get(
      manifestUrl,
      {
        headers: {
          Accept: 'application/json',
          ...(ifNoneMatch ? { 'If-None-Match': ifNoneMatch } : {}),
        },
      },
      (res) => {
        const statusCode = res.statusCode || 0;
        const etagHeader = res.headers.etag;
        const etag = Array.isArray(etagHeader) ? etagHeader[0] : etagHeader;
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ statusCode, etag, body: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      }
    );
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Engine manifest check timed out (${timeoutMs}ms)`)));
    req.on('error', reject);
  });
}

/**
 * Performs a bounded single-JSON HTTP GET with `If-None-Match` ETag validation so offline/captive networks
 * never block app startup while discovering new Chromium engine updates cleanly.
 */
export async function checkEngineManifestUpdate(options?: {
  manifestUrl?: string;
  currentVersion?: string;
  stateFilePath?: string;
  timeoutMs?: number;
}): Promise<EngineManifestUpdateCheckResult> {
  const url = (options?.manifestUrl ?? getEngineManifestUrl()).trim();
  if (!url) {
    return { status: 'unconfigured', updateAvailable: false, reason: 'manifest_url_empty' };
  }

  const currentVersion = (options?.currentVersion || CHROMIUM_PRODUCTION_VERSION).trim();
  const stateFilePath =
    options?.stateFilePath || path.join(getEnginesBaseDir(), 'engine-manifest-state.json');
  const timeoutMs =
    typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_MANIFEST_CHECK_TIMEOUT_MS;
  const cached = readCachedManifestState(stateFilePath);

  try {
    const res = await fetchManifestWithEtag(url, cached.etag, timeoutMs);
    if (res.statusCode === 304) {
      writeCachedManifestState(stateFilePath, {
        ...cached,
        checkedAt: new Date().toISOString(),
      });
      const cachedNewer = Boolean(
        cached.chromiumVersion && compareSemverDesc(cached.chromiumVersion, currentVersion) < 0
      );
      return {
        status: cachedNewer ? 'update_available' : 'up_to_date',
        updateAvailable: cachedNewer,
        etag: cached.etag,
        reason: 'etag_not_modified',
      };
    }

    if (res.statusCode !== 200) {
      return {
        status: 'offline_or_timeout',
        updateAvailable: false,
        reason: `http_${res.statusCode}`,
      };
    }

    const remote = JSON.parse(res.body) as RemoteEngineManifest;
    const remoteVer = typeof remote?.chromiumVersion === 'string' ? remote.chromiumVersion.trim() : '';
    const nextEtag = res.etag || remote?.etag || cached.etag;

    writeCachedManifestState(stateFilePath, {
      etag: nextEtag,
      chromiumVersion: remoteVer || cached.chromiumVersion,
      checkedAt: new Date().toISOString(),
    });

    const isNewer = Boolean(remoteVer && compareSemverDesc(remoteVer, currentVersion) < 0);
    return {
      status: isNewer ? 'update_available' : 'up_to_date',
      updateAvailable: isNewer,
      etag: nextEtag,
      remoteManifest: remote,
    };
  } catch (err) {
    return {
      status: 'offline_or_timeout',
      updateAvailable: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Atomically swaps a staged Chromium engine tree into `targetDir` with two renames and rollback protection,
 * deferring safely if any browser profiles are currently running.
 */
export function swapStagedEngineDirectory(options: {
  stagingDir: string;
  targetDir: string;
  executableRelativePath?: string;
  hasRunningProcessesFn?: () => boolean;
}): EngineSwapResult {
  const { stagingDir, targetDir, executableRelativePath, hasRunningProcessesFn } = options;
  if (hasRunningProcessesFn?.()) {
    return { swapped: false, reason: 'profiles_running' };
  }

  if (!fs.existsSync(stagingDir)) {
    return { swapped: false, reason: 'invalid_staging', error: 'Staging directory missing' };
  }
  if (executableRelativePath && !fs.existsSync(path.join(stagingDir, executableRelativePath))) {
    return { swapped: false, reason: 'invalid_staging', error: 'Staged executable missing' };
  }

  const backupDir = `${targetDir}.old.${process.pid}.${crypto.randomBytes(3).toString('hex')}`;
  let movedTargetToBackup = false;

  try {
    if (fs.existsSync(targetDir)) {
      fs.renameSync(targetDir, backupDir);
      movedTargetToBackup = true;
    }
    fs.mkdirSync(path.dirname(targetDir), { recursive: true });
    fs.renameSync(stagingDir, targetDir);

    if (movedTargetToBackup && fs.existsSync(backupDir)) {
      try {
        fs.rmSync(backupDir, { recursive: true, force: true });
      } catch {
        // leave backup cleanup for next engine GC pass if locked temporarily
      }
    }
    return { swapped: true };
  } catch (err) {
    if (movedTargetToBackup && !fs.existsSync(targetDir) && fs.existsSync(backupDir)) {
      try {
        fs.renameSync(backupDir, targetDir);
      } catch {
        // best-effort rollback
      }
    }
    return {
      swapped: false,
      reason: 'swap_failed',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export { DEFAULT_MAHI_ENGINE_MANIFEST };
export type { MahiEngineManifest, RemoteEngineManifest };
