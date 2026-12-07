import net from 'node:net';
import tls from 'node:tls';
import type { CreateProxyDTO, ProxyProtocol, ProxyTestRequest, ProxyTestResult, ProxyUdpReachability } from '../../10_CONFIG/shared/types/proxy.js';
import { getDefaultProxyUdpTimeoutMs, type StunEndpoint } from '../../10_CONFIG/shared/network-endpoints.js';
import { probeProxyUdp } from './proxy-udp-probe.js';
import { openSocks5TunnelSocket, Socks5Error } from '../socks-tunnel.js';
import {
  ProxySecurityError,
  type ProxyDnsLookupFn,
  isBlockedIpAddress,
  assertSafeProxyTargetSyntax,
  assertSafeProxyTargetRuntime,
} from './proxy-security.js';
import { createLogger } from '../../07_BACKEND/utils/logger.js';
const log = createLogger('proxy-test-service');

export {
  ProxySecurityError,
  isBlockedIpAddress,
  assertSafeProxyTargetSyntax,
  assertSafeProxyTargetRuntime,
};

interface GlobalWithDebugLog {
  __mahiDebugLog?: (msg: string) => void;
}

interface FreeIpApiResponse {
  countryCode?: string;
  ipAddress?: string;
  countryName?: string;
  regionName?: string;
  cityName?: string;
  timeZone?: string;
}

interface IpApiCoResponse {
  country_code?: string;
  ip?: string;
  country_name?: string;
  region?: string;
  city?: string;
  timezone?: string;
  org?: string;
  asn?: string;
}

interface IpWhoIsResponse {
  success?: boolean;
  country_code?: string;
  ip?: string;
  country?: string;
  region?: string;
  city?: string;
  timezone?: { id?: string };
  connection?: { isp?: string; asn?: number | string; org?: string };
}

function debugLog(msg: string) {
  const fn = (globalThis as GlobalWithDebugLog).__mahiDebugLog;
  if (fn) fn(msg);
  else log.info(msg);
}

/**
 * Sanitize proxy config for logging (masks password)
 */
export function sanitizeProxyLog(dto: Partial<CreateProxyDTO>): string {
  const proto = dto.protocol || 'http';
  const host = dto.host || '';
  const port = dto.port || '';
  const user = dto.username ? `${dto.username}:******@` : '';
  return `${proto}://${user}${host}:${port}`;
}

export interface GeoLocationDetails {
  ip: string;
  country: string;
  countryCode: string;
  region?: string;
  city?: string;
  timezone?: string;
  isp?: string;
  asn?: string;
  org?: string;
}

/**
 * Resolves Geolocation details for a given IP or hostname
 */
export async function resolveGeoLocation(target: string): Promise<GeoLocationDetails | null> {
  const raw = target.trim().replace(/^https?:\/\//i, '');
  const cleanTarget = net.isIP(raw) !== 0 ? raw : raw.split('/')[0].split(':')[0];
  if (!cleanTarget) return null;
  try {
    assertSafeProxyTargetSyntax(cleanTarget);
  } catch {
    return null;
  }

  // 1. Try freeipapi.com (HTTPS)
  try {
    const res = await fetch(`https://freeipapi.com/api/json/${encodeURIComponent(cleanTarget)}`, {
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      const data = (await res.json()) as FreeIpApiResponse;
      if (data?.countryCode) {
        return {
          ip: data.ipAddress || cleanTarget,
          country: data.countryName || 'United States',
          countryCode: data.countryCode.toUpperCase(),
          region: data.regionName || undefined,
          city: data.cityName || undefined,
          timezone: data.timeZone || undefined,
        };
      }
    }
  } catch (err) {
    log.debug('GeoIP primary provider (freeipapi) lookup fell back', {
      err: err instanceof Error ? err.message : String(err),
    });
  }

  // 2. Fallback to ipapi.co (HTTPS)
  try {
    const res = await fetch(`https://ipapi.co/${encodeURIComponent(cleanTarget)}/json/`, {
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      const data = (await res.json()) as IpApiCoResponse;
      if (data?.country_code) {
        return {
          ip: data.ip || cleanTarget,
          country: data.country_name || 'United States',
          countryCode: data.country_code.toUpperCase(),
          region: data.region || undefined,
          city: data.city || undefined,
          timezone: data.timezone || undefined,
          isp: data.org || undefined,
          asn: data.asn || undefined,
        };
      }
    }
  } catch (err) {
    log.debug('GeoIP secondary provider (ipapi.co) lookup fell back', {
      err: err instanceof Error ? err.message : String(err),
    });
  }

  // 3. Fallback to ipwho.is (HTTPS)
  try {
    const res = await fetch(`https://ipwho.is/${encodeURIComponent(cleanTarget)}`, {
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) {
      const data = (await res.json()) as IpWhoIsResponse;
      if (data && data.success !== false && data.country_code) {
        return {
          ip: data.ip || cleanTarget,
          country: data.country || 'United States',
          countryCode: String(data.country_code).toUpperCase(),
          region: data.region || undefined,
          city: data.city || undefined,
          timezone: data.timezone?.id || undefined,
          isp: data.connection?.isp || undefined,
          asn: data.connection?.asn ? `AS${data.connection.asn}` : undefined,
          org: data.connection?.org || undefined,
        };
      }
    }
  } catch (err) {
    log.debug('GeoIP tertiary provider (ipwho.is) lookup fell back', {
      err: err instanceof Error ? err.message : String(err),
    });
  }

  return null;
}

const DIRECT_GEO_CACHE_TTL_MS = 5 * 60 * 1000;
let cachedDirectGeo: { expiresAt: number; data: GeoLocationDetails } | null = null;
let inFlightDirectGeoPromise: Promise<GeoLocationDetails | null> | null = null;

/**
 * Clears cached direct public IP geolocation (intended for unit tests).
 */
export function resetDirectGeoCacheForTesting(): void {
  cachedDirectGeo = null;
  inFlightDirectGeoPromise = null;
}

/**
 * Resolves the host's public exit IP, country, and IANA timezone when running without a proxy
 * (or when "auto" IP timezone/locale sync is requested). Results are cached for 5 minutes.
 */
export async function resolveDirectPublicGeoLocation(): Promise<GeoLocationDetails | null> {
  if (cachedDirectGeo && cachedDirectGeo.expiresAt > Date.now()) {
    return cachedDirectGeo.data;
  }
  if (inFlightDirectGeoPromise) {
    return inFlightDirectGeoPromise;
  }

  inFlightDirectGeoPromise = (async () => {
    // 1. Primary: ipwho.is (returns both IP and canonical IANA timezone ID)
    try {
      const res = await fetch('https://ipwho.is/', { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        const data = (await res.json()) as IpWhoIsResponse;
        if (data && data.success !== false && data.country_code && data.timezone?.id) {
          const result: GeoLocationDetails = {
            ip: data.ip || '',
            country: data.country || 'United States',
            countryCode: String(data.country_code).toUpperCase(),
            region: data.region || undefined,
            city: data.city || undefined,
            timezone: data.timezone.id,
            isp: data.connection?.isp || undefined,
            asn: data.connection?.asn ? `AS${data.connection.asn}` : undefined,
            org: data.connection?.org || undefined,
          };
          cachedDirectGeo = { expiresAt: Date.now() + DIRECT_GEO_CACHE_TTL_MS, data: result };
          return result;
        }
      }
    } catch (err) {
      log.debug('Direct GeoIP lookup (ipwho.is) fell back', {
        err: err instanceof Error ? err.message : String(err),
      });
    }

    // 2. Secondary: freeipapi.com
    try {
      const res = await fetch('https://freeipapi.com/api/json/', { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        const data = (await res.json()) as FreeIpApiResponse;
        if (data?.countryCode) {
          const result: GeoLocationDetails = {
            ip: data.ipAddress || '',
            country: data.countryName || 'United States',
            countryCode: String(data.countryCode).toUpperCase(),
            region: data.regionName || undefined,
            city: data.cityName || undefined,
            timezone: data.timeZone || undefined,
          };
          cachedDirectGeo = { expiresAt: Date.now() + DIRECT_GEO_CACHE_TTL_MS, data: result };
          return result;
        }
      }
    } catch (err) {
      log.debug('Direct GeoIP lookup (freeipapi.com) fell back', {
        err: err instanceof Error ? err.message : String(err),
      });
    }

    // 3. Tertiary: ipapi.co
    try {
      const res = await fetch('https://ipapi.co/json/', { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        const data = (await res.json()) as IpApiCoResponse;
        if (data?.country_code) {
          const result: GeoLocationDetails = {
            ip: data.ip || '',
            country: data.country_name || 'United States',
            countryCode: String(data.country_code).toUpperCase(),
            region: data.region || undefined,
            city: data.city || undefined,
            timezone: data.timezone || undefined,
            org: data.org || undefined,
            asn: data.asn || undefined,
          };
          cachedDirectGeo = { expiresAt: Date.now() + DIRECT_GEO_CACHE_TTL_MS, data: result };
          return result;
        }
      }
    } catch (err) {
      log.debug('Direct GeoIP lookup (ipapi.co) fell back', {
        err: err instanceof Error ? err.message : String(err),
      });
    }

    return null;
  })().finally(() => {
    inFlightDirectGeoPromise = null;
  });

  return inFlightDirectGeoPromise;
}

/**
 * Performs true end-to-end HTTPS CONNECT through the proxy to verify real internet connectivity
 * and retrieves the actual public exit IP that websites will see.
 */
function testHttpsConnectThroughProxy(
  host: string,
  port: number,
  protocol = 'http',
  username?: string,
  password?: string,
  timeoutMs = 7000,
  connectHost?: string,
  probeTarget: { host: string; port: number; useTls?: boolean } = { host: 'api.ipify.org', port: 443, useTls: true }
): Promise<{ success: boolean; latencyMs: number; publicIp?: string; error?: string; errorCode?: string }> {
  const startTime = Date.now();
  const targetAddress = connectHost || host;
  const dstAuthorityHost = probeTarget.host.includes(':') && !probeTarget.host.startsWith('[') ? `[${probeTarget.host}]` : probeTarget.host;
  const dstAuthority = `${dstAuthorityHost}:${probeTarget.port}`;
  const useTlsTarget = probeTarget.useTls !== false;

  return new Promise((resolve) => {
    let isResolved = false;
    const authHeader =
      username !== undefined && username !== ''
        ? `Basic ${Buffer.from(`${username}:${password ?? ''}`).toString('base64')}`
        : null;

    const timer = setTimeout(() => {
      if (!isResolved) {
        isResolved = true;
        try {
          rawSocket.destroy();
        } catch (err) {
          log.debug('Proxy HTTPS test timeout socket destroy skipped', {
            err: err instanceof Error ? err.message : String(err),
          });
        }
        resolve({
          success: false,
          latencyMs: Date.now() - startTime,
          errorCode: 'TIMEOUT',
          error: `Proxy connection timed out after ${timeoutMs}ms`,
        });
      }
    }, timeoutMs);

    const finish = (result: { success: boolean; latencyMs: number; publicIp?: string; error?: string; errorCode?: string }) => {
      if (!isResolved) {
        isResolved = true;
        clearTimeout(timer);
        try {
          rawSocket.destroy();
        } catch (err) {
          log.debug('Proxy HTTPS test finish socket destroy skipped', {
            err: err instanceof Error ? err.message : String(err),
          });
        }
        resolve(result);
      }
    };

    let rawSocket: net.Socket;

    const onConnectEstablished = () => {
      let connectReq = `CONNECT ${dstAuthority} HTTP/1.1\r\nHost: ${dstAuthority}\r\n`;
      if (authHeader) {
        connectReq += `Proxy-Authorization: ${authHeader}\r\n`;
      }
      connectReq += `User-Agent: Mozilla/5.0\r\nProxy-Connection: Keep-Alive\r\n\r\n`;

      rawSocket.write(connectReq);

      let headerBuffer = '';
      const onData = (chunk: Buffer) => {
        headerBuffer += chunk.toString('utf-8');
        const endOfHeaders = headerBuffer.indexOf('\r\n\r\n') !== -1
          ? headerBuffer.indexOf('\r\n\r\n')
          : headerBuffer.indexOf('\n\n');

        if (endOfHeaders !== -1) {
          rawSocket.removeListener('data', onData);
          const statusLine = headerBuffer.split('\r\n')[0] || headerBuffer.split('\n')[0] || '';

          if (statusLine.includes('407')) {
            finish({
              success: false,
              latencyMs: Date.now() - startTime,
              errorCode: 'AUTHENTICATION_FAILED',
              error: 'Proxy authentication rejected (HTTP 407). Check username and password.',
            });
            return;
          }

          if (statusLine.includes('200')) {
            if (!useTlsTarget) {
              finish({ success: true, latencyMs: Date.now() - startTime });
              return;
            }
            // Tunnel is established! Upgrade socket to TLS to read public IP from api.ipify.org
            try {
              const tlsSocket = tls.connect({
                socket: rawSocket,
                servername: probeTarget.host,
                rejectUnauthorized: true,
              }, () => {
                tlsSocket.write(`GET /?format=json HTTP/1.1\r\nHost: ${probeTarget.host}\r\nUser-Agent: Mozilla/5.0\r\nConnection: close\r\n\r\n`);
              });

              let body = '';
              tlsSocket.on('data', (d) => { body += d.toString('utf-8'); });
              tlsSocket.on('end', () => {
                const latency = Date.now() - startTime;
                try {
                  const jsonStart = body.indexOf('{');
                  if (jsonStart !== -1) {
                    const parsed = JSON.parse(body.slice(jsonStart));
                    finish({
                      success: true,
                      latencyMs: latency,
                      publicIp: parsed.ip || undefined,
                    });
                    return;
                  }
                } catch (parseErr) {
                  log.debug('HTTP proxy public IP JSON parse fell back', {
                    err: parseErr instanceof Error ? parseErr.message : String(parseErr),
                  });
                }
                finish({ success: true, latencyMs: latency });
              });

              tlsSocket.on('error', () => {
                finish({ success: true, latencyMs: Date.now() - startTime });
              });
            } catch {
              finish({ success: true, latencyMs: Date.now() - startTime });
            }
          } else {
            finish({
              success: false,
              latencyMs: Date.now() - startTime,
              errorCode: 'PROXY_REJECTED',
              error: `Proxy rejected HTTPS CONNECT with status: ${statusLine}`,
            });
          }
        }
      };

      rawSocket.on('data', onData);
    };

    if (protocol === 'https') {
      const tlsOpts: tls.ConnectionOptions = {
        host: targetAddress,
        port,
        rejectUnauthorized: process.env.MAHI_ALLOW_SELF_SIGNED_PROXY !== '1',
      };
      if (!net.isIP(host)) {
        tlsOpts.servername = host;
      }
      rawSocket = tls.connect(tlsOpts, onConnectEstablished);
    } else {
      rawSocket = net.connect(port, targetAddress, onConnectEstablished);
    }

    rawSocket.on('error', (err: NodeJS.ErrnoException) => {
      let code = 'CONNECTION_FAILED';
      let msg = err.message || 'Connection failed';
      if (err.code === 'ECONNREFUSED') {
        code = 'CONNECTION_REFUSED';
        msg = `Proxy server refused connection at ${host}:${port}`;
      } else if (err.code === 'ENOTFOUND') {
        code = 'DNS_FAILURE';
        msg = `Could not resolve proxy hostname: ${host}`;
      }
      finish({
        success: false,
        latencyMs: Date.now() - startTime,
        errorCode: code,
        error: msg,
      });
    });
  });
}

/**
 * Performs native RFC 1928 / RFC 1929 SOCKS5 or SOCKS4/4a handshake through the proxy, then
 * upgrades to TLS (unless probeTarget.useTls === false) to retrieve public exit IP.
 */
async function testSocksThroughProxy(
  host: string,
  port: number,
  socksVersion: 4 | 5 = 5,
  username?: string,
  password?: string,
  timeoutMs = 7000,
  connectHost?: string,
  probeTarget: { host: string; port: number; useTls?: boolean } = { host: 'api.ipify.org', port: 443, useTls: true }
): Promise<{ success: boolean; latencyMs: number; publicIp?: string; error?: string; errorCode?: string }> {
  const startTime = Date.now();
  const targetAddress = connectHost || host;
  const useTlsTarget = probeTarget.useTls !== false;
  try {
    const { socket, initialData } = await openSocks5TunnelSocket({
      proxyHost: targetAddress,
      proxyPort: port,
      targetHost: probeTarget.host,
      targetPort: probeTarget.port,
      username,
      password,
      socksVersion,
      timeoutMs,
    });
    if (initialData.length > 0) {
      socket.unshift(initialData);
    }

    if (!useTlsTarget) {
      try {
        socket.destroy();
      } catch (destroyErr) {
        log.debug('SOCKS test non-TLS socket destroy skipped', {
          err: destroyErr instanceof Error ? destroyErr.message : String(destroyErr),
        });
      }
      return { success: true, latencyMs: Date.now() - startTime };
    }

    return await new Promise((resolve) => {
      let settled = false;
      const done = (res: { success: boolean; latencyMs: number; publicIp?: string }) => {
        if (settled) return;
        settled = true;
        clearTimeout(tlsTimer);
        try {
          tlsSocket.destroy();
        } catch (err) {
          log.debug('SOCKS5 test TLS socket destroy skipped', {
            err: err instanceof Error ? err.message : String(err),
          });
        }
        try {
          socket.destroy();
        } catch (err) {
          log.debug('SOCKS5 test raw socket destroy skipped', {
            err: err instanceof Error ? err.message : String(err),
          });
        }
        resolve(res);
      };

      const tlsTimer = setTimeout(() => {
        // SOCKS CONNECT succeeded; return success even if exit IP lookup stalled
        done({ success: true, latencyMs: Date.now() - startTime });
      }, Math.min(3500, timeoutMs));

      let tlsSocket: tls.TLSSocket;
      try {
        tlsSocket = tls.connect(
          {
            socket,
            servername: probeTarget.host,
            rejectUnauthorized: process.env.MAHI_ALLOW_SELF_SIGNED_PROXY !== '1',
          },
          () => {
            tlsSocket.write(
              `GET /?format=json HTTP/1.1\r\nHost: ${probeTarget.host}\r\nUser-Agent: Mozilla/5.0\r\nConnection: close\r\n\r\n`
            );
          }
        );
      } catch (tlsErr) {
        clearTimeout(tlsTimer);
        try {
          socket.destroy();
        } catch (destroyErr) {
          log.debug('SOCKS5 test fallback socket destroy skipped', {
            err: destroyErr instanceof Error ? destroyErr.message : String(destroyErr),
          });
        }
        log.debug('SOCKS test TLS upgrade skipped; CONNECT already succeeded', {
          err: tlsErr instanceof Error ? tlsErr.message : String(tlsErr),
        });
        resolve({ success: true, latencyMs: Date.now() - startTime });
        return;
      }

      let body = '';
      tlsSocket.on('data', (d: Buffer) => {
        body += d.toString('utf-8');
      });
      tlsSocket.on('end', () => {
        const latency = Date.now() - startTime;
        try {
          const jsonStart = body.indexOf('{');
          if (jsonStart !== -1) {
            const parsed = JSON.parse(body.slice(jsonStart));
            done({
              success: true,
              latencyMs: latency,
              publicIp: parsed.ip || undefined,
            });
            return;
          }
        } catch (parseErr) {
          log.debug('SOCKS5 proxy public IP JSON parse fell back', {
            err: parseErr instanceof Error ? parseErr.message : String(parseErr),
          });
        }
        done({ success: true, latencyMs: latency });
      });
      tlsSocket.on('error', () => {
        // CONNECT succeeded; proxy is reachable even if local test endpoint closed TLS
        done({ success: true, latencyMs: Date.now() - startTime });
      });
    });
  } catch (err: unknown) {
    if (err instanceof Socks5Error) {
      return {
        success: false,
        latencyMs: Date.now() - startTime,
        errorCode: err.errorCode,
        error: err.message,
      };
    }
    return {
      success: false,
      latencyMs: Date.now() - startTime,
      errorCode: 'CONNECTION_FAILED',
      error: err instanceof Error ? err.message : `SOCKS${socksVersion} connection failed`,
    };
  }
}

export interface TestProxyOptions {
  allowPrivateTargets?: boolean;
  lookupFn?: ProxyDnsLookupFn;
  autoDetectProtocol?: boolean;
  probeTimeoutMs?: number;
  probeUdp?: boolean;
  udpProbeTimeoutMs?: number;
  stunTargets?: {
    v4?: StunEndpoint[];
    v6?: StunEndpoint[];
  };
  probeTarget?: { host: string; port: number; useTls?: boolean; resolveGeo?: boolean };
}

/**
 * Master Proxy Testing & Geolocation Service
 * Supports all 4 protocols (HTTP, HTTPS, SOCKS5, SOCKS4) and smart fallback auto-detection.
 */
export async function testProxy(
  dto: ProxyTestRequest,
  options?: TestProxyOptions
): Promise<ProxyTestResult> {
  const host = dto.host?.trim().replace(/^\[|\]$/g, '');
  const port = Number(dto.port);
  const rawProto = (dto.protocol || 'http').toLowerCase();
  const initialProtocol: ProxyProtocol =
    rawProto === 'https' || rawProto === 'socks4' || rawProto === 'socks5' ? rawProto : 'http';
  const autoDetect = Boolean(options?.autoDetectProtocol ?? dto.autoDetectProtocol);
  const probeTimeoutMs = options?.probeTimeoutMs ?? 7000;
  const fallbackTimeoutMs = Math.min(probeTimeoutMs, 4000);
  const probeTarget = options?.probeTarget || { host: 'api.ipify.org', port: 443, useTls: true, resolveGeo: true };

  debugLog(`[ProxyTestService] Starting validation for: ${sanitizeProxyLog(dto)}`);

  // 1. Validation & SSRF protection (blocks loopback, RFC1918, cloud metadata, and DNS rebinding)
  if (!host) {
    return { success: false, latencyMs: 0, errorCode: 'INVALID_CONFIG', errorMessage: 'Proxy host is required' };
  }
  if (!port || Number.isNaN(port) || port < 1 || port > 65535) {
    return { success: false, latencyMs: 0, errorCode: 'INVALID_CONFIG', errorMessage: 'Valid port (1-65535) is required' };
  }

  let connectHost = host;
  try {
    const resolvedTarget = await assertSafeProxyTargetRuntime(host, options);
    connectHost = resolvedTarget.resolvedIp;
  } catch (err: unknown) {
    const errorCode = err instanceof ProxySecurityError ? err.errorCode : 'SSRF_BLOCKED';
    return {
      success: false,
      latencyMs: 0,
      errorCode,
      errorMessage: err instanceof Error ? err.message : 'Blocked unsafe proxy target',
    };
  }

  const probeSingleProtocol = (
    proto: ProxyProtocol,
    timeoutMs: number
  ): Promise<{ success: boolean; latencyMs: number; publicIp?: string; error?: string; errorCode?: string }> => {
    if (proto === 'socks5' || proto === 'socks4') {
      const socksVersion: 4 | 5 = proto === 'socks4' ? 4 : 5;
      debugLog(`[ProxyTestService] Testing SOCKS${socksVersion} handshake through ${proto}://${host}:${port}...`);
      return testSocksThroughProxy(host, port, socksVersion, dto.username, dto.password, timeoutMs, connectHost, probeTarget);
    }
    debugLog(`[ProxyTestService] Testing ${proto.toUpperCase()} CONNECT through ${proto}://${host}:${port}...`);
    return testHttpsConnectThroughProxy(host, port, proto, dto.username, dto.password, timeoutMs, connectHost, probeTarget);
  };

  // 2. Perform End-to-End Handshake Test (with HTTP -> SOCKS5 -> HTTPS -> SOCKS4 fallback when autoDetect=true)
  const candidateProtocols: ProxyProtocol[] = autoDetect
    ? Array.from(new Set<ProxyProtocol>([initialProtocol, 'http', 'socks5', 'https', 'socks4']))
    : initialProtocol === 'http' || initialProtocol === 'https'
      ? [initialProtocol, initialProtocol === 'https' ? 'http' : 'https']
      : [initialProtocol];

  let matchedProtocol: ProxyProtocol = initialProtocol;
  let testResult = await probeSingleProtocol(candidateProtocols[0], probeTimeoutMs);

  if (!testResult.success) {
    const terminalErrors = new Set(['CONNECTION_REFUSED', 'DNS_FAILURE', 'AUTHENTICATION_FAILED']);
    if (!terminalErrors.has(testResult.errorCode || '')) {
      for (let i = 1; i < candidateProtocols.length; i++) {
        const nextProto = candidateProtocols[i];
        debugLog(`[ProxyTestService] Auto-detect fallback probing ${nextProto.toUpperCase()} on ${host}:${port}...`);
        const attempt = await probeSingleProtocol(nextProto, fallbackTimeoutMs);
        if (attempt.success) {
          testResult = attempt;
          matchedProtocol = nextProto;
          debugLog(`[ProxyTestService] Auto-detected working protocol: ${nextProto.toUpperCase()}`);
          break;
        }
        if (attempt.errorCode === 'AUTHENTICATION_FAILED') {
          testResult = attempt;
          matchedProtocol = nextProto;
          break;
        }
      }
    }
  }

  if (!testResult.success) {
    debugLog(`[ProxyTestService] Test failed: ${testResult.error} (${testResult.errorCode})`);
    return {
      success: false,
      latencyMs: testResult.latencyMs,
      errorCode: testResult.errorCode,
      errorMessage: testResult.error,
    };
  }

  debugLog(
    `[ProxyTestService] Connection verified via ${matchedProtocol.toUpperCase()} (${testResult.latencyMs}ms, Exit IP: ${testResult.publicIp || 'unknown'}). Resolving location...`
  );

  // 3. Resolve Geolocation & UDP/QUIC/STUN/MASQUE Reachability in parallel
  const shouldProbeUdp = options?.probeUdp !== false && dto.probeUdp !== false;
  const udpTimeoutMs = options?.udpProbeTimeoutMs ?? Math.min(probeTimeoutMs, getDefaultProxyUdpTimeoutMs());

  const geoPromise: Promise<GeoLocationDetails | null> =
    probeTarget.resolveGeo !== false
      ? resolveGeoLocation(testResult.publicIp || host)
      : Promise.resolve(null);

  const udpPromise: Promise<ProxyUdpReachability | undefined> = shouldProbeUdp
    ? probeProxyUdp({
        protocol: matchedProtocol,
        host,
        port,
        username: dto.username,
        password: dto.password,
        connectHost,
        timeoutMs: udpTimeoutMs,
        allowPrivateTargets: options?.allowPrivateTargets,
        lookupFn: options?.lookupFn,
        stunTargets: options?.stunTargets,
      }).catch((udpErr) => {
        log.debug('Proxy UDP probe failed non-fatally', {
          protocol: matchedProtocol,
          host,
          port,
          err: udpErr instanceof Error ? udpErr.message : String(udpErr),
        });
        return undefined;
      })
    : Promise.resolve(undefined);

  const [geo, udpReach] = await Promise.all([geoPromise, udpPromise]);

  const countryCode = geo?.countryCode || 'US';
  const country = geo?.country || 'United States';

  debugLog(
    `[ProxyTestService] Resolved Location: ${countryCode} - ${country} (Exit IP: ${geo?.ip || testResult.publicIp || host}) | UDP/QUIC=${udpReach ? (udpReach.quic ? `YES (${udpReach.ms}ms via ${udpReach.method})` : `NO (${udpReach.method})`) : 'SKIPPED'}`
  );

  return {
    success: true,
    latencyMs: testResult.latencyMs,
    detectedProtocol: matchedProtocol,
    ip: geo?.ip || testResult.publicIp || host,
    countryCode,
    country,
    region: geo?.region,
    city: geo?.city,
    timezone: geo?.timezone,
    isp: geo?.isp,
    asn: geo?.asn,
    org: geo?.org,
    ...(udpReach ? { udpReach } : {}),
  };
}
