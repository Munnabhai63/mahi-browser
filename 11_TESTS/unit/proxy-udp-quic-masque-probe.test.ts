import crypto from 'node:crypto';
import dgram from 'node:dgram';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import tls from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildSanitizedLaunchArgs,
  resolveProxyUdpLaunchDecision,
} from '../../02_BROWSER/launcher.js';
import { testProxy } from '../../02_BROWSER/services/proxy-test-service.js';
import {
  buildMasqueBindRequest,
  CAPSULE_DATAGRAM,
  COMPRESSION_ACK,
  COMPRESSION_ASSIGN,
  COMPRESSION_CLOSE,
  decodeCapsules,
  encodeAssignCapsule,
  encodeCapsule,
  encodeDatagramCapsule,
  getVarint,
  probeProxyUdp,
  putVarint,
  validateMasqueBindOpened,
} from '../../02_BROWSER/services/proxy-udp-probe.js';
import { getDefaultProfileSettings } from '../../10_CONFIG/shared/constants/defaults.js';
import { getDefaultStunTargets } from '../../10_CONFIG/shared/network-endpoints.js';

const STUN_MAGIC = Buffer.from([0x21, 0x12, 0xa4, 0x42]);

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

function buildStunSuccessResponse(txn: Buffer): Buffer {
  return Buffer.concat([Buffer.from([0x01, 0x01, 0x00, 0x00]), STUN_MAGIC, txn]);
}

function trackAndCloseServer(srv: net.Server | http.Server | tls.Server): () => Promise<void> {
  const sockets = new Set<net.Socket>();
  srv.on('connection', (sock) => {
    sockets.add(sock);
    sock.on('error', () => {
      try {
        sock.destroy();
      } catch {}
    });
    sock.on('close', () => sockets.delete(sock));
  });

  return async () => {
    for (const sock of sockets) {
      try {
        sock.destroy();
      } catch {}
    }
    if ('closeAllConnections' in srv && typeof srv.closeAllConnections === 'function') {
      srv.closeAllConnections();
    }
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  };
}

describe('Task #1 (ShardBrowser Priority #1): Proxy UDP / QUIC / STUN + MASQUE Probe', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    delete process.env.MAHI_STUN_TARGETS_V4;
    delete process.env.MAHI_STUN_TARGETS_V6;
    delete process.env.MAHI_ALLOW_SELF_SIGNED_PROXY;
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
  });

  it('resolves configurable STUN endpoints from env without hardcoded lock-in', () => {
    const defaults = getDefaultStunTargets();
    expect(defaults.v4.length).toBeGreaterThanOrEqual(2);
    expect(defaults.v6.length).toBeGreaterThanOrEqual(2);

    process.env.MAHI_STUN_TARGETS_V4 = '198.51.100.10:3478, 203.0.113.20:19302';
    process.env.MAHI_STUN_TARGETS_V6 = '[2001:db8::1]:3478';
    const custom = getDefaultStunTargets();
    expect(custom.v4).toEqual([
      { host: '198.51.100.10', port: 3478, family: 4 },
      { host: '203.0.113.20', port: 19302, family: 4 },
    ]);
    expect(custom.v6).toEqual([{ host: '2001:db8::1', port: 3478, family: 6 }]);
  });

  it('encodes & decodes RFC 9297 QUIC varints and MASQUE capsules cleanly', () => {
    for (const val of [0, 17, 63, 64, 16383, 16384, 1048576]) {
      const enc = putVarint(val);
      const dec = getVarint(enc, 0);
      expect(dec).toEqual([val, enc.length]);
    }

    const assign = encodeAssignCapsule(2, '192.0.2.10', 3478);
    const assignV6 = encodeAssignCapsule(4, '2001:4860:4864:5:8000::1', 19302);
    const dg = encodeDatagramCapsule(2, Buffer.from('hello-stun'));
    const unknown = encodeCapsule(0x3f, Buffer.from([0xaa, 0xbb]));
    const stream = Buffer.concat([assign, assignV6, unknown, dg]);
    const parsed = decodeCapsules(stream);

    expect(parsed.rest.length).toBe(0);
    expect(parsed.capsules.map((c) => c.kind)).toEqual([
      COMPRESSION_ASSIGN,
      COMPRESSION_ASSIGN,
      0x3f,
      CAPSULE_DATAGRAM,
    ]);
    expect(parsed.capsules[0].ctx).toBe(2);
    expect(parsed.capsules[1].ctx).toBe(4);
    expect(parsed.capsules[1].body[0]).toBe(6); // IPv6 indicator
    expect(parsed.capsules[3].ctx).toBe(2);
    expect(parsed.capsules[3].body.toString()).toBe('hello-stun');
    expect(() => encodeAssignCapsule(2, 'not-an-ip.example', 3478)).toThrow(/IP literal/i);

    expect(() =>
      validateMasqueBindOpened({ status: 101, headers: new Map([['upgrade', ['connect-udp']]]) })
    ).toThrow(/Connect-UDP-Bind/i);
    expect(
      validateMasqueBindOpened({
        status: 101,
        headers: new Map([
          ['connect-udp-bind', ['?1']],
          ['proxy-public-address', ['"198.51.100.44:55123"']],
        ]),
      })
    ).toBe('198.51.100.44:55123');
    expect(buildMasqueBindRequest({ host: '198.51.100.1', port: 8080 })).toContain(
      'GET /.well-known/masque/udp/%2A/%2A/ HTTP/1.1'
    );
  });

  it('probes real SOCKS5 UDP_ASSOCIATE + STUN relay roundtrip and fails fast on TCP-only SOCKS5', async () => {
    const stunSock = dgram.createSocket('udp4');
    await new Promise<void>((r) => stunSock.bind(0, '127.0.0.1', r));
    const stunPort = stunSock.address().port;
    cleanups.push(() => new Promise<void>((r) => stunSock.close(() => r())));

    stunSock.on('message', (msg, rinfo) => {
      if (msg.length >= 20 && msg[0] === 0x00 && msg[1] === 0x01 && msg.subarray(4, 8).equals(STUN_MAGIC)) {
        const resp = buildStunSuccessResponse(msg.subarray(8, 20));
        stunSock.send(resp, rinfo.port, rinfo.address);
      }
    });

    const relayUdp = dgram.createSocket('udp4');
    await new Promise<void>((r) => relayUdp.bind(0, '127.0.0.1', r));
    const relayUdpPort = relayUdp.address().port;
    cleanups.push(() => new Promise<void>((r) => relayUdp.close(() => r())));

    relayUdp.on('message', (pkt, clientRinfo) => {
      if (pkt.length < 10 || pkt[3] !== 0x01) return;
      const dstIp = `${pkt[4]}.${pkt[5]}.${pkt[6]}.${pkt[7]}`;
      const dstPort = pkt.readUInt16BE(8);
      const payload = pkt.subarray(10);

      const upstream = dgram.createSocket('udp4');
      upstream.on('error', () => {
        try {
          upstream.close();
        } catch {}
      });
      upstream.once('message', (reply) => {
        const hdr = pkt.subarray(0, 10);
        relayUdp.send(Buffer.concat([hdr, reply]), clientRinfo.port, clientRinfo.address);
        upstream.close();
      });
      upstream.send(payload, dstPort, dstIp);
    });

    const socks5UdpServer = net.createServer((sock) => {
      let stage: 'greet' | 'auth' | 'req' = 'greet';
      let buf: Buffer = Buffer.alloc(0);
      sock.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (stage === 'greet' && buf.length >= 2) {
          const n = buf[1];
          if (buf.length < 2 + n) return;
          buf = buf.subarray(2 + n);
          sock.write(Buffer.from([0x05, 0x02]));
          stage = 'auth';
        } else if (stage === 'auth' && buf.length >= 2) {
          const uLen = buf[1];
          if (buf.length < 3 + uLen) return;
          const pLen = buf[2 + uLen];
          if (buf.length < 3 + uLen + pLen) return;
          const u = buf.subarray(2, 2 + uLen).toString();
          const pw = buf.subarray(3 + uLen, 3 + uLen + pLen).toString();
          buf = buf.subarray(3 + uLen + pLen);
          if (u === 'udpuser' && pw === 'udppass') {
            sock.write(Buffer.from([0x01, 0x00]));
            stage = 'req';
          } else {
            sock.end(Buffer.from([0x01, 0x01]));
          }
        } else if (stage === 'req' && buf.length >= 10) {
          const cmd = buf[1];
          if (cmd === 0x03) {
            const rep = Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]);
            rep.writeUInt16BE(relayUdpPort, 8);
            sock.write(rep);
          } else {
            sock.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          }
        }
      });
    });
    const closeSocks5Udp = trackAndCloseServer(socks5UdpServer);
    await new Promise<void>((r) => socks5UdpServer.listen(0, '127.0.0.1', r));
    const socksPort = (socks5UdpServer.address() as AddressInfo).port;
    cleanups.push(closeSocks5Udp);

    const okReach = await probeProxyUdp({
      protocol: 'socks5',
      host: '127.0.0.1',
      port: socksPort,
      username: 'udpuser',
      password: 'udppass',
      allowPrivateTargets: true,
      timeoutMs: 2500,
      stunTargets: { v4: [{ host: '127.0.0.1', port: stunPort, family: 4 }], v6: [] },
    });

    expect(okReach.supported).toBe(true);
    expect(okReach.quic).toBe(true);
    expect(okReach.webrtc).toBe(true);
    expect(okReach.v4Ms).not.toBeNull();
    expect(okReach.v6Ms).toBeNull();
    expect(okReach.families).toEqual(['ipv4']);
    expect(okReach.method).toBe('socks5-udp-associate');

    const tcpOnlyServer = net.createServer((sock) => {
      let stage: 'greet' | 'req' = 'greet';
      sock.on('data', () => {
        if (stage === 'greet') {
          sock.write(Buffer.from([0x05, 0x00]));
          stage = 'req';
        } else {
          sock.end(Buffer.from([0x05, 0x07, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
        }
      });
    });
    const closeTcpOnly = trackAndCloseServer(tcpOnlyServer);
    await new Promise<void>((r) => tcpOnlyServer.listen(0, '127.0.0.1', r));
    const tcpOnlyPort = (tcpOnlyServer.address() as AddressInfo).port;
    cleanups.push(closeTcpOnly);

    const failReach = await probeProxyUdp({
      protocol: 'socks5',
      host: '127.0.0.1',
      port: tcpOnlyPort,
      allowPrivateTargets: true,
      timeoutMs: 2000,
      stunTargets: { v4: [{ host: '127.0.0.1', port: stunPort, family: 4 }], v6: [] },
    });
    expect(failReach.supported).toBe(false);
    expect(failReach.quic).toBe(false);
    expect(failReach.webrtc).toBe(false);
    expect(failReach.error).toBeDefined();
  });

  it('blocks malicious SOCKS5 UDP_ASSOCIATE BND.ADDR SSRF relays to internal/metadata IPs', async () => {
    const ssrfServer = net.createServer((sock) => {
      let stage: 'greet' | 'req' = 'greet';
      sock.on('data', () => {
        if (stage === 'greet') {
          sock.write(Buffer.from([0x05, 0x00]));
          stage = 'req';
        } else {
          sock.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 169, 254, 169, 254, 0, 80]));
        }
      });
    });
    const closeSsrf = trackAndCloseServer(ssrfServer);
    await new Promise<void>((r) => ssrfServer.listen(0, '127.0.0.1', r));
    const ssrfPort = (ssrfServer.address() as AddressInfo).port;
    cleanups.push(closeSsrf);

    const reach = await probeProxyUdp({
      protocol: 'socks5',
      host: 'proxy.example',
      port: ssrfPort,
      connectHost: '127.0.0.1',
      enforceBndAddrPublicCheck: true,
      timeoutMs: 1500,
    });
    expect(reach.supported).toBe(false);
    expect(reach.quic).toBe(false);
    expect(reach.error).toMatch(/blocked|ssrf|internal/i);

    // Also block BND.ATYP=0x03 hostname SSRF redirects
    const domainSsrf = net.createServer((sock) => {
      let stage: 'greet' | 'req' = 'greet';
      sock.on('data', () => {
        if (stage === 'greet') {
          sock.write(Buffer.from([0x05, 0x00]));
          stage = 'req';
        } else {
          const dom = Buffer.from('metadata.google.internal', 'utf8');
          sock.write(Buffer.concat([Buffer.from([0x05, 0x00, 0x00, 0x03, dom.length]), dom, Buffer.from([0, 80])]));
        }
      });
    });
    const closeDomainSsrf = trackAndCloseServer(domainSsrf);
    await new Promise<void>((r) => domainSsrf.listen(0, '127.0.0.1', r));
    const domainSsrfPort = (domainSsrf.address() as AddressInfo).port;
    cleanups.push(closeDomainSsrf);

    const domReach = await probeProxyUdp({
      protocol: 'socks5',
      host: 'proxy.example',
      port: domainSsrfPort,
      connectHost: '127.0.0.1',
      enforceBndAddrPublicCheck: true,
      timeoutMs: 1500,
    });
    expect(domReach.supported).toBe(false);
    expect(domReach.error).toMatch(/blocked|ssrf|internal/i);
  });

  it('probes HTTP & HTTPS MASQUE CONNECT-UDP-BIND + COMPRESSION_ASSIGN + STUN and handles COMPRESSION_CLOSE / SOCKS4', async () => {
    const echoServer = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end('OK');
    });
    const closeEcho = trackAndCloseServer(echoServer);
    await new Promise<void>((r) => echoServer.listen(0, '127.0.0.1', r));
    const echoPort = (echoServer.address() as AddressInfo).port;
    cleanups.push(closeEcho);

    const attachMasqueUpgrade = (srv: http.Server, expectedAuth: string, pubAddr: string) => {
      srv.on('upgrade', (req, sock, head) => {
        sock.on('error', () => {
          try {
            sock.destroy();
          } catch {}
        });
        if (req.url === '/.well-known/masque/udp/%2A/%2A/' && req.headers['connect-udp-bind'] === '?1') {
          if (req.headers['proxy-authorization'] !== expectedAuth) {
            sock.end('HTTP/1.1 407 Proxy Authentication Required\r\n\r\n');
            return;
          }
          sock.write(
            'HTTP/1.1 101 Switching Protocols\r\n' +
              'Connection: Upgrade\r\n' +
              'Upgrade: connect-udp\r\n' +
              'Capsule-Protocol: ?1\r\n' +
              'Connect-UDP-Bind: ?1\r\n' +
              `Proxy-Public-Address: "${pubAddr}"\r\n\r\n`
          );
          let inbox: Buffer = Buffer.from(head);
          const feed = (chunk?: Buffer) => {
            if (chunk) inbox = Buffer.concat([inbox, chunk]);
            const { capsules, rest } = decodeCapsules(inbox);
            inbox = Buffer.from(rest);
            for (const cap of capsules) {
              if (cap.kind === COMPRESSION_ASSIGN) {
                sock.write(encodeCapsule(COMPRESSION_ACK, putVarint(cap.ctx)));
              } else if (cap.kind === CAPSULE_DATAGRAM) {
                const txn = cap.body.subarray(8, 20);
                sock.write(encodeDatagramCapsule(cap.ctx, buildStunSuccessResponse(txn)));
              }
            }
          };
          sock.on('data', feed);
          if (inbox.length > 0) feed();
        } else {
          sock.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        }
      });

      srv.on('connect', (_req, clientSock) => {
        clientSock.on('error', () => {
          try {
            clientSock.destroy();
          } catch {}
        });
        const target = net.connect(echoPort, '127.0.0.1', () => {
          clientSock.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          clientSock.pipe(target);
          target.pipe(clientSock);
        });
        target.on('error', () => {
          try {
            clientSock.destroy();
          } catch {}
        });
        clientSock.on('close', () => {
          try {
            target.destroy();
          } catch {}
        });
      });
    };

    // 1. Plain HTTP MASQUE server
    const masqueServer = http.createServer((_req, res) => {
      res.writeHead(400);
      res.end('Use Upgrade');
    });
    attachMasqueUpgrade(
      masqueServer,
      `Basic ${Buffer.from('mu:mp').toString('base64')}`,
      '198.51.100.77:41000'
    );
    const closeMasque = trackAndCloseServer(masqueServer);
    await new Promise<void>((r) => masqueServer.listen(0, '127.0.0.1', r));
    const masquePort = (masqueServer.address() as AddressInfo).port;
    cleanups.push(closeMasque);

    const masqueReach = await probeProxyUdp({
      protocol: 'http',
      host: '127.0.0.1',
      port: masquePort,
      username: 'mu',
      password: 'mp',
      allowPrivateTargets: true,
      timeoutMs: 2500,
    });

    expect(masqueReach.supported).toBe(true);
    expect(masqueReach.quic).toBe(true);
    expect(masqueReach.webrtc).toBe(true);
    expect(masqueReach.method).toBe('http-masque-bind');
    expect(masqueReach.publicAddress).toBe('198.51.100.77:41000');

    // 2. TLS HTTPS MASQUE server
    process.env.MAHI_ALLOW_SELF_SIGNED_PROXY = '1';
    const creds = createSelfSignedCert();
    const innerHttp = http.createServer((_req, res) => {
      res.writeHead(400);
      res.end('Use Upgrade');
    });
    attachMasqueUpgrade(
      innerHttp,
      `Basic ${Buffer.from('tlsU:tlsP').toString('base64')}`,
      '203.0.113.88:44443'
    );
    const httpsMasqueServer = tls.createServer({ key: creds.key, cert: creds.cert }, (tlsSock) => {
      tlsSock.on('error', () => {
        try {
          tlsSock.destroy();
        } catch {}
      });
      innerHttp.emit('connection', tlsSock);
    });
    const closeHttpsMasque = trackAndCloseServer(httpsMasqueServer);
    await new Promise<void>((r) => httpsMasqueServer.listen(0, '127.0.0.1', r));
    const httpsMasquePort = (httpsMasqueServer.address() as AddressInfo).port;
    cleanups.push(closeHttpsMasque);

    const httpsReach = await probeProxyUdp({
      protocol: 'https',
      host: '127.0.0.1',
      port: httpsMasquePort,
      username: 'tlsU',
      password: 'tlsP',
      allowPrivateTargets: true,
      timeoutMs: 2500,
    });
    expect(httpsReach.supported).toBe(true);
    expect(httpsReach.method).toBe('https-masque-bind');
    expect(httpsReach.publicAddress).toBe('203.0.113.88:44443');

    // 3. COMPRESSION_CLOSE refusal from proxy
    const closeRefusalServer = http.createServer();
    closeRefusalServer.on('upgrade', (_req, sock) => {
      sock.on('error', () => {
        try {
          sock.destroy();
        } catch {}
      });
      sock.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: connect-udp\r\nCapsule-Protocol: ?1\r\nConnect-UDP-Bind: ?1\r\n\r\n'
      );
      sock.write(encodeCapsule(COMPRESSION_CLOSE, putVarint(2)));
    });
    const closeRefusal = trackAndCloseServer(closeRefusalServer);
    await new Promise<void>((r) => closeRefusalServer.listen(0, '127.0.0.1', r));
    const refusalPort = (closeRefusalServer.address() as AddressInfo).port;
    cleanups.push(closeRefusal);

    const closeReach = await probeProxyUdp({
      protocol: 'http',
      host: '127.0.0.1',
      port: refusalPort,
      allowPrivateTargets: true,
      timeoutMs: 2000,
    });
    expect(closeReach.supported).toBe(false);
    expect(closeReach.error).toContain('COMPRESSION_CLOSE');

    // 4. SOCKS4 never supports UDP
    const s4Reach = await probeProxyUdp({
      protocol: 'socks4',
      host: '127.0.0.1',
      port: masquePort,
      allowPrivateTargets: true,
    });
    expect(s4Reach.supported).toBe(false);
    expect(s4Reach.method).toBe('none');

    // 5. End-to-end testProxy() integration returning udpReach alongside HTTP CONNECT
    const fullTest = await testProxy(
      { host: '127.0.0.1', port: masquePort, protocol: 'http', username: 'mu', password: 'mp' },
      {
        allowPrivateTargets: true,
        probeTimeoutMs: 2500,
        probeTarget: { host: 'local.test', port: echoPort, useTls: false, resolveGeo: false },
      }
    );
    expect(fullTest.success).toBe(true);
    expect(fullTest.udpReach?.supported).toBe(true);
    expect(fullTest.udpReach?.quic).toBe(true);
    expect(fullTest.udpReach?.method).toBe('http-masque-bind');
    expect(fullTest.udpReach?.publicAddress).toBe('198.51.100.77:41000');
  });

  it('decides --enable-quic / --disable-quic and WebRTC UDP tightening dynamically at launch', () => {
    const base = getDefaultProfileSettings();

    const udpOk = resolveProxyUdpLaunchDecision({
      settings: base,
      hasProxy: true,
      relayKind: 'direct',
      udpReach: {
        supported: true,
        quic: true,
        webrtc: true,
        v4Ms: 22,
        v6Ms: null,
        ms: 22,
        families: ['ipv4'],
        method: 'http-masque-bind',
      },
    });
    expect(udpOk.quicArg).toBe('--enable-quic');
    expect(udpOk.webrtcPolicy).toBe('disable_non_proxied_udp');

    const publicWebrtcSettings = {
      ...base,
      network: { ...base.network, directConnection: false, proxyId: 'px-1', webrtc: 'public_interface_only' as const },
    };
    const udpFail = resolveProxyUdpLaunchDecision({
      settings: publicWebrtcSettings,
      hasProxy: true,
      relayKind: 'direct',
      udpReach: {
        supported: false,
        quic: false,
        webrtc: false,
        v4Ms: null,
        v6Ms: null,
        ms: null,
        families: [],
        method: 'http-masque-bind',
        error: 'no UDP',
      },
    });
    expect(udpFail.quicArg).toBe('--disable-quic');
    expect(udpFail.webrtcPolicy).toBe('disable_non_proxied_udp');

    const localRelayDecision = resolveProxyUdpLaunchDecision({
      settings: publicWebrtcSettings,
      hasProxy: true,
      relayKind: 'socks5-relay',
      udpReach: {
        supported: true,
        quic: true,
        webrtc: true,
        v4Ms: 18,
        v6Ms: null,
        ms: 18,
        families: ['ipv4'],
        method: 'socks5-udp-associate',
      },
    });
    expect(localRelayDecision.quicArg).toBe('--disable-quic');
    expect(localRelayDecision.webrtcPolicy).toBe('disable_non_proxied_udp');

    const allowAllDisabledQuic = resolveProxyUdpLaunchDecision({
      settings: {
        ...base,
        network: { directConnection: false, proxyId: 'px-1', webrtc: 'allow_all', quic: 'disabled' },
      },
      hasProxy: true,
      relayKind: 'direct',
      udpReach: {
        supported: true,
        quic: true,
        webrtc: true,
        v4Ms: 10,
        v6Ms: null,
        ms: 10,
        families: ['ipv4'],
        method: 'http-masque-bind',
      },
    });
    expect(allowAllDisabledQuic.quicArg).toBe('--disable-quic');
    expect(allowAllDisabledQuic.webrtcPolicy).toBe('allow_all');

    const disabledArgs = buildSanitizedLaunchArgs({
      storageDir: 'C:/tmp/test-quic-disabled',
      settings: { ...base, network: { ...base.network, quic: 'disabled' } },
    });
    expect(disabledArgs).toContain('--disable-quic');
    expect(disabledArgs).not.toContain('--enable-quic');

    const enabledArgs = buildSanitizedLaunchArgs({
      storageDir: 'C:/tmp/test-quic-enabled',
      settings: { ...base, network: { ...base.network, quic: 'enabled' } },
    });
    expect(enabledArgs).toContain('--enable-quic');
    expect(enabledArgs).not.toContain('--disable-quic');
  });
});
