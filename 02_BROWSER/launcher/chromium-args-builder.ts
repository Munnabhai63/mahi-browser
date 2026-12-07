import fs from 'node:fs';
import path from 'node:path';
import type { ProxyUdpReachability } from '../../10_CONFIG/shared/types/proxy.js';
import type { StoragePreferencesConfig } from '../../10_CONFIG/shared/types/profile.js';
import {
  normalizeCustomStartupUrls,
  validateLaunchArguments,
} from '../../10_CONFIG/shared/utils/launch-arguments.js';
import type { HostDisplayBounds } from '../../10_CONFIG/shared/utils/fingerprint-coherence.js';
import {
  STARTER_NTP_CUSTOM_LINKS,
  flattenStarterBookmarksToManagedInputs,
  hasExistingBookmarksFileWithEntries,
  hasMahiOwnedBookmarks,
  mergeManagedBookmarksFile,
  normalizeCustomBookmarksToManagedInputs,
} from './starter-profile-presets.js';
import {
  log,
  debugLog,
  type LauncherProfileSettings,
  resolveEffectiveWebrtcPolicy,
  applyStrictWebrtcArgs,
  pushUniqueFlag,
} from './launcher-shared.js';

export interface PrepareCleanProfileOptions {
  restoreSessionOnStartup?: boolean;
  startupUrls?: string[];
  imagesEnabled?: boolean;
  googleServicesEnabled?: boolean;
  storage?: StoragePreferencesConfig;
  dnsServer?: string;
  proxyPref?: {
    mode: 'fixed_servers' | 'direct';
    server?: string;
    bypassList?: string;
  };
}

/**
 * Resolves a DNS server string or preset name into a Chromium DNS-over-HTTPS template URL when possible.
 */
export function resolveDnsOverHttpsTemplate(dnsServer?: string): string | undefined {
  const raw = typeof dnsServer === 'string' ? dnsServer.trim() : '';
  if (!raw) return undefined;
  if (/^https:\/\/[^\s]+$/i.test(raw)) return raw;
  const lowered = raw.toLowerCase();
  if (lowered === 'cloudflare' || raw === '1.1.1.1' || raw === '1.0.0.1') {
    return 'https://cloudflare-dns.com/dns-query';
  }
  if (lowered === 'google' || raw === '8.8.8.8' || raw === '8.8.4.4') {
    return 'https://dns.google/dns-query';
  }
  if (lowered === 'quad9' || raw === '9.9.9.9') {
    return 'https://dns.quad9.net/dns-query';
  }
  if (lowered === 'adguard' || raw === '94.140.14.14') {
    return 'https://dns.adguard-dns.com/dns-query';
  }
  return undefined;
}

export type ProxyProtocolNormalized = 'http' | 'https' | 'socks4' | 'socks5';

export interface ProxyRelayPlan {
  protocol: ProxyProtocolNormalized;
  host: string;
  port: number;
  hasCredentials: boolean;
  relayKind: 'socks5-relay' | 'http-tunnel' | 'direct';
}

/**
 * Strips any embedded credentials (user:pass@) and validates proxy URI format
 * before writing into Chromium CLI flags or Default/Preferences.proxy.
 */
export function sanitizeProxyServerForChrome(rawServer?: string): string | undefined {
  const trimmed = typeof rawServer === 'string' ? rawServer.trim() : '';
  if (!trimmed) return undefined;

  const schemeMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.*)$/);
  let normalized = trimmed;
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    let authority = schemeMatch[2].replace(/\/+$/, '');
    const atIdx = authority.lastIndexOf('@');
    if (atIdx !== -1) {
      authority = authority.slice(atIdx + 1);
    }
    if (!authority) return undefined;
    normalized = `${scheme}://${authority}`;
  } else if (trimmed.includes('@')) {
    const atIdx = trimmed.lastIndexOf('@');
    normalized = trimmed.slice(atIdx + 1).replace(/\/+$/, '');
  }

  try {
    const parsed = new URL(normalized.includes('://') ? normalized : `http://${normalized}`);
    if (!parsed.hostname) return undefined;
  } catch {
    return undefined;
  }

  return normalized;
}

/**
 * Determines how a profile's proxy connects to Chromium so --proxy-server and
 * Default/Preferences.proxy match the exact protocol spoken by our local relay.
 */
export function resolveProxyRelayPlan(input: {
  protocol?: string;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
}): ProxyRelayPlan | null {
  const sanitized = sanitizeProxyServerForChrome(input.host);
  const rawHost = sanitized || (typeof input.host === 'string' ? input.host.trim() : '');
  const cleanHost = rawHost.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '').split('/')[0].trim();
  const port = Number(input.port);
  if (!cleanHost || !Number.isFinite(port) || port < 1 || port > 65535) {
    return null;
  }

  const rawProto = String(input.protocol || 'http').trim().toLowerCase();
  const protocol: ProxyProtocolNormalized =
    rawProto === 'https' || rawProto === 'socks4' || rawProto === 'socks5' ? rawProto : 'http';
  const hasCredentials = Boolean(
    (typeof input.username === 'string' && input.username.length > 0) ||
      (typeof input.password === 'string' && input.password.length > 0)
  );

  if (protocol === 'socks5' || protocol === 'socks4') {
    return { protocol, host: cleanHost, port, hasCredentials, relayKind: 'socks5-relay' };
  }
  if (protocol === 'https' || hasCredentials) {
    return { protocol, host: cleanHost, port, hasCredentials, relayKind: 'http-tunnel' };
  }
  return { protocol, host: cleanHost, port, hasCredentials: false, relayKind: 'direct' };
}

/**
 * Builds Chromium proxy CLI flags without emitting --host-resolver-rules by default
 * (avoids the unsupported-flag banner and prevents MAP * 0.0.0.0 from breaking local relays).
 */
export function buildProxyLaunchArgs(proxyServer?: string, bypassList = '<-loopback>'): string[] {
  const cleanServer = sanitizeProxyServerForChrome(proxyServer);
  if (!cleanServer) {
    return ['--no-proxy-server'];
  }
  return [`--proxy-server=${cleanServer}`, `--proxy-bypass-list=${bypassList || '<-loopback>'}`];
}

/**
 * Legacy --host-resolver-rules helper. Returns null by default because Chromium triggers an
 * unsupported command-line flag warning banner AND MAP * 0.0.0.0 breaks local proxy relays.
 */
export function buildProxyHostResolverRule(
  proxyProtocol: string,
  proxyHost: string,
  options?: { forceLegacyFlag?: boolean; usingLocalRelay?: boolean }
): string | null {
  if (!options?.forceLegacyFlag || options?.usingLocalRelay) {
    return null;
  }
  const host = typeof proxyHost === 'string' ? proxyHost.trim() : '';
  if (!host || proxyProtocol.toLowerCase() === 'socks4') {
    return null;
  }
  return `MAP * 0.0.0.0 , EXCLUDE ${host}, EXCLUDE 127.0.0.1, EXCLUDE localhost`;
}

/**
 * Remove stale lock files left by previous crashed Chromium sessions
 */
export function cleanupStaleLocks(storageDir: string): void {
  const lockFiles = [
    'SingletonLock',
    'SingletonCookie',
    'SingletonSocket',
    'lockfile',
    'parent.lock',
    'DevToolsActivePort',
  ];

  for (const lockFile of lockFiles) {
    const lockPath = path.join(storageDir, lockFile);
    try {
      if (fs.existsSync(lockPath)) {
        fs.rmSync(lockPath, { force: true, recursive: true });
        debugLog(`[Launcher Step 3/7] Cleaned up stale lock file: ${lockFile}`);
      }
    } catch (err) {
      debugLog(`[Launcher Step 3/7] Warning: Could not remove lock file ${lockFile}: ${err}`);
    }
  }
}

/**
 * Checks if a profile storage directory has saved session data (tabs, windows, history).
 */
export function hasExistingSession(storageDir: string): boolean {
  try {
    const defaultDir = path.join(storageDir, 'Default');
    if (!fs.existsSync(defaultDir)) return false;

    const sessionsDir = path.join(defaultDir, 'Sessions');
    if (fs.existsSync(sessionsDir)) {
      const files = fs.readdirSync(sessionsDir);
      if (files.some((f) => (f.startsWith('Session_') || f.startsWith('Tabs_')) && !f.endsWith('-journal'))) {
        return true;
      }
    }

    const currentSession = path.join(defaultDir, 'Current Session');
    if (fs.existsSync(currentSession)) {
      if (fs.statSync(currentSession).size > 0) return true;
    }

    const historyFile = path.join(defaultDir, 'History');
    if (fs.existsSync(historyFile) && fs.statSync(historyFile).size > 0) {
      return true;
    }
  } catch (err) {
    log.debug('Session presence probe failed cleanly', {
      storageDir,
      err: err instanceof Error ? err.message : String(err),
    });
  }
  return false;
}

/**
 * Ensures Chromium profile preferences and baseline marker files are configured
 * for a clean, production-ready browsing launch experience:
 * - Suppresses first-run onboarding, welcome page, and what's new prompts
 * - Suppresses default browser checks and infobars
 * - Suppresses Chrome sign-in promos and sync onboarding
 * - Suppresses Privacy Sandbox intro dialogs
 * - Suppresses metrics and crash report opt-ins
 * - Configures clean session persistence and normal exit recovery
 * - Preserves existing user cookies, sessions, history, and extensions safely.
 */
export function prepareCleanProfilePreferences(
  storageDir: string,
  profileName?: string,
  startupUrl?: string,
  bookmarks?: Array<{ title: string; url: string }>,
  options?: PrepareCleanProfileOptions
): void {
  try {
    // 1. First Run marker file suppression:
    // Chromium checks for the existence of "First Run" in the user data dir.
    // Creating this sentinel file tells Chromium the first run flow has already completed.
    const firstRunSentinel = path.join(storageDir, 'First Run');
    if (!fs.existsSync(firstRunSentinel)) {
      try {
        fs.writeFileSync(firstRunSentinel, '', 'utf8');
      } catch (err) {
        log.warn('Failed writing Chromium First Run sentinel file', {
          firstRunSentinel,
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 2. Prepare Local State (browser-wide preferences)
    const localStatePath = path.join(storageDir, 'Local State');
    interface ChromiumLocalStateDoc {
      browser?: {
        has_seen_welcome_page?: boolean;
        enabled_labs_experiments?: unknown[];
        [key: string]: unknown;
      };
      metrics?: {
        reporting_enabled?: boolean;
        [key: string]: unknown;
      };
      profile?: {
        info_cache?: Record<string, Record<string, unknown>>;
        [key: string]: unknown;
      };
      [key: string]: unknown;
    }
    let localState: ChromiumLocalStateDoc = {};
    let skipLocalStateWrite = false;
    if (fs.existsSync(localStatePath)) {
      try {
        const rawLocalState = fs.readFileSync(localStatePath, 'utf8').replace(/^\uFEFF/, '');
        const parsedLocalState = JSON.parse(rawLocalState) as unknown;
        if (!parsedLocalState || typeof parsedLocalState !== 'object' || Array.isArray(parsedLocalState)) {
          skipLocalStateWrite = true;
        } else {
          localState = parsedLocalState as ChromiumLocalStateDoc;
        }
      } catch {
        // Preserve existing Local State (including os_crypt.encrypted_key) rather than overwriting with {}.
        skipLocalStateWrite = true;
      }
    }
    if (!localState.browser || typeof localState.browser !== 'object') {
      localState.browser = {};
    }
    localState.browser.has_seen_welcome_page = true;
    localState.browser.enabled_labs_experiments = localState.browser.enabled_labs_experiments || [];

    if (!localState.metrics || typeof localState.metrics !== 'object') {
      localState.metrics = {};
    }
    localState.metrics.reporting_enabled = false;

    const cleanProfileName = typeof profileName === 'string' ? profileName.trim() : '';
    if (cleanProfileName) {
      if (!localState.profile || typeof localState.profile !== 'object') {
        localState.profile = {};
      }
      if (!localState.profile.info_cache || typeof localState.profile.info_cache !== 'object') {
        localState.profile.info_cache = {};
      }
      const existingDefaultCache =
        localState.profile.info_cache.Default && typeof localState.profile.info_cache.Default === 'object'
          ? localState.profile.info_cache.Default
          : {};
      localState.profile.info_cache.Default = {
        ...existingDefaultCache,
        name: cleanProfileName,
        is_using_default_name: false,
        active_time: existingDefaultCache.active_time ?? Date.now() / 1000,
      };
    }

    if (!skipLocalStateWrite) {
      try {
        fs.writeFileSync(localStatePath, JSON.stringify(localState, null, 2), 'utf8');
      } catch (lsErr) {
        debugLog(`[Launcher] Note: Could not write Local State: ${lsErr}`);
      }
    } else {
      debugLog('[Launcher] Preserved existing Local State (unreadable/non-object JSON; skipped write to protect os_crypt).');
    }

    // 3. Prepare Default/Preferences (profile-specific preferences)
    const defaultDir = path.join(storageDir, 'Default');
    if (!fs.existsSync(defaultDir)) {
      fs.mkdirSync(defaultDir, { recursive: true });
    }

    const prefsPath = path.join(defaultDir, 'Preferences');
    interface ChromiumBaselinePrefsDoc {
      browser?: {
        has_seen_welcome_page?: boolean;
        check_default_browser?: boolean;
        default_browser_infobar_last_declined?: number;
        show_update_promotion_info_bar?: boolean;
        clear_data?: { time_period?: number; [key: string]: unknown };
        [key: string]: unknown;
      };
      distribution?: Record<string, unknown>;
      signin?: { allowed?: boolean; [key: string]: unknown };
      sync_promo?: { show_on_first_run_allowed?: boolean; user_skipped?: boolean; [key: string]: unknown };
      privacy_sandbox?: {
        m1?: Record<string, unknown>;
        page_learn_more_clicked?: boolean;
        [key: string]: unknown;
      };
      session?: { restore_on_startup?: number; startup_urls?: string[]; [key: string]: unknown };
      profile?: {
        exit_type?: string;
        exited_cleanly?: boolean;
        name?: string;
        password_manager_enabled?: boolean;
        default_content_setting_values?: Record<string, number>;
        [key: string]: unknown;
      };
      credentials_enable_service?: boolean;
      history?: { saving_disabled?: boolean; [key: string]: unknown };
      translate?: { enabled?: boolean; [key: string]: unknown };
      dns_over_https?: { mode?: string; templates?: string; [key: string]: unknown };
      proxy?: { mode: string; server?: string; bypass_list?: string; [key: string]: unknown };
      [key: string]: unknown;
    }
    let prefs: ChromiumBaselinePrefsDoc = {};
    if (fs.existsSync(prefsPath)) {
      try {
        const rawPrefs = fs.readFileSync(prefsPath, 'utf8').replace(/^\uFEFF/, '');
        const parsedPrefs = JSON.parse(rawPrefs) as unknown;
        if (!parsedPrefs || typeof parsedPrefs !== 'object' || Array.isArray(parsedPrefs)) {
          debugLog('[Launcher] Preserved existing Default/Preferences (non-object JSON; skipped write).');
          return;
        }
        prefs = parsedPrefs as ChromiumBaselinePrefsDoc;
      } catch {
        debugLog('[Launcher] Preserved existing Default/Preferences (unparseable JSON; skipped write).');
        return;
      }
    }

    // Browser level: first-run & default browser prompts
    if (!prefs.browser || typeof prefs.browser !== 'object') {
      prefs.browser = {};
    }
    prefs.browser.has_seen_welcome_page = true;
    prefs.browser.check_default_browser = false;
    // Chromium checks this timestamp to decide whether to re-prompt
    prefs.browser.default_browser_infobar_last_declined =
      prefs.browser.default_browser_infobar_last_declined || 13350000000000000;
    prefs.browser.show_update_promotion_info_bar = false;
    prefs.browser.clear_data = prefs.browser.clear_data || { time_period: 0 };

    // Distribution level: installer/welcome suppressions
    if (!prefs.distribution || typeof prefs.distribution !== 'object') {
      prefs.distribution = {};
    }
    prefs.distribution.import_bookmarks = false;
    prefs.distribution.import_history = false;
    prefs.distribution.import_search_engine = false;
    prefs.distribution.make_chrome_default_for_user = false;
    prefs.distribution.skip_first_run_ui = true;
    prefs.distribution.suppress_first_run_bubble = true;
    prefs.distribution.suppress_first_run_default_browser_prompt = true;

    // Signin & Sync promo suppression (unless Google Services explicitly enabled)
    if (!prefs.signin || typeof prefs.signin !== 'object') {
      prefs.signin = {};
    }
    prefs.signin.allowed = options?.googleServicesEnabled === true;

    if (!prefs.sync_promo || typeof prefs.sync_promo !== 'object') {
      prefs.sync_promo = {};
    }
    prefs.sync_promo.show_on_first_run_allowed = false;
    prefs.sync_promo.user_skipped = true;

    if (options?.googleServicesEnabled !== false) {
      if (!prefs.translate || typeof prefs.translate !== 'object') {
        prefs.translate = {};
      }
      prefs.translate.enabled = true;
    }

    // Privacy Sandbox intro suppression
    if (!prefs.privacy_sandbox || typeof prefs.privacy_sandbox !== 'object') {
      prefs.privacy_sandbox = {};
    }
    if (!prefs.privacy_sandbox.m1 || typeof prefs.privacy_sandbox.m1 !== 'object') {
      prefs.privacy_sandbox.m1 = {};
    }
    prefs.privacy_sandbox.m1.consent_decision_made = true;
    prefs.privacy_sandbox.m1.notice_acknowledged = true;
    prefs.privacy_sandbox.m1.row_notice_acknowledged = true;
    prefs.privacy_sandbox.page_learn_more_clicked = true;

    // Session persistence, Start URL & clean exit (never write about:blank)
    if (!prefs.session || typeof prefs.session !== 'object') {
      prefs.session = {};
    }
    const cleanStartupUrls = normalizeCustomStartupUrls(startupUrl, options?.startupUrls);
    const existingStartupUrls = Array.isArray(prefs.session.startup_urls)
      ? normalizeCustomStartupUrls(undefined, prefs.session.startup_urls)
      : [];
    const shouldRestoreSession =
      options?.restoreSessionOnStartup !== false && options?.storage?.session !== false;

    if (shouldRestoreSession) {
      prefs.session.restore_on_startup = 1; // 1 = RESTORE_LAST_SESSION
      if (cleanStartupUrls.length > 0 && existingStartupUrls.length === 0) {
        prefs.session.startup_urls = cleanStartupUrls;
      } else if (existingStartupUrls.length > 0) {
        prefs.session.startup_urls = existingStartupUrls;
      } else {
        delete prefs.session.startup_urls;
      }
    } else if (cleanStartupUrls.length > 0) {
      prefs.session.restore_on_startup = 4; // 4 = OPEN_SPECIFIC_URLS
      prefs.session.startup_urls = cleanStartupUrls;
    } else {
      prefs.session.restore_on_startup = 5; // 5 = OPEN_NEW_TAB_PAGE
      delete prefs.session.startup_urls;
    }

    if (!prefs.profile || typeof prefs.profile !== 'object') {
      prefs.profile = {};
    }
    prefs.profile.exit_type = 'Normal';
    prefs.profile.exited_cleanly = true;
    if (cleanProfileName) {
      prefs.profile.name = cleanProfileName;
    }

    // Content settings: Allow pop-ups & redirects (e.g., YouTube/Google Ads window.open & ad-tracking tabs),
    // and configure image loading if requested.
    if (
      !prefs.profile.default_content_setting_values ||
      typeof prefs.profile.default_content_setting_values !== 'object'
    ) {
      prefs.profile.default_content_setting_values = {};
    }
    prefs.profile.default_content_setting_values.popups = 1;
    if (options?.imagesEnabled === false || options?.imagesEnabled === true) {
      prefs.profile.default_content_setting_values.images = options.imagesEnabled === false ? 2 : 1;
    }

    // Storage saving toggles: Passwords & History
    if (options?.storage) {
      if (typeof options.storage.passwords === 'boolean') {
        prefs.credentials_enable_service = options.storage.passwords;
        prefs.profile.password_manager_enabled = options.storage.passwords;
      }
      if (typeof options.storage.history === 'boolean') {
        if (!prefs.history || typeof prefs.history !== 'object') {
          prefs.history = {};
        }
        prefs.history.saving_disabled = options.storage.history === false;
      }
    }

    // Custom DNS preference
    if (options?.dnsServer?.trim()) {
      const dohTemplate = resolveDnsOverHttpsTemplate(options.dnsServer);
      if (dohTemplate) {
        prefs.dns_over_https = {
          mode: 'secure',
          templates: dohTemplate,
        };
      }
      prefs.mahi_dns_server = options.dnsServer.trim();
    }

    // Chrome >= 135 Preferences.proxy configuration
    if (options?.proxyPref) {
      const cleanServer =
        options.proxyPref.mode === 'fixed_servers' ? sanitizeProxyServerForChrome(options.proxyPref.server) : undefined;
      if (options.proxyPref.mode === 'fixed_servers' && cleanServer) {
        prefs.proxy = {
          mode: 'fixed_servers',
          server: cleanServer,
          bypass_list: options.proxyPref.bypassList || '<-loopback>',
        };
      } else {
        prefs.proxy = { mode: 'direct' };
      }
    }

    // New Tab Page Speed Dial shortcuts (non-destructive seed on fresh profiles)
    const existingCustomLinks = (prefs as { custom_links?: { initialized?: boolean; list?: unknown[] } }).custom_links;
    if (
      !existingCustomLinks ||
      typeof existingCustomLinks !== 'object' ||
      (!existingCustomLinks.initialized && !Array.isArray(existingCustomLinks.list))
    ) {
      (prefs as { custom_links?: Record<string, unknown> }).custom_links = {
        initialized: true,
        list: STARTER_NTP_CUSTOM_LINKS.map((item) => ({ ...item })),
      };
    }

    // Bookmarks bar visibility & non-destructive starter/custom bookmarks seeding
    if (options?.storage?.bookmarks !== false) {
      const bookmarkBarPref = (prefs as { bookmark_bar?: Record<string, unknown> }).bookmark_bar || {};
      (prefs as { bookmark_bar?: Record<string, unknown> }).bookmark_bar = {
        ...bookmarkBarPref,
        show_on_all_tabs: true,
      };
      const bookmarksPath = path.join(defaultDir, 'Bookmarks');
      const nowChromeEpoch = String((Date.now() + 11644473600000) * 1000);
      if (Array.isArray(bookmarks) && bookmarks.length > 0) {
        try {
          mergeManagedBookmarksFile(
            bookmarksPath,
            normalizeCustomBookmarksToManagedInputs(bookmarks),
            nowChromeEpoch
          );
        } catch (bmErr) {
          debugLog(`[Launcher] Note: Could not merge custom Bookmarks: ${bmErr}`);
        }
      } else if (!hasExistingBookmarksFileWithEntries(bookmarksPath) || hasMahiOwnedBookmarks(bookmarksPath)) {
        try {
          mergeManagedBookmarksFile(
            bookmarksPath,
            flattenStarterBookmarksToManagedInputs(),
            nowChromeEpoch
          );
        } catch (bmErr) {
          debugLog(`[Launcher] Note: Could not merge starter Bookmarks: ${bmErr}`);
        }
      }
    }

    // Write back safely without corrupting any other existing preferences
    fs.writeFileSync(prefsPath, JSON.stringify(prefs, null, 2), 'utf8');
    debugLog(`[Launcher] Configured clean profile baseline preferences for: ${storageDir}`);
  } catch (err) {
    debugLog(`[Launcher] Warning: Failed to configure clean profile preferences: ${err}`);
  }
}

/**
 * Writes Chrome >= 135 Default/Preferences.proxy configuration safely without overwriting other keys.
 */
export function writeChromeProxyPreferences(
  storageDir: string,
  proxyPref: { mode: 'fixed_servers' | 'direct'; server?: string; bypassList?: string }
): void {
  try {
    const defaultDir = path.join(storageDir, 'Default');
    if (!fs.existsSync(defaultDir)) {
      fs.mkdirSync(defaultDir, { recursive: true });
    }
    const prefsPath = path.join(defaultDir, 'Preferences');
    let prefs: Record<string, unknown> = {};
    if (fs.existsSync(prefsPath)) {
      try {
        prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8')) as Record<string, unknown>;
      } catch {
        prefs = {};
      }
    }
    const cleanServer =
      proxyPref.mode === 'fixed_servers' ? sanitizeProxyServerForChrome(proxyPref.server) : undefined;
    prefs.proxy =
      proxyPref.mode === 'fixed_servers' && cleanServer
        ? {
            mode: 'fixed_servers',
            server: cleanServer,
            bypass_list: proxyPref.bypassList || '<-loopback>',
          }
        : { mode: 'direct' };
    fs.writeFileSync(prefsPath, JSON.stringify(prefs, null, 2), 'utf8');
  } catch (err) {
    debugLog(`[Launcher] Note: Failed updating Preferences.proxy: ${err}`);
  }
}

/**
 * Ensures Chromium profile preferences are properly configured for full session persistence
 * ("Continue where you left off") and clean exit recovery.
 */
export function prepareSessionPersistence(
  storageDir: string,
  profileName?: string,
  startupUrl?: string,
  bookmarks?: Array<{ title: string; url: string }>,
  options?: PrepareCleanProfileOptions
): void {
  prepareCleanProfilePreferences(storageDir, profileName, startupUrl, bookmarks, options);
}

/**
 * Marks profile as exited cleanly when browser stops.
 */
export function markCleanExit(storageDir: string, _profileName?: string): void {
  try {
    const prefsPath = path.join(storageDir, 'Default', 'Preferences');
    if (fs.existsSync(prefsPath)) {
      const raw = fs.readFileSync(prefsPath, 'utf8');
      const prefs = JSON.parse(raw);
      if (!prefs.profile || typeof prefs.profile !== 'object') {
        prefs.profile = {};
      }
      prefs.profile.exit_type = 'Normal';
      prefs.profile.exited_cleanly = true;

      if (!prefs.session || typeof prefs.session !== 'object') {
        prefs.session = {};
      }
      if (prefs.session.restore_on_startup !== 4 && prefs.session.restore_on_startup !== 5) {
        prefs.session.restore_on_startup = 1;
      }

      fs.writeFileSync(prefsPath, JSON.stringify(prefs, null, 2), 'utf8');
      debugLog(`[Launcher] Clean exit state marked in Preferences for: ${storageDir}`);
    }
  } catch (err) {
    debugLog(`[Launcher] Note during markCleanExit: ${err}`);
  }
}

/**
 * Options for generating sanitized launch arguments.
 */
export interface SanitizedLaunchArgsOptions {
  storageDir: string;
  debugPort?: number;
  useRemoteDebuggingPipe?: boolean;
  loadExtensionsArg?: string;
  settings?: LauncherProfileSettings | null;
  mode?: 'normal' | 'automation';
  isNativeStealth?: boolean;
  allowCdpDebugPort?: boolean;
  hostDisplay?: HostDisplayBounds | null;
}

export interface ProxyUdpLaunchDecision {
  quicArg: '--enable-quic' | '--disable-quic' | null;
  webrtcPolicy: 'disable_non_proxied_udp' | 'default_public_interface_only' | 'allow_all';
  reason: string;
}

/**
 * Resolves QUIC (--enable-quic / --disable-quic) and WebRTC UDP fallback policy dynamically
 * from pre-launch UDP/STUN/MASQUE reachability and local relay transport constraints.
 */
export function resolveProxyUdpLaunchDecision(input: {
  settings?: LauncherProfileSettings | null;
  hasProxy: boolean;
  relayKind?: ProxyRelayPlan['relayKind'];
  udpReach?: ProxyUdpReachability | null;
}): ProxyUdpLaunchDecision {
  const configuredWebrtc = resolveEffectiveWebrtcPolicy(input.settings);
  const explicitQuic = input.settings?.network?.quic;

  if (!input.hasProxy) {
    const quicArg =
      explicitQuic === 'disabled' ? '--disable-quic' : explicitQuic === 'enabled' ? '--enable-quic' : null;
    return {
      quicArg,
      webrtcPolicy: configuredWebrtc,
      reason: quicArg ? `direct-explicit-${explicitQuic}` : 'direct-default',
    };
  }

  const relayKind = input.relayKind ?? 'direct';
  const relaySupportsUdp = relayKind === 'direct';
  const upstreamSupportsUdp = Boolean(input.udpReach?.quic);

  let quicArg: '--enable-quic' | '--disable-quic';
  let reason: string;
  if (explicitQuic === 'disabled') {
    quicArg = '--disable-quic';
    reason = 'proxy-explicit-disabled';
  } else if (explicitQuic === 'enabled') {
    quicArg = '--enable-quic';
    reason = 'proxy-explicit-enabled';
  } else if (upstreamSupportsUdp && relaySupportsUdp) {
    quicArg = '--enable-quic';
    reason = `proxy-udp-verified-${input.udpReach?.method ?? 'udp'}`;
  } else if (!relaySupportsUdp) {
    quicArg = '--disable-quic';
    reason = `local-tcp-relay-${relayKind}`;
  } else {
    quicArg = '--disable-quic';
    reason = input.udpReach ? `proxy-udp-unavailable-${input.udpReach.method}` : 'proxy-udp-unprobed';
  }

  let webrtcPolicy = configuredWebrtc;
  if (
    configuredWebrtc === 'default_public_interface_only' &&
    (!relaySupportsUdp || !input.udpReach?.webrtc)
  ) {
    // Prevent WebRTC falling back to non-proxied host UDP when proxy or local relay lacks IPv4 UDP
    webrtcPolicy = 'disable_non_proxied_udp';
  }

  return { quicArg, webrtcPolicy, reason };
}

/**
 * Replaces conflicting QUIC flags cleanly while preserving any explicit user override flag.
 */
export function applyQuicLaunchArg(
  args: string[],
  quicArg: '--enable-quic' | '--disable-quic' | null
): void {
  if (!quicArg) return;
  for (let i = args.length - 1; i >= 0; i--) {
    if (args[i] === '--enable-quic' || args[i] === '--disable-quic') {
      args.splice(i, 1);
    }
  }
  pushUniqueFlag(args, quicArg);
}

/**
 * Builds clean, audited Chromium launch arguments for production browsing.
 * - Suppresses first-run screens, welcome prompts, and default browser banners
 * - Suppresses search engine choice dialogs and sync promos
 * - Enables session restore and normal exit recovery
 * - Enforces WebRTC IP handling and proxy isolation
 * - Ensures normal user browsing NEVER carries test automation switches (--enable-automation)
 *   and NEVER opens a predictable localhost CDP debugging port unless automation mode or explicit opt-in is active
 */
export function buildSanitizedLaunchArgs(options: SanitizedLaunchArgsOptions): string[] {
  const {
    storageDir,
    debugPort,
    useRemoteDebuggingPipe = false,
    loadExtensionsArg,
    settings,
    mode = 'normal',
    isNativeStealth = false,
    allowCdpDebugPort = false,
    hostDisplay,
  } = options;

  const args: string[] = [`--user-data-dir=${storageDir}`, '--new-window'];

  const shouldExposeCdp =
    (mode === 'automation' || allowCdpDebugPort === true) && typeof debugPort === 'number' && debugPort > 0;
  if (shouldExposeCdp) {
    args.push(`--remote-debugging-port=${debugPort}`);
    args.push('--remote-debugging-address=127.0.0.1');
  } else if (useRemoteDebuggingPipe) {
    args.push('--remote-debugging-pipe');
  }

  if (loadExtensionsArg) {
    const cleanedExts = Array.from(
      new Set(
        loadExtensionsArg
          .split(',')
          .map((p) => p.trim().replace(/[/\\]+$/, ''))
          .filter(Boolean)
      )
    ).join(',');

    if (cleanedExts) {
      args.push(`--load-extension=${cleanedExts}`);
      // DO NOT add --disable-extensions-except: it disables the extension system and
      // triggers Chromium's IDS_EXTENSION_INSTALL_NOT_ENABLED ("Installation is not enabled")
      // on Chrome Web Store installs and disables user-installed extensions on restart.
    }
  }

  // Baseline Clean Production Arguments
  // Note: Never pass forced crash-recovery or --restore-last-session CLI switches here;
  // Chromium honors Default/Preferences session.restore_on_startup cleanly across direct exit & last-tab close.
  const googleServicesEnabled = settings?.browser?.googleServicesEnabled === true;
  const disableTranslateFeature = settings?.browser?.googleServicesEnabled === false;

  const disabledFeatures = [
    ...(disableTranslateFeature ? ['Translate'] : []),
    'OptimizationHints',
    'MediaRouter',
    'ExtensionDeveloperModeWarning',
    'PrivacySandboxSettings4',
    'ChromeForTestingDisclaimer',
    'HttpsFirstMode',
    'HttpsUpgrades',
  ].join(',');

  args.push('--no-first-run', '--no-default-browser-check', '--disable-search-engine-choice-screen');
  if (!googleServicesEnabled) {
    args.push('--disable-sync');
  }
  // Keep real native Windows DPAPI AES-256-GCM cookie encryption ON by default so Google/Gmail sessions persist across restarts.
  if (settings?.browser?.disableEncryption === true) {
    args.push('--disable-encryption');
  }
  args.push(
    '--disable-default-apps',
    '--disable-component-update',
    '--disable-domain-reliability',
    '--no-service-autorun',
    '--suppress-message-center-popups',
    '--disable-infobars',
    // Omit --disable-blink-features=AutomationControlled: modern Chromium triggers an unsupported-flag
    // warning infobar for it, while omitting --enable-automation keeps navigator.webdriver === false natively.
    `--disable-features=${disabledFeatures}`
  );

  // Content & Media Toggles
  if (settings?.browser?.imagesEnabled === false) {
    args.push('--blink-settings=imagesEnabled=false');
  }
  if (settings?.browser?.mediaAutoplayEnabled === false) {
    args.push('--autoplay-policy=document-user-activation-required');
  }

  // Custom DNS / DoH Server
  const dohTemplate = resolveDnsOverHttpsTemplate(settings?.network?.dnsServer);
  if (dohTemplate) {
    args.push('--dns-over-https-mode=secure');
    args.push(`--dns-over-https-templates=${dohTemplate}`);
  }

  // In Normal User Mode, NEVER add test automation switches.
  // In Automation Mode, inject rebrowser-patches CDP isolation switch ONLY when running native stealth engine.
  if (mode === 'automation' && isNativeStealth) {
    args.push('--mahi-cdp-isolated');
  }

  // Native Font Masking Mode (--font-masking-mode=1|2|3)
  const isMobileUa = Boolean(
    settings?.browser?.userAgent?.includes('Android') ||
      settings?.browser?.userAgent?.includes('Mobile') ||
      settings?.mobile?.enable
  );

  // Window Dimensions
  let w = settings?.display?.screenWidth || 1280;
  let h = settings?.display?.screenHeight || 800;
  if (isMobileUa) {
    // Elegant phone window dimensions for desktop usage
    w = 460;
    h = 920;
  } else {
    w = Math.max(400, Number(w) || 1280);
    h = Math.max(400, Number(h) || 800);
    if (hostDisplay && hostDisplay.width > 0 && hostDisplay.height > 0) {
      const boundW = Math.round(
        hostDisplay.workAreaWidth && hostDisplay.workAreaWidth > 0 ? hostDisplay.workAreaWidth : hostDisplay.width
      );
      const boundH = Math.round(
        hostDisplay.workAreaHeight && hostDisplay.workAreaHeight > 0 ? hostDisplay.workAreaHeight : hostDisplay.height
      );
      if (boundW > 0) w = Math.min(w, boundW);
      if (boundH > 0) h = Math.min(h, boundH);
    }
  }
  const hasWindowSizeArg = settings?.browser?.additionalArgs?.some((arg: string) => arg.startsWith('--window-size='));
  if (!hasWindowSizeArg) {
    args.push(`--window-size=${w},${h}`);
  }

  // User Agent
  if (settings?.browser?.userAgent) {
    args.push(`--user-agent=${settings.browser.userAgent}`);
  }

  // Language / Locale
  const primaryLocale =
    settings?.locale?.language?.trim() ||
    (Array.isArray(settings?.locale?.languagesList) ? settings.locale.languagesList[0]?.trim() : '') ||
    '';
  if (primaryLocale) {
    args.push(`--lang=${primaryLocale}`);
  }

  // Native Timezone Override (--tz) — never pass literal 'auto'
  if (settings?.locale?.timezone && String(settings.locale.timezone).trim().toLowerCase() !== 'auto') {
    args.push(`--tz=${settings.locale.timezone}`);
  }

  args.push(`--font-masking-mode=${isMobileUa ? 1 : 2}`);
  if (isMobileUa) {
    pushUniqueFlag(args, '--touch-events=enabled');
  }
  args.push('--password-store=basic');

  // WebRTC Leak Prevention (Strict IPv6 & UDP Leak Guard; never mutate stored settings)
  const effectiveWebrtc = resolveEffectiveWebrtcPolicy(settings);
  if (effectiveWebrtc === 'disable_non_proxied_udp' || effectiveWebrtc === 'default_public_interface_only') {
    applyStrictWebrtcArgs(args, effectiveWebrtc);
  }

  // Hardware Acceleration
  if (settings?.browser?.hardwareAcceleration === false) {
    args.push('--disable-gpu');
  }

  // Validated Custom Launch Arguments (FORBIDDEN overrides filtered out)
  if (Array.isArray(settings?.browser?.additionalArgs) && settings.browser.additionalArgs.length > 0) {
    const { valid } = validateLaunchArguments(settings.browser.additionalArgs);
    for (const safeArg of valid) {
      pushUniqueFlag(args, safeArg);
    }
  }

  // Explicit QUIC setting on direct/generic launches when user did not supply a custom flag
  const hasExplicitQuicFlag = args.includes('--enable-quic') || args.includes('--disable-quic');
  if (!hasExplicitQuicFlag && settings?.network?.quic === 'disabled') {
    pushUniqueFlag(args, '--disable-quic');
  } else if (!hasExplicitQuicFlag && settings?.network?.quic === 'enabled') {
    pushUniqueFlag(args, '--enable-quic');
  }

  return args;
}
