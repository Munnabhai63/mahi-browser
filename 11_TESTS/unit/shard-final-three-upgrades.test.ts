import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { getDefaultProfileSettings } from '../../10_CONFIG/shared/constants/defaults.js';
import {
  clampDesktopScreenToHostDisplay,
  isMobileProfileSettings,
  type HostDisplayBounds,
} from '../../10_CONFIG/shared/utils/fingerprint-coherence.js';
import {
  buildSanitizedLaunchArgs,
  prepareCleanProfilePreferences,
} from '../../02_BROWSER/launcher/chromium-args-builder.js';
import { resolveHostPrimaryDisplayBounds } from '../../02_BROWSER/launcher/launch-orchestrator.js';
import {
  MAHI_BOOKMARK_ID_KEY,
  MAHI_BOOKMARK_OWNED_KEY,
  buildCustomBookmarksDocument,
  buildStarterBookmarksDocument,
  flattenStarterBookmarksToManagedInputs,
  mergeManagedBookmarksFile,
  mergeManagedBookmarksIntoDocument,
} from '../../02_BROWSER/launcher/starter-profile-presets.js';
import {
  discoverLocalWidevineSources,
  getPlatformWidevineLibNames,
  hasStagedWidevineCdm,
  stageWidevineCdmIfMissing,
  validateWidevineCdmDir,
} from '../../02_BROWSER/widevine-stager.js';

const tempDirs: string[] = [];

function mkTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createFakeWidevineDir(baseDir: string, version: string, platform: NodeJS.Platform = process.platform): string {
  const libNames = getPlatformWidevineLibNames(platform);
  const archFolder = platform === 'win32' ? 'win_x64' : platform === 'darwin' ? 'mac_x64' : 'linux_x64';
  const platDir = path.join(baseDir, '_platform_specific', archFolder);
  fs.mkdirSync(platDir, { recursive: true });
  fs.writeFileSync(
    path.join(baseDir, 'manifest.json'),
    JSON.stringify({ name: 'Widevine Content Decryption Module', version }, null, 2),
    'utf8'
  );
  fs.writeFileSync(path.join(platDir, libNames[0]), Buffer.from('FAKE_CDM_BINARY'));
  return baseDir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    }
  }
});

describe('Priority #5 — Host-Monitor Screen Clamping', () => {
  it('returns null safely from resolveHostPrimaryDisplayBounds() in headless Node test runtime', () => {
    expect(resolveHostPrimaryDisplayBounds()).toBeNull();
  });

  it('clamps 4K (3840x2160) desktop profile to 1366x768 laptop monitor bounds and fits --window-size to workAreaSize', () => {
    const settings = getDefaultProfileSettings();
    settings.display.screenWidth = 3840;
    settings.display.screenHeight = 2160;
    settings.display.deviceScaleFactor = 2;

    const hostLaptop: HostDisplayBounds = {
      width: 1366,
      height: 768,
      workAreaWidth: 1366,
      workAreaHeight: 720,
      scaleFactor: 1,
    };

    const result = clampDesktopScreenToHostDisplay(settings, hostLaptop);
    expect(result.clamped).toBe(true);
    expect(result.originalWidth).toBe(3840);
    expect(result.originalHeight).toBe(2160);
    expect(settings.display.screenWidth).toBe(1366);
    expect(settings.display.screenHeight).toBe(768);
    expect(settings.display.deviceScaleFactor).toBe(1);

    const storageDir = mkTempDir('mahi-clamp-win-');
    const args = buildSanitizedLaunchArgs({
      storageDir,
      settings,
      hostDisplay: hostLaptop,
    });
    expect(args).toContain('--window-size=1366,720');
  });

  it('preserves smaller desktop resolutions that already fit within host monitor bounds', () => {
    const settings = getDefaultProfileSettings();
    settings.display.screenWidth = 1280;
    settings.display.screenHeight = 720;
    settings.display.deviceScaleFactor = 1;

    const result = clampDesktopScreenToHostDisplay(settings, {
      width: 1920,
      height: 1080,
      workAreaWidth: 1920,
      workAreaHeight: 1040,
      scaleFactor: 1,
    });

    expect(result.clamped).toBe(false);
    expect(settings.display.screenWidth).toBe(1280);
    expect(settings.display.screenHeight).toBe(720);
  });

  it('clamps only overflowing axis when width fits but height exceeds host monitor', () => {
    const settings = getDefaultProfileSettings();
    settings.display.screenWidth = 1280;
    settings.display.screenHeight = 1024;

    const result = clampDesktopScreenToHostDisplay(settings, {
      width: 1366,
      height: 768,
      scaleFactor: 1,
    });

    expect(result.clamped).toBe(true);
    expect(settings.display.screenWidth).toBe(1280);
    expect(settings.display.screenHeight).toBe(768);
  });

  it('NEVER clamps Mobile/Android profiles even when host display is smaller than mobile height', () => {
    const mobileSettings = getDefaultProfileSettings();
    mobileSettings.browser.userAgent =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36';
    mobileSettings.mobile = { enable: true };
    mobileSettings.display.screenWidth = 412;
    mobileSettings.display.screenHeight = 915;
    mobileSettings.display.deviceScaleFactor = 2.625;

    expect(isMobileProfileSettings(mobileSettings)).toBe(true);

    const smallLaptop: HostDisplayBounds = {
      width: 1366,
      height: 768,
      workAreaWidth: 1366,
      workAreaHeight: 720,
      scaleFactor: 1,
    };

    const result = clampDesktopScreenToHostDisplay(mobileSettings, smallLaptop);
    expect(result.clamped).toBe(false);
    expect(result.reason).toBe('mobile_profile_skipped');
    expect(mobileSettings.display.screenWidth).toBe(412);
    expect(mobileSettings.display.screenHeight).toBe(915);
    expect(mobileSettings.display.deviceScaleFactor).toBe(2.625);

    const storageDir = mkTempDir('mahi-clamp-mob-');
    const args = buildSanitizedLaunchArgs({
      storageDir,
      settings: mobileSettings,
      hostDisplay: smallLaptop,
    });
    expect(args).toContain('--window-size=460,920');
  });
});

describe('Priority #6 — Non-Destructive Bookmark Merge via Chromium meta_info', () => {
  it('stamps mahi_owned="1" and deterministic mahi_id on starter & custom bookmark trees', () => {
    const nowEpoch = '13350000000000000';
    const starter = buildStarterBookmarksDocument(nowEpoch) as {
      roots: { bookmark_bar: { children: Array<Record<string, unknown>> } };
    };
    const firstFolder = starter.roots.bookmark_bar.children[0];
    expect(firstFolder.meta_info).toMatchObject({
      [MAHI_BOOKMARK_OWNED_KEY]: '1',
    });
    const firstChild = (firstFolder.children as Array<Record<string, unknown>>)[0];
    expect((firstChild.meta_info as Record<string, string>)[MAHI_BOOKMARK_OWNED_KEY]).toBe('1');
    expect((firstChild.meta_info as Record<string, string>)[MAHI_BOOKMARK_ID_KEY]).toBeTruthy();

    const custom = buildCustomBookmarksDocument(
      [{ title: 'Team Panel', url: 'https://panel.example.com' }],
      nowEpoch
    ) as { roots: { bookmark_bar: { children: Array<Record<string, unknown>> } } };
    expect(custom.roots.bookmark_bar.children[0].meta_info).toMatchObject({
      [MAHI_BOOKMARK_OWNED_KEY]: '1',
    });
  });

  it('updates and deduplicates MAHI-owned entries cleanly without deleting or duplicating user personal bookmarks', () => {
    const nowEpoch = '13350000000000000';
    const existingDoc = {
      checksum: 'stale-checksum',
      checksum_sha256: 'stale-sha256',
      roots: {
        bookmark_bar: {
          children: [
            {
              date_added: '13340000000000000',
              guid: 'user-guid-1',
              id: '50',
              name: 'My Banking Portal',
              type: 'url',
              url: 'https://bank.personal.local/',
            },
            {
              date_added: '13340000000000001',
              guid: 'mahi-keep-guid',
              id: '51',
              meta_info: {
                [MAHI_BOOKMARK_OWNED_KEY]: '1',
                [MAHI_BOOKMARK_ID_KEY]: 'team-bm-1',
                last_visited_desktop: '1334999',
              },
              name: 'Old Ad Console',
              type: 'url',
              url: 'https://old-ads.example.com/',
            },
            {
              date_added: '13340000000000002',
              guid: 'mahi-stale-guid',
              id: '52',
              meta_info: {
                [MAHI_BOOKMARK_OWNED_KEY]: '1',
                [MAHI_BOOKMARK_ID_KEY]: 'team-bm-removed',
              },
              name: 'Deprecated Tool',
              type: 'url',
              url: 'https://deprecated.example.com/',
            },
          ],
          date_added: nowEpoch,
          date_modified: nowEpoch,
          guid: '0bc5d13f-2cba-5d74-951f-3f233fe6c908',
          id: '1',
          name: 'Bookmarks bar',
          type: 'folder',
        },
        other: { children: [], id: '2', name: 'Other bookmarks', type: 'folder' },
        synced: { children: [], id: '3', name: 'Mobile bookmarks', type: 'folder' },
      },
      version: 1,
    };

    const merge1 = mergeManagedBookmarksIntoDocument(
      existingDoc,
      [
        { id: 'team-bm-1', title: 'New Ad Console', url: 'https://ads.example.com/' },
        { id: 'team-bm-2', title: 'Analytics', url: 'https://analytics.example.com/', path: ['Team Ops'] },
      ],
      nowEpoch
    );

    expect(merge1.preservedUserCount).toBe(1);
    expect(merge1.reusedCount).toBe(1);
    expect((merge1.document as Record<string, unknown>).checksum).toBe('');
    expect((merge1.document as Record<string, unknown>).checksum_sha256).toBeUndefined();

    const barChildren = (
      (merge1.document.roots as Record<string, { children: Array<Record<string, unknown>> }>).bookmark_bar.children
    );
    // Personal bookmark untouched in place
    expect(barChildren.some((c) => c.name === 'My Banking Portal' && c.guid === 'user-guid-1')).toBe(true);
    // Updated MAHI node reused original guid & id & custom Chrome meta_info keys, and removed deprecated entry
    const updatedNode = barChildren.find(
      (c) => (c.meta_info as Record<string, string> | undefined)?.[MAHI_BOOKMARK_ID_KEY] === 'team-bm-1'
    );
    expect(updatedNode).toBeDefined();
    expect(updatedNode?.guid).toBe('mahi-keep-guid');
    expect(updatedNode?.id).toBe('51');
    expect(updatedNode?.name).toBe('New Ad Console');
    expect(updatedNode?.url).toBe('https://ads.example.com/');
    expect((updatedNode?.meta_info as Record<string, string>).last_visited_desktop).toBe('1334999');
    expect(
      barChildren.some(
        (c) => (c.meta_info as Record<string, string> | undefined)?.[MAHI_BOOKMARK_ID_KEY] === 'team-bm-removed'
      )
    ).toBe(false);

    // Repeating merge on second launch produces ZERO duplicates
    const merge2 = mergeManagedBookmarksIntoDocument(
      merge1.document,
      [
        { id: 'team-bm-1', title: 'New Ad Console', url: 'https://ads.example.com/' },
        { id: 'team-bm-2', title: 'Analytics', url: 'https://analytics.example.com/', path: ['Team Ops'] },
      ],
      nowEpoch
    );
    const barChildren2 = (
      (merge2.document.roots as Record<string, { children: Array<Record<string, unknown>> }>).bookmark_bar.children
    );
    expect(barChildren2.filter((c) => c.name === 'My Banking Portal')).toHaveLength(1);
    expect(barChildren2.filter((c) => c.name === 'New Ad Console')).toHaveLength(1);
    expect(barChildren2.filter((c) => c.name === 'Team Ops')).toHaveLength(1);
  });

  it('preserves user personal bookmarks added inside a MAHI folder even if MAHI later stops managing that folder', () => {
    const tempDir = mkTempDir('mahi-bm-folder-keep-');
    const bmPath = path.join(tempDir, 'Default', 'Bookmarks');
    fs.mkdirSync(path.dirname(bmPath), { recursive: true });

    mergeManagedBookmarksFile(
      bmPath,
      [{ id: 'mahi-fb-1', title: 'Facebook BM', url: 'https://business.facebook.com', path: ['Facebook'] }],
      '13350000000000000'
    );

    // User adds personal link inside MAHI's Facebook folder
    const doc = JSON.parse(fs.readFileSync(bmPath, 'utf8'));
    doc.roots.bookmark_bar.children[0].children.push({
      date_added: '13350000000000001',
      guid: 'user-personal-inside-folder',
      id: '999',
      name: 'Client Secret Sheet',
      type: 'url',
      url: 'https://docs.local/client-1',
    });
    fs.writeFileSync(bmPath, JSON.stringify(doc, null, 2), 'utf8');

    // Now MAHI removes the Facebook managed bookmark, keeping only another link
    mergeManagedBookmarksFile(
      bmPath,
      [{ id: 'mahi-top-2', title: 'Pixelscan', url: 'https://pixelscan.net' }],
      '13350000000000002'
    );

    const finalDoc = JSON.parse(fs.readFileSync(bmPath, 'utf8'));
    const fbFolder = finalDoc.roots.bookmark_bar.children.find(
      (c: { name: string }) => c.name === 'Facebook'
    );
    expect(fbFolder).toBeDefined();
    expect(fbFolder.children.map((c: { name: string }) => c.name)).toEqual(['Client Secret Sheet']);
  });

  it('prepareCleanProfilePreferences merges custom bookmarks non-destructively alongside personal user bookmarks', () => {
    const udd = mkTempDir('mahi-prefs-bm-merge-');
    const defaultDir = path.join(udd, 'Default');
    fs.mkdirSync(defaultDir, { recursive: true });
    const bmPath = path.join(defaultDir, 'Bookmarks');

    // Existing profile with user personal bookmark + starter bookmark
    mergeManagedBookmarksFile(bmPath, flattenStarterBookmarksToManagedInputs(), '13350000000000000');
    const seeded = JSON.parse(fs.readFileSync(bmPath, 'utf8'));
    seeded.roots.bookmark_bar.children.push({
      date_added: '13350000000000005',
      guid: 'user-bm-keep',
      id: '777',
      name: 'Personal Research',
      type: 'url',
      url: 'https://research.local/',
    });
    fs.writeFileSync(bmPath, JSON.stringify(seeded, null, 2), 'utf8');

    prepareCleanProfilePreferences(udd, 'Merge Profile', '', [
      { title: 'Team Storefront', url: 'https://store.team.example/' },
    ]);

    const after = JSON.parse(fs.readFileSync(bmPath, 'utf8'));
    const names = after.roots.bookmark_bar.children.map((c: { name: string }) => c.name);
    expect(names).toContain('Personal Research');
    expect(names).toContain('Team Storefront');
  });
});

describe('Priority #3 — Widevine CDM Runtime Staging & Graceful Fallback', () => {
  it('validates Widevine CDM directories accurately and rejects incomplete stubs', () => {
    const root = mkTempDir('mahi-wv-validate-');
    const validDir = createFakeWidevineDir(path.join(root, 'valid'), '4.10.2891.0');
    const validated = validateWidevineCdmDir(validDir);
    expect(validated.valid).toBe(true);
    expect(validated.version).toBe('4.10.2891.0');

    const corruptDir = path.join(root, 'corrupt');
    fs.mkdirSync(corruptDir, { recursive: true });
    fs.writeFileSync(path.join(corruptDir, 'manifest.json'), '{"name":"Widevine"}', 'utf8');
    expect(validateWidevineCdmDir(corruptDir).valid).toBe(false);
  });

  it('detects already-staged Widevine CDM beside executable without copying', async () => {
    const root = mkTempDir('mahi-wv-already-');
    const engineDir = path.join(root, 'chrome-win64');
    fs.mkdirSync(engineDir, { recursive: true });
    const fakeExe = path.join(engineDir, 'chrome.exe');
    fs.writeFileSync(fakeExe, 'EXE');
    createFakeWidevineDir(path.join(engineDir, 'WidevineCdm'), '4.10.2891.0');

    const check = hasStagedWidevineCdm(fakeExe);
    expect(check.staged).toBe(true);
    expect(check.version).toBe('4.10.2891.0');

    const res = await stageWidevineCdmIfMissing({
      executablePath: fakeExe,
      skipSystemScan: true,
    });
    expect(res.status).toBe('already_staged');
    expect(res.version).toBe('4.10.2891.0');
  });

  it('copies highest-version local Widevine CDM from discovered local cache into writable engine directory', async () => {
    const root = mkTempDir('mahi-wv-stage-');
    const engineDir = path.join(root, 'mahi-engine');
    fs.mkdirSync(engineDir, { recursive: true });
    const fakeExe = path.join(engineDir, 'chrome.exe');
    fs.writeFileSync(fakeExe, 'EXE');

    const cacheOlder = createFakeWidevineDir(path.join(root, 'cache', '4.10.2710.0'), '4.10.2710.0');
    const cacheNewer = createFakeWidevineDir(path.join(root, 'cache', '4.10.2891.0'), '4.10.2891.0');

    const discovered = discoverLocalWidevineSources({
      extraSearchDirs: [cacheOlder, cacheNewer],
      skipSystemScan: true,
    });
    expect(discovered.map((d) => d.version)).toEqual(['4.10.2891.0', '4.10.2710.0']);

    const staged = await stageWidevineCdmIfMissing({
      executablePath: fakeExe,
      extraSearchDirs: [path.join(root, 'cache')],
      skipSystemScan: true,
    });
    expect(staged.status).toBe('staged');
    expect(staged.version).toBe('4.10.2891.0');
    expect(hasStagedWidevineCdm(fakeExe).staged).toBe(true);
  });

  it('falls back cleanly to profile WidevineCdm staging when preferProfileFallback is requested', async () => {
    const root = mkTempDir('mahi-wv-profile-fallback-');
    const engineDir = path.join(root, 'readonly-engine');
    const storageDir = path.join(root, 'profile-udd');
    fs.mkdirSync(engineDir, { recursive: true });
    fs.mkdirSync(storageDir, { recursive: true });
    const fakeExe = path.join(engineDir, 'chrome.exe');
    fs.writeFileSync(fakeExe, 'EXE');

    createFakeWidevineDir(path.join(root, 'local-chrome-cdm', '4.10.2891.0'), '4.10.2891.0');

    const res = await stageWidevineCdmIfMissing({
      executablePath: fakeExe,
      storageDir,
      extraSearchDirs: [path.join(root, 'local-chrome-cdm')],
      skipSystemScan: true,
      preferProfileFallback: true,
    });
    expect(res.status).toBe('staged');
    expect(res.targetScope).toBe('profile');
    expect(hasStagedWidevineCdm(fakeExe, storageDir).staged).toBe(true);
    expect(fs.existsSync(path.join(storageDir, 'WidevineCdm', 'latest-component-updated-widevine-cdm'))).toBe(true);
  });

  it('returns unavailable gracefully without throwing or slowing launch when no local Widevine CDM exists', async () => {
    const root = mkTempDir('mahi-wv-missing-');
    const engineDir = path.join(root, 'clean-engine');
    fs.mkdirSync(engineDir, { recursive: true });
    const fakeExe = path.join(engineDir, 'chrome.exe');
    fs.writeFileSync(fakeExe, 'EXE');

    const startedAt = Date.now();
    const res = await stageWidevineCdmIfMissing({
      executablePath: fakeExe,
      extraSearchDirs: [path.join(root, 'nonexistent-cache')],
      skipSystemScan: true,
    });
    const elapsedMs = Date.now() - startedAt;

    expect(res.status).toBe('unavailable');
    expect(elapsedMs).toBeLessThan(1000);
  });
});
