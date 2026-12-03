import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  prepareCleanProfilePreferences,
  buildSanitizedLaunchArgs,
  ensureProfileStealthExtension,
  prepareSessionPersistence,
  resolveStealthScriptPayload,
} from '../../02_BROWSER/launcher.js';
import { getDefaultProfileSettings, generateConsistentEnvironmentSettings } from '../../10_CONFIG/shared/constants/defaults.js';
import { CURRENT_ENGINE_DISTRIBUTION } from '../../10_CONFIG/engine-config.js';
import {
  activateProfilesWithSync,
  mergePreservedProfileSettings,
} from '../../01_UI/utils/profile-sync-helpers.js';
import type { Profile } from '../../10_CONFIG/shared/types/profile.js';

describe('Clean Profile Launch Experience & Suppressions', () => {
  let tempStorageDir: string;

  beforeEach(() => {
    tempStorageDir = path.join(
      os.tmpdir(),
      `mahi-clean-launch-test-${Date.now()}-${Math.random().toString(36).substring(7)}`
    );
    fs.mkdirSync(tempStorageDir, { recursive: true });
  });

  afterEach(() => {
    try {
      if (fs.existsSync(tempStorageDir)) {
        fs.rmSync(tempStorageDir, { recursive: true, force: true });
      }
    } catch {}
  });

  it('creates the First Run sentinel file to suppress Chromium first-run dialogs', () => {
    prepareCleanProfilePreferences(tempStorageDir, 'Test Profile', '');

    const firstRunPath = path.join(tempStorageDir, 'First Run');
    expect(fs.existsSync(firstRunPath)).toBe(true);
  });

  it('initializes Local State with metrics reporting disabled, welcome page acknowledged, and visible profile identity', () => {
    prepareCleanProfilePreferences(tempStorageDir, 'Test Profile', '');

    const localStatePath = path.join(tempStorageDir, 'Local State');
    expect(fs.existsSync(localStatePath)).toBe(true);

    const localState = JSON.parse(fs.readFileSync(localStatePath, 'utf8'));
    expect(localState.browser?.has_seen_welcome_page).toBe(true);
    expect(localState.metrics?.reporting_enabled).toBe(false);
    expect(localState.profile?.info_cache?.Default?.name).toBe('Test Profile');
  });

  it('pre-seeds Default/Preferences with suppressions, New Tab starter defaults, and zero about:blank startup_urls', () => {
    prepareCleanProfilePreferences(tempStorageDir, 'Alpha Profile', 'about:blank');

    const prefsPath = path.join(tempStorageDir, 'Default', 'Preferences');
    expect(fs.existsSync(prefsPath)).toBe(true);

    const prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));

    // Browser level
    expect(prefs.browser?.has_seen_welcome_page).toBe(true);
    expect(prefs.browser?.check_default_browser).toBe(false);
    expect(prefs.browser?.show_update_promotion_info_bar).toBe(false);
    expect(prefs.browser?.default_browser_infobar_last_declined).toBeGreaterThan(0);

    // Distribution / First Run level
    expect(prefs.distribution?.skip_first_run_ui).toBe(true);
    expect(prefs.distribution?.suppress_first_run_bubble).toBe(true);
    expect(prefs.distribution?.suppress_first_run_default_browser_prompt).toBe(true);
    expect(prefs.distribution?.make_chrome_default_for_user).toBe(false);

    // Signin & Sync promo level
    expect(prefs.signin?.allowed).toBe(false);
    expect(prefs.sync_promo?.show_on_first_run_allowed).toBe(false);
    expect(prefs.sync_promo?.user_skipped).toBe(true);

    // Privacy Sandbox level
    expect(prefs.privacy_sandbox?.m1?.consent_decision_made).toBe(true);
    expect(prefs.privacy_sandbox?.m1?.notice_acknowledged).toBe(true);
    expect(prefs.privacy_sandbox?.m1?.row_notice_acknowledged).toBe(true);

    // Session & profile level (never injects about:blank)
    expect(prefs.session?.restore_on_startup).toBe(1);
    expect(prefs.session?.startup_urls).toBeUndefined();
    expect(prefs.profile?.exit_type).toBe('Normal');
    expect(prefs.profile?.exited_cleanly).toBe(true);
    expect(prefs.profile?.name).toBe('Alpha Profile');
    expect(prefs.bookmark_bar?.show_on_all_tabs).toBe(true);
    expect(prefs.custom_links?.initialized).toBe(true);
    expect(Array.isArray(prefs.custom_links?.list)).toBe(true);
    expect(fs.existsSync(path.join(tempStorageDir, 'Default', 'Bookmarks'))).toBe(true);
  });

  it('non-destructively migrates existing profiles without modifying cookies or existing user settings', () => {
    const defaultDir = path.join(tempStorageDir, 'Default');
    fs.mkdirSync(defaultDir, { recursive: true });

    // Existing pre-existing preferences with user data
    const existingPrefs = {
      profile: {
        name: 'Existing Work Profile',
        custom_user_setting: 'keep_this_intact',
      },
      extensions: {
        pinned_extensions: ['extension_abc'],
      },
      custom_cookie_jar_state: {
        total_cookies: 42,
      },
    };
    fs.writeFileSync(path.join(defaultDir, 'Preferences'), JSON.stringify(existingPrefs, null, 2), 'utf8');

    // Run clean profile configuration
    prepareCleanProfilePreferences(tempStorageDir, 'Existing Work Profile');

    const updated = JSON.parse(fs.readFileSync(path.join(defaultDir, 'Preferences'), 'utf8'));

    // Existing keys preserved
    expect(updated.profile.custom_user_setting).toBe('keep_this_intact');
    expect(updated.extensions.pinned_extensions).toEqual(['extension_abc']);
    expect(updated.custom_cookie_jar_state.total_cookies).toBe(42);

    // Clean baseline keys added
    expect(updated.browser?.check_default_browser).toBe(false);
    expect(updated.distribution?.skip_first_run_ui).toBe(true);
    expect(updated.signin?.allowed).toBe(false);
    expect(updated.profile?.exited_cleanly).toBe(true);
  });

  it('buildSanitizedLaunchArgs includes required clean flags and avoids automation switches in normal mode', () => {
    const args = buildSanitizedLaunchArgs({
      storageDir: tempStorageDir,
      debugPort: 9222,
      loadExtensionsArg: 'C:/fake/ext',
      settings: {
        display: { screenWidth: 1920, screenHeight: 1080 },
        browser: { userAgent: 'Mozilla/5.0 TestUA' },
      },
      mode: 'normal',
    });

    // Contains mandatory clean flags
    expect(args).toContain('--no-first-run');
    expect(args).toContain('--no-default-browser-check');
    expect(args).toContain('--disable-search-engine-choice-screen');
    expect(args).toContain('--disable-infobars');
    expect(args).toContain('--disable-component-update');
    expect(args).toContain('--disable-domain-reliability');
    expect(args).toContain('--suppress-message-center-popups');

    // Normal mode must NEVER pass automation banners or unsafe flags
    expect(args).not.toContain('--enable-automation');
    expect(args).not.toContain('--test-type');
  });

  it('defaults profile settings cleanly to native New Tab Page without about:blank placeholders', () => {
    const defaultSettings = getDefaultProfileSettings();
    expect(defaultSettings.browser.startupUrl).toBe('');
    expect(defaultSettings.browser.homepage).toBe('');

    const consistentSettings = generateConsistentEnvironmentSettings();
    expect(consistentSettings.browser.startupUrl).toBe('');
    expect(consistentSettings.browser.homepage).toBe('');
  });

  it('suppresses in-page profile pill badge by default in stealth extension', () => {
    const extDir = ensureProfileStealthExtension(tempStorageDir, 'profile_1', 'Clean User Profile');
    const contentJs = fs.readFileSync(path.join(extDir, 'content.js'), 'utf8');

    // Title branding is preserved for window/tab identification
    expect(contentJs).toContain('updateTitle');
    expect(contentJs).toContain('Clean User Profile');

    // In-page pill is gated by enableInPageBadge which evaluates to false by default
    expect(contentJs).toContain('var enableInPageBadge = false;');
  });

  it('validates CURRENT_ENGINE_DISTRIBUTION policy', () => {
    expect(['CHROMIUM_PRODUCTION', 'MANAGED_CFT']).toContain(CURRENT_ENGINE_DISTRIBUTION);
  });

  it('supports extensionless CDP stealth injection and avoids toolbar Profile extension blocking', () => {
    const payload = resolveStealthScriptPayload('prof-cdp-1', 'Profile 5', getDefaultProfileSettings());
    expect(payload).toContain('webdriver');
    expect(payload).toContain('getImageData');

    // omitAction removes manifest.action ("Profile X" puzzle popup) while preserving declarative_net_request
    const silentExtDir = ensureProfileStealthExtension(tempStorageDir, 'prof-cdp-1', 'Profile 5', undefined, {
      omitAction: true,
    });
    const silentManifest = JSON.parse(fs.readFileSync(path.join(silentExtDir, 'manifest.json'), 'utf8')) as {
      action?: unknown;
    };
    expect(silentManifest.action).toBeUndefined();

    // Launch orchestrator uses extensionless CDP stealth by default and keeps Chrome Translate enabled unless opted out
    const argsDefault = buildSanitizedLaunchArgs({
      storageDir: tempStorageDir,
      settings: getDefaultProfileSettings(),
      mode: 'normal',
    });
    expect(argsDefault.some((a) => a.startsWith('--load-extension='))).toBe(false);
    const disableFeatDefault = argsDefault.find((a) => a.startsWith('--disable-features='));
    expect(disableFeatDefault).toBeDefined();
    expect(disableFeatDefault).not.toContain('Translate');

    const argsNoGoogle = buildSanitizedLaunchArgs({
      storageDir: tempStorageDir,
      settings: {
        ...getDefaultProfileSettings(),
        browser: {
          ...getDefaultProfileSettings().browser,
          googleServicesEnabled: false,
        },
      },
      mode: 'normal',
    });
    expect(argsNoGoogle.find((a) => a.startsWith('--disable-features='))).toContain('Translate');

    // First-run sign-in modal remains suppressed even when Google Services Sign-In is allowed
    prepareCleanProfilePreferences(tempStorageDir, 'Google Ready', '', undefined, {
      googleServicesEnabled: true,
    });
    const prefs = JSON.parse(fs.readFileSync(path.join(tempStorageDir, 'Default', 'Preferences'), 'utf8')) as {
      signin?: { allowed?: boolean };
      sync_promo?: { show_on_first_run_allowed?: boolean; user_skipped?: boolean };
      translate?: { enabled?: boolean };
    };
    expect(prefs.signin?.allowed).toBe(true);
    expect(prefs.sync_promo?.show_on_first_run_allowed).toBe(false);
    expect(prefs.sync_promo?.user_skipped).toBe(true);
    expect(prefs.translate?.enabled).toBe(true);
  });

  it('auto-activates CDP synchronizer on Run with Sync and preserves user browser overrides on fingerprint refresh', async () => {
    const startCalls: Array<{
      masterId: string | undefined;
      slaves: string[] | undefined;
      config: unknown;
    }> = [];
    const startedBatches: string[][] = [];
    const toasts: Array<{ type: string; title: string }> = [];

    const existingWindow = (globalThis as { window?: unknown }).window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      writable: true,
      value: {
        mahiAPI: {
          synchronizerStart: async (
            masterId?: string,
            slaves?: string[],
            config?: unknown
          ) => {
            startCalls.push({ masterId, slaves, config });
            return { enabled: true };
          },
        },
      },
    });

    try {
      const mkProfile = (id: string, status: Profile['status']): Profile => ({
        id,
        name: id,
        status,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        storagePath: tempStorageDir,
        settings: getDefaultProfileSettings(),
      });

      const ordered = await activateProfilesWithSync({
        selectedProfiles: [mkProfile('p1', 'RUNNING'), mkProfile('p2', 'READY')],
        selectedIds: ['p1', 'p2'],
        bulkStartProfiles: async (ids) => {
          startedBatches.push(ids);
        },
        fetchProfiles: async () => undefined,
        showToast: (t) => toasts.push({ type: t.type, title: t.title }),
      });

      expect(ordered).toEqual(['p1', 'p2']);
      expect(startedBatches).toEqual([['p2']]);
      expect(startCalls).toEqual([
        {
          masterId: 'p1',
          slaves: ['p2'],
          config: {
            syncClicks: true,
            syncTyping: true,
            syncScroll: true,
            syncNavigation: true,
            humanDelayMinMs: 0,
            humanDelayMaxMs: 0,
          },
        },
      ]);
      expect(toasts.some((t) => t.type === 'success' && t.title === 'Synchronizer Active')).toBe(
        true
      );
    } finally {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        writable: true,
        value: existingWindow,
      });
    }

    const existing = {
      ...getDefaultProfileSettings(),
      browser: {
        ...getDefaultProfileSettings().browser,
        customExecutablePath: 'C:\\Custom\\chrome.exe',
        enableSystemExtensions: true,
        googleServicesEnabled: false,
        restoreSessionOnStartup: false,
        imagesEnabled: false,
        mediaAutoplayEnabled: false,
        disableEncryption: true,
        startupUrl: 'https://news.ycombinator.com',
        bookmarks: [{ title: 'HN', url: 'https://news.ycombinator.com' }],
      },
      network: {
        ...getDefaultProfileSettings().network,
        directConnection: false,
        proxyId: 'proxy-123',
      },
    };
    const fresh = generateConsistentEnvironmentSettings({ os: 'windows', engine: 'chrome' });
    const merged = mergePreservedProfileSettings(existing, fresh);

    expect(merged.browser.userAgent).toBe(fresh.browser.userAgent);
    expect(merged.browser.customExecutablePath).toBe('C:\\Custom\\chrome.exe');
    expect(merged.browser.enableSystemExtensions).toBe(true);
    expect(merged.browser.googleServicesEnabled).toBe(false);
    expect(merged.browser.restoreSessionOnStartup).toBe(false);
    expect(merged.browser.imagesEnabled).toBe(false);
    expect(merged.browser.mediaAutoplayEnabled).toBe(false);
    expect(merged.browser.disableEncryption).toBe(true);
    expect(merged.browser.startupUrl).toBe('https://news.ycombinator.com');
    expect(merged.browser.bookmarks).toEqual([{ title: 'HN', url: 'https://news.ycombinator.com' }]);
    expect(merged.network.proxyId).toBe('proxy-123');
  });
});
