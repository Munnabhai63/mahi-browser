import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parseProxyString } from '../../01_UI/components/profiles/profile-proxy-utils.js';
import { parseProxyInput } from '../../01_UI/utils/phase1-ui-helpers.js';
import {
  buildProxyLaunchArgs,
  resolveProxyRelayPlan,
  writeChromeProxyPreferences,
} from '../../02_BROWSER/launcher.js';
import { createSocks5Relay } from '../../02_BROWSER/local-socks-relay.js';
import { createProxyTunnel } from '../../02_BROWSER/proxy-tunnel.js';
import {
  getDecryptedProxyCredentials,
  parseAndCreateProxy,
  parseUniversalProxyString as serviceParseProxy,
} from '../../02_BROWSER/services/proxy-service.js';
import { testProxy } from '../../02_BROWSER/services/proxy-test-service.js';
import { closeDatabase, initSqlEngine, setCustomDatabasePath } from '../../06_DATABASE/connection.js';
import { initializeDatabase } from '../../06_DATABASE/schema.js';
import { parseUniversalProxyString } from '../../10_CONFIG/shared/utils/proxy-parser.js';

function createSelfSignedCert(): { key: string; cert: string } {
  const derLen = (n: number): Buffer => {
    if (n < 128) return Buffer.from([n]);
    const bytes: number[] = [];
    let v = n;
    while (v > 0) {
      bytes.unshift(v & 0xff);
      v >>= 8;
    }
    return Buffer.from([0x80 | bytes.length, ...bytes]);
  };
  const derTag = (tag: number, buf: Buffer): Buffer => Buffer.concat([Buffer.from([tag]), derLen(buf.length), buf]);
  const derSeq = (...items: Buffer[]): Buffer => derTag(0x30, Buffer.concat(items));
  const derSet = (...items: Buffer[]): Buffer => derTag(0x31, Buffer.concat(items));
  const derOid = (bytes: number[]): Buffer => derTag(0x06, Buffer.from(bytes));
  const derUtf8 = (s: string): Buffer => derTag(0x0c, Buffer.from(s, 'utf8'));
  const derTime = (s: string): Buffer => derTag(0x17, Buffer.from(s, 'ascii'));
  const derBitStr = (b: Buffer): Buffer => derTag(0x03, Buffer.concat([Buffer.from([0]), b]));
  const derInt = (b: Buffer): Buffer => derTag(0x02, b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);

  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  const sha256Rsa = derSeq(derOid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]), Buffer.from([0x05, 0x00]));
  const cn = derSeq(derSet(derSeq(derOid([0x55, 0x04, 0x03]), derUtf8('127.0.0.1'))));
  const validity = derSeq(derTime('250101000000Z'), derTime('350101000000Z'));
  const tbs = derSeq(
    derTag(0xa0, derInt(Buffer.from([2]))),
    derInt(Buffer.from([1])),
    sha256Rsa,
    cn,
    validity,
    cn,
    spki
  );
  const sig = crypto.sign('sha256', tbs, privateKey);
  const certDer = derSeq(tbs, sha256Rsa, derBitStr(sig));
  const b64Lines = certDer.toString('base64').match(/.{1,64}/g)?.join('\n') || '';
  const certPem = `-----BEGIN CERTIFICATE-----\n${b64Lines}\n-----END CERTIFICATE-----\n`;
  return { key: keyPem, cert: certPem };
}

async function startMockHttpOrHttpsProxy(options: {
  useTls: boolean;
  expectedAuth?: { username: string; password: string };
  rewriteTargetPort: number;
  responseTag: string;
}): Promise<{ port: number; close: () => Promise<void> }> {
  const expectedHeader = options.expectedAuth
    ? `Basic ${Buffer.from(`${options.expectedAuth.username}:${options.expectedAuth.password}`).toString('base64')}`
    : null;
  const openSockets = new Set<net.Socket>();

  const handleHttpRequest = (req: http.IncomingMessage, res: http.ServerResponse) => {
    if (expectedHeader && req.headers['proxy-authorization'] !== expectedHeader) {
      res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="MockProxy"' });
      res.end('Proxy Authentication Required');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(`${options.responseTag}:GET:${req.url}`);
  };

  const handleConnect = (req: http.IncomingMessage, clientSocket: net.Socket, head: Buffer) => {
    openSockets.add(clientSocket);
    clientSocket.on('error', () => clientSocket.destroy());
    clientSocket.on('close', () => openSockets.delete(clientSocket));

    if (expectedHeader && req.headers['proxy-authorization'] !== expectedHeader) {
      clientSocket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="MockProxy"\r\n\r\n');
      return;
    }
    const upstream = net.connect(options.rewriteTargetPort, '127.0.0.1', () => {
      openSockets.add(upstream);
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) upstream.write(head);
      clientSocket.pipe(upstream);
      upstream.pipe(clientSocket);
    });
    upstream.on('error', () => clientSocket.destroy());
    upstream.on('close', () => openSockets.delete(upstream));
  };

  let server: http.Server | tls.Server;
  if (options.useTls) {
    const creds = createSelfSignedCert();
    const rawHttp = http.createServer(handleHttpRequest);
    rawHttp.on('connect', (req, sock, head) => handleConnect(req, sock as net.Socket, head));
    server = tls.createServer({ key: creds.key, cert: creds.cert }, (tlsSock) => {
      tlsSock.on('error', () => tlsSock.destroy());
      rawHttp.emit('connection', tlsSock);
    });
  } else {
    const httpSrv = http.createServer(handleHttpRequest);
    httpSrv.on('connect', (req, sock, head) => handleConnect(req, sock as net.Socket, head));
    server = httpSrv;
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    close: async () => {
      for (const s of openSockets) {
        try {
          s.destroy();
        } catch {}
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function startMockSocks4Server(options: {
  rewriteTargetPort: number;
  expectedUserId?: string;
}): Promise<{ port: number; observedUsers: string[]; observedTargets: string[]; close: () => Promise<void> }> {
  const observedUsers: string[] = [];
  const observedTargets: string[] = [];
  const openSockets = new Set<net.Socket>();

  const server = net.createServer((sock) => {
    openSockets.add(sock);
    sock.on('error', () => sock.destroy());
    sock.on('close', () => openSockets.delete(sock));

    let buf: Buffer = Buffer.alloc(0);
    let connected = false;
    sock.on('data', (chunk) => {
      if (connected) return;
      buf = Buffer.concat([buf, chunk]);
      if (buf.length < 9) return;
      if (buf[0] !== 0x04 || buf[1] !== 0x01) {
        sock.end(Buffer.from([0x00, 0x5b, 0, 0, 0, 0, 0, 0]));
        return;
      }
      const userNull = buf.indexOf(0x00, 8);
      if (userNull === -1) return;
      const userId = buf.subarray(8, userNull).toString('utf8');
      const isSocks4a = buf[4] === 0 && buf[5] === 0 && buf[6] === 0 && buf[7] !== 0;
      let target = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`;
      let headerEnd = userNull + 1;
      if (isSocks4a) {
        const hostNull = buf.indexOf(0x00, headerEnd);
        if (hostNull === -1) return;
        target = buf.subarray(headerEnd, hostNull).toString('utf8');
        headerEnd = hostNull + 1;
      }

      if (options.expectedUserId !== undefined && userId !== options.expectedUserId) {
        sock.end(Buffer.from([0x00, 0x5b, 0, 0, 0, 0, 0, 0]));
        return;
      }

      connected = true;
      observedUsers.push(userId);
      observedTargets.push(target);
      const trailing = buf.subarray(headerEnd);
      const upstream = net.connect(options.rewriteTargetPort, '127.0.0.1', () => {
        openSockets.add(upstream);
        sock.write(Buffer.from([0x00, 0x5a, 0, 0, 127, 0, 0, 1]));
        if (trailing.length > 0) upstream.write(trailing);
        sock.pipe(upstream);
        upstream.pipe(sock);
      });
      upstream.on('error', () => sock.destroy());
      upstream.on('close', () => openSockets.delete(upstream));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    observedUsers,
    observedTargets,
    close: async () => {
      for (const s of openSockets) {
        try {
          s.destroy();
        } catch {}
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function startMockSocks5Server(options: {
  rewriteTargetPort: number;
  expectedAuth?: { username: string; password: string };
}): Promise<{ port: number; observedAuth: Array<{ username: string; password: string }>; close: () => Promise<void> }> {
  const observedAuth: Array<{ username: string; password: string }> = [];
  const openSockets = new Set<net.Socket>();

  const server = net.createServer((sock) => {
    openSockets.add(sock);
    sock.on('error', () => sock.destroy());
    sock.on('close', () => openSockets.delete(sock));

    let stage: 'GREETING' | 'AUTH' | 'CONNECT' | 'TUNNEL' = 'GREETING';
    let buf: Buffer = Buffer.alloc(0);

    sock.on('data', (chunk) => {
      if (stage === 'TUNNEL') return;
      buf = Buffer.concat([buf, chunk]);

      if (stage === 'GREETING') {
        if (buf.length < 2) return;
        const ver = buf[0];
        const n = buf[1];
        if (ver !== 0x05) {
          sock.destroy();
          return;
        }
        if (buf.length < 2 + n) return;
        const methods = buf.subarray(2, 2 + n);
        buf = buf.subarray(2 + n);
        if (options.expectedAuth) {
          if (!methods.includes(0x02)) {
            sock.end(Buffer.from([0x05, 0xff]));
            return;
          }
          stage = 'AUTH';
          sock.write(Buffer.from([0x05, 0x02]));
        } else {
          if (!methods.includes(0x00)) {
            sock.end(Buffer.from([0x05, 0xff]));
            return;
          }
          stage = 'CONNECT';
          sock.write(Buffer.from([0x05, 0x00]));
        }
      }

      if (stage === 'AUTH') {
        if (buf.length < 2) return;
        const uLen = buf[1];
        if (buf.length < 3 + uLen) return;
        const pLen = buf[2 + uLen];
        if (buf.length < 3 + uLen + pLen) return;
        const username = buf.subarray(2, 2 + uLen).toString('utf8');
        const password = buf.subarray(3 + uLen, 3 + uLen + pLen).toString('utf8');
        buf = buf.subarray(3 + uLen + pLen);
        observedAuth.push({ username, password });
        if (options.expectedAuth && (username !== options.expectedAuth.username || password !== options.expectedAuth.password)) {
          sock.end(Buffer.from([0x01, 0x01]));
          return;
        }
        stage = 'CONNECT';
        sock.write(Buffer.from([0x01, 0x00]));
      }

      if (stage === 'CONNECT') {
        if (buf.length < 5) return;
        const atyp = buf[3];
        let frameLen = 0;
        if (atyp === 0x01) {
          if (buf.length < 10) return;
          frameLen = 10;
        } else if (atyp === 0x03) {
          const dLen = buf[4];
          if (buf.length < 7 + dLen) return;
          frameLen = 7 + dLen;
        } else if (atyp === 0x04) {
          if (buf.length < 22) return;
          frameLen = 22;
        } else {
          sock.destroy();
          return;
        }
        const trailing = buf.subarray(frameLen);
        buf = Buffer.alloc(0);
        stage = 'TUNNEL';
        const upstream = net.connect(options.rewriteTargetPort, '127.0.0.1', () => {
          openSockets.add(upstream);
          sock.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          if (trailing.length > 0) upstream.write(trailing);
          sock.pipe(upstream);
          upstream.pipe(sock);
        });
        upstream.on('error', () => sock.destroy());
        upstream.on('close', () => openSockets.delete(upstream));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    observedAuth,
    close: async () => {
      for (const s of openSockets) {
        try {
          s.destroy();
        } catch {}
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function connectHttpTunnelRequest(tunnelPort: number, pathUrl: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: tunnelPort, method: 'GET', path: pathUrl, headers: { Host: new URL(pathUrl).host } },
      (res) => {
        let data = `STATUS:${res.statusCode}:`;
        res.on('data', (c) => {
          data += c.toString('utf8');
        });
        res.on('end', () => resolve(data));
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function connectHttpConnectTunnel(tunnelPort: number, targetAuthority: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(tunnelPort, '127.0.0.1', () => {
      sock.write(`CONNECT ${targetAuthority} HTTP/1.1\r\nHost: ${targetAuthority}\r\n\r\n`);
    });
    let upgraded = false;
    let body = '';
    sock.on('error', reject);
    sock.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      if (!upgraded && text.includes('200 Connection Established')) {
        upgraded = true;
        sock.write(`GET /connect HTTP/1.1\r\nHost: ${targetAuthority}\r\nConnection: close\r\n\r\n`);
        return;
      }
      if (upgraded) body += text;
    });
    sock.on('end', () => resolve(body));
  });
}

function connectSocks5RelayRequest(relayPort: number, targetHost: string, targetPort: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(relayPort, '127.0.0.1', () => {
      sock.write(Buffer.from([0x05, 0x01, 0x00]));
    });
    let stage = 0;
    let rx: Buffer = Buffer.alloc(0);
    sock.on('error', reject);
    sock.on('data', (chunk) => {
      rx = Buffer.concat([rx, chunk]);
      if (stage === 0 && rx.length >= 2) {
        expect(rx[0]).toBe(0x05);
        expect(rx[1]).toBe(0x00);
        rx = Buffer.alloc(0);
        stage = 1;
        const hBuf = Buffer.from(targetHost, 'utf8');
        const pBuf = Buffer.alloc(2);
        pBuf.writeUInt16BE(targetPort, 0);
        sock.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hBuf.length]), hBuf, pBuf]));
      } else if (stage === 1 && rx.length >= 10) {
        expect(rx[0]).toBe(0x05);
        expect(rx[1]).toBe(0x00);
        rx = rx.subarray(10);
        stage = 2;
        sock.write(`GET /socks HTTP/1.1\r\nHost: ${targetHost}\r\nConnection: close\r\n\r\n`);
      } else if (stage === 2) {
        const txt = rx.toString('utf8');
        if (txt.includes('ALL_PROTO_TARGET_OK')) {
          sock.destroy();
          resolve(txt);
        }
      }
    });
    sock.on('end', () => resolve(rx.toString('utf8')));
  });
}

describe('Universal Smart Proxy Parser, Auto-Detection & All-Protocol Suite', () => {
  let tempRoot: string;
  let prevSelfSigned: string | undefined;
  const cleanups: Array<() => Promise<void> | void> = [];

  beforeAll(async () => {
    prevSelfSigned = process.env.MAHI_ALLOW_SELF_SIGNED_PROXY;
    process.env.MAHI_ALLOW_SELF_SIGNED_PROXY = '1';
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-all-proto-'));
    setCustomDatabasePath(path.join(tempRoot, 'proxy-suite.sqlite'));
    await initSqlEngine();
    await initializeDatabase();
  });

  afterAll(() => {
    closeDatabase();
    if (prevSelfSigned === undefined) delete process.env.MAHI_ALLOW_SELF_SIGNED_PROXY;
    else process.env.MAHI_ALLOW_SELF_SIGNED_PROXY = prevSelfSigned;
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {}
  });

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it('parses all common proxy string formats via single-source parser and UI/service delegates', () => {
    // 1. host:port
    expect(parseUniversalProxyString('23.27.208.120:5830')).toEqual({
      protocol: 'http',
      protocolExplicit: false,
      host: '23.27.208.120',
      port: 5830,
    });

    // 2. host:port:username:password (including : and @ inside password)
    expect(parseUniversalProxyString('23.27.208.120:5830:alice:pa:ss:123')).toEqual({
      protocol: 'http',
      protocolExplicit: false,
      host: '23.27.208.120',
      port: 5830,
      username: 'alice',
      password: 'pa:ss:123',
    });
    expect(parseUniversalProxyString('23.27.208.120:5830:alice:p@ssword')).toEqual({
      protocol: 'http',
      protocolExplicit: false,
      host: '23.27.208.120',
      port: 5830,
      username: 'alice',
      password: 'p@ssword',
    });

    // 3. username:password@host:port (including @ in password and %40)
    expect(parseUniversalProxyString('alice:p@ss@23.27.208.120:5830')).toEqual({
      protocol: 'http',
      protocolExplicit: false,
      host: '23.27.208.120',
      port: 5830,
      username: 'alice',
      password: 'p@ss',
    });
    expect(parseUniversalProxyString('socks5://user:p%40ssword@10.0.0.1:1080')).toEqual({
      protocol: 'socks5',
      protocolExplicit: true,
      host: '10.0.0.1',
      port: 1080,
      username: 'user',
      password: 'p@ssword',
    });
    expect(parseProxyInput('socks5://user:p%40ssword@10.0.0.1:1080')).toEqual({
      protocol: 'socks5',
      host: '10.0.0.1',
      port: 1080,
      username: 'user',
      password: 'p@ssword',
    });

    // 4. host:port@username:password
    expect(parseUniversalProxyString('23.27.208.120:5830@alice:mypass:extra')).toEqual({
      protocol: 'http',
      protocolExplicit: false,
      host: '23.27.208.120',
      port: 5830,
      username: 'alice',
      password: 'mypass:extra',
    });
    expect(parseUniversalProxyString('23.27.208.120:5830@alice:1234')).toEqual({
      protocol: 'http',
      protocolExplicit: false,
      host: '23.27.208.120',
      port: 5830,
      username: 'alice',
      password: '1234',
    });

    // 5. username:password:host:port (including numeric password and : / @ in password)
    expect(parseUniversalProxyString('alice:mypass:23.27.208.120:5830')).toEqual({
      protocol: 'http',
      protocolExplicit: false,
      host: '23.27.208.120',
      port: 5830,
      username: 'alice',
      password: 'mypass',
    });
    expect(parseUniversalProxyString('alice:1234:23.27.208.120:5830')).toEqual({
      protocol: 'http',
      protocolExplicit: false,
      host: '23.27.208.120',
      port: 5830,
      username: 'alice',
      password: '1234',
    });
    expect(parseUniversalProxyString('alice:pa:ss:23.27.208.120:5830')).toEqual({
      protocol: 'http',
      protocolExplicit: false,
      host: '23.27.208.120',
      port: 5830,
      username: 'alice',
      password: 'pa:ss',
    });

    // 6. Full URI schemes + whitespace/quotes/trailing slash
    expect(parseProxyString(' "socks5h://u1:p1@proxy.example.net:1080/" ')).toEqual({
      protocol: 'socks5',
      protocolExplicit: true,
      host: 'proxy.example.net',
      port: 1080,
      username: 'u1',
      password: 'p1',
    });
    expect(parseUniversalProxyString('https://secure.proxy.net:8443///')).toEqual({
      protocol: 'https',
      protocolExplicit: true,
      host: 'secure.proxy.net',
      port: 8443,
    });
    expect(parseUniversalProxyString('socks4://203.0.113.15:4145')).toEqual({
      protocol: 'socks4',
      protocolExplicit: true,
      host: '203.0.113.15',
      port: 4145,
    });

    // 7. Delimiters: space, tab, semicolon, pipe + host:port user:pass
    for (const sample of [
      '23.27.208.120 5830 usr pwd',
      '23.27.208.120\t5830\tusr\tpwd',
      '23.27.208.120;5830;usr;pwd',
      '23.27.208.120|5830|usr|pwd',
      '23.27.208.120:5830 usr:pwd',
      'usr pwd 23.27.208.120 5830',
    ]) {
      const parsed = parseUniversalProxyString(sample);
      expect(parsed).toMatchObject({ host: '23.27.208.120', port: 5830, username: 'usr', password: 'pwd' });
    }

    // 8. Bracketed IPv6
    expect(parseUniversalProxyString('[2001:db8::1]:8080')).toEqual({
      protocol: 'http',
      protocolExplicit: false,
      host: '2001:db8::1',
      port: 8080,
    });
    expect(parseUniversalProxyString('socks5://v6u:v6p@[2001:db8::1]:1080')).toEqual({
      protocol: 'socks5',
      protocolExplicit: true,
      host: '2001:db8::1',
      port: 1080,
      username: 'v6u',
      password: 'v6p',
    });
    expect(parseUniversalProxyString('[2001:db8::1]:8080:v6u:v6p')).toEqual({
      protocol: 'http',
      protocolExplicit: false,
      host: '2001:db8::1',
      port: 8080,
      username: 'v6u',
      password: 'v6p',
    });

    // 9. Single source parity + invalid rejections
    const svc = serviceParseProxy('23.27.208.120:5830:alice:secret');
    expect(svc).toMatchObject({ protocol: 'http', protocolExplicit: false, host: '23.27.208.120', port: 5830 });
    expect(parseUniversalProxyString('')).toBeNull();
    expect(parseUniversalProxyString('line1:80\nline2:81')).toBeNull();
    expect(parseUniversalProxyString('1.2.3.4:0')).toBeNull();
    expect(parseUniversalProxyString('1.2.3.4:65536')).toBeNull();
    expect(parseUniversalProxyString('1.2.3.4:80abc')).toBeNull();
  });

  it('auto-detects working protocol in HTTP -> SOCKS5 -> HTTPS -> SOCKS4 order and persists via parseAndCreateProxy', async () => {
    const echoTarget = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ALL_PROTO_TARGET_OK');
    });
    await new Promise<void>((r) => echoTarget.listen(0, '127.0.0.1', r));
    const targetPort = (echoTarget.address() as AddressInfo).port;
    cleanups.push(() => new Promise<void>((r) => echoTarget.close(() => r())));

    const socks5Srv = await startMockSocks5Server({
      rewriteTargetPort: targetPort,
      expectedAuth: { username: 's5u', password: 's5p' },
    });
    cleanups.push(() => socks5Srv.close());

    const httpsSrv = await startMockHttpOrHttpsProxy({
      useTls: true,
      expectedAuth: { username: 'htsu', password: 'htsp' },
      rewriteTargetPort: targetPort,
      responseTag: 'HTTPS_PROXY',
    });
    cleanups.push(() => httpsSrv.close());

    const socks4Srv = await startMockSocks4Server({
      rewriteTargetPort: targetPort,
      expectedUserId: 's4u',
    });
    cleanups.push(() => socks4Srv.close());

    const probeOpts = {
      allowPrivateTargets: true,
      probeTimeoutMs: 1200,
      probeTarget: { host: 'local.test', port: targetPort, useTls: false, resolveGeo: false },
    };

    // Omitted scheme defaults to http, auto-detects socks5
    const s5Res = await testProxy(
      { host: '127.0.0.1', port: socks5Srv.port, protocol: 'http', username: 's5u', password: 's5p', autoDetectProtocol: true },
      probeOpts
    );
    expect(s5Res.success).toBe(true);
    expect(s5Res.detectedProtocol).toBe('socks5');

    // Omitted scheme auto-detects https
    const httpsRes = await testProxy(
      { host: '127.0.0.1', port: httpsSrv.port, protocol: 'http', username: 'htsu', password: 'htsp', autoDetectProtocol: true },
      probeOpts
    );
    expect(httpsRes.success).toBe(true);
    expect(httpsRes.detectedProtocol).toBe('https');

    // Omitted scheme auto-detects socks4
    const s4Res = await testProxy(
      { host: '127.0.0.1', port: socks4Srv.port, protocol: 'http', username: 's4u', autoDetectProtocol: true },
      probeOpts
    );
    expect(s4Res.success).toBe(true);
    expect(s4Res.detectedProtocol).toBe('socks4');

    // parseAndCreateProxy without protocol saves resolved protocol ('socks5') and encrypted password
    const created = await parseAndCreateProxy(`127.0.0.1:${socks5Srv.port}:s5u:s5p`, undefined, probeOpts);
    expect(created.testResult.success).toBe(true);
    expect(created.testResult.detectedProtocol).toBe('socks5');
    expect(created.proxy.protocol).toBe('socks5');
    expect(created.proxy.status).toBe('CONNECTED');
    expect(getDecryptedProxyCredentials(created.proxy.id)).toEqual({ username: 's5u', password: 's5p' });
  });

  it('bridges all 4 protocols (HTTP, HTTPS, SOCKS4, SOCKS5) with and without auth and emits zero --host-resolver-rules', async () => {
    const httpTarget = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ALL_PROTO_TARGET_OK');
    });
    await new Promise<void>((r) => httpTarget.listen(0, '127.0.0.1', r));
    const targetPort = (httpTarget.address() as AddressInfo).port;
    cleanups.push(() => new Promise<void>((r) => httpTarget.close(() => r())));

    // 1. Authenticated HTTP proxy via createProxyTunnel (GET + CONNECT)
    const httpAuthSrv = await startMockHttpOrHttpsProxy({
      useTls: false,
      expectedAuth: { username: 'hu', password: 'hp' },
      rewriteTargetPort: targetPort,
      responseTag: 'HTTP_PROXY',
    });
    cleanups.push(() => httpAuthSrv.close());
    const httpTunnel = await createProxyTunnel({
      upstreamHost: '127.0.0.1',
      upstreamPort: httpAuthSrv.port,
      upstreamProtocol: 'http',
      username: 'hu',
      password: 'hp',
      profileId: 'p-http-auth',
    });
    cleanups.push(() => httpTunnel.close());
    expect(await connectHttpTunnelRequest(httpTunnel.port, `http://http.test:${targetPort}/ok`)).toBe(
      `STATUS:200:HTTP_PROXY:GET:http://http.test:${targetPort}/ok`
    );
    expect(await connectHttpConnectTunnel(httpTunnel.port, `http.test:${targetPort}`)).toContain('ALL_PROTO_TARGET_OK');

    // 2. Unauthenticated & Authenticated HTTPS proxy via createProxyTunnel (GET + CONNECT)
    for (const auth of [undefined, { username: 'tsu', password: 'tsp' }]) {
      const httpsSrv = await startMockHttpOrHttpsProxy({
        useTls: true,
        expectedAuth: auth,
        rewriteTargetPort: targetPort,
        responseTag: 'HTTPS_PROXY',
      });
      cleanups.push(() => httpsSrv.close());
      const tlsTunnel = await createProxyTunnel({
        upstreamHost: '127.0.0.1',
        upstreamPort: httpsSrv.port,
        upstreamProtocol: 'https',
        username: auth?.username,
        password: auth?.password,
        profileId: auth ? 'p-https-auth' : 'p-https-noauth',
      });
      cleanups.push(() => tlsTunnel.close());
      expect(await connectHttpTunnelRequest(tlsTunnel.port, `http://https.test:${targetPort}/ok`)).toBe(
        `STATUS:200:HTTPS_PROXY:GET:http://https.test:${targetPort}/ok`
      );
      expect(await connectHttpConnectTunnel(tlsTunnel.port, `https.test:${targetPort}`)).toContain('ALL_PROTO_TARGET_OK');
    }

    // 3. Unauthenticated & Username-Auth SOCKS4 proxy via createSocks5Relay
    for (const user of [undefined, 'socks4_user']) {
      const socks4Srv = await startMockSocks4Server({
        rewriteTargetPort: targetPort,
        expectedUserId: user ?? '',
      });
      cleanups.push(() => socks4Srv.close());
      const s4Relay = await createSocks5Relay({
        upstreamHost: '127.0.0.1',
        upstreamPort: socks4Srv.port,
        upstreamProtocol: 'socks4',
        username: user,
        profileId: user ? 'p-s4-auth' : 'p-s4-noauth',
      });
      cleanups.push(() => s4Relay.close());
      const body = await connectSocks5RelayRequest(s4Relay.port, 'socks4.test', targetPort);
      expect(body).toContain('ALL_PROTO_TARGET_OK');
      expect(socks4Srv.observedTargets).toContain('socks4.test');
    }

    // 4. Unauthenticated & RFC 1929 Authenticated SOCKS5 proxy via createSocks5Relay
    for (const auth of [undefined, { username: 's5u', password: 's5p' }]) {
      const socks5Srv = await startMockSocks5Server({
        rewriteTargetPort: targetPort,
        expectedAuth: auth,
      });
      cleanups.push(() => socks5Srv.close());
      const s5Relay = await createSocks5Relay({
        upstreamHost: '127.0.0.1',
        upstreamPort: socks5Srv.port,
        upstreamProtocol: 'socks5',
        username: auth?.username,
        password: auth?.password,
        profileId: auth ? 'p-s5-auth' : 'p-s5-noauth',
      });
      cleanups.push(() => s5Relay.close());
      const body = await connectSocks5RelayRequest(s5Relay.port, 'socks5.test', targetPort);
      expect(body).toContain('ALL_PROTO_TARGET_OK');
      if (auth) expect(socks5Srv.observedAuth).toEqual([auth]);
    }

    // 5. Launch args & Preferences.proxy plan check for all 4 protocols + IPv6 (zero --host-resolver-rules)
    expect(resolveProxyRelayPlan({ protocol: 'http', host: '2001:db8::1', port: 8080 })?.relayKind).toBe('direct');
    expect(resolveProxyRelayPlan({ protocol: 'http', host: '1.2.3.4', port: 8080, username: 'u' })?.relayKind).toBe('http-tunnel');
    expect(resolveProxyRelayPlan({ protocol: 'https', host: '1.2.3.4', port: 8443 })?.relayKind).toBe('http-tunnel');
    expect(resolveProxyRelayPlan({ protocol: 'socks4', host: '1.2.3.4', port: 4145 })?.relayKind).toBe('socks5-relay');
    expect(resolveProxyRelayPlan({ protocol: 'socks5', host: '1.2.3.4', port: 1080 })?.relayKind).toBe('socks5-relay');

    const prefsDir = fs.mkdtempSync(path.join(tempRoot, 'prefs-'));
    writeChromeProxyPreferences(prefsDir, { mode: 'fixed_servers', server: 'http://[2001:db8::1]:8080' });
    const args = buildProxyLaunchArgs('http://[2001:db8::1]:8080');
    expect(args).toEqual(['--proxy-server=http://[2001:db8::1]:8080', '--proxy-bypass-list=<-loopback>']);
    expect(args.some((a) => a.startsWith('--host-resolver-rules'))).toBe(false);
  });
});
