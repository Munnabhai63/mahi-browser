import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { UpdateChannel, UpdateReleaseManifest, UpdateProgress } from '../../10_CONFIG/shared/types/updater.js';
import { APP_VERSION } from '../../10_CONFIG/shared/version.js';
import { getDefaultUpdateFeedUrl } from '../../10_CONFIG/shared/site-config.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('updater-provider');

function getUpdaterUserAgent(): string {
  return `MAHI-Browser-Updater/${APP_VERSION} (${os.platform()}; ${os.arch()})`;
}

export interface UpdateProvider {
  name: string;
  fetchManifest(channel: UpdateChannel, feedUrl?: string): Promise<UpdateReleaseManifest | null>;
  downloadFile(
    fileUrl: string,
    destinationPath: string,
    onProgress?: (progress: UpdateProgress) => void
  ): Promise<{ path: string; size: number }>;
}

/**
 * Generic HTTPS/HTTP static release feed provider.
 * Looks for manifest e.g.:
 *   {feedUrl}/latest.json
 *   {feedUrl}/latest-beta.json
 */
export class GenericHttpUpdateProvider implements UpdateProvider {
  name = 'GenericHttpUpdateProvider';

  async fetchManifest(channel: UpdateChannel, feedUrl = getDefaultUpdateFeedUrl()): Promise<UpdateReleaseManifest | null> {
    const baseUrl = feedUrl.endsWith('/') ? feedUrl : `${feedUrl}/`;
    const manifestFile = channel === 'BETA' ? 'latest-beta.json' : 'latest.json';
    const targetUrl = new URL(manifestFile, baseUrl).toString();

    const fetchWithRedirect = (currentUrl: string, redirectsLeft: number): Promise<UpdateReleaseManifest | null> =>
      new Promise((resolve, reject) => {
        let settled = false;
        const finishResolve = (val: UpdateReleaseManifest | null) => {
          if (settled) return;
          settled = true;
          resolve(val);
        };
        const finishReject = (err: Error) => {
          if (settled) return;
          settled = true;
          reject(err);
        };

        try {
          const urlObj = new URL(currentUrl);
          if (urlObj.protocol !== 'https:' && urlObj.protocol !== 'http:') {
            return finishReject(new Error(`Unsupported update feed protocol: ${urlObj.protocol}`));
          }
          const client = urlObj.protocol === 'https:' ? https : http;

          const req = client.get(
            currentUrl,
            {
              headers: {
                'User-Agent': getUpdaterUserAgent(),
                Accept: 'application/json',
              },
              timeout: 10000,
            },
            (res) => {
              if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                if (redirectsLeft <= 0) {
                  return finishReject(new Error('Too many redirects fetching update manifest'));
                }
                const nextUrl = new URL(res.headers.location, currentUrl).toString();
                return fetchWithRedirect(nextUrl, redirectsLeft - 1).then(finishResolve).catch((e) => {
                  finishReject(e instanceof Error ? e : new Error(String(e)));
                });
              }
              if (res.statusCode !== 200) {
                res.resume(); // Consume stream to free memory
                finishReject(new Error(`Failed to fetch update manifest: HTTP ${res.statusCode}`));
                return;
              }

              const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
              let receivedBytes = 0;
              let data = '';
              res.setEncoding('utf8');
              res.on('data', (chunk: string) => {
                receivedBytes += Buffer.byteLength(chunk, 'utf8');
                if (receivedBytes > MAX_MANIFEST_BYTES) {
                  res.destroy();
                  finishReject(new Error('Update manifest exceeded maximum allowed size'));
                  return;
                }
                data += chunk;
              });
              res.on('end', () => {
                if (settled) return;
                try {
                  const parsed = JSON.parse(data);
                  finishResolve(parsed);
                } catch (parseErr: unknown) {
                  finishReject(
                    new Error(
                      `Failed to parse update manifest JSON: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`
                    )
                  );
                }
              });
              res.on('error', (resErr) => {
                finishReject(new Error(`Update check stream failure: ${resErr.message}`));
              });
            }
          );

          req.on('timeout', () => {
            req.destroy(new Error('Update check request timed out'));
            finishReject(new Error('Update check request timed out'));
          });

          req.on('error', (err) => {
            finishReject(new Error(`Update check network failure: ${err.message}`));
          });
        } catch (err: unknown) {
          finishReject(err instanceof Error ? err : new Error(String(err)));
        }
      });

    return fetchWithRedirect(targetUrl, 5);
  }

  async downloadFile(
    fileUrl: string,
    destinationPath: string,
    onProgress?: (progress: UpdateProgress) => void
  ): Promise<{ path: string; size: number }> {
    const destDir = path.dirname(destinationPath);
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true });
    }

    const downloadWithRedirect = (currentUrl: string, redirectsLeft: number): Promise<{ path: string; size: number }> =>
      new Promise((resolve, reject) => {
        try {
          const urlObj = new URL(currentUrl);
          if (urlObj.protocol !== 'https:' && urlObj.protocol !== 'http:') {
            return reject(new Error(`Unsupported download protocol: ${urlObj.protocol}`));
          }
          const client = urlObj.protocol === 'https:' ? https : http;
          const tempFile = `${destinationPath}.tmp_${Date.now()}`;
          const fileStream = fs.createWriteStream(tempFile);
          let settled = false;
          const cleanupTempFile = () => {
            try {
              fileStream.close();
            } catch {}
            try {
              if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
            } catch (unlinkErr) {
              log.debug('Temp update binary unlink skipped', {
                tempFile,
                err: unlinkErr instanceof Error ? unlinkErr.message : String(unlinkErr),
              });
            }
          };
          const failDownload = (err: unknown) => {
            if (settled) return;
            settled = true;
            cleanupTempFile();
            reject(err instanceof Error ? err : new Error(String(err)));
          };
          fileStream.on('error', (streamErr) => {
            failDownload(streamErr);
          });

          const startTime = Date.now();
          let transferred = 0;

          const req = client.get(
            currentUrl,
            {
              headers: {
                'User-Agent': getUpdaterUserAgent(),
              },
              timeout: 60000,
            },
            (res) => {
              if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                res.resume();
                cleanupTempFile();
                if (redirectsLeft <= 0) {
                  if (!settled) {
                    settled = true;
                    reject(new Error('Too many redirects downloading update binary'));
                  }
                  return;
                }
                const nextUrl = new URL(res.headers.location, currentUrl).toString();
                downloadWithRedirect(nextUrl, redirectsLeft - 1)
                  .then((result) => {
                    if (!settled) {
                      settled = true;
                      resolve(result);
                    }
                  })
                  .catch((redirErr) => {
                    if (!settled) {
                      settled = true;
                      reject(redirErr);
                    }
                  });
                return;
              }
              if (res.statusCode !== 200) {
                res.resume();
                failDownload(new Error(`Failed to download update binary. HTTP Status: ${res.statusCode}`));
                return;
              }

              const total = parseInt(res.headers['content-length'] || '0', 10);

              res.on('data', (chunk: Buffer) => {
                if (settled) return;
                transferred += chunk.length;
                fileStream.write(chunk);

                if (onProgress) {
                  const elapsedSec = Math.max(0.001, (Date.now() - startTime) / 1000);
                  const bytesPerSecond = Math.max(0, Math.round(transferred / elapsedSec));
                  const percent = total > 0 ? Math.max(0, Math.min(100, Math.round((transferred / total) * 100))) : 0;
                  onProgress({
                    bytesPerSecond,
                    percent,
                    total,
                    transferred,
                  });
                }
              });

              res.on('end', () => {
                if (settled) return;
                fileStream.end(() => {
                  if (settled) return;
                  try {
                    if (fs.existsSync(destinationPath)) {
                      fs.unlinkSync(destinationPath);
                    }
                    fs.renameSync(tempFile, destinationPath);
                    settled = true;
                    resolve({ path: destinationPath, size: transferred });
                  } catch (err) {
                    failDownload(err);
                  }
                });
              });

              res.on('error', (err) => {
                failDownload(err);
              });
            }
          );

          req.on('timeout', () => {
            req.destroy(new Error('Update download request timed out'));
            failDownload(new Error('Update download timed out'));
          });

          req.on('error', (err) => {
            failDownload(err);
          });
        } catch (err) {
          reject(err);
        }
      });

    return downloadWithRedirect(fileUrl, 5);
  }
}

/**
 * Mock Update Provider for test environments and staging simulations.
 */
export class MockUpdateProvider implements UpdateProvider {
  name = 'MockUpdateProvider';
  private mockManifest: UpdateReleaseManifest | null = null;
  private mockPayload: Buffer = Buffer.from('MOCK_MAHI_BROWSER_INSTALLER_BINARY');

  setManifest(manifest: UpdateReleaseManifest | null) {
    this.mockManifest = manifest;
  }

  setPayload(payload: Buffer) {
    this.mockPayload = payload;
  }

  async fetchManifest(channel: UpdateChannel): Promise<UpdateReleaseManifest | null> {
    if (!this.mockManifest) return null;
    if (this.mockManifest.channel !== channel && channel === 'STABLE' && this.mockManifest.channel === 'BETA') {
      return null;
    }
    return JSON.parse(JSON.stringify(this.mockManifest));
  }

  async downloadFile(
    _fileUrl: string,
    destinationPath: string,
    onProgress?: (progress: UpdateProgress) => void
  ): Promise<{ path: string; size: number }> {
    const destDir = path.dirname(destinationPath);
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true });
    }

    if (onProgress) {
      onProgress({
        bytesPerSecond: 1024 * 1024,
        percent: 50,
        total: this.mockPayload.length,
        transferred: Math.floor(this.mockPayload.length / 2),
      });
      onProgress({
        bytesPerSecond: 2 * 1024 * 1024,
        percent: 100,
        total: this.mockPayload.length,
        transferred: this.mockPayload.length,
      });
    }

    fs.writeFileSync(destinationPath, this.mockPayload);
    return { path: destinationPath, size: this.mockPayload.length };
  }
}

let activeProvider: UpdateProvider = new GenericHttpUpdateProvider();

export function getActiveUpdateProvider(): UpdateProvider {
  return activeProvider;
}

export function setActiveUpdateProvider(provider: UpdateProvider): void {
  activeProvider = provider;
}
