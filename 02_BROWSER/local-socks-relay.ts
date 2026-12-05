import net from 'node:net';
import tls from 'node:tls';
import { openSocks5TunnelSocket, Socks5Error } from './socks-tunnel.js';
import { createLogger } from '../07_BACKEND/utils/logger.js';

const logger = createLogger('local-socks-relay');

export interface Socks5RelayOptions {
  upstreamHost: string;
  upstreamPort: number;
  upstreamProtocol: 'http' | 'https' | 'socks4' | 'socks5';
  username?: string;
  password?: string;
  profileId?: string;
  timeoutMs?: number;
}

export interface Socks5RelayHandle {
  port: number;
  close: () => void;
}

function formatIpv6(bytes: Buffer): string {
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) {
    groups.push(bytes.readUInt16BE(i).toString(16));
  }
  return groups.join(':');
}

function parseSocks5ConnectRequest(
  buf: Buffer
): { targetHost: string; targetPort: number; consumed: number } | null {
  if (buf.length < 4) return null;
  const ver = buf[0];
  const cmd = buf[1];
  const atyp = buf[3];
  if (ver !== 0x05 || cmd !== 0x01) {
    throw new Error(`Unsupported SOCKS5 request ver=${ver} cmd=${cmd}`);
  }

  if (atyp === 0x01) {
    if (buf.length < 10) return null;
    const host = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`;
    const port = buf.readUInt16BE(8);
    if (port === 0) throw new Error('Invalid SOCKS5 IPv4 target port 0');
    return { targetHost: host, targetPort: port, consumed: 10 };
  }

  if (atyp === 0x03) {
    if (buf.length < 5) return null;
    const len = buf[4];
    if (len === 0) throw new Error('Empty SOCKS5 domain target');
    if (buf.length < 7 + len) return null;
    const host = buf.subarray(5, 5 + len).toString('utf8');
    const port = buf.readUInt16BE(5 + len);
    if (port === 0) throw new Error('Invalid SOCKS5 domain target port 0');
    return { targetHost: host, targetPort: port, consumed: 7 + len };
  }

  if (atyp === 0x04) {
    if (buf.length < 22) return null;
    const host = formatIpv6(buf.subarray(4, 20));
    const port = buf.readUInt16BE(20);
    if (port === 0) throw new Error('Invalid SOCKS5 IPv6 target port 0');
    return { targetHost: host, targetPort: port, consumed: 22 };
  }

  throw new Error(`Unsupported SOCKS5 ATYP=${atyp}`);
}

function connectViaHttpConnect(options: {
  upstreamHost: string;
  upstreamPort: number;
  useTls: boolean;
  targetHost: string;
  targetPort: number;
  username?: string;
  password?: string;
  timeoutMs: number;
}): Promise<{ socket: net.Socket; initialData: Buffer }> {
  const { upstreamHost, upstreamPort, useTls, targetHost, targetPort, username, password, timeoutMs } = options;

  return new Promise((resolve, reject) => {
    let socket: net.Socket;
    if (useTls) {
      const tlsOpts: tls.ConnectionOptions = {
        host: upstreamHost,
        port: upstreamPort,
        rejectUnauthorized: process.env.MAHI_ALLOW_SELF_SIGNED_PROXY !== '1',
      };
      if (!net.isIP(upstreamHost)) {
        tlsOpts.servername = upstreamHost;
      }
      socket = tls.connect(tlsOpts);
    } else {
      socket = net.connect(upstreamPort, upstreamHost);
    }

    let settled = false;
    let buf: Buffer = Buffer.alloc(0);

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);
      try {
        socket.destroy();
      } catch (destroyErr) {
        logger.debug('http-connect upstream socket destroy failed', { err: destroyErr });
      }
      reject(err);
    };

    const timer = setTimeout(() => fail(new Error(`HTTP upstream CONNECT timed out after ${timeoutMs}ms`)), timeoutMs);

    socket.on('error', (err) => fail(err));
    socket.on('close', () => {
      if (!settled) fail(new Error('HTTP upstream closed during CONNECT'));
    });

    const formattedHost = targetHost.includes(':') && !targetHost.startsWith('[') ? `[${targetHost}]` : targetHost;
    const authority = `${formattedHost}:${targetPort}`;
    const headers = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`];
    if (username !== undefined && username !== '') {
      const auth = Buffer.from(`${username}:${password ?? ''}`, 'utf8').toString('base64');
      headers.push(`Proxy-Authorization: Basic ${auth}`);
    }
    headers.push('Connection: keep-alive', '', '');

    const connectEvent = useTls ? 'secureConnect' : 'connect';
    socket.once(connectEvent, () => {
      socket.write(headers.join('\r\n'));
    });

    const onData = (chunk: Buffer) => {
      buf = buf.length > 0 ? Buffer.concat([buf, chunk]) : chunk;
      let headerEnd = buf.indexOf('\r\n\r\n');
      let delimLen = 4;
      if (headerEnd === -1) {
        headerEnd = buf.indexOf('\n\n');
        delimLen = 2;
      }
      if (headerEnd === -1) return;

      const headerStr = buf.subarray(0, headerEnd).toString('latin1');
      const statusLine = headerStr.split(/\r?\n/)[0] || '';
      const statusMatch = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})/i);
      const statusCode = statusMatch ? Number.parseInt(statusMatch[1], 10) : 0;
      if (statusCode < 200 || statusCode >= 300) {
        fail(new Error(`Upstream HTTP CONNECT rejected: ${statusLine}`));
        return;
      }

      settled = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);
      resolve({ socket, initialData: buf.subarray(headerEnd + delimLen) });
    };

    socket.on('data', onData);
  });
}

/**
 * Starts a local no-auth SOCKS5 relay on 127.0.0.1 that bridges Chromium traffic
 * cleanly over authenticated or unauthenticated HTTP, HTTPS, SOCKS4, or SOCKS5 upstream proxies.
 */
export async function createSocks5Relay(options: Socks5RelayOptions): Promise<Socks5RelayHandle> {
  const {
    upstreamHost,
    upstreamPort,
    upstreamProtocol,
    username,
    password,
    profileId = 'unknown',
    timeoutMs = 15000,
  } = options;

  let isClosed = false;
  const activeSockets = new Set<net.Socket>();
  const server = net.createServer((clientSocket) => {
    if (isClosed) {
      clientSocket.destroy();
      return;
    }
    activeSockets.add(clientSocket);
    clientSocket.setNoDelay(true);
    let stage: 'GREETING' | 'REQUEST' | 'TUNNEL' = 'GREETING';
    let buffer: Buffer = Buffer.alloc(0);
    let upstreamSocket: net.Socket | null = null;

    const cleanup = () => {
      activeSockets.delete(clientSocket);
      if (upstreamSocket) {
        activeSockets.delete(upstreamSocket);
        if (!upstreamSocket.destroyed) {
          try {
            upstreamSocket.destroy();
          } catch (err) {
            logger.debug('local-socks-relay upstream cleanup skipped', { err });
          }
        }
      }
      if (!clientSocket.destroyed) {
        try {
          clientSocket.destroy();
        } catch (err) {
          logger.debug('local-socks-relay client cleanup skipped', { err });
        }
      }
    };

    const failSocks5 = (rep = 0x01) => {
      try {
        if (!clientSocket.destroyed && clientSocket.writable) {
          clientSocket.end(Buffer.from([0x05, rep, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
        }
      } catch (err) {
        logger.debug('local-socks-relay failure reply failed', { err });
      }
      cleanup();
    };

    const onData = async (chunk: Buffer) => {
      if (stage === 'TUNNEL') return;
      buffer = buffer.length > 0 ? Buffer.concat([buffer, chunk]) : chunk;

      if (stage === 'GREETING') {
        if (buffer.length < 2) return;
        const ver = buffer[0];
        const nMethods = buffer[1];
        if (ver !== 0x05) {
          cleanup();
          return;
        }
        if (buffer.length < 2 + nMethods) return;
        const methods = buffer.subarray(2, 2 + nMethods);
        buffer = buffer.subarray(2 + nMethods);
        if (!methods.includes(0x00)) {
          logger.warn('[LocalSocksRelay] Rejected client greeting without NO_AUTH (0x00)', { profileId });
          try {
            if (!clientSocket.destroyed && clientSocket.writable) {
              clientSocket.end(Buffer.from([0x05, 0xff]));
            }
          } catch (err) {
            logger.debug('local-socks-relay method rejection reply skipped', { err });
          }
          cleanup();
          return;
        }
        stage = 'REQUEST';
        clientSocket.write(Buffer.from([0x05, 0x00]));
        if (buffer.length === 0) return;
      }

      if (stage === 'REQUEST') {
        let parsed: { targetHost: string; targetPort: number; consumed: number } | null;
        try {
          parsed = parseSocks5ConnectRequest(buffer);
        } catch (parseErr) {
          logger.warn('[LocalSocksRelay] Rejected invalid SOCKS5 request', {
            profileId,
            error: parseErr instanceof Error ? parseErr.message : String(parseErr),
          });
          failSocks5(0x07);
          return;
        }
        if (!parsed) return;

        const clientTrailing = buffer.subarray(parsed.consumed);
        buffer = Buffer.alloc(0);
        stage = 'TUNNEL';
        clientSocket.pause();
        clientSocket.removeListener('data', onData);

        try {
          const opened =
            upstreamProtocol === 'socks4' || upstreamProtocol === 'socks5'
              ? await openSocks5TunnelSocket({
                  proxyHost: upstreamHost,
                  proxyPort: upstreamPort,
                  targetHost: parsed.targetHost,
                  targetPort: parsed.targetPort,
                  username,
                  password,
                  socksVersion: upstreamProtocol === 'socks4' ? 4 : 5,
                  timeoutMs,
                })
              : await connectViaHttpConnect({
                  upstreamHost,
                  upstreamPort,
                  useTls: upstreamProtocol === 'https',
                  targetHost: parsed.targetHost,
                  targetPort: parsed.targetPort,
                  username,
                  password,
                  timeoutMs,
                });

          upstreamSocket = opened.socket;
          activeSockets.add(upstreamSocket);

          if (isClosed || clientSocket.destroyed) {
            cleanup();
            return;
          }

          upstreamSocket.setNoDelay(true);
          clientSocket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          if (opened.initialData.length > 0) {
            clientSocket.write(opened.initialData);
          }
          if (clientTrailing.length > 0) {
            upstreamSocket.write(clientTrailing);
          }

          upstreamSocket.on('error', (sockErr) => {
            logger.debug('[LocalSocksRelay] Upstream socket error during tunnel', {
              profileId,
              targetHost: parsed.targetHost,
              targetPort: parsed.targetPort,
              error: sockErr.message,
            });
            cleanup();
          });
          upstreamSocket.on('close', () => cleanup());
          clientSocket.pipe(upstreamSocket);
          upstreamSocket.pipe(clientSocket);
        } catch (err) {
          const errorMsg = err instanceof Error ? err.message : String(err);
          const errorCode = err instanceof Socks5Error ? err.errorCode : 'CONNECTION_FAILED';
          logger.warn('[LocalSocksRelay] Upstream proxy connection failed', {
            profileId,
            upstreamProtocol,
            upstreamHost,
            upstreamPort,
            targetHost: parsed.targetHost,
            targetPort: parsed.targetPort,
            errorCode,
            error: errorMsg,
          });
          const replyCode =
            errorCode === 'CONNECTION_REFUSED'
              ? 0x05
              : errorCode === 'DNS_FAILURE' || errorCode === 'TIMEOUT'
                ? 0x04
                : errorCode === 'PROXY_REJECTED'
                  ? 0x02
                  : 0x01;
          failSocks5(replyCode);
        }
      }
    };

    clientSocket.on('data', onData);
    clientSocket.on('error', () => cleanup());
    clientSocket.on('close', () => cleanup());
  });

  const port = await new Promise<number>((resolve, reject) => {
    const onStartupError = (err: Error) => {
      reject(err);
    };
    server.once('error', onStartupError);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', onStartupError);
      const addr = server.address();
      const boundPort = addr && typeof addr === 'object' ? addr.port : 0;
      server.on('error', (err) => {
        logger.debug('Local SOCKS5 relay server error', { port: boundPort, profileId, err });
      });
      if (addr && typeof addr === 'object') {
        resolve(addr.port);
      } else {
        reject(new Error('Could not bind local SOCKS5 relay to 127.0.0.1'));
      }
    });
  });

  logger.debug('Local SOCKS5 relay listening', { port, profileId, upstreamProtocol, upstreamHost, upstreamPort });

  return {
    port,
    close: () => {
      isClosed = true;
      for (const s of activeSockets) {
        try {
          s.destroy();
        } catch (err) {
          logger.debug('local-socks-relay close destroy skipped', { err });
        }
      }
      activeSockets.clear();
      server.close();
    },
  };
}
