import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_UPDATE_FEED_URL,
  type AutoUpdaterLike,
  checkForAppUpdates,
  formatFriendlyUpdaterError,
  getAppUpdateStatus,
  getUpdateConfig,
  initAutoUpdater,
  resetUpdaterStateForTesting,
  setAutoUpdaterForTesting,
  setUpdateConfig,
  startDownloadUpdate,
} from '../../07_BACKEND/services/updater-service.js';
import {
  GenericHttpUpdateProvider,
  MockUpdateProvider,
  setActiveUpdateProvider,
} from '../../07_BACKEND/services/updater-provider.js';
import { verifyFileIntegrity } from '../../07_BACKEND/services/updater-validator.js';
import { app, BrowserWindow } from '../../08_SECURITY/electron-bridge.js';

const require = createRequire(import.meta.url);
const signWinModule = require('../../12_SCRIPTS/sign.cjs');
const signMacModule = require('../../12_SCRIPTS/sign-mac.cjs');
const manifestModule = require('../../12_SCRIPTS/generate-release-manifest.cjs');
const publishModule = require('../../12_SCRIPTS/publish-release.cjs');

describe('Sprint 4.2 — Auto-Updater & Release Pipeline Verification', () => {
  let tempDir: string;
  let mockProvider: MockUpdateProvider;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-sprint42-updater-'));
    mockProvider = new MockUpdateProvider();
    setActiveUpdateProvider(mockProvider);
    setAutoUpdaterForTesting(null);
    resetUpdaterStateForTesting();
    setUpdateConfig({
      channel: 'STABLE',
      autoCheck: true,
      autoDownload: true,
      notifyBeforeRestart: true,
      feedUrl: DEFAULT_UPDATE_FEED_URL,
    });
  });

  afterEach(() => {
    setActiveUpdateProvider(new GenericHttpUpdateProvider());
    setAutoUpdaterForTesting(null);
    resetUpdaterStateForTesting();
    vi.restoreAllMocks();
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {}
  });

  describe('1. Error Sanitization, Feed Hygiene & Progress Clamping', () => {
    it('formats raw network, offline, missing-manifest, and HTTP errors into user-friendly notices', () => {
      expect(formatFriendlyUpdaterError(new Error('Update check network failure: getaddrinfo ENOTFOUND mahibrowser.com'))).toBe(
        'Unable to reach the update server. Check your internet connection and try again.'
      );
      expect(formatFriendlyUpdaterError(new Error('net::ERR_INTERNET_DISCONNECTED'))).toBe(
        'Unable to reach the update server. Check your internet connection and try again.'
      );
      expect(formatFriendlyUpdaterError(new Error('Failed to fetch update manifest: HTTP 404'))).toContain('HTTP 404');
      expect(formatFriendlyUpdaterError(new Error('Cannot find latest-mac.yml in the latest release artifacts'))).toContain(
        'HTTP 404'
      );
      expect(formatFriendlyUpdaterError(new Error('Failed to fetch update manifest: HTTP 503'))).toBe(
        'Update server returned an unexpected response (HTTP 503). Please try again later.'
      );
      expect(formatFriendlyUpdaterError(new Error('Cryptographic integrity verification failed. Checksum mismatch (sha512).'))).toBe(
        'Update package verification failed due to a checksum mismatch. Please retry.'
      );
      expect(formatFriendlyUpdaterError(new Error('Codesign trust validation failed'))).toContain(
        'signature verification failed'
      );
      expect(formatFriendlyUpdaterError(new Error('Unexpected token < in JSON at position 0'))).toContain(
        'invalid update manifest'
      );
    });

    it('collapses untrusted feedUrl passed to setUpdateConfig back to DEFAULT_UPDATE_FEED_URL', () => {
      const updated = setUpdateConfig({ feedUrl: 'https://evil.example/malicious/' });
      expect(updated.feedUrl).toBe(DEFAULT_UPDATE_FEED_URL);
      expect(getUpdateConfig().feedUrl).toBe(DEFAULT_UPDATE_FEED_URL);
    });

    it('does not broadcast errors to renderer when background check fails offline', async () => {
      const sendSpy = vi.fn();
      vi.spyOn(BrowserWindow, 'getAllWindows').mockReturnValue([
        {
          isDestroyed: () => false,
          webContents: { send: sendSpy },
        } as unknown as ReturnType<typeof BrowserWindow.getAllWindows>[number],
      ]);

      setActiveUpdateProvider({
        name: 'OfflineFailingProvider',
        fetchManifest: async () => {
          throw new Error('Update check network failure: getaddrinfo ENOTFOUND mahibrowser.com');
        },
        downloadFile: async () => {
          throw new Error('offline');
        },
      });

      const status = await checkForAppUpdates(false);
      expect(status.state).toBe('ERROR');
      expect(status.error).toBe('Unable to reach the update server. Check your internet connection and try again.');
      expect(sendSpy).not.toHaveBeenCalled();

      const manualStatus = await checkForAppUpdates(true);
      expect(manualStatus.state).toBe('ERROR');
      expect(manualStatus.error).toBe('Unable to reach the update server. Check your internet connection and try again.');
      expect(sendSpy).toHaveBeenCalled();
    });

    it('broadcasts clamped progress IPC events and verifies SHA-512 base64 integrity on download', async () => {
      const emitted: Array<{ state: string; progress?: { percent: number; bytesPerSecond: number } }> = [];
      vi.spyOn(BrowserWindow, 'getAllWindows').mockReturnValue([
        {
          isDestroyed: () => false,
          webContents: {
            send: (_channel: string, payload: { state: string; progress?: { percent: number; bytesPerSecond: number } }) => {
              emitted.push(payload);
            },
          },
        } as unknown as ReturnType<typeof BrowserWindow.getAllWindows>[number],
      ]);

      const payload = Buffer.from('MAHI_SIGNED_SETUP_INSTALLER_PAYLOAD_BYTES');
      const sha512Base64 = crypto.createHash('sha512').update(payload).digest('base64');

      setActiveUpdateProvider({
        name: 'ProgressMockProvider',
        fetchManifest: async () => ({
          version: '9.9.9',
          releaseDate: new Date().toISOString(),
          channel: 'STABLE',
          releaseNotes: 'Sprint 4.2 release check',
          sha512: sha512Base64,
          files: [
            {
              name: 'MAHI-Browser-Setup-9.9.9.exe',
              url: 'https://mahibrowser.com/update/MAHI-Browser-Setup-9.9.9.exe',
              size: payload.length,
              sha512: sha512Base64,
              arch: 'x64',
            },
          ],
        }),
        downloadFile: async (_url, dest, onProgress) => {
          onProgress?.({ bytesPerSecond: -10, percent: 145, total: payload.length, transferred: payload.length });
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, payload);
          return { path: dest, size: payload.length };
        },
      });

      setUpdateConfig({ autoDownload: false });
      const checkRes = await checkForAppUpdates(true);
      expect(checkRes.state).toBe('AVAILABLE');

      const downloadedOk = await startDownloadUpdate();
      expect(downloadedOk).toBe(true);
      expect(getAppUpdateStatus().state).toBe('DOWNLOADED');

      const downloadingEvents = emitted.filter((e) => e.state === 'DOWNLOADING' && e.progress);
      expect(downloadingEvents.some((e) => e.progress?.percent === 100 && e.progress?.bytesPerSecond === 0)).toBe(true);

      // Verify direct base64 SHA-512 validation succeeds & corrupted file fails
      const sampleFile = path.join(tempDir, 'setup-check.exe');
      fs.writeFileSync(sampleFile, payload);
      expect((await verifyFileIntegrity(sampleFile, sha512Base64, 'sha512', payload.length)).verified).toBe(true);
      fs.writeFileSync(sampleFile, Buffer.from('TAMPERED_BYTES'));
      expect((await verifyFileIntegrity(sampleFile, sha512Base64, 'sha512')).verified).toBe(false);
    });
  });

  describe('2. Packaged autoUpdater State & Listener Guards', () => {
    it('preserves DOWNLOADED state when autoDownload completes during checkForUpdates and handles null result cleanly', async () => {
      const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
      const mockAutoUpdater: AutoUpdaterLike = {
        channel: 'latest',
        autoDownload: true,
        autoInstallOnAppQuit: false,
        setFeedURL: vi.fn(),
        on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
          const list = listeners.get(event) || [];
          list.push(handler);
          listeners.set(event, list);
        }) as unknown as AutoUpdaterLike['on'],
        checkForUpdates: vi.fn(async () => {
          for (const h of listeners.get('checking-for-update') || []) h();
          for (const h of listeners.get('update-available') || []) h({ version: '9.8.0' });
          for (const h of listeners.get('download-progress') || []) {
            h({ percent: 102, bytesPerSecond: 1024, total: 100, transferred: 100 });
          }
          for (const h of listeners.get('update-downloaded') || []) h({ version: '9.8.0' });
          return { updateInfo: { version: '9.8.0' } };
        }),
        downloadUpdate: vi.fn(async () => undefined),
        quitAndInstall: vi.fn(),
      };

      const packagedSpy = vi.spyOn(app, 'isPackaged', 'get').mockReturnValue(true);
      setAutoUpdaterForTesting(mockAutoUpdater);

      initAutoUpdater();
      initAutoUpdater(); // Must not re-attach duplicate listeners
      expect((listeners.get('update-downloaded') || []).length).toBe(1);

      const res = await checkForAppUpdates(true);
      expect(res.state).toBe('DOWNLOADED');
      expect(mockAutoUpdater.setFeedURL).toHaveBeenCalledWith({
        provider: 'generic',
        url: DEFAULT_UPDATE_FEED_URL,
      });

      // Now simulate checkForUpdates returning null -> transitions cleanly to NOT_AVAILABLE (never stuck CHECKING)
      resetUpdaterStateForTesting();
      vi.mocked(mockAutoUpdater.checkForUpdates).mockResolvedValueOnce(null);
      const nullRes = await checkForAppUpdates(true);
      expect(nullRes.state).toBe('NOT_AVAILABLE');

      packagedSpy.mockRestore();
    });
  });

  describe('3. Code Signing Strictness & Dev Fallback Guards', () => {
    const savedEnv = { ...process.env };

    afterEach(() => {
      process.env = { ...savedEnv };
    });

    it('enforces signing when MAHI_REQUIRE_SIGNING=1 or partial credentials exist in sign.cjs', async () => {
      delete process.env.WIN_CSC_LINK;
      delete process.env.CSC_LINK;
      delete process.env.WIN_CSC_KEY_PASSWORD;
      delete process.env.CSC_KEY_PASSWORD;
      delete process.env.CERT_THUMBPRINT;
      delete process.env.WIN_CERT_THUMBPRINT;
      process.env.MAHI_REQUIRE_SIGNING = '1';

      expect(signWinModule.isSigningRequired(process.env)).toBe(true);
      await expect(
        signWinModule.default({ path: path.join(tempDir, 'MAHI-Browser-Setup-1.5.3.exe') })
      ).rejects.toThrow(/\[Authenticode:REQUIRED\]/);

      // Partial credential guard (link without password) throws even in local dev mode
      delete process.env.MAHI_REQUIRE_SIGNING;
      process.env.WIN_CSC_LINK = path.join(tempDir, 'cert.pfx');
      await expect(
        signWinModule.default({ path: path.join(tempDir, 'MAHI-Browser-Setup-1.5.3.exe') })
      ).rejects.toThrow(/WIN_CSC_KEY_PASSWORD/);
    });

    it('enforces signing when MAHI_REQUIRE_SIGNING=1 or partial credentials exist in sign-mac.cjs', async () => {
      delete process.env.CSC_LINK;
      delete process.env.MAC_CSC_LINK;
      delete process.env.CSC_KEY_PASSWORD;
      delete process.env.MAC_CSC_KEY_PASSWORD;
      delete process.env.APPLE_ID;
      delete process.env.APPLE_API_KEY;
      process.env.MAHI_REQUIRE_SIGNING = '1';

      expect(signMacModule.isSigningRequired(process.env)).toBe(true);
      await expect(signMacModule.default({ appOutDir: tempDir })).rejects.toThrow(/\[macOS:REQUIRED\]/);

      delete process.env.MAHI_REQUIRE_SIGNING;
      process.env.MAC_CSC_LINK = '/tmp/cert.p12';
      await expect(signMacModule.default({ appOutDir: tempDir })).rejects.toThrow(/Incomplete macOS signing/);
    });
  });

  describe('4. Release Manifest Generator, Verifier & Atomic VPS Sync Helper', () => {
    it('generates and cryptographically validates latest.yml, latest-mac.yml, and latest.json', () => {
      const setupName = 'MAHI-Browser-Setup-1.5.3.exe';
      const portableName = 'MAHI-Browser-Portable-1.5.3.exe';
      const macZipName = 'MAHI-Browser-1.5.3-macOS-arm64.zip';

      const setupBuf = Buffer.from('FAKE_SETUP_BINARY_BYTES_153');
      const portableBuf = Buffer.from('FAKE_PORTABLE_BINARY_BYTES_153');
      const macZipBuf = Buffer.from('FAKE_MACOS_ZIP_BYTES_153');

      fs.writeFileSync(path.join(tempDir, setupName), setupBuf);
      fs.writeFileSync(path.join(tempDir, `${setupName}.blockmap`), Buffer.from('BM'));
      fs.writeFileSync(path.join(tempDir, portableName), portableBuf);
      fs.writeFileSync(path.join(tempDir, macZipName), macZipBuf);
      fs.writeFileSync(path.join(tempDir, `${macZipName}.blockmap`), Buffer.from('BM'));

      const setupSha512B64 = crypto.createHash('sha512').update(setupBuf).digest('base64');
      const macSha512B64 = crypto.createHash('sha512').update(macZipBuf).digest('base64');

      fs.writeFileSync(
        path.join(tempDir, 'latest.yml'),
        `version: 1.5.3\nfiles:\n  - url: ${setupName}\n    sha512: ${setupSha512B64}\n    size: ${setupBuf.length}\npath: ${setupName}\nsha512: ${setupSha512B64}\n`,
        'utf8'
      );
      fs.writeFileSync(
        path.join(tempDir, 'latest-mac.yml'),
        `version: 1.5.3\nfiles:\n  - url: ${macZipName}\n    sha512: ${macSha512B64}\n    size: ${macZipBuf.length}\npath: ${macZipName}\nsha512: ${macSha512B64}\n`,
        'utf8'
      );

      const generated = manifestModule.generateReleaseManifest({
        releaseDir: tempDir,
        version: '1.5.3',
        releaseNotes: 'Sprint 4.2 verification release',
      });
      expect(generated.version).toBe('1.5.3');
      expect(generated.primaryArtifact).toBe(setupName);

      const okReport = manifestModule.verifyReleaseArtifacts({
        releaseDir: tempDir,
        version: '1.5.3',
        requireMac: true,
      });
      expect(okReport.valid).toBe(true);
      expect(okReport.verifiedManifests).toContain('latest.yml');
      expect(okReport.verifiedManifests).toContain('latest-mac.yml');
      expect(okReport.verifiedManifests).toContain('latest.json');

      const syncPlan = publishModule.buildAtomicVpsSyncPlan({
        releaseDir: tempDir,
        version: '1.5.3',
      });
      expect(syncPlan.updateBinaries).toContain(setupName);
      expect(syncPlan.updateBinaries).toContain(macZipName);
      expect(syncPlan.commands.join('\n')).toContain('latest.yml.tmp');
      expect(syncPlan.commands.join('\n')).toContain('mv /var/www/mahibrowser/updates/latest-mac.yml.tmp');

      // Corrupt binary after manifest generation -> verifyReleaseArtifacts catches mismatch
      fs.writeFileSync(path.join(tempDir, setupName), Buffer.from('CORRUPTED_SETUP_BINARY_BYTES'));
      const badReport = manifestModule.verifyReleaseArtifacts({
        releaseDir: tempDir,
        version: '1.5.3',
      });
      expect(badReport.valid).toBe(false);
      expect(badReport.errors.some((e: string) => e.includes('mismatch') || e.includes('SHA-512'))).toBe(true);
    });

    it('verifyLiveFeed enforces expectedVersion on required feeds while tolerating lagged optional platform manifests unless allPlatforms=true', async () => {
      const originalFetch = globalThis.fetch;
      const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'HEAD') {
          return new Response(null, {
            status: 200,
            headers: {
              'content-length': '382607098',
              'cache-control': 'public, max-age=3600',
            },
          });
        }
        if (url.endsWith('/update/latest.yml')) {
          return new Response('version: 1.6.0\n', {
            status: 200,
            headers: { 'cache-control': 'no-store, no-cache, must-revalidate' },
          });
        }
        if (url.endsWith('/update/latest.json')) {
          return new Response(JSON.stringify({ version: '1.6.0' }), {
            status: 200,
            headers: { 'cache-control': 'no-store, no-cache, must-revalidate' },
          });
        }
        return new Response('version: 1.5.2\n', {
          status: 200,
          headers: { 'cache-control': 'no-store, no-cache, must-revalidate' },
        });
      });
      globalThis.fetch = mockFetch as unknown as typeof fetch;

      try {
        const winOnlyReport = await publishModule.verifyLiveFeed('https://mahibrowser.com', '1.6.0');
        expect(winOnlyReport.passed).toBe(true);

        const strictAllReport = await publishModule.verifyLiveFeed('https://mahibrowser.com', '1.6.0', {
          allPlatforms: true,
        });
        expect(strictAllReport.passed).toBe(false);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe('5. Builder, Workflow & Error UI Contracts', () => {
    it('configures generic HTTPS /update/ feed in electron-builder.json and cross-platform atomic VPS deploy in workflow', () => {
      const builder = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'electron-builder.json'), 'utf8'));
      expect(builder.publish[0]).toEqual({ provider: 'generic', url: 'https://mahibrowser.com/update/' });
      expect(builder.win.publish[0]).toEqual({ provider: 'generic', url: 'https://mahibrowser.com/update/' });
      expect(builder.nsis.differentialPackage).toBe(true);
      expect(builder.mac.target.some((t: { target: string }) => t.target === 'zip')).toBe(true);
      expect(builder.linux.target.some((t: { target: string }) => t.target === 'AppImage')).toBe(true);

      const workflow = fs.readFileSync(
        path.join(process.cwd(), '.github', 'workflows', 'cross-platform-release.yml'),
        'utf8'
      );
      expect(workflow).toContain('MAHI_REQUIRE_SIGNING:');
      expect(workflow).toContain('WIN_CSC_LINK:');
      expect(workflow).toContain('latest-mac.yml');
      expect(workflow).toContain('latest-linux.yml');
      expect(workflow).toContain('/var/www/mahibrowser/updates/latest-mac.yml.tmp');

      const updateModalSource = fs.readFileSync(
        path.join(process.cwd(), '01_UI', 'components', 'UpdateModal.tsx'),
        'utf8'
      );
      expect(updateModalSource).toContain('installError');
      expect(updateModalSource).toContain('role="alert"');
    });
  });
});
