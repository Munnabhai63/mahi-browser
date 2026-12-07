import crypto from 'node:crypto';
import dgram from 'node:dgram';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import tls from 'node:tls';
import { createLogger } from '../../07_BACKEND/utils/logger.js';
import {
  getDefaultProxyUdpTimeoutMs,
  getDefaultStunTargets,
  type StunEndpoint,
} from '../../10_CONFIG/shared/network-endpoints.js';
import type { ProxyProtocol, ProxyUdpMethod, ProxyUdpReachability } from '../../10_CONFIG/shared/types/proxy.js';
import { assertSafeProxyTargetRuntime, isBlockedIpAddress, type ProxyDnsLookupFn } from './proxy-security.js';

const log = createLogger('proxy-udp-probe');

export const MASQUE_BIND_PATH = '/.well-known/masque/udp/%2A/%2A/';
export const CAPSULE_DATAGRAM = 0x00;
export const COMPRESSION_ASSIGN = 0x11;
export const COMPRESSION_ACK = 0x12;
export const COMPRESSION_CLOSE = 0x13;

const STUN_MAGIC = Buffer.from([0x21, 0x12, 0xa4, 0x42]);
const MAX_HTTP_HEAD_BYTES = 16 * 1024;
const MASQUE_CTX_V4 = 2;
const MASQUE_CTX_V6 = 4;

export interface MasqueCapsule {
  kind: number;
  ctx: number;
  body: Buffer;
}

export interface ProbeProxyUdpOptions {
  protocol: ProxyProtocol | string;
  host: string;
  port: number;
  username?: string;
  password?: string;
  /** Pre-validated target IP when caller already ran assertSafeProxyTargetRuntime(). */
  connectHost?: string;
  timeoutMs?: number;
  /** When true, also probe IPv6 STUN servers alongside IPv4. */
  probeIpv6?: boolean;
  allowPrivateTargets?: boolean;
  /** Forces SSRF validation of SOCKS5 BND.ADDR even when connectHost is overridden (testing SSRF guard). */
  enforceBndAddrPublicCheck?: boolean;
  lookupFn?: ProxyDnsLookupFn;
  stunTargets?: {
    v4?: StunEndpoint[];
    v6?: StunEndpoint[];
  };
}

function buildUdpReachResult(
  method: ProxyUdpMethod,
  v4Ms: number | null,
  v6Ms: number | null,
  error?: string,
  publicAddress?: string
): ProxyUdpReachability {
  const families: Array<'ipv4' | 'ipv6'> = [];
  if (v4Ms !== null) families.push('ipv4');
  if (v6Ms !== null) families.push('ipv6');
  const times = [v4Ms, v6Ms].filter((t): t is number => t !== null);
  const ms = times.length > 0 ? Math.min(...times) : null;

  return {
    supported: ms !== null,
    v4Ms,
    v6Ms,
    ms,
    quic: ms !== null,
    webrtc: v4Ms !== null,
    families,
    method,
    ...(publicAddress ? { publicAddress } : {}),
    ...(ms === null && error ? { error } : {}),
  };
}

function stripHostBrackets(host: string): string {
  return host.trim().replace(/^\[+/, '').replace(/\]+$/, '');
}

function formatHostHeader(host: string, port: number): string {
  const bare = stripHostBrackets(host);
  return bare.includes(':') ? `[${bare}]:${port}` : `${bare}:${port}`;
}

export function ipv6ToBuffer(ip: string): Buffer {
  const bare = stripHostBrackets(ip).split('%')[0];
  const [head, tail = ''] = bare.split('::');
  const h = head ? head.split(':').filter(Boolean) : [];
  const t = bare.includes('::') && tail ? tail.split(':').filter(Boolean) : [];
  const missing = Math.max(0, 8 - (h.length + t.length));
  const groups = [...h, ...Array<string>(missing).fill('0'), ...t];
  const out = Buffer.alloc(16);
  for (let i = 0; i < 8; i++) {
    out.writeUInt16BE(Number.parseInt(groups[i] || '0', 16), i * 2);
  }
  return out;
}

/**
 * Encodes an RFC 9000 / RFC 9297 variable-length integer.
 */
export function putVarint(value: number): Buffer {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`Invalid QUIC varint value: ${value}`);
  }
  if (value < 1 << 6) {
    return Buffer.from([value]);
  }
  if (value < 1 << 14) {
    const buf = Buffer.alloc(2);
    buf.writeUInt16BE(0x4000 | value, 0);
    return buf;
  }
  if (value < 2 ** 30) {
    const buf = Buffer.alloc(4);
    buf.writeUInt32BE((0x80000000 | value) >>> 0, 0);
    return buf;
  }
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(0xc000000000000000n | BigInt(Math.floor(value)), 0);
  return buf;
}

/**
 * Decodes `[value, bytesConsumed]` at offset, or `null` if incomplete.
 */
export function getVarint(buf: Buffer, offset = 0): [number, number] | null {
  if (offset >= buf.length) return null;
  const len = 1 << (buf[offset] >> 6);
  if (buf.length < offset + len) return null;
  let value = buf[offset] & 0x3f;
  for (let i = 1; i < len; i++) {
    value = value * 256 + buf[offset + i];
  }
  return [value, len];
}

export function encodeCapsule(kind: number, body: Buffer): Buffer {
  return Buffer.concat([putVarint(kind), putVarint(body.length), body]);
}

function ipToRawBytes(ip: string): { isV6: boolean; bytes: Buffer } {
  const bare = stripHostBrackets(ip);
  if (net.isIPv6(bare)) {
    return { isV6: true, bytes: ipv6ToBuffer(bare) };
  }
  if (net.isIPv4(bare)) {
    return { isV6: false, bytes: Buffer.from(bare.split('.').map(Number)) };
  }
  throw new Error(`Expected IP literal for STUN/UDP probe target, received "${ip}"`);
}

export function encodeAssignCapsule(ctx: number, ip: string, port: number): Buffer {
  const { isV6, bytes: addrBytes } = ipToRawBytes(ip);
  const portBuf = Buffer.alloc(2);
  portBuf.writeUInt16BE(port, 0);
  return encodeCapsule(
    COMPRESSION_ASSIGN,
    Buffer.concat([putVarint(ctx), Buffer.from([isV6 ? 6 : 4]), addrBytes, portBuf])
  );
}

export function encodeDatagramCapsule(ctx: number, payload: Buffer): Buffer {
  return encodeCapsule(CAPSULE_DATAGRAM, Buffer.concat([putVarint(ctx), payload]));
}

export function decodeCapsules(buf: Buffer): { capsules: MasqueCapsule[]; rest: Buffer } {
  const capsules: MasqueCapsule[] = [];
  let used = 0;

  while (used < buf.length) {
    const kindTuple = getVarint(buf, used);
    if (!kindTuple) break;
    const sizeTuple = getVarint(buf, used + kindTuple[1]);
    if (!sizeTuple) break;

    const payloadStart = used + kindTuple[1] + sizeTuple[1];
    const payloadEnd = payloadStart + sizeTuple[0];
    if (payloadEnd > buf.length) break;

    const body = Buffer.from(buf.subarray(payloadStart, payloadEnd));
    const isKnown =
      kindTuple[0] === CAPSULE_DATAGRAM ||
      kindTuple[0] === COMPRESSION_ASSIGN ||
      kindTuple[0] === COMPRESSION_ACK ||
      kindTuple[0] === COMPRESSION_CLOSE;
    const ctxTuple = isKnown ? getVarint(body, 0) : null;

    capsules.push(
      ctxTuple
        ? { kind: kindTuple[0], ctx: ctxTuple[0], body: body.subarray(ctxTuple[1]) }
        : { kind: kindTuple[0], ctx: -1, body }
    );
    used = payloadEnd;
  }

  return { capsules, rest: buf.subarray(used) };
}

export function buildMasqueBindRequest(input: {
  host: string;
  port: number;
  username?: string;
  password?: string;
}): string {
  const authority = formatHostHeader(input.host, input.port);
  let req =
    `GET ${MASQUE_BIND_PATH} HTTP/1.1\r\n` +
    `Host: ${authority}\r\n` +
    'Connection: Upgrade\r\n' +
    'Upgrade: connect-udp\r\n' +
    'Capsule-Protocol: ?1\r\n' +
    'Connect-UDP-Bind: ?1\r\n';
  if (input.username || input.password) {
    const token = Buffer.from(`${input.username ?? ''}:${input.password ?? ''}`, 'utf8').toString('base64');
    req += `Proxy-Authorization: Basic ${token}\r\n`;
  }
  return `${req}\r\n`;
}

export function parseMasqueBindHead(
  buf: Buffer
): { status: number; headers: Map<string, string[]>; rest: Buffer } | null {
  const end = buf.indexOf('\r\n\r\n');
  if (end < 0) {
    if (buf.length > MAX_HTTP_HEAD_BYTES) {
      throw new Error('Proxy returned oversized HTTP upgrade headers for MASQUE bind');
    }
    return null;
  }

  const lines = buf.subarray(0, end).toString('latin1').split('\r\n');
  const statusMatch = /^HTTP\/\S+\s+(\d{3})(?:\s|$)/.exec(lines[0] || '');
  if (!statusMatch) {
    throw new Error('Proxy returned non-HTTP response to MASQUE bind request');
  }

  const headers = new Map<string, string[]>();
  for (const line of lines.slice(1)) {
    const sep = line.indexOf(':');
    if (sep <= 0) continue;
    const name = line.slice(0, sep).trim().toLowerCase();
    const val = line.slice(sep + 1).trim();
    const existing = headers.get(name) ?? [];
    existing.push(val);
    headers.set(name, existing);
  }

  return {
    status: Number.parseInt(statusMatch[1], 10),
    headers,
    rest: buf.subarray(end + 4),
  };
}

function isStructuredBooleanTrue(values: string[] | undefined): boolean {
  return values?.length === 1 && values[0].split(';')[0].trim() === '?1';
}

export function validateMasqueBindOpened(answer: {
  status: number;
  headers: Map<string, string[]>;
}): string | undefined {
  if (answer.status === 101) {
    if (!isStructuredBooleanTrue(answer.headers.get('connect-udp-bind'))) {
      throw new Error('Proxy answered 101 without Connect-UDP-Bind: ?1');
    }
    const rawPub = answer.headers.get('proxy-public-address')?.[0];
    if (!rawPub) return undefined;
    const cleanPub = rawPub.replace(/^"|"$/g, '').trim();
    if (!cleanPub || cleanPub.length > 64 || /[\r\n\0]/.test(cleanPub)) {
      return undefined;
    }
    return cleanPub;
  }
  if (answer.status === 407) {
    throw new Error('Proxy rejected credentials for MASQUE UDP bind (HTTP 407)');
  }
  if (answer.status === 400 || answer.status === 405 || answer.status === 501) {
    throw new Error(`Proxy does not support MASQUE CONNECT-UDP-BIND (HTTP ${answer.status})`);
  }
  throw new Error(`Proxy rejected MASQUE UDP bind (HTTP ${answer.status})`);
}

function buildStunBindingRequest(txn: Buffer): Buffer {
  return Buffer.concat([Buffer.from([0x00, 0x01, 0x00, 0x00]), STUN_MAGIC, txn]);
}

function parseStunBindingSuccessTxn(payload: Buffer): Buffer | null {
  if (payload.length < 20) return null;
  if (payload[0] !== 0x01 || payload[1] !== 0x01) return null;
  if (!payload.subarray(4, 8).equals(STUN_MAGIC)) return null;
  return payload.subarray(8, 20);
}

function wrapSocks5UdpPacket(targetHost: string, targetPort: number, payload: Buffer): Buffer {
  const { isV6, bytes: addrBytes } = ipToRawBytes(targetHost);
  const portBuf = Buffer.alloc(2);
  portBuf.writeUInt16BE(targetPort, 0);
  return Buffer.concat([Buffer.from([0x00, 0x00, 0x00, isV6 ? 0x04 : 0x01]), addrBytes, portBuf, payload]);
}

function unwrapSocks5UdpPacket(msg: Buffer): Buffer | null {
  if (msg.length < 4 || msg[0] !== 0x00 || msg[1] !== 0x00 || msg[2] !== 0x00) return null;
  const atyp = msg[3];
  const offset = atyp === 0x01 ? 10 : atyp === 0x04 ? 22 : atyp === 0x03 && msg.length > 4 ? 7 + msg[4] : -1;
  if (offset < 0 || msg.length < offset) return null;
  return msg.subarray(offset);
}

function establishSocks5UdpAssociate(opts: {
  connectHost: string;
  port: number;
  username?: string;
  password?: string;
  timeoutMs: number;
  blockPrivateBndAddr: boolean;
}): Promise<{ controlSocket: net.Socket; relayHost: string; relayPort: number; error?: string }> {
  const { connectHost, port, username, password, timeoutMs, blockPrivateBndAddr } = opts;

  return new Promise((resolve) => {
    let settled = false;
    const isRemoteV6 = net.isIPv6(connectHost);
    const controlSocket = net.connect({ host: connectHost, port });
    let buf: Buffer = Buffer.alloc(0);
    let stage: 'greet' | 'auth' | 'associate' = 'greet';

    const finish = (res: { controlSocket: net.Socket; relayHost: string; relayPort: number; error?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      controlSocket.removeListener('data', onData);
      controlSocket.removeListener('error', onError);
      controlSocket.removeListener('close', onClose);
      if (res.error) {
        try {
          controlSocket.destroy();
        } catch (err) {
          log.debug('SOCKS5 UDP associate control socket destroy skipped', { err });
        }
      }
      resolve(res);
    };

    const fail = (error: string) =>
      finish({ controlSocket, relayHost: '', relayPort: 0, error });

    const timer = setTimeout(() => fail(`SOCKS5 UDP_ASSOCIATE timed out after ${timeoutMs}ms`), timeoutMs);
    const onError = (err: Error) => fail(err.message || 'SOCKS5 UDP_ASSOCIATE socket error');
    const onClose = () => fail('SOCKS5 control connection closed before UDP_ASSOCIATE completed');

    controlSocket.on('error', onError);
    controlSocket.on('close', onClose);

    const associatePacket = isRemoteV6
      ? Buffer.from([0x05, 0x03, 0x00, 0x04, ...Array<number>(16).fill(0), 0, 0])
      : Buffer.from([0x05, 0x03, 0x00, 0x01, 0, 0, 0, 0, 0, 0]);

    controlSocket.once('connect', () => {
      controlSocket.setNoDelay(true);
      controlSocket.write(Buffer.from([0x05, 0x02, 0x00, 0x02]));
    });

    const onData = (chunk: Buffer) => {
      buf = buf.length > 0 ? Buffer.concat([buf, chunk]) : chunk;

      if (stage === 'greet') {
        if (buf.length < 2) return;
        const ver = buf[0];
        const method = buf[1];
        buf = buf.subarray(2);
        if (ver !== 0x05) return fail(`Invalid SOCKS5 greeting version ${ver}`);

        if (method === 0x02) {
          if (!username && !password) {
            return fail('SOCKS5 proxy requires authentication for UDP_ASSOCIATE');
          }
          const uBuf = Buffer.from(username ?? '', 'utf8');
          const pBuf = Buffer.from(password ?? '', 'utf8');
          if (uBuf.length > 255 || pBuf.length > 255) {
            return fail('SOCKS5 username/password exceeds 255-byte protocol limit');
          }
          controlSocket.write(
            Buffer.concat([Buffer.from([0x01, uBuf.length]), uBuf, Buffer.from([pBuf.length]), pBuf])
          );
          stage = 'auth';
        } else if (method === 0x00) {
          controlSocket.write(associatePacket);
          stage = 'associate';
        } else {
          return fail(`SOCKS5 proxy rejected authentication methods (${method})`);
        }
      }

      if (stage === 'auth') {
        if (buf.length < 2) return;
        const status = buf[1];
        buf = buf.subarray(2);
        if (status !== 0x00) return fail(`SOCKS5 UDP_ASSOCIATE auth failed (${status})`);
        controlSocket.write(associatePacket);
        stage = 'associate';
      }

      if (stage === 'associate') {
        if (buf.length < 4) return;
        if (buf[0] !== 0x05) return fail(`Invalid SOCKS5 UDP_ASSOCIATE version ${buf[0]}`);
        if (buf[1] !== 0x00) return fail(`SOCKS5 proxy rejected UDP_ASSOCIATE (rep=${buf[1]})`);

        const atyp = buf[3];
        let addrLen = 0;
        let offset = 4;
        if (atyp === 0x01) {
          addrLen = 4;
        } else if (atyp === 0x04) {
          addrLen = 16;
        } else if (atyp === 0x03) {
          if (buf.length < 5) return;
          addrLen = buf[4];
          if (addrLen === 0) return fail('Empty SOCKS5 BND.DOMAIN in UDP_ASSOCIATE reply');
          offset = 5;
        } else {
          return fail(`Unsupported SOCKS5 BND.ATYP=${atyp}`);
        }

        if (buf.length < offset + addrLen + 2) return;
        const addrBytes = buf.subarray(offset, offset + addrLen);
        const relayPort = buf.readUInt16BE(offset + addrLen);
        if (relayPort < 1 || relayPort > 65535) {
          return fail(`Invalid SOCKS5 UDP BND.PORT ${relayPort}`);
        }

        let relayHost = '';
        if (atyp === 0x01) {
          relayHost = addrBytes.every((b) => b === 0)
            ? connectHost
            : `${addrBytes[0]}.${addrBytes[1]}.${addrBytes[2]}.${addrBytes[3]}`;
        } else if (atyp === 0x04) {
          if (addrBytes.every((b) => b === 0)) {
            relayHost = connectHost;
          } else {
            const groups: string[] = [];
            for (let i = 0; i < 16; i += 2) {
              groups.push(addrBytes.readUInt16BE(i).toString(16));
            }
            relayHost = groups.join(':');
          }
        } else {
          relayHost = addrBytes.toString('utf8');
        }

        if (blockPrivateBndAddr && relayHost !== connectHost && isBlockedIpAddress(relayHost)) {
          return fail(`Blocked internal/SSRF SOCKS5 UDP relay address: ${relayHost}`);
        }

        finish({ controlSocket, relayHost, relayPort });
      }
    };

    controlSocket.on('data', onData);
  });
}

function runStunOverSocks5Udp(opts: {
  relayHost: string;
  relayPort: number;
  v4Targets: StunEndpoint[];
  v6Targets: StunEndpoint[];
  probeIpv6: boolean;
  timeoutMs: number;
  startedAt: number;
}): Promise<{ v4Ms: number | null; v6Ms: number | null }> {
  const { relayHost, relayPort, v4Targets, v6Targets, probeIpv6, timeoutMs, startedAt } = opts;
  return new Promise((resolve) => {
    const udp = dgram.createSocket(net.isIPv6(relayHost) ? 'udp6' : 'udp4');
    const queues = {
      v4: [...v4Targets],
      v6: probeIpv6 ? [...v6Targets] : [],
    };
    const maxRounds = Math.max(queues.v4.length, queues.v6.length, 1);
    const stepMs = Math.max(150, Math.floor(timeoutMs / maxRounds));
    const got: { v4Ms: number | null; v6Ms: number | null } = { v4Ms: null, v6Ms: null };
    const inflight = new Map<string, 'v4' | 'v6'>();

    let settled = false;
    let roundTimer: NodeJS.Timeout | undefined;
    let graceTimer: NodeJS.Timeout | undefined;
    let overallTimer: NodeJS.Timeout | undefined;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (roundTimer) clearTimeout(roundTimer);
      if (graceTimer) clearTimeout(graceTimer);
      if (overallTimer) clearTimeout(overallTimer);
      try {
        udp.close();
      } catch (err) {
        log.debug('SOCKS5 UDP socket close skipped', { err });
      }
      resolve(got);
    };

    const isComplete = () => {
      const needV4 = v4Targets.length > 0;
      const needV6 = probeIpv6 && v6Targets.length > 0;
      return (!needV4 || got.v4Ms !== null) && (!needV6 || got.v6Ms !== null);
    };

    overallTimer = setTimeout(finish, timeoutMs);

    const sendRound = () => {
      let sentAny = false;
      for (const fam of ['v4', 'v6'] as const) {
        if ((fam === 'v4' ? got.v4Ms : got.v6Ms) !== null) continue;
        const target = queues[fam].shift();
        if (!target) continue;
        const txn = crypto.randomBytes(12);
        inflight.set(txn.toString('hex'), fam);
        const wrapped = wrapSocks5UdpPacket(target.host, target.port, buildStunBindingRequest(txn));
        udp.send(wrapped, relayPort, relayHost, (sendErr) => {
          if (sendErr) {
            log.debug('SOCKS5 UDP STUN send error', { fam, err: sendErr.message });
          }
        });
        sentAny = true;
      }
      if (!sentAny && !isComplete()) {
        roundTimer = setTimeout(finish, Math.min(stepMs, 500));
        return;
      }
      if (sentAny) {
        roundTimer = setTimeout(sendRound, stepMs);
      }
    };

    udp.on('error', finish);
    udp.on('message', (msg) => {
      const inner = unwrapSocks5UdpPacket(msg);
      if (!inner) return;
      const txn = parseStunBindingSuccessTxn(inner);
      if (!txn) return;
      const fam = inflight.get(txn.toString('hex'));
      if (!fam) return;
      if (fam === 'v4' && got.v4Ms === null) {
        got.v4Ms = Date.now() - startedAt;
      } else if (fam === 'v6' && got.v6Ms === null) {
        got.v6Ms = Date.now() - startedAt;
      }
      if (isComplete()) {
        finish();
        return;
      }
      if (!graceTimer) {
        graceTimer = setTimeout(finish, Math.min(800, timeoutMs));
      }
    });

    sendRound();
  });
}

function runMasqueProbeOnStream(
  stream: Duplex,
  opts: {
    method: 'http-masque-bind' | 'https-masque-bind';
    host: string;
    port: number;
    username?: string;
    password?: string;
    v4Target?: StunEndpoint;
    v6Target?: StunEndpoint;
    timeoutMs: number;
    startedAt: number;
  }
): Promise<ProxyUdpReachability> {
  return new Promise((resolve) => {
    const contexts = new Map<number, { isV6: boolean; txn: Buffer; dgCapsule: Buffer; target: StunEndpoint }>();
    const writes: Buffer[] = [
      Buffer.from(
        buildMasqueBindRequest({
          host: opts.host,
          port: opts.port,
          username: opts.username,
          password: opts.password,
        }),
        'latin1'
      ),
    ];

    const targets: Array<{ ctx: number; isV6: boolean; target: StunEndpoint }> = [];
    if (opts.v4Target) targets.push({ ctx: MASQUE_CTX_V4, isV6: false, target: opts.v4Target });
    if (opts.v6Target) targets.push({ ctx: MASQUE_CTX_V6, isV6: true, target: opts.v6Target });

    for (const entry of targets) {
      const txn = crypto.randomBytes(12);
      const dg = encodeDatagramCapsule(entry.ctx, buildStunBindingRequest(txn));
      contexts.set(entry.ctx, { isV6: entry.isV6, txn, dgCapsule: dg, target: entry.target });
      writes.push(encodeAssignCapsule(entry.ctx, entry.target.host, entry.target.port), dg);
    }

    let publicAddress: string | undefined;
    let headBuf: Buffer | null = Buffer.alloc(0);
    let capsuleBuf: Buffer = Buffer.alloc(0);
    let v4Ms: number | null = null;
    let v6Ms: number | null = null;
    const refused = new Map<boolean, string>();
    let settled = false;
    let stepTimer: NodeJS.Timeout | undefined;
    let retryTimer: NodeJS.Timeout | undefined;

    const remainingPending = () =>
      Array.from(contexts.values()).filter((ctx) => {
        const hasGot = ctx.isV6 ? v6Ms !== null : v4Ms !== null;
        return !hasGot && !refused.has(ctx.isV6);
      });

    const finish = (err?: string) => {
      if (settled) return;
      settled = true;
      if (stepTimer) clearTimeout(stepTimer);
      if (retryTimer) clearTimeout(retryTimer);
      stream.off('data', onData);
      stream.off('error', onError);
      stream.off('close', onClose);
      const errorMsg =
        v4Ms !== null || v6Ms !== null
          ? undefined
          : err ?? refused.get(false) ?? refused.get(true) ?? 'Proxy MASQUE bind returned no STUN UDP response';
      resolve(buildUdpReachResult(opts.method, v4Ms, v6Ms, errorMsg, publicAddress));
    };

    const processCapsules = () => {
      const { capsules, rest } = decodeCapsules(capsuleBuf);
      capsuleBuf = Buffer.from(rest);
      for (const cap of capsules) {
        const mine = contexts.get(cap.ctx);
        if (!mine) continue;
        if (cap.kind === COMPRESSION_CLOSE) {
          refused.set(
            mine.isV6,
            `Proxy refused UDP for ${mine.target.host}:${mine.target.port} (COMPRESSION_CLOSE)`
          );
        } else if (cap.kind === CAPSULE_DATAGRAM) {
          const stunTxn = parseStunBindingSuccessTxn(cap.body);
          if (stunTxn?.equals(mine.txn)) {
            if (mine.isV6 && v6Ms === null) v6Ms = Date.now() - opts.startedAt;
            if (!mine.isV6 && v4Ms === null) v4Ms = Date.now() - opts.startedAt;
          }
        }
      }
      if (remainingPending().length === 0) {
        finish();
      }
    };

    const onData = (chunk: Buffer) => {
      if (headBuf === null) {
        capsuleBuf = Buffer.concat([capsuleBuf, chunk]);
        processCapsules();
        return;
      }

      headBuf = Buffer.concat([headBuf, chunk]);
      try {
        const parsed = parseMasqueBindHead(headBuf);
        if (!parsed) return;
        publicAddress = validateMasqueBindOpened(parsed);
        headBuf = null;
        capsuleBuf = Buffer.from(parsed.rest);
      } catch (err) {
        finish(err instanceof Error ? err.message : String(err));
        return;
      }

      if (stepTimer) clearTimeout(stepTimer);
      retryTimer = setTimeout(() => {
        const retryBufs = remainingPending().map((c) => c.dgCapsule);
        if (retryBufs.length > 0 && stream.writable) {
          stream.write(Buffer.concat(retryBufs));
        }
      }, Math.max(150, Math.floor(opts.timeoutMs / 4)));
      stepTimer = setTimeout(() => finish(), opts.timeoutMs);
      processCapsules();
    };

    const onError = (err: Error) => finish(err.message || 'MASQUE tunnel socket error');
    const onClose = () =>
      finish(headBuf === null ? undefined : 'Proxy closed connection before answering MASQUE bind');

    stream.on('data', onData);
    stream.on('error', onError);
    stream.on('close', onClose);
    stepTimer = setTimeout(() => finish('MASQUE bind timed out'), opts.timeoutMs);
    stream.write(Buffer.concat(writes));
  });
}

function probeHttpMasqueBind(opts: {
  protocol: 'http' | 'https';
  host: string;
  connectHost: string;
  port: number;
  username?: string;
  password?: string;
  v4Target?: StunEndpoint;
  v6Target?: StunEndpoint;
  timeoutMs: number;
}): Promise<ProxyUdpReachability> {
  const method: 'http-masque-bind' | 'https-masque-bind' =
    opts.protocol === 'https' ? 'https-masque-bind' : 'http-masque-bind';
  const startedAt = Date.now();

  return new Promise((resolve) => {
    let settled = false;
    let socket: net.Socket;

    const failConnect = (err: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(connectTimer);
      try {
        socket.destroy();
      } catch (destroyErr) {
        log.debug('MASQUE connect cleanup failed', { destroyErr });
      }
      resolve(buildUdpReachResult(method, null, null, err));
    };

    const connectTimer = setTimeout(() => failConnect(`MASQUE connect timed out after ${opts.timeoutMs}ms`), opts.timeoutMs);

    if (opts.protocol === 'https') {
      const tlsOpts: tls.ConnectionOptions = {
        host: opts.connectHost,
        port: opts.port,
        rejectUnauthorized: process.env.MAHI_ALLOW_SELF_SIGNED_PROXY !== '1',
      };
      if (!net.isIP(stripHostBrackets(opts.host))) {
        tlsOpts.servername = stripHostBrackets(opts.host);
      }
      socket = tls.connect(tlsOpts);
    } else {
      socket = net.connect(opts.port, opts.connectHost);
    }

    const onConnect = () => {
      if (settled) return;
      settled = true;
      clearTimeout(connectTimer);
      socket.removeListener('error', onPreConnectError);
      socket.setNoDelay(true);
      const remainingTimeout = Math.max(300, opts.timeoutMs - (Date.now() - startedAt));
      void runMasqueProbeOnStream(socket, {
        method,
        host: opts.host,
        port: opts.port,
        username: opts.username,
        password: opts.password,
        v4Target: opts.v4Target,
        v6Target: opts.v6Target,
        timeoutMs: remainingTimeout,
        startedAt,
      }).then((reach) => {
        try {
          socket.destroy();
        } catch (err) {
          log.debug('MASQUE post-probe socket destroy skipped', { err });
        }
        resolve(reach);
      });
    };

    const onPreConnectError = (err: Error) => failConnect(err.message || 'MASQUE connect failed');

    socket.once('error', onPreConnectError);
    socket.once(opts.protocol === 'https' ? 'secureConnect' : 'connect', onConnect);
  });
}

/**
 * Probes proxy UDP relay capability cleanly (SOCKS5 UDP_ASSOCIATE + STUN, HTTP/HTTPS MASQUE
 * CONNECT-UDP-BIND). Reuses runtime SSRF validation before transmitting UDP packets.
 */
export async function probeProxyUdp(options: ProbeProxyUdpOptions): Promise<ProxyUdpReachability> {
  const proto = String(options.protocol || 'http').trim().toLowerCase();
  const host = stripHostBrackets(options.host || '');
  const port = Number(options.port);
  const timeoutMs = options.timeoutMs ?? getDefaultProxyUdpTimeoutMs();

  if (proto === 'socks4') {
    return buildUdpReachResult('none', null, null, 'SOCKS4 protocol does not support UDP relay');
  }

  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    return buildUdpReachResult('none', null, null, 'Invalid proxy host or port for UDP probe');
  }

  let connectHost = options.connectHost ? stripHostBrackets(options.connectHost) : '';
  if (!connectHost) {
    try {
      const resolved = await assertSafeProxyTargetRuntime(host, {
        allowPrivateTargets: options.allowPrivateTargets,
        lookupFn: options.lookupFn,
      });
      connectHost = resolved.resolvedIp;
    } catch (err) {
      return buildUdpReachResult(
        proto === 'socks5' ? 'socks5-udp-associate' : proto === 'https' ? 'https-masque-bind' : 'http-masque-bind',
        null,
        null,
        err instanceof Error ? err.message : 'Blocked unsafe proxy target for UDP probe'
      );
    }
  }

  const defaults = getDefaultStunTargets();
  const v4Targets = options.stunTargets?.v4 ?? defaults.v4;
  const v6Targets = options.stunTargets?.v6 ?? defaults.v6;
  const probeIpv6 = Boolean(options.probeIpv6);

  if (proto === 'socks5') {
    const startedAt = Date.now();
    const blockPrivateBndAddr = Boolean(options.enforceBndAddrPublicCheck) || options.allowPrivateTargets !== true;
    const assoc = await establishSocks5UdpAssociate({
      connectHost,
      port,
      username: options.username,
      password: options.password,
      timeoutMs,
      blockPrivateBndAddr,
    });
    if (assoc.error) {
      return buildUdpReachResult('socks5-udp-associate', null, null, assoc.error);
    }

    try {
      const remaining = Math.max(250, timeoutMs - (Date.now() - startedAt));
      const res = await runStunOverSocks5Udp({
        relayHost: assoc.relayHost,
        relayPort: assoc.relayPort,
        v4Targets,
        v6Targets,
        probeIpv6,
        timeoutMs: remaining,
        startedAt,
      });
      return buildUdpReachResult(
        'socks5-udp-associate',
        res.v4Ms,
        res.v6Ms,
        'No STUN UDP response received through SOCKS5 UDP_ASSOCIATE relay'
      );
    } finally {
      try {
        assoc.controlSocket.destroy();
      } catch (err) {
        log.debug('SOCKS5 UDP associate socket cleanup failed', { err });
      }
    }
  }

  if (proto === 'http' || proto === 'https') {
    return probeHttpMasqueBind({
      protocol: proto,
      host,
      connectHost,
      port,
      username: options.username,
      password: options.password,
      v4Target: v4Targets[0],
      v6Target: probeIpv6 ? v6Targets[0] : undefined,
      timeoutMs,
    });
  }

  return buildUdpReachResult('none', null, null, `Unsupported proxy protocol for UDP probe: ${proto}`);
}
