import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../01_UI/stores/useProfileStore.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../01_UI/stores/useProfileStore.js')>();
  const bound = Object.assign(
    (selector?: (state: ReturnType<typeof actual.useProfileStore.getState>) => unknown) => {
      const state = actual.useProfileStore.getState();
      return selector ? selector(state) : state;
    },
    actual.useProfileStore
  );
  return { ...actual, useProfileStore: bound };
});

vi.mock('../../01_UI/stores/useProxyStore.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../01_UI/stores/useProxyStore.js')>();
  const bound = Object.assign(
    (selector?: (state: ReturnType<typeof actual.useProxyStore.getState>) => unknown) => {
      const state = actual.useProxyStore.getState();
      return selector ? selector(state) : state;
    },
    actual.useProxyStore
  );
  return { ...actual, useProxyStore: bound };
});

import { ProfileSettingsPage } from '../../01_UI/pages/ProfileSettings.js';
import { useProfileStore } from '../../01_UI/stores/useProfileStore.js';
import { useProxyStore } from '../../01_UI/stores/useProxyStore.js';
import {
  buildProxyHostResolverRule,
  buildProxyLaunchArgs,
  buildSanitizedLaunchArgs,
  prepareCleanProfilePreferences,
  resolveEffectiveWebrtcPolicy,
  resolveProxyRelayPlan,
  sanitizeProxyServerForChrome,
  writeChromeProxyPreferences,
} from '../../02_BROWSER/launcher.js';
import { createSocks5Relay } from '../../02_BROWSER/proxy-tunnel.js';
import { importCookies } from '../../02_BROWSER/services/cookie-service.js';
import { createProfile, deleteProfile, getProfileStoragePath } from '../../02_BROWSER/services/profile-service.js';
import { injectNativeStealthPreferences } from '../../02_BROWSER/stealth-native-preferences.js';
import { closeDatabase, initSqlEngine, setCustomDatabasePath } from '../../06_DATABASE/connection.js';
import { initializeDatabase } from '../../06_DATABASE/schema.js';
import { createLocalApiServer } from '../../07_BACKEND/api/local-api-server.js';
import { generateApiKey } from '../../07_BACKEND/services/api-v2-service.js';
import {
  downloadAndRestoreProfile,
  isLocalProfileCacheFresh,
  removeProfileCloudBinding,
  setProfileCloudBinding,
  writeProfileCacheMetadata,
} from '../../08_SECURITY/cloud-sync-service.js';
import { getDefaultProfileSettings } from '../../10_CONFIG/shared/constants/defaults.js';
import type { Profile } from '../../10_CONFIG/shared/types/profile.js';
import {
  FORBIDDEN_LAUNCH_ARGUMENTS,
  normalizeCustomStartupUrls,
  validateLaunchArguments,
} from '../../10_CONFIG/shared/utils/launch-arguments.js';
import { platformAdapter } from '../../02_BROWSER/services/platform-adapter.js';

describe('GoLogin Clean-Room Upgrades Integration Suite', () => {
  let tempRoot: string;
  let prevUserDataDir: string | undefined;
  const createdTempDirs: string[] = [];

  beforeAll(async () => {
    prevUserDataDir = process.env.MAHI_USER_DATA_DIR;
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-cleanroom-suite-'));
    createdTempDirs.push(tempRoot);
    process.env.MAHI_USER_DATA_DIR = tempRoot;
    setCustomDatabasePath(path.join(tempRoot, 'cleanroom.sqlite'));
    await initSqlEngine();
    await initializeDatabase();
  });

  afterAll(() => {
    closeDatabase();
    if (prevUserDataDir !== undefined) {
      process.env.MAHI_USER_DATA_DIR = prevUserDataDir;
    } else {
      delete process.env.MAHI_USER_DATA_DIR;
    }
    for (const dir of createdTempDirs) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  });

  afterEach(() => {
    useProfileStore.setState({ profiles: [], selectedProfileId: null });
    useProxyStore.setState({ proxies: [] });
  });

  it('validateLaunchArguments blocks forbidden overrides and sanitizes safe custom flags', () => {
    expect(FORBIDDEN_LAUNCH_ARGUMENTS).toContain('--user-data-dir');
    expect(FORBIDDEN_LAUNCH_ARGUMENTS).toContain('--proxy-server');
    expect(FORBIDDEN_LAUNCH_ARGUMENTS).toContain('--host-resolver-rules');

    const raw = [
      '--mute-audio',
      '--blink-settings=primaryPointerType=4,primaryHoverType=2',
      '--user-data-dir=C:\\evil',
      '--proxy-server=http://1.2.3.4:80',
      '--remote-debugging-port=9222',
      '--no-sandbox',
      'invalid-no-dashes',
      '--bad-arg;rm -rf /',
    ].join('\n');

    const res = validateLaunchArguments(raw);
    expect(res.valid).toEqual([
      '--mute-audio',
      '--blink-settings=primaryPointerType=4,primaryHoverType=2',
    ]);
    expect(res.invalid).toContain('--user-data-dir=C:\\evil');
    expect(res.invalid).toContain('--proxy-server=http://1.2.3.4:80');
    expect(res.invalid).toContain('--remote-debugging-port=9222');
    expect(res.invalid).toContain('--no-sandbox');
    expect(res.invalid).toContain('invalid-no-dashes');
    expect(res.invalid).toContain('--bad-arg;rm -rf /');
  });

  it('buildSanitizedLaunchArgs keeps Windows DPAPI encryption ON by default, emits opt-in --disable-encryption, Start URL, images, autoplay, Google services, DoH DNS, and validated args', () => {
    const tempStorage = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-args-suite-'));
    createdTempDirs.push(tempStorage);

    const defaults = getDefaultProfileSettings();
    defaults.browser.restoreSessionOnStartup = false;
    defaults.browser.startupUrls = ['https://example.org', 'https://ads.example.org'];
    defaults.browser.imagesEnabled = false;
    defaults.browser.mediaAutoplayEnabled = false;
    defaults.browser.googleServicesEnabled = true;
    defaults.browser.additionalArgs = ['--mute-audio', '--user-data-dir=C:\\hijack', '--no-sandbox'];
    defaults.network.dnsServer = '1.1.1.1';

    const args = buildSanitizedLaunchArgs({
      storageDir: tempStorage,
      settings: defaults,
      mode: 'normal',
    });

    // Real DPAPI cookie encryption stays enabled by default (no --disable-encryption)
    expect(args).not.toContain('--disable-encryption');
    expect(args).toContain('--disable-infobars');
    expect(args).toContain('--lang=en-US');
    expect(args).not.toContain('about:blank');
    expect(args).not.toContain('--restore-last-session');
    expect(args).not.toContain('--hide-crash-restore-bubble');
    expect(args).not.toContain('--enable-automation');
    expect(args).not.toContain('--disable-sync');
    const disableFeatures = args.find((a) => a.startsWith('--disable-features='));
    expect(disableFeatures).toBeDefined();
    expect(disableFeatures).not.toContain('Translate');

    const optInArgs = buildSanitizedLaunchArgs({
      storageDir: tempStorage,
      settings: {
        ...defaults,
        browser: {
          ...defaults.browser,
          disableEncryption: true,
        },
      },
      mode: 'normal',
    });
    expect(optInArgs).toContain('--disable-encryption');

    expect(args).toContain('--blink-settings=imagesEnabled=false');
    expect(args).toContain('--autoplay-policy=document-user-activation-required');
    expect(args).toContain('--dns-over-https-mode=secure');
    expect(args).toContain('--dns-over-https-templates=https://cloudflare-dns.com/dns-query');
    expect(args).toContain('--mute-audio');
    expect(args).not.toContain('--user-data-dir=C:\\hijack');
    expect(args).not.toContain('--no-sandbox');

    // --host-resolver-rules is omitted by default so standard Chromium does not trigger an
    // unsupported-flag warning banner or break local proxy relays with MAP * 0.0.0.0
    expect(buildProxyHostResolverRule('socks5', '203.0.113.10')).toBeNull();
    expect(buildProxyHostResolverRule('http', 'proxy.example.net')).toBeNull();
    expect(buildProxyHostResolverRule('socks4', '203.0.113.10')).toBeNull();
    expect(buildProxyHostResolverRule('socks5', '203.0.113.10', { forceLegacyFlag: true })).toBe(
      'MAP * 0.0.0.0 , EXCLUDE 203.0.113.10, EXCLUDE 127.0.0.1, EXCLUDE localhost'
    );
    expect(sanitizeProxyServerForChrome('socks5://u:p@127.0.0.1:41234')).toBe('socks5://127.0.0.1:41234');
    expect(resolveProxyRelayPlan({ protocol: 'socks5', host: '203.0.113.10', port: 5830 })?.relayKind).toBe(
      'socks5-relay'
    );
    expect(buildProxyLaunchArgs('socks5://127.0.0.1:41234')).toEqual([
      '--proxy-server=socks5://127.0.0.1:41234',
      '--proxy-bypass-list=<-loopback>',
    ]);
  });

  it('prepareCleanProfilePreferences & writeChromeProxyPreferences apply Chrome >= 135 proxy, storage, images, DNS, and WebRTC prefs', () => {
    const tempStorage = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-prefs-suite-'));
    createdTempDirs.push(tempStorage);

    prepareCleanProfilePreferences(
      tempStorage,
      'CleanRoom Profile',
      'https://start.example.com',
      [{ title: 'Blocked Bookmark', url: 'https://blocked.example.com' }],
      {
        restoreSessionOnStartup: false,
        startupUrls: ['https://custom1.example.com', 'https://custom2.example.com'],
        imagesEnabled: false,
        googleServicesEnabled: true,
        storage: { passwords: false, history: false, bookmarks: false, session: false },
        dnsServer: 'https://dns.quad9.net/dns-query',
        proxyPref: {
          mode: 'fixed_servers',
          server: 'http://127.0.0.1:41234',
          bypassList: '<-loopback>',
        },
      }
    );

    const prefs = JSON.parse(fs.readFileSync(path.join(tempStorage, 'Default', 'Preferences'), 'utf8'));
    expect(prefs.signin?.allowed).toBe(true);
    expect(prefs.session?.restore_on_startup).toBe(4);
    expect(prefs.session?.startup_urls).toEqual(['https://custom1.example.com', 'https://custom2.example.com']);
    expect(prefs.profile?.default_content_setting_values?.images).toBe(2);
    expect(prefs.credentials_enable_service).toBe(false);
    expect(prefs.profile?.password_manager_enabled).toBe(false);
    expect(prefs.history?.saving_disabled).toBe(true);
    expect(prefs.dns_over_https).toEqual({
      mode: 'secure',
      templates: 'https://dns.quad9.net/dns-query',
    });
    expect(prefs.proxy).toEqual({
      mode: 'fixed_servers',
      server: 'http://127.0.0.1:41234',
      bypass_list: '<-loopback>',
    });
    // Bookmarks file was intentionally skipped when storage.bookmarks === false
    expect(fs.existsSync(path.join(tempStorage, 'Default', 'Bookmarks'))).toBe(false);

    // writeChromeProxyPreferences safely updates only proxy node
    writeChromeProxyPreferences(tempStorage, { mode: 'direct' });
    const updatedPrefs = JSON.parse(fs.readFileSync(path.join(tempStorage, 'Default', 'Preferences'), 'utf8'));
    expect(updatedPrefs.proxy).toEqual({ mode: 'direct' });
    expect(updatedPrefs.history?.saving_disabled).toBe(true);

    // WebRTC 'based_on_ip' vs 'disabled' + MediaDevices & GeolocationData injection
    const mockProfile: Profile = {
      id: 'prof_webrtc_suite',
      name: 'WebRTC Profile',
      description: '',
      folder: 'General',
      tags: [],
      notes: '',
      status: 'READY',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      storagePath: tempStorage,
      settings: {
        ...getDefaultProfileSettings(),
        network: { directConnection: false, webrtc: 'based_on_ip', proxyId: 'px1' },
        permissions: {
          ...getDefaultProfileSettings().permissions,
          geolocation: 'allow',
          geolocationData: { fillBasedOnIp: false, customize: true, latitude: 37.77, longitude: -122.41, accuracy: 25 },
        },
        fingerprint: {
          mediaDevices: { enableMasking: true, audioInputs: 2, audioOutputs: 3, videoInputs: 1 },
        },
      },
    };
    expect(resolveEffectiveWebrtcPolicy(mockProfile.settings)).toBe('default_public_interface_only');
    injectNativeStealthPreferences(tempStorage, mockProfile, mockProfile.settings, '198.51.100.42');
    const stealthPrefs = JSON.parse(fs.readFileSync(path.join(tempStorage, 'Default', 'Preferences'), 'utf8'));
    expect(stealthPrefs.mahi.webrtc).toMatchObject({ enable: true, mode: 'alerted', publicIP: '198.51.100.42' });
    expect(stealthPrefs.mahi.mediaDevices).toMatchObject({ audioInputs: 2, audioOutputs: 3, videoInputs: 1 });
    expect(stealthPrefs.mahi.geoLocation).toMatchObject({ mode: 'allow', customize: true, latitude: 37.77 });

    mockProfile.settings.network.webrtc = 'disabled';
    injectNativeStealthPreferences(tempStorage, mockProfile, mockProfile.settings);
    const disabledPrefs = JSON.parse(fs.readFileSync(path.join(tempStorage, 'Default', 'Preferences'), 'utf8'));
    expect(disabledPrefs.mahi.webrtc).toMatchObject({ enable: false, mode: 'disabled', isEmptyIceList: true });
  });

  it('createSocks5Relay bridges local SOCKS5 no-auth traffic over authenticated HTTP upstream', async () => {
    const targetServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('RELAY_TARGET_OK');
    });
    await new Promise<void>((r) => targetServer.listen(0, '127.0.0.1', r));
    const targetPort = (targetServer.address() as AddressInfo).port;

    let receivedProxyAuth = '';
    const httpProxy = http.createServer((_req, res) => {
      res.writeHead(405);
      res.end();
    });
    httpProxy.on('connect', (req, clientSocket, head) => {
      receivedProxyAuth = req.headers['proxy-authorization'] || '';
      const upstream = net.connect(targetPort, '127.0.0.1', () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstream.write(head);
        clientSocket.pipe(upstream);
        upstream.pipe(clientSocket);
      });
      upstream.on('error', () => clientSocket.destroy());
    });
    await new Promise<void>((r) => httpProxy.listen(0, '127.0.0.1', r));
    const upstreamPort = (httpProxy.address() as AddressInfo).port;

    const relay = await createSocks5Relay({
      upstreamHost: '127.0.0.1',
      upstreamPort,
      upstreamProtocol: 'http',
      username: 'alice',
      password: 'secret',
      profileId: 'relay-test',
    });

    try {
      const responseText = await new Promise<string>((resolve, reject) => {
        const sock = net.connect(relay.port, '127.0.0.1', () => {
          sock.write(Buffer.from([0x05, 0x01, 0x00]));
        });
        let stage = 0;
        let rx = Buffer.alloc(0);
        sock.on('error', reject);
        sock.on('data', (chunk) => {
          rx = Buffer.concat([rx, chunk]);
          if (stage === 0 && rx.length >= 2) {
            expect(rx[0]).toBe(0x05);
            expect(rx[1]).toBe(0x00);
            rx = Buffer.alloc(0);
            stage = 1;
            const portBuf = Buffer.alloc(2);
            portBuf.writeUInt16BE(targetPort, 0);
            sock.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x01, 127, 0, 0, 1]), portBuf]));
          } else if (stage === 1 && rx.length >= 10) {
            expect(rx[0]).toBe(0x05);
            expect(rx[1]).toBe(0x00);
            rx = Buffer.alloc(0);
            stage = 2;
            sock.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
          } else if (stage === 2) {
            const text = rx.toString('utf8');
            if (text.includes('RELAY_TARGET_OK')) {
              sock.destroy();
              resolve(text);
            }
          }
        });
      });

      expect(responseText).toContain('RELAY_TARGET_OK');
      expect(receivedProxyAuth).toBe(`Basic ${Buffer.from('alice:secret').toString('base64')}`);
    } finally {
      relay.close();
      await new Promise<void>((r) => httpProxy.close(() => r()));
      await new Promise<void>((r) => targetServer.close(() => r()));
    }
  });

  it('Profile cache coherence checks lastCached vs cloud lastDate and skips redundant restore downloads', async () => {
    const profile = createProfile({ name: 'Cache-Coherence-Test' });
    const storageDir = getProfileStoragePath(profile.id);
    fs.mkdirSync(path.join(storageDir, 'Default'), { recursive: true });
    fs.writeFileSync(path.join(storageDir, 'Default', 'Preferences'), JSON.stringify({ cached: true }), 'utf8');

    const nowMs = Date.now();
    writeProfileCacheMetadata(storageDir, {
      profileId: profile.id,
      cloudProfileId: 'cloud_cache_1',
      lastCached: nowMs,
      cloudVersion: 2,
    });

    expect(isLocalProfileCacheFresh(storageDir, new Date(nowMs - 10_000).toISOString(), 2)).toBe(true);
    expect(isLocalProfileCacheFresh(storageDir, new Date(nowMs + 10_000).toISOString(), 2)).toBe(false);
    expect(isLocalProfileCacheFresh(storageDir, new Date(nowMs - 10_000).toISOString(), 3)).toBe(false);

    setProfileCloudBinding(profile.id, {
      cloudProfileId: 'cloud_cache_1',
      lastSyncedVersion: 2,
      updatedAt: new Date(nowMs).toISOString(),
    });

    // Should short-circuit immediately without network calls because cache is fresh
    const restored = await downloadAndRestoreProfile('cloud_cache_1', {
      targetLocalProfileId: profile.id,
      skipIfCacheFresh: true,
      cloudLastDate: nowMs - 5_000,
      version: 2,
    });
    expect(restored.id).toBe(profile.id);

    removeProfileCloudBinding(profile.id);
    deleteProfile(profile.id);
  });

  it('GoLogin Local REST API routes enforce auth and serve /service/check-server, /cookies/:id, and /cookies/:id/cookies_stats', async () => {
    const profile = createProfile({ name: 'Local-API-Compat-Profile' });
    importCookies(
      profile.id,
      JSON.stringify([
        {
          id: 'ck-1',
          domain: '.example.com',
          name: 'sid',
          value: 'abc123',
          path: '/',
          expires: Math.floor(Date.now() / 1000) + 3600,
          secure: true,
          httpOnly: true,
          sameSite: 'Lax',
        },
        {
          id: 'ck-2',
          domain: '.sub.example.com',
          name: 'session_tmp',
          value: 'xyz',
          path: '/',
          secure: false,
          httpOnly: false,
          sameSite: 'Lax',
        },
      ])
    );

    const { secretKey } = generateApiKey('Compat API Test Key', 'SYSTEM_OWNER', ['*']);
    const server = createLocalApiServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;

    const reqJson = async (pathname: string, method = 'GET', token?: string) => {
      const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
        method,
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      return { status: res.status, data: (await res.json()) as Record<string, unknown> };
    };

    try {
      const health = await reqJson('/service/check-server');
      expect(health.status).toBe(200);
      expect(health.data).toEqual({ status: 'HEALTHY', ok: true });

      const unauthCookies = await reqJson(`/cookies/${profile.id}`);
      expect(unauthCookies.status).toBe(401);

      const cookiesRes = await reqJson(`/cookies/${profile.id}`, 'GET', secretKey);
      expect(cookiesRes.status).toBe(200);
      expect(cookiesRes.data.count).toBe(2);

      const statsRes = await reqJson(`/cookies/${profile.id}/cookies_stats`, 'GET', secretKey);
      expect(statsRes.status).toBe(200);
      expect(statsRes.data).toMatchObject({
        success: true,
        profileId: profile.id,
        total: 2,
        domainsCount: 2,
        sessionCount: 1,
        persistentCount: 1,
        secureCount: 1,
        httpOnlyCount: 1,
      });

      const unauthStop = await reqJson(`/close/${profile.id}`, 'POST');
      expect(unauthStop.status).toBe(401);

      const stopRes = await reqJson(`/close/${profile.id}`, 'POST', secretKey);
      expect(stopRes.status).toBe(200);
      expect(stopRes.data).toMatchObject({ success: true, status: 'STOPPED', profileId: profile.id });
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      deleteProfile(profile.id);
    }
  });

  it('ProfileSettingsPage SSR renders 7 GoLogin tabs and sticky Profile Summary card', () => {
    const defaults = getDefaultProfileSettings();
    const profile: Profile = {
      id: 'ui-edit-prof-1',
      name: 'Amazon US Store 01',
      description: 'Seller central account',
      folder: 'E-Commerce',
      tags: ['amazon', 'us'],
      notes: 'Use carefully',
      status: 'READY',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-02T00:00:00.000Z',
      storagePath: path.join(os.tmpdir(), 'ui-edit-prof-1'),
      settings: defaults,
    };

    useProfileStore.setState({
      profiles: [profile],
      selectedProfileId: profile.id,
    });

    const html = renderToStaticMarkup(React.createElement(ProfileSettingsPage, { onNavigate: () => {} }));
    expect(html).toContain('Edit Browser Profile');
    expect(html).toContain('Amazon US Store 01');
    expect(html).toContain('Overview');
    expect(html).toContain('Proxy');
    expect(html).toContain('Timezone');
    expect(html).toContain('Extensions');
    expect(html).toContain('Bookmarks');
    expect(html).toContain('Geolocation');
    expect(html).toContain('Advanced');
    expect(html).toContain('Profile Summary');
    expect(html).toContain('lg:sticky');
    expect(html).toContain('Previously opened tabs');
  });

  it('Bug 1 & Bug 2: eliminates about:blank URLs, respects restore_on_startup=1 vs 5, aligns --lang, and uses graceful WM_CLOSE before fallback kill', () => {
    expect(normalizeCustomStartupUrls('about:blank', ['about:blank', 'https://app.example.com'])).toEqual([
      'https://app.example.com',
    ]);
    expect(normalizeCustomStartupUrls('about:blank', [])).toEqual([]);

    const tempStorage = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-bug1-bug2-'));
    createdTempDirs.push(tempStorage);
    const defaultDir = path.join(tempStorage, 'Default');
    fs.mkdirSync(defaultDir, { recursive: true });
    fs.writeFileSync(
      path.join(defaultDir, 'Preferences'),
      JSON.stringify({ session: { restore_on_startup: 1, startup_urls: ['about:blank'] } }),
      'utf8'
    );

    // Restore enabled with no custom URLs -> keep restore_on_startup = 1 and scrub stale about:blank
    prepareCleanProfilePreferences(tempStorage, 'Session Profile', 'about:blank', [], {
      restoreSessionOnStartup: true,
    });
    const prefsRestore = JSON.parse(fs.readFileSync(path.join(defaultDir, 'Preferences'), 'utf8'));
    expect(prefsRestore.session?.restore_on_startup).toBe(1);
    expect(prefsRestore.session?.startup_urls).toBeUndefined();
    expect(prefsRestore.profile?.exit_type).toBe('Normal');

    // Restore disabled with no custom URLs -> OPEN_NEW_TAB_PAGE (5) and still never inject about:blank
    prepareCleanProfilePreferences(tempStorage, 'Session Profile', '', [], {
      restoreSessionOnStartup: false,
    });
    const prefsNtp = JSON.parse(fs.readFileSync(path.join(defaultDir, 'Preferences'), 'utf8'));
    expect(prefsNtp.session?.restore_on_startup).toBe(5);
    expect(prefsNtp.session?.startup_urls).toBeUndefined();

    // Verify locale fallback alignment (--lang) when languagesList has primary locale
    const localeSettings = getDefaultProfileSettings();
    localeSettings.locale.language = '';
    localeSettings.locale.languagesList = ['de-DE', 'de', 'en'];
    const localeArgs = buildSanitizedLaunchArgs({
      storageDir: tempStorage,
      settings: localeSettings,
      mode: 'normal',
    });
    expect(localeArgs).toContain('--lang=de-DE');
    expect(localeArgs).not.toContain('about:blank');
    expect(localeArgs).not.toContain('--restore-last-session');
    expect(localeArgs).not.toContain('--hide-crash-restore-bubble');

    // Verify graceful termination order (WM_CLOSE without /F before fallback)
    const adapterSrc = fs.readFileSync(
      path.resolve(process.cwd(), '02_BROWSER/services/platform-adapter.ts'),
      'utf8'
    );
    const wmCloseIdx = adapterSrc.indexOf("['\/PID', String(safePid)]");
    const altWmCloseIdx = adapterSrc.indexOf("['/PID', String(safePid)]");
    const forceIdx = adapterSrc.indexOf("['/F', '/T', '/PID', String(safePid)]");
    const effectiveWmCloseIdx = wmCloseIdx >= 0 ? wmCloseIdx : altWmCloseIdx;
    expect(effectiveWmCloseIdx).toBeGreaterThan(-1);
    expect(forceIdx).toBeGreaterThan(effectiveWmCloseIdx);
    expect(typeof platformAdapter.terminateProcess).toBe('function');
  });

  it('New Tab Experience: seeds starter Bookmarks bar, NTP custom_links, and profile identity non-destructively', () => {
    const tempStorage = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-ntp-starter-'));
    createdTempDirs.push(tempStorage);

    prepareCleanProfilePreferences(tempStorage, 'Profile 3', '');

    const localState = JSON.parse(fs.readFileSync(path.join(tempStorage, 'Local State'), 'utf8'));
    expect(localState.profile?.info_cache?.Default?.name).toBe('Profile 3');

    const prefs = JSON.parse(fs.readFileSync(path.join(tempStorage, 'Default', 'Preferences'), 'utf8'));
    expect(prefs.profile?.name).toBe('Profile 3');
    expect(prefs.bookmark_bar?.show_on_all_tabs).toBe(true);
    expect(prefs.custom_links?.initialized).toBe(true);
    expect(prefs.custom_links?.list).toHaveLength(10);
    expect(prefs.custom_links?.list?.map((x: { title: string }) => x.title)).toEqual([
      'Facebook',
      'Google Ads',
      'TikTok',
      'Amazon',
      'eBay',
      'YouTube',
      'Coinlist',
      'Huobi',
      'bet365',
      'PayPal',
    ]);

    const bookmarksDoc = JSON.parse(fs.readFileSync(path.join(tempStorage, 'Default', 'Bookmarks'), 'utf8'));
    const barChildren = bookmarksDoc.roots.bookmark_bar.children as Array<{
      type: string;
      name: string;
      url?: string;
      children?: Array<{ name: string; url: string }>;
    }>;
    const folderNames = barChildren.filter((c) => c.type === 'folder').map((c) => c.name);
    expect(folderNames).toEqual(['Facebook', 'Dropshipping', 'Crypto']);
    expect(barChildren.find((c) => c.name === 'Facebook' && c.type === 'folder')?.children?.some((l) => l.name === 'Ads Manager')).toBe(true);
    expect(barChildren.find((c) => c.name === 'Dropshipping')?.children?.some((l) => l.name === 'Shopify')).toBe(true);
    expect(barChildren.find((c) => c.name === 'Crypto')?.children?.some((l) => l.name === 'Binance')).toBe(true);
    expect(barChildren.find((c) => c.type === 'url' && c.name === 'Browser check')?.url).toBe('https://pixelscan.net/');

    // Simulate user customizing Bookmarks and Speed Dial shortcuts inside Chromium
    const customBookmarksDoc = {
      ...bookmarksDoc,
      roots: {
        ...bookmarksDoc.roots,
        bookmark_bar: {
          ...bookmarksDoc.roots.bookmark_bar,
          children: [{ name: 'My Custom Site', type: 'url', url: 'https://custom.local/', id: '99', guid: '00000000-0000-4000-8000-000000000099' }],
        },
      },
    };
    fs.writeFileSync(path.join(tempStorage, 'Default', 'Bookmarks'), JSON.stringify(customBookmarksDoc, null, 2), 'utf8');
    prefs.custom_links = {
      initialized: true,
      list: [{ isMostVisited: false, title: 'Custom Shortcut', url: 'https://custom.local/' }],
    };
    fs.writeFileSync(path.join(tempStorage, 'Default', 'Preferences'), JSON.stringify(prefs, null, 2), 'utf8');

    // Re-run with renamed profile: must update profile identity WITHOUT overwriting customized bookmarks or shortcuts
    prepareCleanProfilePreferences(tempStorage, 'Profile 3 Renamed', '');
    const updatedBookmarks = JSON.parse(fs.readFileSync(path.join(tempStorage, 'Default', 'Bookmarks'), 'utf8'));
    expect(updatedBookmarks.roots.bookmark_bar.children).toHaveLength(1);
    expect(updatedBookmarks.roots.bookmark_bar.children[0].name).toBe('My Custom Site');

    const updatedPrefs = JSON.parse(fs.readFileSync(path.join(tempStorage, 'Default', 'Preferences'), 'utf8'));
    expect(updatedPrefs.profile?.name).toBe('Profile 3 Renamed');
    expect(updatedPrefs.custom_links?.list).toHaveLength(1);
    expect(updatedPrefs.custom_links?.list[0].title).toBe('Custom Shortcut');

    const updatedLocalState = JSON.parse(fs.readFileSync(path.join(tempStorage, 'Local State'), 'utf8'));
    expect(updatedLocalState.profile?.info_cache?.Default?.name).toBe('Profile 3 Renamed');
  });

  it('Unsupported Flag Infobar Prevention: omits --disable-blink-features=AutomationControlled while keeping --enable-automation suppressed', () => {
    const tempStorage = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-clean-flags-'));
    createdTempDirs.push(tempStorage);

    const normalArgs = buildSanitizedLaunchArgs({
      storageDir: tempStorage,
      debugPort: 34125,
      mode: 'normal',
    });
    expect(normalArgs).not.toContain('--disable-blink-features=AutomationControlled');
    expect(normalArgs).not.toContain('--enable-automation');
    expect(normalArgs).not.toContain('--test-type');

    const autoArgs = buildSanitizedLaunchArgs({
      storageDir: tempStorage,
      debugPort: 34126,
      mode: 'automation',
    });
    expect(autoArgs).not.toContain('--disable-blink-features=AutomationControlled');
    expect(autoArgs).not.toContain('--enable-automation');

    const automationEngineSrc = fs.readFileSync(path.resolve('09_AUTOMATION/automation-engine.ts'), 'utf8');
    expect(automationEngineSrc).not.toContain('--disable-blink-features=AutomationControlled');
    expect(automationEngineSrc).toContain("ignoreDefaultArgs: ['--enable-automation']");
  });
});
