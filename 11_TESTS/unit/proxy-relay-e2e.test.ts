import http from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildProxyHostResolverRule,
  buildProxyLaunchArgs,
  buildSanitizedLaunchArgs,
  resolveProxyRelayPlan,
  sanitizeProxyServerForChrome,
  writeChromeProxyPreferences,
} from '../../02_BROWSER/launcher.js';
import { createSocks5Relay } from '../../02_BROWSER/local-socks-relay.js';
import { createProxyTunnel } from '../../02_BROWSER/proxy-tunnel.js';
import { getDefaultProfileSettings } from '../../10_CONFIG/shared/constants/defaults.js';

interface MockSocks5Handle {
  port: number;
  authAttempts: Array<{ username: string; password: string }>;
  connectRequests: Array<{ atyp: number; host: string; port: number }>;
  close: () => Promise<void>;
}

async function startMockAuthSocks5Server(options: {
  expectedUser: string;
  expectedPass: string;
  domainRewriteHost?: string;
}): Promise<MockSocks5Handle> {
  const authAttempts: Array<{ username: string; password: string }> = [];
  const connectRequests: Array<{ atyp: number; host: string; port: number }> = [];
  const openSockets = new Set<net.Socket>();

  const server = net.createServer((clientSock) => {
    openSockets.add(clientSock);
    clientSock.on('error', () => clientSock.destroy());
    clientSock.on('close', () => openSockets.delete(clientSock));

    let stage: 'GREETING' | 'AUTH' | 'CONNECT' | 'TUNNEL' = 'GREETING';
    let buf = Buffer.alloc(0);

    clientSock.on('data', (chunk) => {
      if (stage === 'TUNNEL') return;
      buf = Buffer.concat([buf, chunk]);

      if (stage === 'GREETING') {
        if (buf.length < 2) return;
        const nMethods = buf[1];
        if (buf.length < 2 + nMethods) return;
        const methods = buf.subarray(2, 2 + nMethods);
        buf = buf.subarray(2 + nMethods);
        if (!methods.includes(0x02)) {
          clientSock.end(Buffer.from([0x05, 0xff]));
          return;
        }
        stage = 'AUTH';
        clientSock.write(Buffer.from([0x05, 0x02]));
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
        authAttempts.push({ username, password });

        if (username !== options.expectedUser || password !== options.expectedPass) {
          clientSock.end(Buffer.from([0x01, 0x01]));
          return;
        }
        stage = 'CONNECT';
        clientSock.write(Buffer.from([0x01, 0x00]));
      }

      if (stage === 'CONNECT') {
        if (buf.length < 5) return;
        const atyp = buf[3];
        let targetHost = '';
        let targetPort = 0;
        let frameLen = 0;

        if (atyp === 0x01) {
          if (buf.length < 10) return;
          targetHost = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`;
          targetPort = buf.readUInt16BE(8);
          frameLen = 10;
        } else if (atyp === 0x03) {
          const dLen = buf[4];
          if (buf.length < 7 + dLen) return;
          targetHost = buf.subarray(5, 5 + dLen).toString('utf8');
          targetPort = buf.readUInt16BE(5 + dLen);
          frameLen = 7 + dLen;
        } else if (atyp === 0x04) {
          if (buf.length < 22) return;
          const groups: string[] = [];
          for (let i = 0; i < 16; i += 2) {
            groups.push(buf.subarray(4, 20).readUInt16BE(i).toString(16));
          }
          targetHost = groups.join(':');
          targetPort = buf.readUInt16BE(20);
          frameLen = 22;
        } else {
          clientSock.end(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          return;
        }

        const trailing = buf.subarray(frameLen);
        buf = Buffer.alloc(0);
        stage = 'TUNNEL';
        connectRequests.push({ atyp, host: targetHost, port: targetPort });

        const dialHost =
          atyp === 0x03 && options.domainRewriteHost ? options.domainRewriteHost : targetHost;
        const upstream = net.connect(targetPort, dialHost, () => {
          openSockets.add(upstream);
          clientSock.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          if (trailing.length > 0) upstream.write(trailing);
          clientSock.pipe(upstream);
          upstream.pipe(clientSock);
        });
        upstream.on('error', () => {
          try {
            clientSock.end(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          } catch {}
        });
        upstream.on('close', () => openSockets.delete(upstream));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  return {
    port,
    authAttempts,
    connectRequests,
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

function socks5HandshakeAndRequest(params: {
  relayPort: number;
  targetHost: string;
  targetPort: number;
  httpPayload: string;
}): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.connect(params.relayPort, '127.0.0.1', () => {
      sock.write(Buffer.from([0x05, 0x01, 0x00]));
    });
    let stage = 0;
    let rx = Buffer.alloc(0);

    sock.on('error', reject);
    sock.on('data', (chunk) => {
      rx = Buffer.concat([rx, chunk]);
      if (stage === 0 && rx.length >= 2) {
        if (rx[0] !== 0x05 || rx[1] !== 0x00) {
          reject(new Error(`Unexpected greeting response: ${rx.toString('hex')}`));
          sock.destroy();
          return;
        }
        rx = Buffer.alloc(0);
        stage = 1;
        const hostBuf = Buffer.from(params.targetHost, 'utf8');
        const portBuf = Buffer.alloc(2);
        portBuf.writeUInt16BE(params.targetPort, 0);
        sock.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]), hostBuf, portBuf]));
      } else if (stage === 1 && rx.length >= 10) {
        if (rx[0] !== 0x05 || rx[1] !== 0x00) {
          reject(new Error(`Unexpected CONNECT response: ${rx.toString('hex')}`));
          sock.destroy();
          return;
        }
        rx = rx.subarray(10);
        stage = 2;
        sock.write(params.httpPayload);
        if (rx.length > 0 && rx.toString('utf8').includes('\r\n\r\n')) {
          resolve(rx.toString('utf8'));
          sock.destroy();
        }
      } else if (stage === 2) {
        const text = rx.toString('utf8');
        if (text.includes('MAHI_PROXY_E2E_200_OK')) {
          sock.destroy();
          resolve(text);
        }
      }
    });
    sock.on('end', () => {
      const text = rx.toString('utf8');
      if (text) resolve(text);
    });
  });
}

describe('End-to-End Proxy Relay & Clean Launch Args Suite', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it('local-socks-relay bridges SOCKS5 domain ATYP=0x03 requests through authenticated upstream SOCKS5 with HTTP 200 OK', async () => {
    const httpTarget = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('MAHI_PROXY_E2E_200_OK');
    });
    await new Promise<void>((resolve) => httpTarget.listen(0, '127.0.0.1', resolve));
    const targetPort = (httpTarget.address() as AddressInfo).port;
    cleanups.push(() => new Promise<void>((resolve) => httpTarget.close(() => resolve())));

    const mockSocks = await startMockAuthSocks5Server({
      expectedUser: 'socks_user',
      expectedPass: 'socks_pass_!@#',
      domainRewriteHost: '127.0.0.1',
    });
    cleanups.push(() => mockSocks.close());

    const relay = await createSocks5Relay({
      upstreamHost: '127.0.0.1',
      upstreamPort: mockSocks.port,
      upstreamProtocol: 'socks5',
      username: 'socks_user',
      password: 'socks_pass_!@#',
      profileId: 'profile-10-socks5',
    });
    cleanups.push(() => relay.close());

    const response = await socks5HandshakeAndRequest({
      relayPort: relay.port,
      targetHost: 'mahi-proxy-check.example',
      targetPort,
      httpPayload: 'GET /health HTTP/1.1\r\nHost: mahi-proxy-check.example\r\nConnection: close\r\n\r\n',
    });

    expect(response).toContain('HTTP/1.1 200 OK');
    expect(response).toContain('MAHI_PROXY_E2E_200_OK');
    expect(mockSocks.authAttempts).toEqual([{ username: 'socks_user', password: 'socks_pass_!@#' }]);
    expect(mockSocks.connectRequests).toContainEqual({
      atyp: 0x03,
      host: 'mahi-proxy-check.example',
      port: targetPort,
    });
  });

  it('createProxyTunnel bridges both HTTP GET and CONNECT 200 OK through authenticated upstream SOCKS5', async () => {
    const httpTarget = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`MAHI_PROXY_E2E_200_OK:${req.url}`);
    });
    await new Promise<void>((resolve) => httpTarget.listen(0, '127.0.0.1', resolve));
    const targetPort = (httpTarget.address() as AddressInfo).port;
    cleanups.push(() => new Promise<void>((resolve) => httpTarget.close(() => resolve())));

    const mockSocks = await startMockAuthSocks5Server({
      expectedUser: 'tunnel_user',
      expectedPass: 'tunnel_pass',
      domainRewriteHost: '127.0.0.1',
    });
    cleanups.push(() => mockSocks.close());

    const tunnel = await createProxyTunnel({
      upstreamHost: '127.0.0.1',
      upstreamPort: mockSocks.port,
      upstreamProtocol: 'socks5',
      username: 'tunnel_user',
      password: 'tunnel_pass',
      profileId: 'profile-http-tunnel',
    });
    cleanups.push(() => tunnel.close());

    // 1. Plain HTTP GET forwarded through http://127.0.0.1:<tunnel.port> -> SOCKS5 upstream
    const getBody = await new Promise<string>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: tunnel.port,
          method: 'GET',
          path: `http://proxy-http-get.example:${targetPort}/ping`,
          headers: { Host: `proxy-http-get.example:${targetPort}` },
        },
        (res) => {
          expect(res.statusCode).toBe(200);
          let body = '';
          res.on('data', (d) => {
            body += d.toString('utf8');
          });
          res.on('end', () => resolve(body));
        }
      );
      req.on('error', reject);
      req.end();
    });
    expect(getBody).toBe('MAHI_PROXY_E2E_200_OK:/ping');

    // 2. HTTP CONNECT through http://127.0.0.1:<tunnel.port> -> SOCKS5 upstream
    const connectBody = await new Promise<string>((resolve, reject) => {
      const sock = net.connect(tunnel.port, '127.0.0.1', () => {
        sock.write(
          `CONNECT proxy-connect.example:${targetPort} HTTP/1.1\r\nHost: proxy-connect.example:${targetPort}\r\n\r\n`
        );
      });
      let acc = '';
      let upgraded = false;
      sock.on('error', reject);
      sock.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        if (!upgraded && text.includes('200 Connection Established')) {
          upgraded = true;
          sock.write('GET /connect-check HTTP/1.1\r\nHost: proxy-connect.example\r\nConnection: close\r\n\r\n');
          return;
        }
        if (upgraded) acc += text;
      });
      sock.on('end', () => resolve(acc));
    });

    expect(connectBody).toContain('HTTP/1.1 200 OK');
    expect(connectBody).toContain('MAHI_PROXY_E2E_200_OK:/connect-check');
    expect(mockSocks.connectRequests).toContainEqual({
      atyp: 0x03,
      host: 'proxy-http-get.example',
      port: targetPort,
    });
    expect(mockSocks.connectRequests).toContainEqual({
      atyp: 0x03,
      host: 'proxy-connect.example',
      port: targetPort,
    });
  });

  it('omits --host-resolver-rules by default, matches relay protocol scheme, and strips credentials from Preferences.proxy', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-proxy-args-'));
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    // 1. --host-resolver-rules is never emitted by default (no unsupported-flag bar or local relay breakage)
    expect(buildProxyHostResolverRule('socks5', '23.27.208.120')).toBeNull();
    expect(buildProxyHostResolverRule('http', '23.27.208.120')).toBeNull();
    expect(buildProxyHostResolverRule('socks5', '23.27.208.120', { forceLegacyFlag: true, usingLocalRelay: true })).toBeNull();

    const baseArgs = buildSanitizedLaunchArgs({
      storageDir: tmpDir,
      settings: getDefaultProfileSettings(),
      mode: 'normal',
    });
    expect(baseArgs.some((a) => a.startsWith('--host-resolver-rules'))).toBe(false);

    // 2. Relay plan routes SOCKS5 -> local SOCKS5 relay, HTTPS/auth HTTP -> HTTP tunnel
    const socksPlan = resolveProxyRelayPlan({
      protocol: 'SOCKS5',
      host: '23.27.208.120',
      port: 5830,
      username: 'u',
      password: 'p',
    });
    expect(socksPlan?.relayKind).toBe('socks5-relay');
    expect(socksPlan?.protocol).toBe('socks5');

    const unauthSocksPlan = resolveProxyRelayPlan({
      protocol: 'socks5',
      host: '23.27.208.120',
      port: 5830,
    });
    expect(unauthSocksPlan?.relayKind).toBe('socks5-relay');

    const httpAuthPlan = resolveProxyRelayPlan({
      protocol: 'http',
      host: '23.27.208.120',
      port: 8080,
      username: 'u',
    });
    expect(httpAuthPlan?.relayKind).toBe('http-tunnel');

    const httpsPlan = resolveProxyRelayPlan({
      protocol: 'https',
      host: '23.27.208.120',
      port: 8443,
    });
    expect(httpsPlan?.relayKind).toBe('http-tunnel');

    const directHttpPlan = resolveProxyRelayPlan({
      protocol: 'http',
      host: '23.27.208.120',
      port: 8080,
    });
    expect(directHttpPlan?.relayKind).toBe('direct');

    // 3. Proxy args and Default/Preferences.proxy strip credentials and emit zero --host-resolver-rules
    expect(sanitizeProxyServerForChrome('socks5://user:pass@127.0.0.1:41000')).toBe('socks5://127.0.0.1:41000');
    const proxyArgs = buildProxyLaunchArgs('socks5://127.0.0.1:41000');
    expect(proxyArgs).toEqual(['--proxy-server=socks5://127.0.0.1:41000', '--proxy-bypass-list=<-loopback>']);
    expect(proxyArgs.some((a) => a.startsWith('--host-resolver-rules'))).toBe(false);

    writeChromeProxyPreferences(tmpDir, {
      mode: 'fixed_servers',
      server: 'socks5://user:pass@127.0.0.1:41000',
      bypassList: '<-loopback>',
    });
    const prefs = JSON.parse(fs.readFileSync(path.join(tmpDir, 'Default', 'Preferences'), 'utf8'));
    expect(prefs.proxy).toEqual({
      mode: 'fixed_servers',
      server: 'socks5://127.0.0.1:41000',
      bypass_list: '<-loopback>',
    });
  });
});
