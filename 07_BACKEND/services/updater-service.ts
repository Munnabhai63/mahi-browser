import { app, BrowserWindow } from '../../08_SECURITY/electron-bridge.js';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import type {
  UpdateState,
  UpdateChannel,
  UpdateProgress,
  UpdateStatusEvent,
  UpdateConfig,
  UpdateInstallOptions,
  UpdateInstallResult,
  UpdateReleaseFile,
  UpdateReleaseManifest,
} from '../../10_CONFIG/shared/types/updater.js';
import { logActivity } from './audit-service.js';
import {
  compareSemVer,
  isValidTransition,
  validateUpdateManifest,
  verifyFileIntegrity,
} from './updater-validator.js';
import { getActiveUpdateProvider } from './updater-provider.js';
import { processManager } from '../../02_BROWSER/process-manager.js';
import { flushDatabaseToDisk } from '../../06_DATABASE/connection.js';
import { getWritableUserDataDir } from '../utils/runtime-paths.js';
import { APP_VERSION } from '../../10_CONFIG/shared/version.js';
import { getDefaultUpdateFeedUrl, getSiteConfig } from '../../10_CONFIG/shared/site-config.js';
import { createLogger } from '../utils/logger.js';
const log = createLogger('updater-service');

function safeLogActivity(level: 'INFO' | 'WARNING' | 'ERROR', action: string, details: string) {
  try {
    logActivity('SYSTEM', level, action, details);
  } catch (err) {
    log.debug('Updater audit log skipped', {
      action,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

export const DEFAULT_UPDATE_FEED_URL = getDefaultUpdateFeedUrl();
export const UPDATE_FEED_URL = DEFAULT_UPDATE_FEED_URL;
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours

function getAllowedUpdateFeedHosts(): string[] {
  const hosts = new Set<string>(['mahibrowser.com', 'www.mahibrowser.com']);
  try {
    const parsedSite = new URL(getSiteConfig({ productionFallback: true }).websiteUrl);
    if (parsedSite.protocol === 'https:') {
      hosts.add(parsedSite.hostname.toLowerCase());
    }
    const parsedFeed = new URL(getDefaultUpdateFeedUrl());
    if (parsedFeed.protocol === 'https:') {
      hosts.add(parsedFeed.hostname.toLowerCase());
    }
  } catch (err) {
    // Keep canonical hosts if env feed/website URL is malformed
    log.debug('Allowed update feed URL parse fell back to defaults', {
      err: err instanceof Error ? err.message : String(err),
    });
  }
  return Array.from(hosts);
}

/**
 * Maps raw Node/Electron/HTTP errors into concise, non-technical messages suitable
 * for desktop UI banners while leaving full diagnostics inside server/local logs.
 */
export function formatFriendlyUpdaterError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  const normalized = raw.trim();
  if (!normalized) {
    return 'Unable to check for updates right now. Please try again later.';
  }

  if (
    /checksum mismatch|corrupted or tampered|integrity verification failed|size mismatch/i.test(normalized)
  ) {
    return normalized.includes('Corrupted or tampered')
      ? normalized
      : 'Update package verification failed due to a checksum mismatch. Please retry.';
  }

  if (
    /enotfound|eai_again|econnrefused|econnreset|etimedout|ehostunreach|enetunreach|err_internet_disconnected|err_name_not_resolved|err_network_changed|network failure|timed out|socket hang up/i.test(
      normalized
    )
  ) {
    return 'Unable to reach the update server. Check your internet connection and try again.';
  }

  if (
    /http(?:\s+status:?)?\s*404\b|cannot find latest|404 not found|latest-mac\.yml|latest-linux\.yml|latest-beta\.json/i.test(
      normalized
    )
  ) {
    return 'No update manifest is currently published for this channel or platform (HTTP 404). Please try again later.';
  }

  const httpMatch = normalized.match(/HTTP(?:\s+Status:?)?\s*(\d{3})/i);
  if (httpMatch?.[1]) {
    return `Update server returned an unexpected response (HTTP ${httpMatch[1]}). Please try again later.`;
  }

  if (/signature|codesign|publisher|not signed|untrusted/i.test(normalized)) {
    return 'Update digital signature verification failed. Please download the latest installer from mahibrowser.com.';
  }

  if (/parse update manifest|unexpected token|valid json|manifest contains no|missing valid release artifact/i.test(normalized)) {
    return 'Received an invalid update manifest from the server. Please try again later.';
  }

  return 'Unable to check or prepare updates right now. Please try again later.';
}

/**
 * Any feed URL that is not https on the allowed hosts collapses to the production
 * default. This defends against a stale localhost port written by a test run, a
 * tampered updater_config.json, and a compromised renderer.
 */
export function sanitizeFeedUrl(input: unknown): string {
  const defaultFeed = getDefaultUpdateFeedUrl();
  try {
    if (typeof input !== 'string' || !input.trim()) return defaultFeed;
    const u = new URL(input.trim());
    if (u.protocol !== 'https:') return defaultFeed;
    if (!getAllowedUpdateFeedHosts().includes(u.hostname.toLowerCase())) return defaultFeed;
    const s = u.toString();
    return s.endsWith('/') ? s : `${s}/`;
  } catch {
    return defaultFeed;
  }
}

export { compareSemVer, isValidTransition };
export type UpdaterState = UpdateState;

function getConfigPath(): string {
  return path.join(getWritableUserDataDir(), 'updater_config.json');
}

export function loadUpdateConfig(): UpdateConfig {
  try {
    const configPath = getConfigPath();
    if (fs.existsSync(configPath)) {
      const data = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      return {
        channel: data.channel === 'BETA' ? 'BETA' : 'STABLE',
        autoCheck: data.autoCheck !== false,
        autoDownload: data.autoDownload !== false,
        notifyBeforeRestart: data.notifyBeforeRestart !== false,
        feedUrl: sanitizeFeedUrl(data.feedUrl),
        lastCheckedAt: data.lastCheckedAt,
      };
    }
  } catch (err) {
    log.warn('Failed reading updater_config.json; using defaults', {
      err: err instanceof Error ? err.message : String(err),
    });
  }

  return {
    channel: 'STABLE',
    autoCheck: true,
    autoDownload: true,
    notifyBeforeRestart: true,
    feedUrl: getDefaultUpdateFeedUrl(),
  };
}

export function saveUpdateConfig(config: UpdateConfig): void {
  try {
    const configPath = getConfigPath();
    const dir = path.dirname(configPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
  } catch (err) {
    log.error('[UpdaterService] Failed to save config:', err);
  }
}

export function getSafeAppVersion(): string {
  try {
    if (app && typeof app.getVersion === 'function') {
      const v = app.getVersion();
      if (v) return v;
    }
  } catch (err) {
    log.debug('app.getVersion unavailable outside packaged Electron', {
      err: err instanceof Error ? err.message : String(err),
    });
  }
  return APP_VERSION;
}

export interface AutoUpdaterUpdateInfo {
  version: string;
  releaseNotes?: unknown;
}

export interface AutoUpdaterLike {
  channel: string;
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  setFeedURL(options: { provider: 'generic'; url: string }): void;
  on(event: 'checking-for-update' | 'update-not-available', handler: () => void): void;
  on(event: 'update-available' | 'update-downloaded', handler: (info: AutoUpdaterUpdateInfo) => void): void;
  on(event: 'download-progress', handler: (progressObj: UpdateProgress) => void): void;
  on(event: 'error', handler: (err: unknown) => void): void;
  checkForUpdates(): Promise<{ updateInfo?: AutoUpdaterUpdateInfo | null } | null>;
  downloadUpdate(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
}

const esmRequire = createRequire(import.meta.url);
let autoUpdaterInstance: AutoUpdaterLike | null = null;
let autoUpdaterListenersAttached = false;

function getAutoUpdater(): AutoUpdaterLike | null {
  if (autoUpdaterInstance) return autoUpdaterInstance;
  try {
    const updaterMod = esmRequire('electron-updater') as {
      autoUpdater?: AutoUpdaterLike;
      default?: { autoUpdater?: AutoUpdaterLike };
    } & Partial<AutoUpdaterLike>;
    autoUpdaterInstance =
      updaterMod.autoUpdater ||
      updaterMod.default?.autoUpdater ||
      (updaterMod as AutoUpdaterLike);
    return autoUpdaterInstance;
  } catch (err: unknown) {
    log.warn('[UpdaterService] Failed to load autoUpdater:', err);
    return null;
  }
}

export function setAutoUpdaterForTesting(mockUpdater: AutoUpdaterLike | null): void {
  autoUpdaterInstance = mockUpdater;
  autoUpdaterListenersAttached = false;
  isInitialized = false;
}

let activeConfig = loadUpdateConfig();
let updateStatus: UpdateStatusEvent = {
  state: 'IDLE',
  currentVersion: getSafeAppVersion(),
  channel: activeConfig.channel,
};

let currentPendingManifest: UpdateReleaseManifest | null = null;
let isManualCheck = false;
let recurringTimer: NodeJS.Timeout | null = null;
let isInitialized = false;

export function broadcastStatus(status: UpdateStatusEvent): void {
  updateStatus = {
    ...status,
    currentVersion: getSafeAppVersion(),
    channel: activeConfig.channel,
  };

  if (BrowserWindow?.getAllWindows) {
    try {
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) {
          win.webContents.send('updater:statusChanged', updateStatus);
        }
      });
    } catch (ipcErr) {
      log.debug('Skipped updater status IPC broadcast', {
        err: ipcErr instanceof Error ? ipcErr.message : String(ipcErr),
      });
    }
  }
}

/**
 * IN-PLACE AUTO-UPDATE & USER DATA SAFETY CHECKLIST (v1.2.x -> Major Update)
 * - Existing user profiles, cookies, extensions, licenses, and settings JSON are never deleted or rewritten destructively on load.
 * - `initializeDatabase()` calls `backupDatabaseBeforeMigration()` (retaining up to 5 timestamped pre-upgrade snapshots) and tracks `app_schema_version`.
 * - `snapshotSyncConfigFirstRun()` preserves `cloud-sync-config.json` & `cloud-profile-bindings.json` once before updates touch sync settings.
 * - `parseStoredProfileSettings()` treats missing/legacy fields with runtime fallbacks without mutating stored DB rows.
 * - Shutdown hook stops running browsers cleanly (`processManager`) and flushes SQLite (`flushDatabaseToDisk()`) before `quitAndInstall()`.
 */
export function initAutoUpdater(): void {
  if (isInitialized) return;
  isInitialized = true;
  activeConfig = loadUpdateConfig();

  const autoUpdater = getAutoUpdater();
  if (!autoUpdater) return;

  try {
    autoUpdater.setFeedURL({
      provider: 'generic',
      url: sanitizeFeedUrl(activeConfig.feedUrl),
    });
    autoUpdater.channel = activeConfig.channel === 'BETA' ? 'beta' : 'latest';
    autoUpdater.autoDownload = activeConfig.autoDownload;
    autoUpdater.autoInstallOnAppQuit = activeConfig.notifyBeforeRestart === false;

    if (!autoUpdaterListenersAttached) {
      autoUpdaterListenersAttached = true;

      autoUpdater.on('checking-for-update', () => {
        if (isManualCheck) {
          broadcastStatus({
            state: 'CHECKING',
            currentVersion: getSafeAppVersion(),
          });
        }
      });

      autoUpdater.on('update-available', (info: AutoUpdaterUpdateInfo) => {
        safeLogActivity('INFO', 'Auto-Updater', `Update available: v${info.version} (Channel: ${activeConfig.channel})`);
        updateStatus = {
          state: 'AVAILABLE',
          currentVersion: getSafeAppVersion(),
          availableVersion: info.version,
          releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : undefined,
        };
        if (isManualCheck || !activeConfig.autoDownload) {
          broadcastStatus(updateStatus);
        }
      });

      autoUpdater.on('update-not-available', () => {
        updateStatus = {
          state: 'NOT_AVAILABLE',
          currentVersion: getSafeAppVersion(),
        };
        if (isManualCheck) {
          broadcastStatus(updateStatus);
        }
        isManualCheck = false;
      });

      autoUpdater.on('download-progress', (progressObj: UpdateProgress) => {
        updateStatus = {
          state: 'DOWNLOADING',
          currentVersion: getSafeAppVersion(),
          availableVersion: updateStatus.availableVersion,
          progress: {
            bytesPerSecond: Math.max(0, Math.round(progressObj.bytesPerSecond || 0)),
            percent: Math.max(0, Math.min(100, Math.round(progressObj.percent || 0))),
            total: Math.max(0, progressObj.total || 0),
            transferred: Math.max(0, progressObj.transferred || 0),
          },
        };
        broadcastStatus(updateStatus);
      });

      autoUpdater.on('update-downloaded', (info: AutoUpdaterUpdateInfo) => {
        updateStatus = {
          state: 'DOWNLOADED',
          currentVersion: getSafeAppVersion(),
          availableVersion: info.version,
          releaseNotes: typeof info.releaseNotes === 'string' ? info.releaseNotes : undefined,
        };
        broadcastStatus(updateStatus);
        safeLogActivity('INFO', 'Auto-Updater', `Update v${info.version} downloaded and verified. Ready to install.`);
      });

      autoUpdater.on('error', (err: unknown) => {
        const rawErrorMsg = err instanceof Error ? err.message : String(err);
        const friendlyMsg = formatFriendlyUpdaterError(err);
        safeLogActivity('WARNING', 'Auto-Updater', `Update check/download notice: ${rawErrorMsg}`);

        updateStatus = {
          state: 'ERROR',
          currentVersion: getSafeAppVersion(),
          error: friendlyMsg,
        };
        if (isManualCheck) {
          broadcastStatus(updateStatus);
        }
        isManualCheck = false;
      });
    }
  } catch (initErr) {
    log.warn('[UpdaterService] AutoUpdater initialization warning:', initErr);
  }

  // Periodic check if autoCheck is enabled
  if (app?.isPackaged && activeConfig.autoCheck) {
    setTimeout(() => {
      checkForAppUpdates(false);
    }, 10000);

    if (recurringTimer) {
      clearInterval(recurringTimer);
    }
    recurringTimer = setInterval(() => {
      if (activeConfig.autoCheck) {
        checkForAppUpdates(false);
      }
    }, UPDATE_CHECK_INTERVAL_MS);
  }
}

export async function checkForAppUpdates(manual = true, overrideChannel?: UpdateChannel): Promise<UpdateStatusEvent> {
  isManualCheck = manual;
  const targetChannel = overrideChannel || activeConfig.channel;

  if (manual) {
    broadcastStatus({
      state: 'CHECKING',
      currentVersion: getSafeAppVersion(),
    });
  }

  activeConfig.lastCheckedAt = new Date().toISOString();
  saveUpdateConfig(activeConfig);

  try {
    // 1. Packaged Electron runtime path
    if (app?.isPackaged) {
      const autoUpdater = getAutoUpdater();
      if (!autoUpdater) return updateStatus;
      autoUpdater.channel = targetChannel === 'BETA' ? 'beta' : 'latest';
      autoUpdater.setFeedURL({
        provider: 'generic',
        url: sanitizeFeedUrl(activeConfig.feedUrl),
      });
      const checkResult = await autoUpdater.checkForUpdates();
      if (checkResult?.updateInfo) {
        const remoteVersion = checkResult.updateInfo.version;
        const currentVer = getSafeAppVersion();
        const cmp = compareSemVer(remoteVersion, currentVer);
        if (cmp > 0) {
          // Preserve DOWNLOADING/DOWNLOADED if autoUpdater already progressed during await checkForUpdates()
          if (updateStatus.state !== 'DOWNLOADING' && updateStatus.state !== 'DOWNLOADED') {
            updateStatus = {
              state: 'AVAILABLE',
              currentVersion: currentVer,
              availableVersion: remoteVersion,
              releaseNotes:
                typeof checkResult.updateInfo.releaseNotes === 'string'
                  ? checkResult.updateInfo.releaseNotes
                  : undefined,
              channel: targetChannel,
            };
          }
        } else {
          updateStatus = {
            state: 'NOT_AVAILABLE',
            currentVersion: currentVer,
            channel: targetChannel,
          };
        }
        broadcastStatus(updateStatus);
      } else if (updateStatus.state === 'CHECKING' || updateStatus.state === 'IDLE') {
        updateStatus = {
          state: 'NOT_AVAILABLE',
          currentVersion: getSafeAppVersion(),
          channel: targetChannel,
        };
        if (manual) {
          broadcastStatus(updateStatus);
        }
      }
      return updateStatus;
    }


    // 2. Standalone / Dev / Test Provider Path
    const provider = getActiveUpdateProvider();
    const manifest = await provider.fetchManifest(targetChannel, activeConfig.feedUrl);

    if (!manifest) {
      const notAvail: UpdateStatusEvent = {
        state: 'NOT_AVAILABLE',
        currentVersion: getSafeAppVersion(),
        channel: targetChannel,
      };
      broadcastStatus(notAvail);
      return notAvail;
    }

    // Validate manifest security
    const validation = validateUpdateManifest(manifest, getSafeAppVersion(), targetChannel);
    if (!validation.valid || !validation.validatedManifest) {
      const isDowngradeOrCurrent = validation.error?.includes('Downgrade or duplicate');
      if (isDowngradeOrCurrent) {
        const upToDate: UpdateStatusEvent = {
          state: 'NOT_AVAILABLE',
          currentVersion: getSafeAppVersion(),
          channel: targetChannel,
        };
        broadcastStatus(upToDate);
        return upToDate;
      }

      const errResult: UpdateStatusEvent = {
        state: 'ERROR',
        currentVersion: getSafeAppVersion(),
        error: validation.error,
        channel: targetChannel,
      };
      broadcastStatus(errResult);
      return errResult;
    }

    currentPendingManifest = validation.validatedManifest;
    const availResult: UpdateStatusEvent = {
      state: 'AVAILABLE',
      currentVersion: getSafeAppVersion(),
      availableVersion: currentPendingManifest.version,
      releaseNotes: currentPendingManifest.releaseNotes,
      mandatory: currentPendingManifest.mandatory,
      channel: targetChannel,
    };
    broadcastStatus(availResult);

    if (activeConfig.autoDownload) {
      startDownloadUpdate();
    }

    return availResult;
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const friendlyMsg = formatFriendlyUpdaterError(err);
    safeLogActivity('WARNING', 'Auto-Updater', `Update check failed: ${rawMsg}`);

    const errorResult: UpdateStatusEvent = {
      state: 'ERROR',
      currentVersion: getSafeAppVersion(),
      error: friendlyMsg,
      channel: targetChannel,
    };
    if (manual) {
      broadcastStatus(errorResult);
    } else {
      updateStatus = errorResult;
    }
    return errorResult;
  }
}

function pickPrimaryArtifact(manifest: UpdateReleaseManifest | null): UpdateReleaseFile | null {
  const files = manifest && Array.isArray(manifest.files) ? manifest.files : [];
  if (!files.length) return null;
  return files.find((f) => /Setup/i.test(f.name || '')) || files[0];
}

export async function startDownloadUpdate(): Promise<boolean> {
  try {
    if (app?.isPackaged) {
      const autoUpdater = getAutoUpdater();
      if (!autoUpdater) return false;
      await autoUpdater.downloadUpdate();
      return true;
    }

    // Standalone / Dev / Test download using provider and integrity check
    if (!currentPendingManifest) {
      broadcastStatus({
        state: 'ERROR',
        currentVersion: getSafeAppVersion(),
        error: 'No valid update manifest available for download',
      });
      return false;
    }

    broadcastStatus({
      state: 'DOWNLOADING',
      currentVersion: getSafeAppVersion(),
      availableVersion: currentPendingManifest.version,
      progress: {
        bytesPerSecond: 0,
        percent: 0,
        total: 0,
        transferred: 0,
      },
    });

    const primaryFile = pickPrimaryArtifact(currentPendingManifest);
    if (!primaryFile) {
      broadcastStatus({
        state: 'ERROR',
        currentVersion: getSafeAppVersion(),
        error: 'Update manifest contains no downloadable artefact',
      });
      return false;
    }
    const updateDir = path.join(getWritableUserDataDir(), 'updates');
    if (!fs.existsSync(updateDir)) {
      fs.mkdirSync(updateDir, { recursive: true });
    }

    const destPath = path.join(updateDir, primaryFile.name || `mahi-setup-v${currentPendingManifest.version}.exe`);
    const provider = getActiveUpdateProvider();

    await provider.downloadFile(primaryFile.url, destPath, (prog) => {
      broadcastStatus({
        state: 'DOWNLOADING',
        currentVersion: getSafeAppVersion(),
        availableVersion: currentPendingManifest?.version,
        progress: {
          bytesPerSecond: Math.max(0, Math.round(prog.bytesPerSecond || 0)),
          percent: Math.max(0, Math.min(100, Math.round(prog.percent || 0))),
          total: Math.max(0, prog.total || 0),
          transferred: Math.max(0, prog.transferred || 0),
        },
      });
    });

    // Cryptographic integrity validation (SHA-512 preferred over SHA-256)
    const expectedSha512 = primaryFile.sha512 || currentPendingManifest.sha512;
    const expectedSha256 = primaryFile.sha256 || currentPendingManifest.sha256;
    const expectedChecksum = expectedSha512 || expectedSha256;
    const algorithm: 'sha512' | 'sha256' = expectedSha512 ? 'sha512' : 'sha256';

    if (expectedChecksum) {
      const integrity = await verifyFileIntegrity(destPath, expectedChecksum, algorithm, primaryFile.size);
      if (!integrity.verified) {
        try {
          fs.unlinkSync(destPath);
        } catch (unlinkErr) {
          log.warn('Failed deleting corrupted update artifact', {
            destPath,
            err: unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr),
          });
        }
        safeLogActivity('ERROR', 'Auto-Updater', `Tampered or corrupted update artifact rejected: ${integrity.error}`);
        broadcastStatus({
          state: 'ERROR',
          currentVersion: getSafeAppVersion(),
          error: 'Corrupted or tampered update detected. Download safely discarded.',
        });
        return false;
      }
    }

    broadcastStatus({
      state: 'DOWNLOADED',
      currentVersion: getSafeAppVersion(),
      availableVersion: currentPendingManifest.version,
      releaseNotes: currentPendingManifest.releaseNotes,
    });
    safeLogActivity('INFO', 'Auto-Updater', `Verified update package downloaded: v${currentPendingManifest.version}`);

    return true;
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const friendlyMsg = formatFriendlyUpdaterError(err);
    safeLogActivity('WARNING', 'Auto-Updater', `Download update failed: ${rawMsg}`);
    broadcastStatus({
      state: 'ERROR',
      currentVersion: getSafeAppVersion(),
      error: friendlyMsg,
    });
    return false;
  }
}

/**
 * Checks if any browser profiles are currently running.
 */
export function getActiveProfilesRunning(): string[] {
  try {
    return processManager.getRunningProfiles().map((p) => p.name);
  } catch {
    return [];
  }
}

/**
 * Applies update and coordinates restart with strict profile data safety.
 */
export async function applyAndRestartUpdate(options?: UpdateInstallOptions): Promise<UpdateInstallResult> {
  const activeProfiles = getActiveProfilesRunning();

  // Safety Gate: Block abrupt restart if profiles are running without explicit force
  if (activeProfiles.length > 0 && !options?.force) {
    safeLogActivity(
      'WARNING',
      'Auto-Updater',
      `Update install deferred: ${activeProfiles.length} browser profiles are active (${activeProfiles.join(', ')})`
    );
    return {
      success: false,
      reason: 'PROFILES_ACTIVE',
      activeProfiles,
      error: `Cannot update while ${activeProfiles.length} browser profile(s) are running. Please close them or confirm force restart.`,
    };
  }

  // Pre-Update Flush: Ensure database and storage state are flushed to disk
  try {
    flushDatabaseToDisk();
  } catch (flushErr) {
    safeLogActivity('WARNING', 'Auto-Updater', `Pre-update database flush notice: ${flushErr}`);
  }

  broadcastStatus({
    state: 'INSTALLING',
    currentVersion: getSafeAppVersion(),
    availableVersion: updateStatus.availableVersion,
  });

  safeLogActivity('INFO', 'Auto-Updater', `Applying update and restarting application.`);

  try {
    if (app?.isPackaged) {
      const autoUpdater = getAutoUpdater();
      if (!autoUpdater) return { success: false, error: 'autoUpdater not available' };
      // Pass (isSilent: true, isForceRunAfter: true) for zero-wizard seamless background update
      autoUpdater.quitAndInstall(true, true);
    } else {
      // Development / Staging simulation
      if (typeof app?.relaunch === 'function') {
        app.relaunch();
        app.quit();
      }
    }
    return { success: true };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    safeLogActivity('ERROR', 'Auto-Updater', `applyAndRestartUpdate execution failed: ${msg}`);
    broadcastStatus({
      state: 'ERROR',
      currentVersion: getSafeAppVersion(),
      error: msg,
    });
    return { success: false, error: msg };
  }
}

export function getAppUpdateStatus(): UpdateStatusEvent {
  return {
    ...updateStatus,
    currentVersion: getSafeAppVersion(),
    channel: activeConfig.channel,
  };
}

export function getUpdateConfig(): UpdateConfig {
  return { ...activeConfig };
}

function isLoopbackHttpTestFeed(input: unknown): boolean {
  if (typeof input !== 'string' || !input.trim()) return false;
  if (!process.env.VITEST) return false;
  try {
    if (app?.isPackaged) return false;
  } catch {
    return false;
  }
  try {
    const u = new URL(input.trim());
    return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
  } catch {
    return false;
  }
}

export function setUpdateConfig(partial: Partial<UpdateConfig>): UpdateConfig {
  const sanitizedExisting = sanitizeFeedUrl(activeConfig.feedUrl);
  let nextFeedUrl = sanitizedExisting;
  let diskFeedUrl = sanitizedExisting;

  if (partial.feedUrl !== undefined) {
    diskFeedUrl = sanitizeFeedUrl(partial.feedUrl);
    nextFeedUrl = isLoopbackHttpTestFeed(partial.feedUrl) ? partial.feedUrl : diskFeedUrl;
  }

  activeConfig = {
    ...activeConfig,
    ...partial,
    feedUrl: nextFeedUrl,
  };
  // Never persist loopback HTTP test feed URLs to updater_config.json on disk
  saveUpdateConfig({ ...activeConfig, feedUrl: diskFeedUrl });

  // Update live autoUpdater configuration (packaged autoUpdater always uses sanitized HTTPS feed)
  try {
    const autoUpdater = getAutoUpdater();
    if (autoUpdater) {
      if (partial.channel) {
        autoUpdater.channel = partial.channel === 'BETA' ? 'beta' : 'latest';
      }
      if (partial.autoDownload !== undefined) {
        autoUpdater.autoDownload = partial.autoDownload;
      }
      if (partial.feedUrl !== undefined) {
        autoUpdater.setFeedURL({
          provider: 'generic',
          url: diskFeedUrl,
        });
      }
    }
  } catch (err) {
    log.warn('Failed updating live autoUpdater runtime configuration', {
      err: err instanceof Error ? err.message : String(err),
    });
  }

  broadcastStatus(updateStatus);
  return { ...activeConfig };
}

// Reset internal state for test harnesses
export function resetUpdaterStateForTesting(): void {
  updateStatus = {
    state: 'IDLE',
    currentVersion: getSafeAppVersion(),
    channel: activeConfig.channel,
  };
  currentPendingManifest = null;
  isManualCheck = false;
  autoUpdaterListenersAttached = false;
}
