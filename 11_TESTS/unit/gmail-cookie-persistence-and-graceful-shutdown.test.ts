import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockLaunchBrowser, mockMarkCleanExit, mockCloseBrowserViaCdp } = vi.hoisted(() => ({
  mockLaunchBrowser: vi.fn(),
  mockMarkCleanExit: vi.fn(),
  mockCloseBrowserViaCdp: vi.fn(),
}));

vi.mock('../../02_BROWSER/launcher.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../02_BROWSER/launcher.js')>();
  return {
    ...actual,
    launchBrowser: mockLaunchBrowser,
    markCleanExit: mockMarkCleanExit,
    closeBrowserViaCdp: mockCloseBrowserViaCdp,
  };
});

vi.mock('../../08_SECURITY/account-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../08_SECURITY/account-service.js')>();
  return {
    ...actual,
    getAccountSession: vi.fn(() => null),
  };
});

import { buildAndroidPresetCreateDto } from '../../01_UI/utils/android-presets.js';
import {
  buildSanitizedLaunchArgs,
  prepareCleanProfilePreferences,
} from '../../02_BROWSER/launcher/chromium-args-builder.js';
import { processManager } from '../../02_BROWSER/process-manager.js';
import { platformAdapter } from '../../02_BROWSER/services/platform-adapter.js';
import {
  createAndroidMobileProfile,
  createProfile,
  getProfileById,
} from '../../02_BROWSER/services/profile-service.js';
import { injectNativeStealthPreferences } from '../../02_BROWSER/stealth-native-preferences.js';
import { generateStatisticalProfileSettings } from '../../03_HARDWARE/fingerprint-generator-service.js';
import { closeDatabase, initSqlEngine, setCustomDatabasePath } from '../../06_DATABASE/connection.js';
import { initializeDatabase } from '../../06_DATABASE/schema.js';
import { setActiveUserId } from '../../07_BACKEND/commercial/session-context.js';
import { CHROMIUM_PRODUCTION_VERSION } from '../../10_CONFIG/engine-config.js';
import {
  generateConsistentEnvironmentSettings,
  getDefaultProfileSettings,
} from '../../10_CONFIG/shared/constants/defaults.js';

function createFakeChild(pid: number): ChildProcess & EventEmitter {
  const emitter = new EventEmitter() as ChildProcess & EventEmitter;
  Object.defineProperty(emitter, 'pid', { value: pid, configurable: true });
  return emitter;
}

describe('Priority #2 & #4 — Gmail Cookie Persistence (DPAPI + Pref Safety + Android Determinism) & Staged Graceful Shutdown', () => {
  let tempRoot: string;
  let dbPath: string;
  const extraDirs: string[] = [];

  beforeAll(async () => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-gmail-persist-'));
    dbPath = path.join(tempRoot, 'test.sqlite');
    setCustomDatabasePath(dbPath);
    await initSqlEngine();
    await initializeDatabase();
    setActiveUserId('gmail-test-owner');
  });

  afterAll(async () => {
    await processManager.stopAll().catch(() => {});
    setActiveUserId(null);
    await closeDatabase();
    for (const dir of [tempRoot, ...extraDirs]) {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    mockLaunchBrowser.mockReset();
    mockMarkCleanExit.mockReset();
    mockCloseBrowserViaCdp.mockReset();
    setActiveUserId('gmail-test-owner');
  });

  describe('Priority #2A — Native Windows DPAPI Cookie Encryption by Default', () => {
    it('does NOT pass --disable-encryption when undefined or false, and honors explicit opt-in true', () => {
      const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-dpapi-args-'));
      extraDirs.push(storage);

      const defaultSettings = getDefaultProfileSettings();
      expect(defaultSettings.browser.disableEncryption).not.toBe(true);

      const defaultArgs = buildSanitizedLaunchArgs({
        storageDir: storage,
        settings: defaultSettings,
        mode: 'normal',
      });
      expect(defaultArgs).not.toContain('--disable-encryption');

      const explicitlyEnabledArgs = buildSanitizedLaunchArgs({
        storageDir: storage,
        settings: {
          ...defaultSettings,
          browser: {
            ...defaultSettings.browser,
            disableEncryption: false,
          },
        },
        mode: 'normal',
      });
      expect(explicitlyEnabledArgs).not.toContain('--disable-encryption');

      const optInPortableArgs = buildSanitizedLaunchArgs({
        storageDir: storage,
        settings: {
          ...defaultSettings,
          browser: {
            ...defaultSettings.browser,
            disableEncryption: true,
          },
        },
        mode: 'normal',
      });
      expect(optInPortableArgs).toContain('--disable-encryption');
    });
  });

  describe('Priority #2B — prepareCleanProfilePreferences Preserves os_crypt, Cookies & Never Clobbers', () => {
    it('preserves Local State os_crypt.encrypted_key and skips Secure Preferences, Cookies, and clear_on_exit', () => {
      const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-pref-preserve-'));
      extraDirs.push(storage);

      const localStatePath = path.join(storage, 'Local State');
      fs.writeFileSync(
        localStatePath,
        JSON.stringify({
          os_crypt: {
            encrypted_key: 'DPAPI_MOCK_ENCRYPTED_KEY_XYZ',
            app_bound_encrypted_key: 'APPB_MOCK_KEY',
          },
          profile: {
            info_cache: {
              Default: { name: 'Old Name', active_time: 12345 },
            },
          },
        }),
        'utf8'
      );

      prepareCleanProfilePreferences(storage, 'Gmail Account 1', 'en-US');

      const updatedLocalState = JSON.parse(fs.readFileSync(localStatePath, 'utf8')) as {
        os_crypt?: { encrypted_key?: string; app_bound_encrypted_key?: string };
        profile?: { info_cache?: { Default?: { name?: string } } };
      };
      expect(updatedLocalState.os_crypt?.encrypted_key).toBe('DPAPI_MOCK_ENCRYPTED_KEY_XYZ');
      expect(updatedLocalState.os_crypt?.app_bound_encrypted_key).toBe('APPB_MOCK_KEY');
      expect(updatedLocalState.profile?.info_cache?.Default?.name).toBe('Gmail Account 1');

      expect(fs.existsSync(path.join(storage, 'Default', 'Secure Preferences'))).toBe(false);
      expect(fs.existsSync(path.join(storage, 'Default', 'Network', 'Cookies'))).toBe(false);

      const prefsRaw = fs.readFileSync(path.join(storage, 'Default', 'Preferences'), 'utf8');
      expect(prefsRaw).not.toContain('clear_on_exit');
      expect(prefsRaw).not.toContain('clear_data_on_exit');
    });

    it('never overwrites existing malformed Local State or Default/Preferences with empty JSON objects', () => {
      const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-pref-noclobber-'));
      extraDirs.push(storage);

      const corruptLocalState = '{"os_crypt":{"encrypted_key":"KEEP_ME"';
      const localStatePath = path.join(storage, 'Local State');
      fs.writeFileSync(localStatePath, corruptLocalState, 'utf8');

      const defaultDir = path.join(storage, 'Default');
      fs.mkdirSync(defaultDir, { recursive: true });
      const corruptPrefs = '{"profile":{"name":"Existing"';
      const prefsPath = path.join(defaultDir, 'Preferences');
      fs.writeFileSync(prefsPath, corruptPrefs, 'utf8');

      prepareCleanProfilePreferences(storage, 'Gmail Account 2', 'en-US');

      expect(fs.readFileSync(localStatePath, 'utf8')).toBe(corruptLocalState);
      expect(fs.readFileSync(prefsPath, 'utf8')).toBe(corruptPrefs);
    });
  });

  describe('Priority #2C — Mobile/Android & Desktop Fingerprint Determinism Across Restarts', () => {
    it('keeps Android User-Agent, Client Hints platformVersion, and model coherent and repeatable', () => {
      const consistent1 = generateConsistentEnvironmentSettings({ os: 'android', seed: 'gmail-mobile-1' });
      const consistent2 = generateConsistentEnvironmentSettings({ os: 'android', seed: 'gmail-mobile-1' });
      expect(consistent1).toEqual(consistent2);
      expect(consistent1.browser.userAgent).toContain('Android');
      expect(consistent1.fingerprint?.clientHints?.platform).toBe('Android');
      expect(consistent1.fingerprint?.clientHints?.mobile).toBe(true);
      expect(consistent1.fingerprint?.clientHints?.platformVersion).toBe('14.0.0');

      const stat1 = generateStatisticalProfileSettings({ os: 'android', seed: 90210 });
      const stat2 = generateStatisticalProfileSettings({ os: 'android', seed: 90210 });
      expect(stat1).toEqual(stat2);
      expect(stat1.fingerprint?.clientHints?.platform).toBe('Android');
      expect(stat1.fingerprint?.clientHints?.platformVersion).toBe('14.0.0');

      const s23Dto = buildAndroidPresetCreateDto('galaxyS23', 42);
      expect(s23Dto.settings?.browser?.userAgent).toContain('SM-S911B');
      expect(s23Dto.settings?.fingerprint?.os).toBe('android');
      expect(s23Dto.settings?.fingerprint?.clientHints?.platform).toBe('Android');
      expect(s23Dto.settings?.fingerprint?.clientHints?.platformVersion).toBe('13.0.0');
      expect(s23Dto.settings?.fingerprint?.clientHints?.model).toBe('SM-S911B');
      expect(s23Dto.settings?.fingerprint?.clientHints?.mobile).toBe(true);

      const mobileProfile = createAndroidMobileProfile('Mobile Gmail', 'Galaxy S23', { ownerId: 'gmail-test-owner' });
      expect(mobileProfile.settings.browser.version).toBe(CHROMIUM_PRODUCTION_VERSION);
      expect(mobileProfile.settings.mobile?.enable).toBe(true);
      expect(mobileProfile.settings.fingerprint?.os).toBe('android');
      expect(mobileProfile.settings.fingerprint?.clientHints?.platform).toBe('Android');
      expect(mobileProfile.settings.fingerprint?.clientHints?.platformVersion).toBe('14.0.0');
      expect(mobileProfile.settings.fingerprint?.clientHints?.model).toBe('Galaxy S23');
    });

    it('keeps injectNativeStealthPreferences seed and canvas/audio noise invariant across launches and profile renames', () => {
      const storage = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-seed-determinism-'));
      extraDirs.push(storage);

      const dto = buildAndroidPresetCreateDto('pixel8', 77);
      const profile = createProfile({
        name: 'Gmail Mobile Alpha',
        ownerId: 'gmail-test-owner',
        settings: dto.settings,
      });

      injectNativeStealthPreferences(storage, profile, profile.settings, '203.0.113.10');
      const prefs1 = JSON.parse(fs.readFileSync(path.join(storage, 'Default', 'Preferences'), 'utf8')) as {
        mahi: { seed: number; userAgent: string; canvasNoise: number };
        gologin: { canvasNoise: number; audioContext: { noiseValue: number } };
      };

      const renamedProfile = { ...profile, name: 'Gmail Mobile Renamed' };
      injectNativeStealthPreferences(storage, renamedProfile, renamedProfile.settings, '203.0.113.10');
      const prefs2 = JSON.parse(fs.readFileSync(path.join(storage, 'Default', 'Preferences'), 'utf8')) as {
        mahi: { seed: number; userAgent: string; canvasNoise: number };
        gologin: { canvasNoise: number; audioContext: { noiseValue: number } };
      };

      expect(prefs2.mahi.seed).toBe(prefs1.mahi.seed);
      expect(prefs2.mahi.userAgent).toBe(prefs1.mahi.userAgent);
      expect(prefs2.gologin.canvasNoise).toBe(prefs1.gologin.canvasNoise);
      expect(prefs2.gologin.audioContext.noiseValue).toBe(prefs1.gologin.audioContext.noiseValue);
    });
  });

  describe('Priority #4 — Staged CDP Browser.close + SingletonLock Wait Shutdown', () => {
    it('executes CDP Browser.close and waits for SingletonLock release before markCleanExit without force-kill', async () => {
      const profile = createProfile({
        name: 'Graceful Shutdown Gmail Profile',
        ownerId: 'gmail-test-owner',
        settings: getDefaultProfileSettings(),
      });

      const lockPath = path.join(profile.storagePath, 'SingletonLock');
      fs.writeFileSync(lockPath, 'lock-active', 'utf8');

      const fakeChild = createFakeChild(74123);
      const events: string[] = [];

      mockLaunchBrowser.mockResolvedValueOnce({
        process: fakeChild,
        pid: 74123,
        profileId: profile.id,
        startedAt: new Date().toISOString(),
        executablePath: 'chrome.exe',
        storageDir: profile.storagePath,
        debugPort: 9333,
      });

      mockCloseBrowserViaCdp.mockImplementationOnce(async () => {
        events.push('cdp_close_sent');
        setTimeout(() => {
          events.push('lock_unlinked');
          if (fs.existsSync(lockPath)) {
            fs.unlinkSync(lockPath);
          }
          fakeChild.emit('exit', 0, null);
        }, 120);
        return true;
      });

      const terminateSpy = vi.spyOn(platformAdapter, 'terminateProcess');
      mockMarkCleanExit.mockImplementation(() => {
        events.push(`mark_clean_exit:lock=${fs.existsSync(lockPath)}`);
      });

      const started = await processManager.startProfile(profile.id);
      expect(started.success).toBe(true);
      expect(getProfileById(profile.id)?.status).toBe('RUNNING');

      const stopped = await processManager.stopProfile(profile.id);
      expect(stopped.success).toBe(true);

      expect(mockCloseBrowserViaCdp).toHaveBeenCalledWith(profile.id, 9333, 2000);
      expect(terminateSpy).not.toHaveBeenCalled();
      expect(fs.existsSync(lockPath)).toBe(false);
      expect(events).toEqual(['cdp_close_sent', 'lock_unlinked', 'mark_clean_exit:lock=false']);
      expect(getProfileById(profile.id)?.status).toBe('STOPPED');
    });

    it('falls back to graceful WM_CLOSE / SIGTERM terminateProcess with storageDir lock wait when CDP close is unavailable', async () => {
      const profile = createProfile({
        name: 'Fallback Shutdown Profile',
        ownerId: 'gmail-test-owner',
        settings: getDefaultProfileSettings(),
      });

      const fakeChild = createFakeChild(74124);
      mockLaunchBrowser.mockResolvedValueOnce({
        process: fakeChild,
        pid: 74124,
        profileId: profile.id,
        startedAt: new Date().toISOString(),
        executablePath: 'chrome.exe',
        storageDir: profile.storagePath,
      });

      mockCloseBrowserViaCdp.mockResolvedValueOnce(false);
      const terminateSpy = vi.spyOn(platformAdapter, 'terminateProcess').mockResolvedValueOnce(true);

      const started = await processManager.startProfile(profile.id);
      expect(started.success).toBe(true);

      const stopped = await processManager.stopProfile(profile.id);
      expect(stopped.success).toBe(true);

      expect(mockCloseBrowserViaCdp).toHaveBeenCalledTimes(1);
      expect(terminateSpy).toHaveBeenCalledWith(74124, 3500, {
        storageDir: profile.storagePath,
        lockReleaseTimeoutMs: 1500,
      });
      expect(mockMarkCleanExit).toHaveBeenCalledWith(profile.storagePath, profile.name);
      expect(getProfileById(profile.id)?.status).toBe('STOPPED');
    });

    it('waitForProcessAndLockRelease blocks until SingletonLock is released', async () => {
      const lockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-lock-wait-'));
      extraDirs.push(lockDir);
      const lockFile = path.join(lockDir, 'SingletonLock');

      expect(platformAdapter.hasSingletonLock(lockDir)).toBe(false);
      expect(await platformAdapter.waitForProcessAndLockRelease(999999, lockDir, 300)).toBe(true);

      fs.writeFileSync(lockFile, 'busy', 'utf8');
      expect(platformAdapter.hasSingletonLock(lockDir)).toBe(true);
      setTimeout(() => {
        if (fs.existsSync(lockFile)) fs.unlinkSync(lockFile);
      }, 150);

      const unlocked = await platformAdapter.waitForProcessAndLockRelease(999999, lockDir, 1500);
      expect(unlocked).toBe(true);
      expect(platformAdapter.hasSingletonLock(lockDir)).toBe(false);

      fs.writeFileSync(lockFile, 'stuck', 'utf8');
      const timedOut = await platformAdapter.waitForProcessAndLockRelease(999999, lockDir, 180);
      expect(timedOut).toBe(false);
    });
  });
});
