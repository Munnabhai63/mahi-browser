import type { ProxyProtocol } from '../types/proxy.js';

export interface ParsedProxyConfig {
  protocol: ProxyProtocol;
  /** True when input explicitly included a URI scheme (e.g. socks5://, https://, http://, socks4://). */
  protocolExplicit: boolean;
  host: string;
  port: number;
  username?: string;
  password?: string;
}

function parseStrictPort(rawPort: string): number | null {
  const s = rawPort.trim();
  if (!/^\d{1,5}$/.test(s)) return null;
  const port = Number.parseInt(s, 10);
  return port >= 1 && port <= 65535 ? port : null;
}

function normalizeHostValue(rawHost: string): string {
  const trimmed = rawHost.trim();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function isValidIpv4(host: string): boolean {
  const parts = host.split('.');
  if (parts.length !== 4) return false;
  return parts.every((seg) => /^\d{1,3}$/.test(seg) && Number.parseInt(seg, 10) <= 255);
}

function isValidIpv6Literal(inner: string): boolean {
  if (!inner?.includes(':')) return false;
  return /^[0-9a-fA-F:]+$/.test(inner) && inner.split(':').length >= 3;
}

/**
 * Scores likelihood that a token represents a network host vs a username/password.
 * 0 = invalid host token, 1 = plain hostname word, 2 = FQDN or localhost, 3 = IPv4/IPv6.
 */
function scoreEndpointHost(rawHost: string): number {
  const trimmed = rawHost.trim();
  if (!trimmed) return 0;

  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1).trim();
    return isValidIpv6Literal(inner) ? 3 : 0;
  }

  if (/[\s@/\\"']/.test(trimmed)) return 0;
  if (trimmed.includes(':')) {
    return isValidIpv6Literal(trimmed) ? 3 : 0;
  }
  if (/^\d+$/.test(trimmed)) return 0;
  if (isValidIpv4(trimmed)) return 3;
  if (trimmed.toLowerCase() === 'localhost') return 2;
  if (/^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/.test(trimmed)) return 2;
  if (/^[a-zA-Z0-9-]+$/.test(trimmed)) return 1;
  return 0;
}

function parseHostPortSegment(segment: string): { host: string; port: number; confidence: number } | null {
  const s = segment.trim();
  if (!s) return null;

  const ipv6Match = s.match(/^\[([0-9a-fA-F:]+)\]:(\d{1,5})(?:\/.*)?$/);
  if (ipv6Match) {
    const inner = ipv6Match[1];
    const port = parseStrictPort(ipv6Match[2]);
    if (!port || !isValidIpv6Literal(inner)) return null;
    return { host: inner, port, confidence: 3 };
  }

  const colonIdx = s.indexOf(':');
  if (colonIdx <= 0) return null;
  const hostPart = s.slice(0, colonIdx).trim();
  const portAndSuffix = s.slice(colonIdx + 1).trim();
  // Require strict port, optionally followed only by URI trailing slash/path when parsing pure endpoint
  const portMatch = portAndSuffix.match(/^(\d{1,5})(?:\/.*)?$/);
  if (!portMatch) return null;

  const port = parseStrictPort(portMatch[1]);
  const confidence = scoreEndpointHost(hostPart);
  if (!port || confidence === 0) return null;

  return { host: normalizeHostValue(hostPart), port, confidence };
}

function splitCredentials(creds: string, decodeUri: boolean): { username?: string; password?: string } {
  const colonIdx = creds.indexOf(':');
  const rawUser = colonIdx === -1 ? creds : creds.slice(0, colonIdx);
  const rawPass = colonIdx === -1 ? undefined : creds.slice(colonIdx + 1);

  const safeDecode = (val: string): string => {
    if (!decodeUri) return val;
    try {
      return decodeURIComponent(val);
    } catch {
      return val;
    }
  };

  const username = safeDecode(rawUser).trim();
  const password = rawPass !== undefined ? safeDecode(rawPass) : undefined;
  return {
    username: username || undefined,
    password: password !== undefined && password !== '' ? password : undefined,
  };
}

function parseDelimiterSeparatedTokens(
  rest: string,
  protocol: ProxyProtocol,
  protocolExplicit: boolean
): ParsedProxyConfig | null {
  const tokens = rest
    .split(/[\s;|]+/)
    .map((t) => t.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  if (tokens.length === 0) return null;

  // Handle "host:port user:pass" or "[ipv6]:port user pass" combinations
  const firstEp = parseHostPortSegment(tokens[0]);
  if (firstEp) {
    if (tokens.length === 1) {
      return { protocol, protocolExplicit, host: firstEp.host, port: firstEp.port };
    }
    if (tokens.length === 2) {
      const creds = splitCredentials(tokens[1], false);
      return { protocol, protocolExplicit, host: firstEp.host, port: firstEp.port, ...creds };
    }
    if (tokens.length >= 3) {
      return {
        protocol,
        protocolExplicit,
        host: firstEp.host,
        port: firstEp.port,
        username: tokens[1] || undefined,
        password: tokens.slice(2).join(' ') || undefined,
      };
    }
  }

  // Handle "user:pass host:port"
  const lastEp = parseHostPortSegment(tokens[tokens.length - 1]);
  if (lastEp && tokens.length === 2) {
    const creds = splitCredentials(tokens[0], false);
    return { protocol, protocolExplicit, host: lastEp.host, port: lastEp.port, ...creds };
  }

  // Handle "host port" / "host port user pass" / "user pass host port"
  if (tokens.length === 2) {
    const port = parseStrictPort(tokens[1]);
    const conf = scoreEndpointHost(tokens[0]);
    if (port && conf > 0) {
      return { protocol, protocolExplicit, host: normalizeHostValue(tokens[0]), port };
    }
    return null;
  }

  if (tokens.length === 3) {
    const port = parseStrictPort(tokens[1]);
    const conf = scoreEndpointHost(tokens[0]);
    if (port && conf > 0) {
      return {
        protocol,
        protocolExplicit,
        host: normalizeHostValue(tokens[0]),
        port,
        username: tokens[2] || undefined,
      };
    }
    return null;
  }

  if (tokens.length >= 4) {
    const portFront = parseStrictPort(tokens[1]);
    const confFront = portFront ? scoreEndpointHost(tokens[0]) : 0;
    const portBack = parseStrictPort(tokens[tokens.length - 1]);
    const confBack = portBack ? scoreEndpointHost(tokens[tokens.length - 2]) : 0;

    if (confFront > 0 && portFront && (confBack === 0 || confFront >= confBack)) {
      return {
        protocol,
        protocolExplicit,
        host: normalizeHostValue(tokens[0]),
        port: portFront,
        username: tokens[2] || undefined,
        password: tokens.slice(3).join(' ') || undefined,
      };
    }
    if (confBack > 0 && portBack) {
      return {
        protocol,
        protocolExplicit,
        host: normalizeHostValue(tokens[tokens.length - 2]),
        port: portBack,
        username: tokens[0] || undefined,
        password: tokens.slice(1, tokens.length - 2).join(' ') || undefined,
      };
    }
  }

  return null;
}

/**
 * Single source of truth universal proxy string parser.
 * Supports:
 * - host:port
 * - host:port:username:password (including passwords with : or @)
 * - username:password:host:port
 * - username:password@host:port
 * - host:port@username:password
 * - http://, https://, socks4://, socks4a://, socks5://, socks5h://, socks:// URIs
 * - whitespace, tab, semicolon, or pipe delimiters + bracketed IPv6 ([2001:db8::1]:8080)
 */
export function parseUniversalProxyString(raw: string): ParsedProxyConfig | null {
  if (!raw || typeof raw !== 'string') return null;

  const trimmed = raw.trim().replace(/^["']|["']$/g, '').trim();
  if (!trimmed) return null;

  // Reject multi-line bulk lists in single-proxy parser
  const nonEmptyLines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (nonEmptyLines.length !== 1) return null;

  let rest = nonEmptyLines[0];
  let protocol: ProxyProtocol = 'http';
  let protocolExplicit = false;

  const protoMatch = rest.match(/^(https?|socks4a?|socks5h?|socks):\/\/(.*)$/i);
  if (protoMatch) {
    const scheme = protoMatch[1].toLowerCase();
    protocolExplicit = true;
    if (scheme === 'https') protocol = 'https';
    else if (scheme === 'socks4' || scheme === 'socks4a') protocol = 'socks4';
    else if (scheme === 'socks5' || scheme === 'socks5h' || scheme === 'socks') protocol = 'socks5';
    else protocol = 'http';
    rest = protoMatch[2].trim();
  }

  if (!rest) return null;

  // Delimiter-separated inputs (space, tab, semicolon, pipe) when separating proxy components cleanly
  if (/[ \t;|]/.test(rest)) {
    const delimParsed = parseDelimiterSeparatedTokens(rest, protocol, protocolExplicit);
    if (delimParsed) return delimParsed;
  }

  // Handle '@' formats: user:pass@host:port OR host:port@user:pass (tolerating '@' inside passwords)
  const firstAt = rest.indexOf('@');
  const lastAt = rest.lastIndexOf('@');
  if (firstAt > 0) {
    const rightAfterLast = rest.slice(lastAt + 1);
    const leftBeforeLast = rest.slice(0, lastAt);
    const leftBeforeFirst = rest.slice(0, firstAt);
    const rightAfterFirst = rest.slice(firstAt + 1);

    const rightEp = parseHostPortSegment(rightAfterLast);
    const leftEp = parseHostPortSegment(leftBeforeFirst);

    // Prefer user:pass@host:port when right side is valid endpoint and stronger than (or equal when left isn't an IP/domain:port) left side
    if (rightEp && (!leftEp || rightEp.confidence >= leftEp.confidence)) {
      const creds = splitCredentials(leftBeforeLast, true);
      return {
        protocol,
        protocolExplicit,
        host: rightEp.host,
        port: rightEp.port,
        ...creds,
      };
    }

    if (leftEp) {
      const creds = splitCredentials(rightAfterFirst, false);
      return {
        protocol,
        protocolExplicit,
        host: leftEp.host,
        port: leftEp.port,
        ...creds,
      };
    }
    // Otherwise '@' belongs to a password inside host:port:user:p@ssword -> fall through to colon parser
  }

  // Bracketed IPv6 at start: [2001:db8::1]:port or [2001:db8::1]:port:user:pass
  const ipv6StartMatch = rest.match(/^\[([0-9a-fA-F:]+)\]:(\d{1,5})(?:\/.*|:(.+))?$/);
  if (ipv6StartMatch) {
    const inner = ipv6StartMatch[1];
    const port = parseStrictPort(ipv6StartMatch[2]);
    if (!port || !isValidIpv6Literal(inner)) return null;
    if (ipv6StartMatch[3] !== undefined) {
      const creds = splitCredentials(ipv6StartMatch[3], false);
      return { protocol, protocolExplicit, host: inner, port, ...creds };
    }
    return { protocol, protocolExplicit, host: inner, port };
  }

  // Bracketed IPv6 at end: user:pass:[2001:db8::1]:port
  const ipv6EndMatch = rest.match(/^(.+):\[([0-9a-fA-F:]+)\]:(\d{1,5})\/?$/);
  if (ipv6EndMatch) {
    const inner = ipv6EndMatch[2];
    const port = parseStrictPort(ipv6EndMatch[3]);
    if (!port || !isValidIpv6Literal(inner)) return null;
    const creds = splitCredentials(ipv6EndMatch[1], false);
    return { protocol, protocolExplicit, host: inner, port, ...creds };
  }

  // Colon-separated formats: host:port, host:port:user, host:port:user:pass, user:pass:host:port
  const parts = rest.split(':');
  if (parts.length === 2) {
    const ep = parseHostPortSegment(rest);
    if (!ep) return null;
    return { protocol, protocolExplicit, host: ep.host, port: ep.port };
  }

  if (parts.length === 3) {
    const ep = parseHostPortSegment(`${parts[0]}:${parts[1]}`);
    if (!ep) return null;
    return {
      protocol,
      protocolExplicit,
      host: ep.host,
      port: ep.port,
      username: parts[2].trim() || undefined,
    };
  }

  if (parts.length >= 4) {
    const frontPort = parseStrictPort(parts[1]);
    const frontConf = frontPort ? scoreEndpointHost(parts[0]) : 0;

    // Candidate B: username:password:host:port (trailing host:port segment)
    const backHostRaw = parts[parts.length - 2];
    const backPortRaw = parts[parts.length - 1].replace(/\/+$/, '');
    const backPort = parseStrictPort(backPortRaw);
    const backConf = backPort ? scoreEndpointHost(backHostRaw) : 0;

    // For >4 parts, prefer host:port:user:pa:ss when front is valid unless front wasn't valid host:port
    const canUseBack = backConf > 0 && backPort !== null && (parts.length === 4 || frontConf === 0);

    if (frontConf > 0 && frontPort && (!canUseBack || frontConf >= backConf)) {
      const username = parts[2].trim() || undefined;
      const password = parts.slice(3).join(':') || undefined;
      return {
        protocol,
        protocolExplicit,
        host: normalizeHostValue(parts[0]),
        port: frontPort,
        username,
        password,
      };
    }

    if (canUseBack && backPort) {
      const username = parts[0].trim() || undefined;
      const password = parts.slice(1, parts.length - 2).join(':') || undefined;
      return {
        protocol,
        protocolExplicit,
        host: normalizeHostValue(backHostRaw),
        port: backPort,
        username,
        password,
      };
    }
  }

  return null;
}
