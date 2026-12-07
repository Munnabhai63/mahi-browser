import { PassThrough } from 'node:stream';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachCdpEmulationController } from '../../02_BROWSER/launcher/cdp-attach-helper.js';
import {
  buildSanitizedLaunchArgs,
  prepareCleanProfilePreferences,
} from '../../02_BROWSER/launcher/chromium-args-builder.js';
import {
  ensureProfileStealthExtension,
  resolveCdpUserAgentOverride,
  resolveStealthScriptPayload,
} from '../../02_BROWSER/launcher/extension-loader.js';
import { generateConsistentEnvironmentSettings } from '../../10_CONFIG/shared/constants/defaults.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error in tests
      }
    }
  }
});

describe('YouTube Ad Second-Tab & Popup Navigation Regression Suite', () => {
  it('always resumes attached popup targets via Runtime.runIfWaitingForDebugger even when setup commands reject', async () => {
    const pipeToChrome = new PassThrough();
    const pipeFromChrome = new PassThrough();
    const sentMessages: Array<{
      id: number;
      method: string;
      params?: Record<string, unknown>;
      sessionId?: string;
    }> = [];

    let rxBuf = Buffer.alloc(0);
    pipeToChrome.on('data', (chunk: Buffer) => {
      rxBuf = Buffer.concat([rxBuf, chunk]);
      while (true) {
        const zeroIdx = rxBuf.indexOf(0);
        if (zeroIdx === -1) break;
        const raw = rxBuf.subarray(0, zeroIdx).toString('utf8');
        rxBuf = rxBuf.subarray(zeroIdx + 1);
        const msg = JSON.parse(raw) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
          sessionId?: string;
        };
        sentMessages.push(msg);

        if (msg.method === 'Target.setAutoAttach' && !msg.sessionId) {
          pipeFromChrome.write(Buffer.from(`${JSON.stringify({ id: msg.id, result: {} })}\0`, 'utf8'));
          // Initial page target
          pipeFromChrome.write(
            Buffer.from(
              `${JSON.stringify({
                method: 'Target.attachedToTarget',
                params: {
                  sessionId: 'sess-main',
                  targetInfo: { targetId: 't-main', type: 'page', url: 'https://www.youtube.com/watch?v=test' },
                },
              })}\0`,
              'utf8'
            )
          );
          // Simulated window.open popup target that starts empty before redirecting to googleadservices
          pipeFromChrome.write(
            Buffer.from(
              `${JSON.stringify({
                method: 'Target.attachedToTarget',
                params: {
                  sessionId: 'sess-popup',
                  targetInfo: {
                    targetId: 't-popup',
                    type: 'page',
                    url: '',
                    openerId: 't-main',
                  },
                },
              })}\0`,
              'utf8'
            )
          );
          // Cross-origin ad iframe target
          pipeFromChrome.write(
            Buffer.from(
              `${JSON.stringify({
                method: 'Target.attachedToTarget',
                params: {
                  sessionId: 'sess-ad-iframe',
                  targetInfo: {
                    targetId: 't-iframe',
                    type: 'iframe',
                    url: 'https://googleads.g.doubleclick.net/pagead/ads',
                  },
                },
              })}\0`,
              'utf8'
            )
          );
        } else if (msg.method === 'Target.getTargets') {
          pipeFromChrome.write(Buffer.from(`${JSON.stringify({ id: msg.id, result: { targetInfos: [] } })}\0`, 'utf8'));
        } else if (msg.method === 'Page.addScriptToEvaluateOnNewDocument' && msg.sessionId === 'sess-popup') {
          // Simulate a transient error during popup setup to verify finally still calls runIfWaitingForDebugger
          pipeFromChrome.write(
            Buffer.from(`${JSON.stringify({ id: msg.id, error: { message: 'Transient setup failure' } })}\0`, 'utf8')
          );
        } else {
          pipeFromChrome.write(Buffer.from(`${JSON.stringify({ id: msg.id, result: {} })}\0`, 'utf8'));
        }
      }
    });

    const settings = generateConsistentEnvironmentSettings({ os: 'windows', engine: 'chromium' });
    const stealthScript = resolveStealthScriptPayload('prof-yt-popup', 'YT Desktop', settings);
    const fakeChild = {
      stdio: [null, null, null, pipeToChrome, pipeFromChrome],
      once: vi.fn(),
    } as unknown as ChildProcess;

    const ok = await attachCdpEmulationController({
      profileId: 'prof-yt-popup',
      child: fakeChild,
      tz: 'America/New_York',
      locale: 'en-US',
      stealthScript,
      userAgentOverride: resolveCdpUserAgentOverride('prof-yt-popup', 'YT Desktop', settings),
    });

    expect(ok).toBe(true);
    await new Promise((r) => setTimeout(r, 30));

    // Must never enable Runtime.enable or close popup targets
    expect(sentMessages.some((m) => m.method === 'Runtime.enable')).toBe(false);
    expect(sentMessages.some((m) => m.method === 'Target.closeTarget')).toBe(false);

    // Must resume main, popup, and ad iframe sessions even if setup threw
    for (const sid of ['sess-main', 'sess-popup', 'sess-ad-iframe']) {
      expect(
        sentMessages.some((m) => m.method === 'Runtime.runIfWaitingForDebugger' && m.sessionId === sid)
      ).toBe(true);
    }

    // Desktop profile must not send TouchEmulation overrides
    expect(sentMessages.some((m) => m.method === 'Emulation.setTouchEmulationEnabled')).toBe(false);
  });

  it('applies CDP Emulation.setTouchEmulationEnabled on Mobile DOM targets and passes --touch-events=enabled CLI flag', async () => {
    const mobileSettings = generateConsistentEnvironmentSettings({ os: 'android', engine: 'chromium' });
    const tempDir = makeTempDir('mahi-yt-mobile-args-');
    const args = buildSanitizedLaunchArgs({
      storageDir: tempDir,
      settings: mobileSettings,
      mode: 'normal',
    });

    expect(args).toContain('--touch-events=enabled');
    expect(args.some((a) => a.includes('TouchEvents,MobileViewport'))).toBe(false);

    const desktopSettings = generateConsistentEnvironmentSettings({ os: 'windows', engine: 'chromium' });
    const desktopArgs = buildSanitizedLaunchArgs({
      storageDir: tempDir,
      settings: desktopSettings,
      mode: 'normal',
    });
    expect(desktopArgs).not.toContain('--touch-events=enabled');

    // Verify CDP Emulation.setTouchEmulationEnabled on Mobile page + iframe targets (but not worker)
    const pipeToChrome = new PassThrough();
    const pipeFromChrome = new PassThrough();
    const sentMessages: Array<{
      id: number;
      method: string;
      params?: Record<string, unknown>;
      sessionId?: string;
    }> = [];

    let rxBuf = Buffer.alloc(0);
    pipeToChrome.on('data', (chunk: Buffer) => {
      rxBuf = Buffer.concat([rxBuf, chunk]);
      while (true) {
        const zeroIdx = rxBuf.indexOf(0);
        if (zeroIdx === -1) break;
        const raw = rxBuf.subarray(0, zeroIdx).toString('utf8');
        rxBuf = rxBuf.subarray(zeroIdx + 1);
        const msg = JSON.parse(raw) as {
          id: number;
          method: string;
          params?: Record<string, unknown>;
          sessionId?: string;
        };
        sentMessages.push(msg);

        if (msg.method === 'Target.setAutoAttach' && !msg.sessionId) {
          pipeFromChrome.write(Buffer.from(`${JSON.stringify({ id: msg.id, result: {} })}\0`, 'utf8'));
          for (const [sid, tid, type] of [
            ['sess-m-page', 't-m-page', 'page'],
            ['sess-m-iframe', 't-m-iframe', 'iframe'],
            ['sess-m-worker', 't-m-worker', 'worker'],
          ] as const) {
            pipeFromChrome.write(
              Buffer.from(
                `${JSON.stringify({
                  method: 'Target.attachedToTarget',
                  params: { sessionId: sid, targetInfo: { targetId: tid, type } },
                })}\0`,
                'utf8'
              )
            );
          }
        } else if (msg.method === 'Target.getTargets') {
          pipeFromChrome.write(Buffer.from(`${JSON.stringify({ id: msg.id, result: { targetInfos: [] } })}\0`, 'utf8'));
        } else {
          pipeFromChrome.write(Buffer.from(`${JSON.stringify({ id: msg.id, result: {} })}\0`, 'utf8'));
        }
      }
    });

    const uaOverride = resolveCdpUserAgentOverride('prof-yt-mobile', 'YT Mobile', mobileSettings);
    expect(uaOverride?.userAgentMetadata?.mobile).toBe(true);

    const ok = await attachCdpEmulationController({
      profileId: 'prof-yt-mobile',
      child: { stdio: [null, null, null, pipeToChrome, pipeFromChrome], once: vi.fn() } as unknown as ChildProcess,
      tz: 'America/New_York',
      locale: 'en-US',
      userAgentOverride: uaOverride,
      touchEmulation: { enabled: true, maxTouchPoints: mobileSettings.fingerprint?.maxTouchPoints ?? 5 },
    });

    expect(ok).toBe(true);
    await new Promise((r) => setTimeout(r, 30));

    expect(
      sentMessages.some(
        (m) =>
          m.method === 'Emulation.setTouchEmulationEnabled' &&
          m.sessionId === 'sess-m-page' &&
          m.params?.enabled === true &&
          m.params?.maxTouchPoints === 5
      )
    ).toBe(true);
    expect(
      sentMessages.some(
        (m) =>
          m.method === 'Emulation.setTouchEmulationEnabled' &&
          m.sessionId === 'sess-m-iframe' &&
          m.params?.enabled === true
      )
    ).toBe(true);
    expect(
      sentMessages.some(
        (m) => m.method === 'Emulation.setTouchEmulationEnabled' && m.sessionId === 'sess-m-worker'
      )
    ).toBe(false);
  });

  it('sets profile.default_content_setting_values.popups=1 in Default/Preferences without blocking ad redirect domains in DNR', () => {
    const tempDir = makeTempDir('mahi-yt-prefs-');
    const defaultDir = path.join(tempDir, 'Default');
    fs.mkdirSync(defaultDir, { recursive: true });
    fs.writeFileSync(
      path.join(defaultDir, 'Preferences'),
      JSON.stringify({
        profile: {
          custom_keep: 'ok',
          default_content_setting_values: { popups: 2, notifications: 2 },
        },
      }),
      'utf8'
    );

    prepareCleanProfilePreferences(tempDir, 'YouTube Profile', '');
    const prefs = JSON.parse(fs.readFileSync(path.join(defaultDir, 'Preferences'), 'utf8')) as {
      profile?: {
        custom_keep?: string;
        default_content_setting_values?: Record<string, number>;
      };
    };

    expect(prefs.profile?.custom_keep).toBe('ok');
    expect(prefs.profile?.default_content_setting_values?.notifications).toBe(2);
    expect(prefs.profile?.default_content_setting_values?.popups).toBe(1);

    // Ensure stealth MV3 extension DNR rules never block Google/YouTube ad redirect domains
    const extDir = ensureProfileStealthExtension(tempDir, 'prof-yt-dnr', 'YouTube DNR');
    const rules = JSON.parse(fs.readFileSync(path.join(extDir, 'rules.json'), 'utf8')) as Array<{
      action?: { type?: string };
      condition?: { urlFilter?: string };
    }>;
    const blockedFilters = rules
      .filter((r) => r.action?.type === 'block')
      .map((r) => r.condition?.urlFilter || '');
    for (const domain of ['googleadservices.com', 'doubleclick.net', 'youtube.com/pagead']) {
      expect(blockedFilters.some((f) => f.includes(domain))).toBe(false);
    }

    // Verify Camoufox launcher disables popup blocking in Firefox user.js preferences
    const camoufoxSrc = fs.readFileSync(path.resolve('02_BROWSER/launcher/camoufox-launcher.ts'), 'utf8');
    expect(camoufoxSrc).toContain("firefoxPrefs['dom.disable_open_during_load'] = false");
  });
});
