import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import {
  settleClientHintPlatformVersion,
  validateAndNormalizeFingerprintCoherence,
} from '../../10_CONFIG/shared/utils/fingerprint-coherence.js';
import {
  generateConsistentEnvironmentSettings,
  getDefaultProfileSettings,
} from '../../10_CONFIG/shared/constants/defaults.js';
import { generateStatisticalProfileSettings } from '../../03_HARDWARE/fingerprint-generator-service.js';
import {
  buildWidevineUpdateRequestBody,
  parseWidevineUpdateOffer,
  verifyAndExtractCrx3ZipBuffer,
  stageWidevineCdmIfMissing,
  getPlatformWidevineLibNames,
} from '../../02_BROWSER/widevine-stager.js';
import {
  checkEngineManifestUpdate,
  swapStagedEngineDirectory,
} from '../../02_BROWSER/managed-engine.js';

const tempDirs: string[] = [];

function mkTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function buildZipBuffer(entries: Record<string, Buffer | string>, tmpRoot: string): Buffer {
  const srcDir = path.join(tmpRoot, 'zip-src-' + crypto.randomBytes(4).toString('hex'));
  for (const [relPath, content] of Object.entries(entries)) {
    const abs = path.join(srcDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, typeof content === 'string' ? Buffer.from(content, 'utf8') : content);
  }
  const zipPath = path.join(tmpRoot, 'out-' + crypto.randomBytes(4).toString('hex') + '.zip');
  if (process.platform === 'win32') {
    const psScript = `Compress-Archive -Path '${path.join(srcDir, '*').replace(/'/g, "''")}' -DestinationPath '${zipPath.replace(/'/g, "''")}' -Force`;
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { stdio: 'ignore' });
  } else {
    execFileSync('zip', ['-r', '-q', zipPath, '.'], { cwd: srcDir, stdio: 'ignore' });
  }
  return fs.readFileSync(zipPath);
}

function buildCrx3Package(zipBuffer: Buffer, headerPayload: Buffer = Buffer.from([0x12, 0x04, 0x08, 0x01])): Buffer {
  const magic = Buffer.from('Cr24', 'ascii');
  const version = Buffer.alloc(4);
  version.writeUInt32LE(3, 0);
  const hdrSize = Buffer.alloc(4);
  hdrSize.writeUInt32LE(headerPayload.length, 0);
  return Buffer.concat([magic, version, hdrSize, headerPayload, zipBuffer]);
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

describe('Remaining Parity A — Sec-CH-UA-Platform-Version Realism & about:blank Cleanup', () => {
  it('settles Windows platformVersion to Chrome API contract values (10.0.0 / 14.0.0 / 15.0.0 / 19.0.0)', () => {
    expect(settleClientHintPlatformVersion('windows', '10.0.0')).toBe('10.0.0');
    expect(settleClientHintPlatformVersion('windows', '15.0.0')).toBe('15.0.0');
    expect(settleClientHintPlatformVersion('windows', '19.0.0')).toBe('19.0.0');
    // Insider/bogus builds settle cleanly
    expect(settleClientHintPlatformVersion('windows', '13.0.0')).toBe('19.0.0');
    expect(settleClientHintPlatformVersion('windows', '17.0.0')).toBe('19.0.0');
    expect(settleClientHintPlatformVersion('windows', '5.0.0')).toBe('10.0.0');
  });

  it('settles macOS platformVersion to 3-part chip-coherent release and Linux to empty Chrome string', () => {
    expect(settleClientHintPlatformVersion('macos', '15.4')).toBe('15.4.0');
    expect(settleClientHintPlatformVersion('macos', '26')).toBe('26.0.0');
    expect(
      settleClientHintPlatformVersion('macos', '14.7', {
        webglRenderer: 'ANGLE (Apple, Apple M4 Pro, Metal)',
      })
    ).toBe('15.8.2');
    expect(
      settleClientHintPlatformVersion('macos', '15.6.1', {
        webglRenderer: 'ANGLE (Apple, Apple M5, Metal)',
      })
    ).toBe('26.7.2');
    // Linux Chrome reports empty platformVersion string rather than kernel version '6.5.0'
    expect(settleClientHintPlatformVersion('linux', '6.5.0')).toBe('');
  });

  it('generates clean empty startupUrl/homepage and realistic platformVersion defaults across OSes', () => {
    const winGen = generateStatisticalProfileSettings({ seed: 101, os: 'windows' });
    expect(winGen.browser.startupUrl).toBe('');
    expect(winGen.browser.homepage).toBe('');
    expect(['10.0.0', '14.0.0', '15.0.0', '19.0.0']).toContain(winGen.fingerprint?.clientHints?.platformVersion);

    const linuxGen = generateStatisticalProfileSettings({ seed: 102, os: 'linux' });
    expect(linuxGen.fingerprint?.clientHints?.platformVersion).toBe('');

    const macGen = generateStatisticalProfileSettings({ seed: 103, os: 'macos' });
    expect(macGen.fingerprint?.clientHints?.platformVersion).toMatch(/^\d+\.\d+\.\d+$/);

    const defLinux = generateConsistentEnvironmentSettings({ os: 'linux', seed: 7 });
    expect(defLinux.fingerprint?.clientHints?.platformVersion).toBe('');

    // validateAndNormalizeFingerprintCoherence enforces desktop Windows Insider clamping too
    const bogusWin = generateConsistentEnvironmentSettings({ os: 'windows', seed: 8 });
    bogusWin.fingerprint!.clientHints!.platformVersion = '17.0.0';
    const rep = validateAndNormalizeFingerprintCoherence(bogusWin);
    expect(rep.normalizedSettings.fingerprint?.clientHints?.platformVersion).toBe('19.0.0');
    expect(getDefaultProfileSettings().browser.startupUrl).toBe('');
  });
});

describe('Remaining Parity B — Remote Google Widevine CRX3 Verification & Stager Fallback', () => {
  it('builds valid Omaha protocol 4.0 request body and parses XSSI offer vs noupdate responses', () => {
    const req = buildWidevineUpdateRequestBody({
      chromeVersion: '138.0.7204.0',
      installedVersion: '4.10.2891.0',
      platform: 'win32',
      arch: 'x64',
      osVersion: '10.0.26100.0',
    });
    expect(req.request.protocol).toBe('4.0');
    expect(req.request.apps[0].appid).toBe('oimompecagnajdejgnnjijobebaeigek');
    expect(req.request.apps[0].version).toBe('4.10.2891.0');

    const okRaw = `)]}'\n{"response":{"apps":[{"status":"ok","updatecheck":{"status":"ok","nextversion":"4.10.2891.0","pipelines":[{"operations":[{"type":"download","size":1234,"out":{"sha256":"abcd"},"urls":[{"url":"http://insecure.example/x.crx3"},{"url":"https://edgedl.me.gvt1.com/widevine.crx3"}]}]}]}}]}}`;
    const parsed = parseWidevineUpdateOffer(okRaw);
    expect(parsed).toEqual({
      version: '4.10.2891.0',
      urls: ['https://edgedl.me.gvt1.com/widevine.crx3'],
      sha256: 'abcd',
      size: 1234,
    });

    const noneRaw = `)]}'\n{"response":{"apps":[{"status":"ok","updatecheck":{"status":"noupdate"}}]}}`;
    expect(parseWidevineUpdateOffer(noneRaw)).toBeNull();
  });

  it('verifies CRX3 header magic, SHA-256, size, and blocks zip tokens inside header before stripping archive offset', () => {
    const root = mkTempDir('mahi-crx3-verify-');
    const zipBuf = buildZipBuffer({ 'manifest.json': '{"version":"4.10.2891.0"}' }, root);
    const crxBuf = buildCrx3Package(zipBuf);
    const sha = crypto.createHash('sha256').update(crxBuf).digest('hex');

    const extracted = verifyAndExtractCrx3ZipBuffer(crxBuf, sha, crxBuf.length);
    expect(extracted.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);

    // Rejects tampered SHA-256 or wrong size
    expect(() => verifyAndExtractCrx3ZipBuffer(crxBuf, '0'.repeat(64), crxBuf.length)).toThrow(/hash/i);
    expect(() => verifyAndExtractCrx3ZipBuffer(crxBuf, sha, crxBuf.length + 1)).toThrow(/size/i);

    // Rejects EOCD marker embedded inside CRX3 header (zip smuggling guard)
    const poisonedCrx = buildCrx3Package(zipBuf, Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    expect(() => verifyAndExtractCrx3ZipBuffer(poisonedCrx)).toThrow(/zip/i);
  });

  it('downloads and extracts CRX3 Widevine CDM from remote update server into cache and engine dir', async () => {
    const root = mkTempDir('mahi-crx3-srv-');
    const libName = getPlatformWidevineLibNames()[0];
    const archDir = process.platform === 'win32' ? 'win_x64' : process.platform === 'darwin' ? 'mac_x64' : 'linux_x64';
    const zipBuf = buildZipBuffer(
      {
        'manifest.json': JSON.stringify({ name: 'Widevine Content Decryption Module', version: '4.10.2891.0' }),
        [`_platform_specific/${archDir}/${libName}`]: Buffer.from('REAL_SIGNED_CRX3_CDM'),
      },
      root
    );
    const crxBuf = buildCrx3Package(zipBuf);
    const sha256 = crypto.createHash('sha256').update(crxBuf).digest('hex');

    let serverPort = 0;
    const server = http.createServer((req, res) => {
      if (req.url === '/update2' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          `)]}'\n${JSON.stringify({
            response: {
              apps: [
                {
                  status: 'ok',
                  updatecheck: {
                    status: 'ok',
                    nextversion: '4.10.2891.0',
                    pipelines: [
                      {
                        operations: [
                          {
                            type: 'download',
                            size: crxBuf.length,
                            out: { sha256 },
                            urls: [{ url: `http://127.0.0.1:${serverPort}/widevine.crx3` }],
                          },
                        ],
                      },
                    ],
                  },
                },
              ],
            },
          })}`
        );
        return;
      }
      if (req.url === '/widevine.crx3') {
        res.writeHead(200, { 'Content-Type': 'application/x-chrome-extension' });
        res.end(crxBuf);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    serverPort = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const engineDir = path.join(root, 'mahi-engine');
      const cacheDir = path.join(root, 'widevine-cache');
      fs.mkdirSync(engineDir, { recursive: true });
      const fakeExe = path.join(engineDir, 'chrome.exe');
      fs.writeFileSync(fakeExe, 'EXE');

      const res = await stageWidevineCdmIfMissing({
        executablePath: fakeExe,
        skipSystemScan: true,
        allowRemoteDownload: true,
        remoteCacheDir: cacheDir,
        updateUrl: `http://127.0.0.1:${serverPort}/update2`,
        allowLoopbackTestUrls: true,
        chromeVersion: '138.0.7204.0',
      });

      expect(res.status).toBe('staged');
      expect(res.version).toBe('4.10.2891.0');
      expect(fs.existsSync(path.join(cacheDir, 'manifest.json'))).toBe(true);
      expect(fs.existsSync(path.join(engineDir, 'WidevineCdm', 'manifest.json'))).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('Remaining Parity C — Priority #7 Single-Manifest ETag Engine Check & Atomic Busy Swap', () => {
  it('performs fast single-manifest ETag check with 304 Not Modified cache reuse and offline timeout safety', async () => {
    const root = mkTempDir('mahi-etag-');
    const stateFile = path.join(root, 'engine-manifest-state.json');

    let requestCount = 0;
    let lastIfNoneMatch: string | undefined;
    const server = http.createServer((req, res) => {
      requestCount++;
      lastIfNoneMatch = req.headers['if-none-match'] as string | undefined;
      if (lastIfNoneMatch === '"v139-etag"') {
        res.writeHead(304);
        res.end();
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        ETag: '"v139-etag"',
      });
      res.end(
        JSON.stringify({
          chromiumVersion: '139.0.7250.0',
          engineBuild: '2',
          archiveUrl: 'https://mahibrowser.com/engine/chromium-139-win64.zip',
          sha256: 'a'.repeat(64),
        })
      );
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const check1 = await checkEngineManifestUpdate({
        manifestUrl: `http://127.0.0.1:${port}/manifest.json`,
        currentVersion: '138.0.7204.0',
        stateFilePath: stateFile,
        timeoutMs: 2000,
      });
      expect(check1.status).toBe('update_available');
      expect(check1.updateAvailable).toBe(true);
      expect(check1.etag).toBe('"v139-etag"');
      expect(check1.remoteManifest?.chromiumVersion).toBe('139.0.7250.0');

      const check2 = await checkEngineManifestUpdate({
        manifestUrl: `http://127.0.0.1:${port}/manifest.json`,
        currentVersion: '139.0.7250.0',
        stateFilePath: stateFile,
        timeoutMs: 2000,
      });
      expect(requestCount).toBe(2);
      expect(lastIfNoneMatch).toBe('"v139-etag"');
      expect(check2.status).toBe('up_to_date');
      expect(check2.updateAvailable).toBe(false);

      // Unreachable endpoint fails fast & non-blocking
      const offline = await checkEngineManifestUpdate({
        manifestUrl: 'http://127.0.0.1:1/unreachable.json',
        currentVersion: '138.0.7204.0',
        stateFilePath: stateFile,
        timeoutMs: 500,
      });
      expect(offline.status).toBe('offline_or_timeout');
      expect(offline.updateAvailable).toBe(false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('defers engine directory swap when profiles are running and atomically swaps when idle', () => {
    const root = mkTempDir('mahi-engine-swap-');
    const liveDir = path.join(root, 'chrome-win');
    const stagingDir = path.join(root, '.chrome-win.staging');
    fs.mkdirSync(liveDir, { recursive: true });
    fs.mkdirSync(stagingDir, { recursive: true });
    fs.writeFileSync(path.join(liveDir, 'chrome.exe'), 'OLD_BINARY');
    fs.writeFileSync(path.join(stagingDir, 'chrome.exe'), 'NEW_BINARY');

    const busyRes = swapStagedEngineDirectory({
      stagingDir,
      targetDir: liveDir,
      executableRelativePath: 'chrome.exe',
      hasRunningProcessesFn: () => true,
    });
    expect(busyRes.swapped).toBe(false);
    expect(busyRes.reason).toBe('profiles_running');
    expect(fs.readFileSync(path.join(liveDir, 'chrome.exe'), 'utf8')).toBe('OLD_BINARY');

    const swapRes = swapStagedEngineDirectory({
      stagingDir,
      targetDir: liveDir,
      executableRelativePath: 'chrome.exe',
      hasRunningProcessesFn: () => false,
    });
    expect(swapRes.swapped).toBe(true);
    expect(fs.readFileSync(path.join(liveDir, 'chrome.exe'), 'utf8')).toBe('NEW_BINARY');
    expect(fs.existsSync(stagingDir)).toBe(false);
  });
});
