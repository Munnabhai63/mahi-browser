import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHROMIUM_PRODUCTION_VERSION } from '../../10_CONFIG/engine-config.js';
import {
  DEFAULT_USER_AGENTS,
  TIMEZONES,
  deriveLocaleFromGeo,
  generateConsistentEnvironmentSettings,
  getDefaultProfileSettings,
} from '../../10_CONFIG/shared/constants/defaults.js';
import type { Profile } from '../../10_CONFIG/shared/types/profile.js';
import { attachCdpEmulationController } from '../../02_BROWSER/launcher/cdp-attach-helper.js';
import { buildSanitizedLaunchArgs } from '../../02_BROWSER/launcher/chromium-args-builder.js';
import { ensureProfileStealthExtension, resolveCdpUserAgentOverride } from '../../02_BROWSER/launcher/extension-loader.js';
import {
  type StealthScriptContext,
  synchronizeBrowserSettingsToBinaryVersion,
} from '../../02_BROWSER/launcher/launcher-shared.js';
import { buildStealthCoreScript } from '../../02_BROWSER/launcher/stealth-script-builder.js';
import {
  clearBinaryVersionCacheForTesting,
  resolveChromiumBinaryVersion,
} from '../../02_BROWSER/managed-engine.js';
import {
  resetDirectGeoCacheForTesting,
  resolveDirectPublicGeoLocation,
} from '../../02_BROWSER/services/proxy-test-service.js';
import { injectNativeStealthPreferences } from '../../02_BROWSER/stealth-native-preferences.js';
import { generateStatisticalProfileSettings } from '../../03_HARDWARE/fingerprint-generator-service.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearBinaryVersionCacheForTesting();
  resetDirectGeoCacheForTesting();
  vi.unstubAllGlobals();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup failure
      }
    }
  }
});

describe('Fingerprint Parity, Dynamic Version Lock & Stealth Hardening', () => {
  describe('1. Dynamic Binary Version Resolution & Client Hints Alignment', () => {
    it('extracts Chromium version dynamically from .manifest, versioned sibling dir, Info.plist, and engines path', () => {
      const root = makeTempDir('mahi-ver-');

      const winDir = path.join(root, 'win-build');
      fs.mkdirSync(winDir, { recursive: true });
      fs.writeFileSync(path.join(winDir, '138.0.7204.0.manifest'), '<assembly/>', 'utf8');
      const winExe = path.join(winDir, 'chrome.exe');
      fs.writeFileSync(winExe, '', 'utf8');
      expect(resolveChromiumBinaryVersion(winExe)).toBe('138.0.7204.0');

      const subdirRoot = path.join(root, 'subdir-build');
      fs.mkdirSync(path.join(subdirRoot, '139.0.7250.42'), { recursive: true });
      const subdirExe = path.join(subdirRoot, 'chrome.exe');
      fs.writeFileSync(subdirExe, '', 'utf8');
      expect(resolveChromiumBinaryVersion(subdirExe)).toBe('139.0.7250.42');

      const macMacOs = path.join(root, 'Chromium.app', 'Contents', 'MacOS');
      fs.mkdirSync(macMacOs, { recursive: true });
      fs.writeFileSync(
        path.join(root, 'Chromium.app', 'Contents', 'Info.plist'),
        '<plist><dict><key>CFBundleShortVersionString</key><string>138.0.7204.99</string></dict></plist>',
        'utf8'
      );
      const macExe = path.join(macMacOs, 'Chromium');
      fs.writeFileSync(macExe, '', 'utf8');
      expect(resolveChromiumBinaryVersion(macExe)).toBe('138.0.7204.99');

      expect(resolveChromiumBinaryVersion(path.join(root, 'engines', '140.0.7300.12', 'chrome-win', 'chrome.exe'))).toBe(
        '140.0.7300.12'
      );

      expect(resolveChromiumBinaryVersion(undefined)).toBe(CHROMIUM_PRODUCTION_VERSION);
    });

    it('never emits future 158.x versions in defaults or generated profiles', () => {
      const expectedMajor = CHROMIUM_PRODUCTION_VERSION.split('.')[0];
      const expectedReduced = `Chrome/${expectedMajor}.0.0.0`;

      for (const entry of DEFAULT_USER_AGENTS) {
        expect(entry.value).not.toContain('158.');
      }

      const defaults = getDefaultProfileSettings();
      expect(defaults.browser.version).toBe(CHROMIUM_PRODUCTION_VERSION);
      expect(defaults.browser.userAgent).toContain(expectedReduced);

      const consistent = generateConsistentEnvironmentSettings({ os: 'windows', engine: 'chrome', seed: 42 });
      expect(consistent.browser.version).toBe(CHROMIUM_PRODUCTION_VERSION);
      expect(consistent.browser.userAgent).toContain(expectedReduced);

      const stat = generateStatisticalProfileSettings({ os: 'windows', engine: 'chrome', seed: 42 });
      expect(stat.browser.version).toBe(CHROMIUM_PRODUCTION_VERSION);
      expect(stat.browser.userAgent).toContain(expectedReduced);
      const chromeFv = stat.fingerprint?.clientHints?.fullVersionList?.find((b) => b.brand === 'Google Chrome');
      expect(chromeFv?.version).toBe(CHROMIUM_PRODUCTION_VERSION);
    });

    it('rewrites stale 158.x UA and Client Hints to match actual launched Chromium binary', () => {
      const staleSettings = getDefaultProfileSettings();
      staleSettings.browser.version = '158.0.8127.88';
      staleSettings.browser.userAgent =
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.8127.88 Safari/537.36';
      staleSettings.fingerprint = {
        clientHints: {
          brands: [
            { brand: 'Not)A;Brand', version: '8' },
            { brand: 'Chromium', version: '158' },
            { brand: 'Google Chrome', version: '158' },
          ],
          mobile: false,
          platform: 'Windows',
          platformVersion: '15.0.0',
          architecture: 'x86',
          model: '',
          bitness: '64',
          fullVersionList: [
            { brand: 'Not)A;Brand', version: '8.0.0.0' },
            { brand: 'Chromium', version: '158.0.8127.88' },
            { brand: 'Google Chrome', version: '158.0.8127.88' },
          ],
        },
      };

      const changed = synchronizeBrowserSettingsToBinaryVersion(staleSettings, '138.0.7204.0');
      expect(changed).toBe(true);
      expect(staleSettings.browser.version).toBe('138.0.7204.0');
      expect(staleSettings.browser.userAgent).toContain('Chrome/138.0.0.0');
      expect(staleSettings.browser.userAgent).not.toContain('158');
      expect(staleSettings.fingerprint.clientHints?.brands.find((b) => b.brand === 'Google Chrome')?.version).toBe('138');
      expect(
        staleSettings.fingerprint.clientHints?.fullVersionList.find((b) => b.brand === 'Google Chrome')?.version
      ).toBe('138.0.7204.0');

      const camoufox = getDefaultProfileSettings();
      camoufox.browser.engine = 'camoufox';
      camoufox.browser.userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:135.0) Gecko/20100101 Firefox/135.0';
      expect(synchronizeBrowserSettingsToBinaryVersion(camoufox, '138.0.7204.0')).toBe(false);
    });

    it('uses explicit binaryVersion in stealth extension rules.json and stealth-core.js even with reduced Chrome/138.0.0.0 UA', () => {
      const storage = makeTempDir('mahi-ext-');
      const settings = getDefaultProfileSettings();
      settings.browser.userAgent =
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';
      const extDir = ensureProfileStealthExtension(storage, 'prof-ver-1', 'Profile 1', settings, {
        binaryVersion: '138.0.7204.0',
      });

      const rules = JSON.parse(fs.readFileSync(path.join(extDir, 'rules.json'), 'utf8')) as Array<{
        action?: { requestHeaders?: Array<{ header: string; value: string }> };
      }>;
      const modifyRule = rules[0];
      const fullListHdr = modifyRule.action?.requestHeaders?.find((h) => h.header === 'sec-ch-ua-full-version-list');
      expect(fullListHdr?.value).toContain('"Google Chrome";v="138.0.7204.0"');

      const coreJs = fs.readFileSync(path.join(extDir, 'stealth-core.js'), 'utf8');
      expect(coreJs).toContain('var chromeFullVer = "138.0.7204.0"');
    });
  });

  describe('2. Direct IP Geo-Sync, Auto Timezone, Native Preferences & CDP Pipe', () => {
    it('exposes auto timezone option and derives coherent India locale from GeoIP', async () => {
      expect(TIMEZONES[0].value).toBe('auto');
      expect(deriveLocaleFromGeo({ countryCode: 'IN', timezone: 'Asia/Kolkata' })).toEqual({
        timezone: 'Asia/Kolkata',
        language: 'en-IN',
        languagesList: ['en-IN', 'en', 'hi'],
      });

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          success: true,
          ip: '49.36.120.1',
          country: 'India',
          country_code: 'IN',
          region: 'Maharashtra',
          city: 'Mumbai',
          timezone: { id: 'Asia/Kolkata' },
        }),
      });
      vi.stubGlobal('fetch', fetchMock);

      const first = await resolveDirectPublicGeoLocation();
      const second = await resolveDirectPublicGeoLocation();
      expect(first?.countryCode).toBe('IN');
      expect(first?.timezone).toBe('Asia/Kolkata');
      expect(second).toEqual(first);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('writes intl.accept_languages into Preferences and skips literal auto timezone', () => {
      const storage = makeTempDir('mahi-prefs-');
      const settings = getDefaultProfileSettings();
      settings.locale.timezone = 'auto';
      settings.locale.language = 'en-IN';
      settings.locale.languagesList = ['en-IN', 'en', 'hi'];

      const profile: Profile = {
        id: 'prof-in-1',
        name: 'India Profile',
        storagePath: storage,
        status: 'STOPPED',
        tags: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        settings,
      };

      injectNativeStealthPreferences(storage, profile, settings);
      const prefs = JSON.parse(fs.readFileSync(path.join(storage, 'Default', 'Preferences'), 'utf8')) as {
        intl?: { accept_languages?: string };
        mahi?: { timezone?: unknown };
      };
      expect(prefs.intl?.accept_languages).toBe('en-IN,en,hi');
      expect(prefs.mahi?.timezone).toBeUndefined();
    });

    it('passes --remote-debugging-pipe when stealth pipe active and suppresses --tz=auto', () => {
      const storage = makeTempDir('mahi-args-');
      const settings = getDefaultProfileSettings();
      settings.locale.timezone = 'auto';

      const args = buildSanitizedLaunchArgs({
        storageDir: storage,
        useRemoteDebuggingPipe: true,
        settings,
        mode: 'normal',
      });
      expect(args).toContain('--remote-debugging-pipe');
      expect(args.some((a) => a.startsWith('--remote-debugging-port='))).toBe(false);
      expect(args).not.toContain('--tz=auto');
    });

    it('attaches persistent CDP pipe emulation for pages and workers without Runtime.enable', async () => {
      const pipeToChrome = new PassThrough();
      const pipeFromChrome = new PassThrough();
      const sentMessages: Array<{ id?: number; method: string; params?: Record<string, unknown>; sessionId?: string }> =
        [];

      let rxBuf = Buffer.alloc(0);
      pipeToChrome.on('data', (chunk: Buffer) => {
        rxBuf = Buffer.concat([rxBuf, chunk]);
        while (true) {
          const idx = rxBuf.indexOf(0);
          if (idx === -1) break;
          const raw = rxBuf.subarray(0, idx).toString('utf8');
          rxBuf = rxBuf.subarray(idx + 1);
          const msg = JSON.parse(raw) as {
            id: number;
            method: string;
            params?: Record<string, unknown>;
            sessionId?: string;
          };
          sentMessages.push(msg);

          if (msg.method === 'Target.setAutoAttach' && !msg.sessionId) {
            pipeFromChrome.write(Buffer.from(`${JSON.stringify({ id: msg.id, result: {} })}\0`, 'utf8'));
            pipeFromChrome.write(
              Buffer.from(
                `${JSON.stringify({
                  method: 'Target.attachedToTarget',
                  params: { sessionId: 'sess-page-1', targetInfo: { targetId: 't-page-1', type: 'page' } },
                })}\0`,
                'utf8'
              )
            );
            pipeFromChrome.write(
              Buffer.from(
                `${JSON.stringify({
                  method: 'Target.attachedToTarget',
                  params: { sessionId: 'sess-worker-1', targetInfo: { targetId: 't-worker-1', type: 'worker' } },
                })}\0`,
                'utf8'
              )
            );
          } else if (msg.method === 'Target.getTargets') {
            pipeFromChrome.write(Buffer.from(`${JSON.stringify({ id: msg.id, result: { targetInfos: [] } })}\0`, 'utf8'));
          } else {
            pipeFromChrome.write(Buffer.from(`${JSON.stringify({ id: msg.id, result: {} })}\0`, 'utf8'));
          }
        }
      });

      const fakeChild = {
        stdio: [null, null, null, pipeToChrome, pipeFromChrome],
        once: vi.fn(),
      } as unknown as ChildProcess;

      const attached = await attachCdpEmulationController({
        child: fakeChild,
        tz: 'Asia/Kolkata',
        locale: 'en-IN',
      });
      expect(attached).toBe(true);
      await new Promise((r) => setTimeout(r, 20));

      expect(sentMessages.some((m) => m.method === 'Runtime.enable')).toBe(false);
      expect(
        sentMessages.some(
          (m) =>
            m.method === 'Emulation.setTimezoneOverride' &&
            m.sessionId === 'sess-page-1' &&
            m.params?.timezoneId === 'Asia/Kolkata'
        )
      ).toBe(true);
      expect(
        sentMessages.some(
          (m) =>
            m.method === 'Emulation.setTimezoneOverride' &&
            m.sessionId === 'sess-worker-1' &&
            m.params?.timezoneId === 'Asia/Kolkata'
        )
      ).toBe(true);
      expect(
        sentMessages.some(
          (m) =>
            m.method === 'Emulation.setLocaleOverride' &&
            m.sessionId === 'sess-page-1' &&
            m.params?.locale === 'en-IN'
        )
      ).toBe(true);

      const emptyAttach = await attachCdpEmulationController({
        child: { pid: 123 } as unknown as ChildProcess,
        tz: 'Asia/Kolkata',
        locale: 'en-IN',
      });
      expect(emptyAttach).toBe(false);
    });
  });

  describe('3. Stealth WebIDL Brand, Cross-Realm window[0], ClientRects & Native TZ Skip', () => {
    function buildTestContext(targetTimezone = 'America/New_York'): StealthScriptContext {
      return {
        profileId: 'hardening-vm',
        profileName: 'Hardening VM',
        badgeNumber: '1',
        rawSeedInput: 'hardening-vm-seed',
        profileDebugPort: 0,
        isMobile: false,
        isMac: false,
        isLinux: false,
        isMacArm: false,
        isCamoufox: false,
        chromeMajorVer: '138',
        chromeFullVer: '138.0.7204.0',
        effectiveBrands: [
          { brand: 'Not)A;Brand', version: '8' },
          { brand: 'Chromium', version: '138' },
          { brand: 'Google Chrome', version: '138' },
        ],
        effectiveFullVersionList: [
          { brand: 'Not)A;Brand', version: '8.0.0.0' },
          { brand: 'Chromium', version: '138.0.7204.0' },
          { brand: 'Google Chrome', version: '138.0.7204.0' },
        ],
        allowedFonts: ['Arial', 'Segoe UI', 'Times New Roman'],
        hasExplicitFonts: true,
        glLimits: {
          maxTextureSize: 16384,
          maxRenderbufferSize: 16384,
          maxVertexUniformVectors: 4096,
          maxVaryingVectors: 30,
          maxVertexAttribs: 16,
        },
        osVoiceProfile: 'windows',
        targetScreenWidth: 1920,
        targetScreenHeight: 1080,
        displayDpr: 1,
        targetColorDepth: 24,
        clientHintsPlatform: 'Windows',
        clientHintsModel: '',
        clientHintsPlatformVersion: '19.0.0',
        clientHintsArch: 'x86',
        targetTimezone,
        hardwareConcurrency: 12,
        deviceMemory: 16,
        platformStr: 'Win32',
        maxTouchPoints: 0,
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
        languagesList: ['en-IN', 'en', 'hi'],
        acceptLanguageHeader: 'en-IN,en;q=0.9,hi;q=0.8',
        canvasMode: 'noise',
        audioMode: 'noise',
        webglMode: 'noise',
        clientRectsMode: 'noise',
        gpuSpoofOn: false,
        gpuVendor: '',
        gpuRenderer: '',
        webrtcOpt: 'disable_non_proxied_udp',
        showProfileBadge: false,
      };
    }

    function createHardenedVm(targetTimezone: string, nativeTzOverride?: string) {
      const hostScreenOrientationCtor = function ScreenOrientation() {};
      const hostScreenOrientation = Object.create(hostScreenOrientationCtor.prototype);
      Object.defineProperty(hostScreenOrientation, 'type', { value: 'landscape-primary', configurable: true });
      Object.defineProperty(hostScreenOrientation, 'angle', { value: 0, configurable: true });

      const Navigator = function Navigator() {};
      const NavigatorUAData = function NavigatorUAData() {};
      const Screen = function Screen() {};
      const HTMLIFrameElement = function HTMLIFrameElement() {};

      const navInst = Object.create(Navigator.prototype);
      const uadInst = Object.create(NavigatorUAData.prototype);
      const scrInst = Object.create(Screen.prototype);

      Object.defineProperty(Navigator.prototype, 'webdriver', {
        get: function webdriver() {
          if (this !== navInst) throw new TypeError("Failed to read 'webdriver': Illegal invocation");
          return true;
        },
        configurable: true,
        enumerable: true,
      });
      Object.defineProperty(Navigator.prototype, 'platform', {
        get: function platform() {
          if (this !== navInst) throw new TypeError("Failed to read 'platform': Illegal invocation");
          return 'Linux x86_64';
        },
        configurable: true,
        enumerable: true,
      });
      Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', {
        get: function hardwareConcurrency() {
          if (this !== navInst) throw new TypeError("Failed to read 'hardwareConcurrency': Illegal invocation");
          return 4;
        },
        configurable: true,
        enumerable: true,
      });
      Object.defineProperty(Navigator.prototype, 'userAgentData', {
        get: function userAgentData() {
          if (this !== navInst) throw new TypeError("Failed to read 'userAgentData': Illegal invocation");
          return uadInst;
        },
        configurable: true,
        enumerable: true,
      });
      Object.defineProperty(NavigatorUAData.prototype, 'brands', {
        get: function brands() {
          if (this !== uadInst) throw new TypeError("Failed to read 'brands': Illegal invocation");
          return [];
        },
        configurable: true,
        enumerable: true,
      });
      Object.defineProperty(NavigatorUAData.prototype, 'mobile', {
        get: function mobile() {
          if (this !== uadInst) throw new TypeError("Failed to read 'mobile': Illegal invocation");
          return false;
        },
        configurable: true,
        enumerable: true,
      });
      Object.defineProperty(NavigatorUAData.prototype, 'platform', {
        get: function platform() {
          if (this !== uadInst) throw new TypeError("Failed to read 'platform': Illegal invocation");
          return 'Windows';
        },
        configurable: true,
        enumerable: true,
      });
      NavigatorUAData.prototype.getHighEntropyValues = function getHighEntropyValues() {
        if (this !== uadInst) return Promise.reject(new TypeError('Illegal invocation'));
        return Promise.resolve({});
      };
      NavigatorUAData.prototype.toJSON = function toJSON() {
        if (this !== uadInst) throw new TypeError('Illegal invocation');
        return {};
      };

      const DOMRectCtor = class DOMRectMock {
        x: number;
        y: number;
        width: number;
        height: number;
        constructor(x = 0, y = 0, width = 0, height = 0) {
          this.x = x;
          this.y = y;
          this.width = width;
          this.height = height;
        }
      };

      const childNavigatorCtor = function Navigator() {};
      const childNavInst = Object.create(childNavigatorCtor.prototype);
      const childWin: Record<string, unknown> = {
        Function,
        Object,
        Navigator: childNavigatorCtor,
        navigator: childNavInst,
        Date,
        Intl,
        DOMRect: DOMRectCtor,
      };
      Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', {
        get: function contentWindow() {
          return childWin;
        },
        configurable: true,
      });

      const FakeDtfCtor = class FakeDtf {
        private opts: Intl.DateTimeFormatOptions;
        constructor(_loc?: string | string[], opts?: Intl.DateTimeFormatOptions) {
          this.opts = opts || {};
        }
        resolvedOptions() {
          return { timeZone: this.opts.timeZone || nativeTzOverride || 'UTC' };
        }
        formatToParts() {
          return [
            { type: 'weekday', value: 'Sun' },
            { type: 'month', value: 'Nov' },
            { type: 'day', value: '29' },
            { type: 'year', value: '2026' },
            { type: 'hour', value: '12' },
            { type: 'minute', value: '00' },
            { type: 'second', value: '00' },
            { type: 'timeZoneName', value: 'Eastern Standard Time' },
          ];
        }
      };

      const NodeCtor = function Node() {};
      const ElementCtor = function Element() {};
      ElementCtor.prototype = Object.create(NodeCtor.prototype);
      const appendChildren: unknown[] = [];
      const sandbox: Record<string, unknown> = {
        Object,
        Array,
        Function,
        Proxy,
        Reflect,
        Map,
        WeakMap,
        WeakSet,
        Promise,
        Symbol,
        TypeError,
        Date,
        Math,
        Number,
        String,
        Boolean,
        JSON,
        DOMRect: DOMRectCtor,
        Navigator,
        NavigatorUAData,
        Screen,
        ScreenOrientation: hostScreenOrientationCtor,
        HTMLIFrameElement,
        Node: NodeCtor,
        Element: ElementCtor,
        HTMLCanvasElement: { prototype: {} },
        CanvasRenderingContext2D: { prototype: {} },
        OffscreenCanvas: undefined,
        PluginArray: { prototype: {} },
        MimeTypeArray: { prototype: {} },
        navigator: navInst,
        screen: scrInst,
        document: {
          body: {},
          createElement: (tag: string) =>
            tag === 'iframe' ? Object.assign(Object.create(HTMLIFrameElement.prototype), { tagName: 'IFRAME' }) : {},
        },
        Intl: {
          DateTimeFormat: FakeDtfCtor,
        },
      };

      NodeCtor.prototype.appendChild = function appendChild(node: unknown) {
        appendChildren.push(node);
        sandbox[0] = childWin;
        return node;
      };
      ElementCtor.prototype.getBoundingClientRect = function getBoundingClientRect() {
        return { x: 0, y: 0, width: 100, height: 40 };
      };
      ElementCtor.prototype.getClientRects = function getClientRects() {
        return [
          { x: 0, y: 0, width: 100, height: 20 },
          { x: 25, y: 50, width: 80, height: 20 },
        ];
      };
      sandbox.window = sandbox;
      sandbox.self = sandbox;
      Object.defineProperty(scrInst, 'orientation', { value: hostScreenOrientation, configurable: true });

      const ctx = buildTestContext(targetTimezone);
      const script = buildStealthCoreScript(ctx);
      vm.runInNewContext(script, sandbox);

      return { sandbox, childWin, ElementCtor, Screen, Navigator, NavigatorUAData, FakeDtfCtor };
    }

    it('enforces WebIDL Illegal invocation on Object.create(Navigator.prototype) and NavigatorUAData.prototype', async () => {
      const { sandbox, Navigator, NavigatorUAData } = createHardenedVm('America/New_York');

      expect(() => {
        const desc = Object.getOwnPropertyDescriptor(Navigator.prototype, 'platform');
        desc?.get?.call(Object.create(Navigator.prototype));
      }).toThrow(/Illegal invocation/);

      expect(() => {
        const desc = Object.getOwnPropertyDescriptor(Navigator.prototype, 'userAgentData');
        desc?.get?.call(Object.create(Navigator.prototype));
      }).toThrow(/Illegal invocation/);

      expect(() => {
        const desc = Object.getOwnPropertyDescriptor(NavigatorUAData.prototype, 'brands');
        desc?.get?.call(Object.create(NavigatorUAData.prototype));
      }).toThrow(/Illegal invocation/);

      const nav = sandbox.navigator as {
        platform: string;
        userAgentData: {
          getHighEntropyValues: (hints: string[]) => Promise<Record<string, unknown>>;
        };
      };
      expect(nav.platform).toBe('Win32');
      const hi = await nav.userAgentData.getHighEntropyValues(['uaFullVersion', 'formFactors', 'wow64']);
      expect(hi.uaFullVersion).toBe('138.0.7204.0');
      expect(hi.formFactors).toEqual(['Desktop']);
      expect(hi.wow64).toBe(false);
    });

    it('patches appended iframe synchronously before window[0] read and avoids fabricating window.chrome.runtime', () => {
      const { sandbox, Navigator } = createHardenedVm('America/New_York');
      const win = sandbox as {
        document: { createElement: (t: string) => unknown };
        Node: { prototype: { appendChild: (n: unknown) => unknown } };
        chrome?: { runtime?: unknown };
        [key: number]: { Function: typeof Function } | undefined;
      };

      expect(win.chrome?.runtime).toBeUndefined();

      const iframe = win.document.createElement('iframe');
      win.Node.prototype.appendChild.call({}, iframe);
      const frame0 = win[0];
      expect(frame0).toBeDefined();

      const platformGetter = Object.getOwnPropertyDescriptor(Navigator.prototype, 'platform')?.get;
      expect(frame0?.Function.prototype.toString.call(platformGetter)).toBe('function get platform() { [native code] }');
    });

    it('preserves viewport-origin (0,0) ClientRects and normalizes Asia/Calcutta alias to Asia/Kolkata', () => {
      const { sandbox: cdpExact, FakeDtfCtor } = createHardenedVm('Asia/Kolkata', 'Asia/Kolkata');
      expect((cdpExact.Intl as { DateTimeFormat: unknown }).DateTimeFormat).toBe(FakeDtfCtor);
      const cdpExactDtf = new (
        cdpExact.Intl as { DateTimeFormat: new () => { resolvedOptions: () => { timeZone: string } } }
      ).DateTimeFormat();
      expect(cdpExactDtf.resolvedOptions().timeZone).toBe('Asia/Kolkata');

      // When Chromium ICU returns legacy alias 'Asia/Calcutta' on Windows IST for targetTimezone='Asia/Kolkata',
      // Intl.DateTimeFormat().resolvedOptions().timeZone must normalize to canonical 'Asia/Kolkata' while explicit options keep their target.
      const { sandbox: aliasVm } = createHardenedVm('Asia/Kolkata', 'Asia/Calcutta');
      const aliasDtf = new (
        aliasVm.Intl as {
          DateTimeFormat: new (
            loc?: string,
            opts?: Intl.DateTimeFormatOptions
          ) => { resolvedOptions: () => { timeZone: string } };
        }
      ).DateTimeFormat();
      expect(aliasDtf.resolvedOptions().timeZone).toBe('Asia/Kolkata');
      const explicitUtc = new (
        aliasVm.Intl as {
          DateTimeFormat: new (
            loc?: string,
            opts?: Intl.DateTimeFormatOptions
          ) => { resolvedOptions: () => { timeZone: string } };
        }
      ).DateTimeFormat('en-US', { timeZone: 'UTC' });
      expect(explicitUtc.resolvedOptions().timeZone).toBe('UTC');

      const { sandbox, ElementCtor } = createHardenedVm('America/New_York', 'UTC');
      const elem = Object.create(ElementCtor.prototype) as {
        getBoundingClientRect: () => { x: number; y: number; width: number; height: number };
        getClientRects: () => { length: number; item: (idx: number) => { x: number; y: number } };
      };
      const fixedRect = elem.getBoundingClientRect();
      expect(fixedRect.x).toBe(0);
      expect(fixedRect.y).toBe(0);

      const rectList = elem.getClientRects();
      expect(rectList.item(0).x).toBe(0);
      expect(rectList.item(1).x).not.toBe(25);
      expect((sandbox.Function as typeof Function).prototype.toString.call(rectList.item)).toBe(
        'function item() { [native code] }'
      );
    });
  });

  describe('4. Pixelscan Anti-Masking & BrowserScan Accept-Language Parity', () => {
    it('emits zero-space Accept-Language header in rules.json matching native Chromium format', () => {
      const storage = makeTempDir('mahi-lang-hdr-');
      const settings = getDefaultProfileSettings();
      settings.locale = {
        language: 'en-IN',
        timezone: 'Asia/Kolkata',
        languagesList: ['en-IN', 'en', 'hi'],
        autoSyncFromIp: true,
      };
      const extDir = ensureProfileStealthExtension(storage, 'prof-in-hdr', 'India HDR', settings, {
        binaryVersion: '138.0.7204.0',
      });
      const rules = JSON.parse(fs.readFileSync(path.join(extDir, 'rules.json'), 'utf8')) as Array<{
        action?: { requestHeaders?: Array<{ header: string; value: string }> };
      }>;
      const acceptLang = rules[0].action?.requestHeaders?.find((h) => h.header === 'accept-language');
      expect(acceptLang?.value).toBe('en-IN,en;q=0.9,hi;q=0.8');
    });

    it('keeps solid Canvas fills uncorrupted, skips constant Audio signals, preserves native GPU WebGL limits, and honors real mode', () => {
      const solidBuf = new Uint8ClampedArray(64 * 64 * 4);
      for (let i = 0; i < solidBuf.length; i += 4) {
        solidBuf[i] = 100;
        solidBuf[i + 1] = 150;
        solidBuf[i + 2] = 200;
        solidBuf[i + 3] = 255;
      }

      class Mock2D {
        canvas = { width: 64, height: 64 };
        getImageData() {
          return { width: 64, height: 64, data: new Uint8ClampedArray(solidBuf) };
        }
        putImageData() {}
        drawImage() {}
      }
      class MockWebGL {
        getParameter(param: number) {
          if (param === 37445) return 'Google Inc. (Intel)';
          if (param === 37446) return 'ANGLE (Intel, Intel(R) Arc(TM) A750 Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)';
          if (param === 3379) return 16384;
          if (param === 34024) return 16384;
          if (param === 36347) return 4096;
          return 30;
        }
        getExtension() {
          return { UNMASKED_VENDOR_WEBGL: 37445, UNMASKED_RENDERER_WEBGL: 37446 };
        }
        readPixels() {}
      }
      class MockAudioBuffer {
        private data = new Float32Array(400).fill(0.5);
        getChannelData() {
          return this.data;
        }
        copyFromChannel(dest: Float32Array) {
          dest.set(this.data);
        }
      }

      const runWithModes = (mode: 'noise' | 'real') => {
        const ctx: StealthScriptContext = {
          profileId: `px-${mode}`,
          profileName: `PX-${mode}`,
          badgeNumber: '1',
          rawSeedInput: `px-seed-${mode}`,
          profileDebugPort: 0,
          isMobile: false,
          isMac: false,
          isLinux: false,
          isMacArm: false,
          isCamoufox: false,
          chromeMajorVer: '138',
          chromeFullVer: '138.0.7204.0',
          effectiveBrands: [
            { brand: 'Not)A;Brand', version: '8' },
            { brand: 'Chromium', version: '138' },
            { brand: 'Google Chrome', version: '138' },
          ],
          effectiveFullVersionList: [
            { brand: 'Not)A;Brand', version: '8.0.0.0' },
            { brand: 'Chromium', version: '138.0.7204.0' },
            { brand: 'Google Chrome', version: '138.0.7204.0' },
          ],
          allowedFonts: ['Arial', 'Segoe UI'],
          hasExplicitFonts: false,
          glLimits: {
            maxTextureSize: 16384,
            maxRenderbufferSize: 16384,
            maxVertexUniformVectors: 4096,
            maxVaryingVectors: 30,
            maxVertexAttribs: 16,
          },
          osVoiceProfile: 'windows',
          targetScreenWidth: 1920,
          targetScreenHeight: 1080,
          displayDpr: 1,
          targetColorDepth: 24,
          clientHintsPlatform: 'Windows',
          clientHintsModel: '',
          clientHintsPlatformVersion: '19.0.0',
          clientHintsArch: 'x86',
          targetTimezone: 'Asia/Kolkata',
          hardwareConcurrency: 16,
          deviceMemory: 16,
          platformStr: 'Win32',
          maxTouchPoints: 0,
          userAgent:
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
          languagesList: ['en-IN', 'en', 'hi'],
          acceptLanguageHeader: 'en-IN,en;q=0.9,hi;q=0.8',
          canvasMode: mode,
          audioMode: mode,
          webglMode: mode,
          clientRectsMode: mode,
          gpuSpoofOn: false,
          gpuVendor: '',
          gpuRenderer: '',
          webrtcOpt: 'disable_non_proxied_udp',
          showProfileBadge: false,
        };

        const sb: Record<string, unknown> = {
          Object,
          Array,
          Function,
          Proxy,
          Reflect,
          Map,
          WeakMap,
          WeakSet,
          Promise,
          Symbol,
          TypeError,
          Date,
          Math,
          Number,
          String,
          Boolean,
          JSON,
          Float32Array,
          Uint8ClampedArray,
          HTMLCanvasElement: { prototype: { toDataURL: () => '', toBlob: () => {} } },
          CanvasRenderingContext2D: Mock2D,
          WebGLRenderingContext: MockWebGL,
          AudioBuffer: MockAudioBuffer,
          Element: { prototype: { getBoundingClientRect: () => ({ x: 100, y: 100, width: 100, height: 100 }) } },
          DOMRect: class MockDOMRect {
            constructor(public x = 0, public y = 0, public width = 0, public height = 0) {}
          },
          Navigator: function Navigator() {},
          navigator: {},
          document: {},
          Intl,
        };
        sb.window = sb;
        sb.self = sb;
        Object.setPrototypeOf(sb.navigator as object, (sb.Navigator as { prototype: object }).prototype);
        vm.runInNewContext(buildStealthCoreScript(ctx), sb);
        return sb;
      };

      const noiseVm = runWithModes('noise');
      const imgData = new (noiseVm.CanvasRenderingContext2D as new () => Mock2D)().getImageData().data;
      let dirty = 0;
      for (let i = 0; i < imgData.length; i += 4) {
        if (imgData[i] !== 100 || imgData[i + 1] !== 150 || imgData[i + 2] !== 200) dirty++;
      }
      expect(dirty).toBe(0);

      const audioData = new (noiseVm.AudioBuffer as new () => MockAudioBuffer)().getChannelData();
      expect(audioData.every((v) => v === 0.5)).toBe(true);

      const gl = new (noiseVm.WebGLRenderingContext as new () => MockWebGL)();
      expect(gl.getParameter(34024)).toBe(16384);
      expect(gl.getParameter(36347)).toBe(4096);

      const realVm = runWithModes('real');
      const realRect = (
        realVm.Element as { prototype: { getBoundingClientRect: () => { x: number; y: number } } }
      ).prototype.getBoundingClientRect();
      expect(realRect.x).toBe(100);
      expect(realRect.y).toBe(100);
    });
  });

  describe('5. Zero-JS-Masking Native Hardware Mode, CDP UA Emulation & WebRTC Prototype Cleanliness', () => {
    it('omits main-world stealth-core.js in real mode, disables native pref noise flags, and leaves all prototypes native', () => {
      const extStorage = makeTempDir('mahi-real-ext-');
      const settings = getDefaultProfileSettings();
      settings.locale = {
        language: 'en-IN',
        timezone: 'Asia/Kolkata',
        languagesList: ['en-IN', 'en', 'hi'],
        autoSyncFromIp: true,
      };
      settings.fingerprint = {
        canvas: 'real',
        webgl: 'real',
        audio: 'real',
        clientRects: 'real',
        canvasNoise: false,
        audioContextNoise: false,
      };

      // Stale stealth-core.js should be removed cleanly when switching to 'real' mode
      const staleExtDir = path.join(extStorage, 'mahi_title_extension');
      fs.mkdirSync(staleExtDir, { recursive: true });
      fs.writeFileSync(path.join(staleExtDir, 'stealth-core.js'), '// stale', 'utf8');

      const extDir = ensureProfileStealthExtension(extStorage, 'prof-real-1', 'Real Profile', settings, {
        binaryVersion: '138.0.7204.0',
      });
      const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8')) as {
        content_scripts: Array<{ js: string[]; world?: string }>;
      };
      expect(manifest.content_scripts).toHaveLength(1);
      expect(manifest.content_scripts[0].js).toEqual(['content.js']);
      expect(fs.existsSync(path.join(extDir, 'stealth-core.js'))).toBe(false);

      const profile: Profile = {
        id: 'prof-real-1',
        name: 'Real Profile',
        storagePath: extStorage,
        status: 'STOPPED',
        tags: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        settings,
      };
      injectNativeStealthPreferences(extStorage, profile, settings);
      const prefs = JSON.parse(fs.readFileSync(path.join(extStorage, 'Default', 'Preferences'), 'utf8')) as {
        mahi?: {
          canvasMode?: string;
          client_rects_noise_enable?: boolean;
          webgl_noise_enable?: boolean;
          audioContext?: { enable?: boolean };
        };
      };
      expect(prefs.mahi?.canvasMode).toBe('off');
      expect(prefs.mahi?.client_rects_noise_enable).toBe(false);
      expect(prefs.mahi?.webgl_noise_enable).toBe(false);
      expect(prefs.mahi?.audioContext?.enable).toBe(false);

      const origAppendChild = function appendChild(n: unknown) {
        return n;
      };
      const origResolved = function resolvedOptions() {
        return { timeZone: 'Asia/Calcutta' };
      };
      class OrigDtf {
        resolvedOptions = origResolved;
      }
      function OrigRtc() {}
      const sb: Record<string, unknown> = {
        Object,
        Function,
        Node: { prototype: { appendChild: origAppendChild } },
        Element: { prototype: {} },
        HTMLIFrameElement: { prototype: {} },
        Navigator: function Navigator() {},
        navigator: {},
        Intl: { DateTimeFormat: OrigDtf },
        RTCPeerConnection: OrigRtc,
        Accelerometer: function Accelerometer() {},
        cdc_adoQpoasnfa76_Array: true,
      };
      sb.window = sb;
      const realScript = buildStealthCoreScript({
        profileId: 'prof-real-1',
        profileName: 'Real Profile',
        badgeNumber: '1',
        rawSeedInput: 'prof-real-1',
        profileDebugPort: 0,
        isMobile: false,
        isMac: false,
        isLinux: false,
        isMacArm: false,
        isCamoufox: false,
        chromeMajorVer: '138',
        chromeFullVer: '138.0.7204.0',
        effectiveBrands: [{ brand: 'Google Chrome', version: '138' }],
        effectiveFullVersionList: [{ brand: 'Google Chrome', version: '138.0.7204.0' }],
        allowedFonts: ['Arial'],
        hasExplicitFonts: false,
        glLimits: {
          maxTextureSize: 16384,
          maxRenderbufferSize: 16384,
          maxVertexUniformVectors: 4096,
          maxVaryingVectors: 30,
          maxVertexAttribs: 16,
        },
        osVoiceProfile: 'windows',
        targetScreenWidth: 1920,
        targetScreenHeight: 1080,
        displayDpr: 1,
        targetColorDepth: 24,
        clientHintsPlatform: 'Windows',
        clientHintsModel: '',
        clientHintsPlatformVersion: '19.0.0',
        clientHintsArch: 'x86',
        targetTimezone: 'Asia/Kolkata',
        hardwareConcurrency: 16,
        deviceMemory: 8,
        platformStr: 'Win32',
        maxTouchPoints: 0,
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
        languagesList: ['en-IN', 'en', 'hi'],
        acceptLanguageHeader: 'en-IN,en;q=0.9,hi;q=0.8',
        canvasMode: 'real',
        audioMode: 'real',
        webglMode: 'real',
        clientRectsMode: 'real',
        realHardwareMode: true,
        gpuSpoofOn: false,
        gpuVendor: '',
        gpuRenderer: '',
        webrtcOpt: 'disable_non_proxied_udp',
        showProfileBadge: false,
      });
      vm.runInNewContext(realScript, sb);
      expect((sb.Node as { prototype: { appendChild: unknown } }).prototype.appendChild).toBe(origAppendChild);
      expect((sb.Intl as { DateTimeFormat: unknown }).DateTimeFormat).toBe(OrigDtf);
      expect(sb.RTCPeerConnection).toBe(OrigRtc);
      expect(typeof sb.Accelerometer).toBe('function');
      expect(sb.Function).toBe(Function);
      expect(sb.cdc_adoQpoasnfa76_Array).toBeUndefined();
    });

    it('emits CDP Emulation.setUserAgentOverride with acceptLanguage without ;q= weights and preserves RTCPeerConnection.name and empty instance ownKeys', async () => {
      const settings = getDefaultProfileSettings();
      settings.locale = {
        language: 'en-IN',
        timezone: 'Asia/Kolkata',
        languagesList: ['en-IN', 'en', 'hi'],
        autoSyncFromIp: true,
      };
      const uaOverride = resolveCdpUserAgentOverride('prof-cdp-ua', 'CDP UA', settings, '138.0.7204.0');
      expect(uaOverride?.acceptLanguage).toBe('en-IN,en,hi');
      expect(uaOverride?.platform).toBe('Win32');
      expect(uaOverride?.userAgentMetadata?.brands.some((b) => b.brand === 'Google Chrome' && b.version === '138')).toBe(
        true
      );

      // Verify CDP pipe sends Emulation.setUserAgentOverride alongside setTimezoneOverride & setLocaleOverride
      const pipeToChrome = new PassThrough();
      const pipeFromChrome = new PassThrough();
      const sent: Array<{ method: string; params?: Record<string, unknown>; sessionId?: string }> = [];
      let rx = Buffer.alloc(0);
      pipeToChrome.on('data', (chunk: Buffer) => {
        rx = Buffer.concat([rx, chunk]);
        while (true) {
          const idx = rx.indexOf(0);
          if (idx === -1) break;
          const raw = rx.subarray(0, idx).toString('utf8');
          rx = rx.subarray(idx + 1);
          const msg = JSON.parse(raw) as { id: number; method: string; params?: Record<string, unknown>; sessionId?: string };
          sent.push(msg);
          if (msg.method === 'Target.setAutoAttach' && !msg.sessionId) {
            pipeFromChrome.write(Buffer.from(`${JSON.stringify({ id: msg.id, result: {} })}\0`, 'utf8'));
            pipeFromChrome.write(
              Buffer.from(
                `${JSON.stringify({
                  method: 'Target.attachedToTarget',
                  params: { sessionId: 'sess-ua-page', targetInfo: { targetId: 't-ua', type: 'page' } },
                })}\0`,
                'utf8'
              )
            );
          } else if (msg.method === 'Target.getTargets') {
            pipeFromChrome.write(Buffer.from(`${JSON.stringify({ id: msg.id, result: { targetInfos: [] } })}\0`, 'utf8'));
          } else {
            pipeFromChrome.write(Buffer.from(`${JSON.stringify({ id: msg.id, result: {} })}\0`, 'utf8'));
          }
        }
      });
      await attachCdpEmulationController({
        child: { stdio: [null, null, null, pipeToChrome, pipeFromChrome], once: vi.fn() } as unknown as ChildProcess,
        tz: 'Asia/Kolkata',
        locale: 'en-IN',
        userAgentOverride: uaOverride,
      });
      await new Promise((r) => setTimeout(r, 20));
      const uaMsg = sent.find(
        (m) => m.method === 'Emulation.setUserAgentOverride' && m.sessionId === 'sess-ua-page'
      );
      expect(uaMsg?.params?.acceptLanguage).toBe('en-IN,en,hi');

      // In noise mode: when RTCPeerConnection === webkitRTCPeerConnection, name must stay RTCPeerConnection and instances must have zero own method properties
      const noiseDir = makeTempDir('mahi-rtc-noise-');
      const noiseExt = ensureProfileStealthExtension(noiseDir, 'prof-rtc-noise', 'RTC Noise', getDefaultProfileSettings(), {
        binaryVersion: '138.0.7204.0',
      });
      const noiseScript = fs.readFileSync(path.join(noiseExt, 'stealth-core.js'), 'utf8');
      expect(noiseScript).not.toContain("spoofNavigator('deviceMemory', 16)");

      class FakeRtc {
        createOffer() {
          return Promise.resolve({ type: 'offer', sdp: 'v=0\r\n' });
        }
        addIceCandidate() {
          return Promise.resolve();
        }
        addEventListener() {}
        dispatchEvent() {
          return true;
        }
      }
      const rtcSb: Record<string, unknown> = {
        Object,
        Array,
        Function,
        Proxy,
        Reflect,
        Map,
        WeakMap,
        WeakSet,
        Promise,
        Symbol,
        TypeError,
        Date,
        Math,
        Number,
        String,
        Boolean,
        JSON,
        RTCPeerConnection: FakeRtc,
        webkitRTCPeerConnection: FakeRtc,
        Navigator: function Navigator() {},
        navigator: {},
        document: {},
        Intl,
      };
      rtcSb.window = rtcSb;
      vm.runInNewContext(noiseScript, rtcSb);
      expect((rtcSb.RTCPeerConnection as { name: string }).name).toBe('RTCPeerConnection');
      expect(rtcSb.webkitRTCPeerConnection).toBe(rtcSb.RTCPeerConnection);
      const pc = new (rtcSb.RTCPeerConnection as new () => object)();
      expect(Object.getOwnPropertyNames(pc)).toEqual([]);
    });
  });
});
