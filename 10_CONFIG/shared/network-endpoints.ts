/**
 * Environment-safe network endpoint & port resolver for MAHI Browser.
 * Usable across Node.js (Electron Main, Fastify Gateway, Scripts) and Browser (React/Vite Renderer).
 */

export const DEFAULT_LOCAL_DAEMON_PORT = 32123;
export const DEFAULT_CLOUD_GATEWAY_PORT = 8989;
export const PRODUCTION_COMMERCIAL_API_URL = 'https://api.mahibrowser.com';
export const DEFAULT_PROXY_UDP_TIMEOUT_MS = 1800;
export const WIDEVINE_COMPONENT_APP_ID = 'oimompecagnajdejgnnjijobebaeigek';
export const DEFAULT_WIDEVINE_UPDATE_URL = 'https://update.googleapis.com/service/update2/json';

export function getWidevineUpdateUrl(): string {
  const raw = getEnv('MAHI_WIDEVINE_UPDATE_URL', DEFAULT_WIDEVINE_UPDATE_URL).trim();
  return raw || DEFAULT_WIDEVINE_UPDATE_URL;
}

export interface StunEndpoint {
  host: string;
  port: number;
  family: 4 | 6;
}

const DEFAULT_STUN_V4_SPECS = '74.125.250.129:19302,162.159.207.0:3478';
const DEFAULT_STUN_V6_SPECS = '[2001:4860:4864:5:8000::1]:19302,[2606:4700:49::]:3478';

/**
 * Parses comma-separated `host:port` or `[ipv6]:port` STUN target definitions without hardcoded lock-in.
 */
export function parseStunTargetList(raw: string, family: 4 | 6): StunEndpoint[] {
  const results: StunEndpoint[] = [];
  for (const token of raw.split(',')) {
    const trimmed = token.trim();
    if (!trimmed) continue;

    let host = '';
    let portStr = '';
    if (trimmed.startsWith('[')) {
      const closeIdx = trimmed.indexOf(']');
      if (closeIdx === -1) continue;
      host = trimmed.slice(1, closeIdx).trim();
      const rest = trimmed.slice(closeIdx + 1).trim();
      if (!rest.startsWith(':')) continue;
      portStr = rest.slice(1).trim();
    } else {
      const lastColon = trimmed.lastIndexOf(':');
      if (lastColon <= 0) continue;
      host = trimmed.slice(0, lastColon).trim();
      portStr = trimmed.slice(lastColon + 1).trim();
    }

    const port = Number.parseInt(portStr, 10);
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535) continue;
    results.push({ host, port, family });
  }
  return results;
}

/**
 * Returns env-configurable IPv4 & IPv6 STUN servers (IP literals so proxy relays avoid local DNS leaks).
 */
export function getDefaultStunTargets(): { v4: StunEndpoint[]; v6: StunEndpoint[] } {
  const v4Raw = getEnv('MAHI_STUN_TARGETS_V4', DEFAULT_STUN_V4_SPECS).trim() || DEFAULT_STUN_V4_SPECS;
  const v6Raw = getEnv('MAHI_STUN_TARGETS_V6', DEFAULT_STUN_V6_SPECS).trim() || DEFAULT_STUN_V6_SPECS;
  const parsedV4 = parseStunTargetList(v4Raw, 4);
  const parsedV6 = parseStunTargetList(v6Raw, 6);
  return {
    v4: parsedV4.length > 0 ? parsedV4 : parseStunTargetList(DEFAULT_STUN_V4_SPECS, 4),
    v6: parsedV6.length > 0 ? parsedV6 : parseStunTargetList(DEFAULT_STUN_V6_SPECS, 6),
  };
}

/**
 * Resolves bounded pre-launch / health-check UDP probe timeout in milliseconds.
 */
export function getDefaultProxyUdpTimeoutMs(): number {
  const raw = Number.parseInt(getEnv('MAHI_PROXY_UDP_TIMEOUT_MS', String(DEFAULT_PROXY_UDP_TIMEOUT_MS)), 10);
  if (!Number.isFinite(raw) || raw < 200) return DEFAULT_PROXY_UDP_TIMEOUT_MS;
  return Math.min(raw, 15000);
}

interface ImportMetaWithEnv {
  env?: Record<string, string | boolean | undefined>;
}

/**
 * Universal environment variable accessor that never throws in browser or Node runtimes.
 */
export function getEnv(key: string, fallback = ''): string {
  try {
    if (typeof process !== 'undefined' && process.env && process.env[key] !== undefined) {
      return String(process.env[key]);
    }
  } catch { /* Non-fatal: browser runtimes without Node process polyfill */ }

  try {
    const metaEnv = typeof import.meta !== 'undefined' ? (import.meta as ImportMetaWithEnv).env : undefined;
    if (metaEnv && metaEnv[key] !== undefined) {
      return String(metaEnv[key]);
    }
  } catch { /* Non-fatal: CJS/Node runtimes without Vite import.meta.env */ }

  return fallback;
}

/**
 * Returns the base URL for the local loopback daemon (Port 32123 by default).
 */
export function getLocalDaemonBaseUrl(port?: number): string {
  const resolvedPort = port || DEFAULT_LOCAL_DAEMON_PORT;
  return `http://127.0.0.1:${resolvedPort}`;
}

/**
 * Returns the active Commercial Cloud Gateway API base URL.
 * Respects VITE_COMMERCIAL_API_URL, COMMERCIAL_API_URL, browser domain, and NODE_ENV.
 */
export function getCloudGatewayUrl(): string {
  const envUrl = getEnv('VITE_COMMERCIAL_API_URL') || getEnv('COMMERCIAL_API_URL');
  if (envUrl) {
    return envUrl.replace(/\/+$/, '');
  }

  const isBrowserCloudDomain =
    typeof window !== 'undefined' &&
    window.location &&
    typeof window.location.hostname === 'string' &&
    (window.location.hostname === 'app.mahibrowser.com' ||
      (window.location.hostname.endsWith('.mahibrowser.com') &&
        window.location.hostname !== 'api.mahibrowser.com'));

  const isProd =
    isBrowserCloudDomain ||
    getEnv('NODE_ENV') === 'production' ||
    (typeof import.meta !== 'undefined' && Boolean((import.meta as ImportMetaWithEnv).env?.PROD));

  if (isProd) {
    return PRODUCTION_COMMERCIAL_API_URL;
  }

  return `http://localhost:${DEFAULT_CLOUD_GATEWAY_PORT}`;
}
