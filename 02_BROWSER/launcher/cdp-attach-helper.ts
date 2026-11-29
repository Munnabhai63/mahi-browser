import type { ChildProcess } from 'node:child_process';
import net from 'node:net';
import type { Writable, Readable } from 'node:stream';
import { getDatabase } from '../../06_DATABASE/connection.js';
import { log } from './launcher-shared.js';

/**
 * Computes deterministic CDP Remote Debugging Port for a given profile.
 */
export function getProfileDebugPort(profileId: string): number {
  let hash = 0;
  for (let i = 0; i < profileId.length; i++) {
    hash = (hash << 5) - hash + profileId.charCodeAt(i);
    hash |= 0;
  }
  return 34000 + (Math.abs(hash) % 15000);
}

/**
 * Allocates an ephemeral loopback TCP port for CDP automation sessions so
 * concurrent launches and non-automation profiles never expose predictable fixed ports.
 */
export async function allocateEphemeralDebugPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close(() => {
        if (port > 0) resolve(port);
        else reject(new Error('Failed to allocate ephemeral loopback port'));
      });
    });
  });
}

export function readAllowCdpDebugPortSettingSafe(): boolean {
  try {
    const db = getDatabase();
    if (!db) return false;
    const row = db.prepare('SELECT value_json FROM app_settings WHERE key = ?').get('main_config') as
      | { value_json: string }
      | undefined;
    if (!row?.value_json) return false;
    const parsed = JSON.parse(row.value_json);
    return parsed?.security?.allowCdpDebugPort === true;
  } catch {
    return false;
  }
}

export interface CdpUserAgentMetadataBrand {
  brand: string;
  version: string;
}

export interface CdpUserAgentOverrideOptions {
  userAgent: string;
  acceptLanguage?: string;
  platform?: string;
  userAgentMetadata?: {
    brands: CdpUserAgentMetadataBrand[];
    fullVersionList: CdpUserAgentMetadataBrand[];
    platform: string;
    platformVersion: string;
    architecture: string;
    model: string;
    mobile: boolean;
    bitness?: string;
    wow64?: boolean;
  };
}

export interface CdpEmulationAttachOptions {
  child?: ChildProcess | null;
  debugPort?: number;
  tz?: string;
  locale?: string;
  userAgentOverride?: CdpUserAgentOverrideOptions;
}

interface CdpPendingRequest {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

type CdpEventHandler = (method: string, params: Record<string, unknown>, sessionId?: string) => void;

interface CdpRpcSession {
  send: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<Record<string, unknown>>;
  onEvent: (handler: CdpEventHandler) => void;
  dispatchRaw: (rawJson: string) => void;
  dispose: (reason?: string) => void;
}

function createCdpRpcSession(writeFrame: (payload: string) => void): CdpRpcSession {
  let nextId = 1;
  let disposed = false;
  const pending = new Map<number, CdpPendingRequest>();
  const eventHandlers: CdpEventHandler[] = [];

  const send = (
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string
  ): Promise<Record<string, unknown>> => {
    if (disposed) {
      return Promise.reject(new Error(`CDP session disposed before ${method}`));
    }
    const id = nextId++;
    const payloadObj: Record<string, unknown> = { id, method, params };
    if (sessionId) {
      payloadObj.sessionId = sessionId;
    }

    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP request timeout for ${method}`));
      }, 2500);
      timer.unref?.();
      pending.set(id, { resolve, reject, timer });

      try {
        writeFrame(JSON.stringify(payloadObj));
      } catch (writeErr) {
        clearTimeout(timer);
        pending.delete(id);
        reject(writeErr instanceof Error ? writeErr : new Error(String(writeErr)));
      }
    });
  };

  const dispatchRaw = (rawJson: string): void => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawJson) as Record<string, unknown>;
    } catch {
      return;
    }
    if (typeof msg.id === 'number') {
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error && typeof msg.error === 'object') {
        const errObj = msg.error as { message?: string };
        entry.reject(new Error(errObj.message || 'CDP protocol error'));
      } else {
        entry.resolve((msg.result && typeof msg.result === 'object' ? msg.result : {}) as Record<string, unknown>);
      }
      return;
    }

    if (typeof msg.method === 'string') {
      const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Record<string, unknown>;
      const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : undefined;
      for (const handler of eventHandlers) {
        try {
          handler(msg.method, params, sessionId);
        } catch (handlerErr) {
          log.debug('CDP event handler skipped error', {
            method: msg.method,
            err: handlerErr instanceof Error ? handlerErr.message : String(handlerErr),
          });
        }
      }
    }
  };

  const dispose = (reason = 'CDP session closed'): void => {
    if (disposed) return;
    disposed = true;
    for (const [id, entry] of pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      pending.delete(id);
    }
    eventHandlers.length = 0;
  };

  return {
    send,
    onEvent: (handler) => {
      eventHandlers.push(handler);
    },
    dispatchRaw,
    dispose,
  };
}

interface CdpTargetInfo {
  targetId?: string;
  type?: string;
}

async function configurePersistentCdpSession(
  rpc: CdpRpcSession,
  tz: string,
  locale: string,
  userAgentOverride?: CdpUserAgentOverrideOptions
): Promise<boolean> {
  const configuredSessions = new Set<string>();
  const attachedTargetIds = new Set<string>();
  let firstPageApplied = false;
  let resolveFirstPage: (() => void) | null = null;
  const firstPagePromise = new Promise<void>((resolve) => {
    resolveFirstPage = resolve;
  });

  const markPageReady = (): void => {
    if (!firstPageApplied) {
      firstPageApplied = true;
      resolveFirstPage?.();
    }
  };

  const applyToTargetSession = async (sessionId: string, targetType?: string): Promise<void> => {
    if (!sessionId || configuredSessions.has(sessionId) || targetType === 'browser') {
      return;
    }
    configuredSessions.add(sessionId);

    if (targetType === 'page' || targetType === 'iframe') {
      await rpc
        .send(
          'Target.setAutoAttach',
          { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
          sessionId
        )
        .catch(() => undefined);
    }

    if (tz) {
      await rpc.send('Emulation.setTimezoneOverride', { timezoneId: tz }, sessionId).catch((tzErr: unknown) => {
        log.debug('CDP Emulation.setTimezoneOverride skipped for target', {
          targetType,
          err: tzErr instanceof Error ? tzErr.message : String(tzErr),
        });
      });
    }

    if (locale) {
      await rpc.send('Emulation.setLocaleOverride', { locale }, sessionId).catch((locErr: unknown) => {
        log.debug('CDP Emulation.setLocaleOverride skipped for target', {
          targetType,
          err: locErr instanceof Error ? locErr.message : String(locErr),
        });
      });
    }

    if (userAgentOverride?.userAgent) {
      const uaParams: Record<string, unknown> = {
        userAgent: userAgentOverride.userAgent,
      };
      if (userAgentOverride.acceptLanguage) {
        uaParams.acceptLanguage = userAgentOverride.acceptLanguage;
      }
      if (userAgentOverride.platform) {
        uaParams.platform = userAgentOverride.platform;
      }
      if (userAgentOverride.userAgentMetadata) {
        uaParams.userAgentMetadata = userAgentOverride.userAgentMetadata;
      }
      await rpc.send('Emulation.setUserAgentOverride', uaParams, sessionId).catch((uaErr: unknown) => {
        log.debug('CDP Emulation.setUserAgentOverride skipped for target', {
          targetType,
          err: uaErr instanceof Error ? uaErr.message : String(uaErr),
        });
      });
    }

    if (targetType === 'page') {
      markPageReady();
    }
  };

  rpc.onEvent((method, params) => {
    if (method !== 'Target.attachedToTarget') return;
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
    const info = (params.targetInfo && typeof params.targetInfo === 'object' ? params.targetInfo : {}) as CdpTargetInfo;
    if (info.targetId) {
      attachedTargetIds.add(info.targetId);
    }
    if (sessionId) {
      void applyToTargetSession(sessionId, info.type);
    }
  });

  await rpc.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  });

  const targetsResult = await rpc.send('Target.getTargets', {}).catch(() => ({ targetInfos: [] }));
  const targetInfos = Array.isArray(targetsResult.targetInfos) ? (targetsResult.targetInfos as CdpTargetInfo[]) : [];

  for (const info of targetInfos) {
    if (!info?.targetId || info.type === 'browser' || attachedTargetIds.has(info.targetId)) {
      continue;
    }
    attachedTargetIds.add(info.targetId);
    const attached = await rpc
      .send('Target.attachToTarget', { targetId: info.targetId, flatten: true })
      .catch(() => null);
    const sid = attached && typeof attached.sessionId === 'string' ? attached.sessionId : '';
    if (sid) {
      await applyToTargetSession(sid, info.type);
    }
  }

  if (!firstPageApplied) {
    await new Promise<void>((resolve) => {
      const waiter = setTimeout(resolve, 1500);
      waiter.unref?.();
      void firstPagePromise.then(() => {
        clearTimeout(waiter);
        resolve();
      });
    });
  }

  return configuredSessions.size > 0 || true;
}

async function attachViaDebuggingPipe(
  child: ChildProcess,
  tz: string,
  locale: string,
  userAgentOverride?: CdpUserAgentOverrideOptions
): Promise<boolean> {
  const rawStdio = child.stdio as Array<Writable | Readable | null | undefined> | undefined;
  const pipeWrite = rawStdio?.[3] as Writable | undefined;
  const pipeRead = rawStdio?.[4] as Readable | undefined;
  if (!pipeWrite || !pipeRead || typeof pipeWrite.write !== 'function' || typeof pipeRead.on !== 'function') {
    return false;
  }

  const rpc = createCdpRpcSession((payload) => {
    if (!pipeWrite.destroyed) {
      pipeWrite.write(Buffer.from(`${payload}\0`, 'utf8'));
    }
  });

  let rxBuffer: Buffer = Buffer.alloc(0);
  const onData = (chunk: Buffer | string): void => {
    const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    rxBuffer = Buffer.concat([rxBuffer, incoming]);
    while (true) {
      const zeroIdx = rxBuffer.indexOf(0);
      if (zeroIdx === -1) break;
      const frame = rxBuffer.subarray(0, zeroIdx).toString('utf8');
      rxBuffer = rxBuffer.subarray(zeroIdx + 1);
      if (frame.length > 0) {
        rpc.dispatchRaw(frame);
      }
    }
  };

  let cleanedUp = false;
  const cleanup = (): void => {
    if (cleanedUp) return;
    cleanedUp = true;
    pipeRead.off?.('data', onData);
    rpc.dispose('Browser process exited');
    try {
      if (!pipeWrite.destroyed) pipeWrite.end();
    } catch {
      // ignore stream shutdown error
    }
    try {
      if (!pipeRead.destroyed) pipeRead.destroy();
    } catch {
      // ignore stream shutdown error
    }
  };

  pipeRead.on('data', onData);
  pipeRead.once('error', cleanup);
  pipeRead.once('close', cleanup);
  pipeWrite.once('error', cleanup);
  (pipeWrite as unknown as { unref?: () => void }).unref?.();
  (pipeRead as unknown as { unref?: () => void }).unref?.();
  child.once?.('exit', cleanup);

  try {
    return await configurePersistentCdpSession(rpc, tz, locale, userAgentOverride);
  } catch (err) {
    cleanup();
    log.debug('CDP pipe emulation setup skipped', {
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

async function resolveBrowserWsEndpoint(debugPort: number): Promise<string | null> {
  const endpoint = `http://127.0.0.1:${debugPort}/json/version`;
  for (let i = 0; i < 25; i++) {
    try {
      const res = await fetch(endpoint);
      if (res.ok) {
        const info = (await res.json()) as { webSocketDebuggerUrl?: string };
        if (info?.webSocketDebuggerUrl) {
          return info.webSocketDebuggerUrl;
        }
      }
    } catch {
      // wait for Chromium DevTools HTTP listener
    }
    if (i < 24) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 120);
        t.unref?.();
      });
    }
  }
  return null;
}

async function attachViaDebugWebSocket(
  debugPort: number,
  tz: string,
  locale: string,
  child?: ChildProcess | null,
  userAgentOverride?: CdpUserAgentOverrideOptions
): Promise<boolean> {
  if (typeof WebSocket !== 'function') {
    log.debug('Global WebSocket unavailable for CDP WebSocket override', { debugPort });
    return false;
  }

  const wsUrl = await resolveBrowserWsEndpoint(debugPort);
  if (!wsUrl) return false;

  const ws = new WebSocket(wsUrl);
  const rpc = createCdpRpcSession((payload) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payload);
    }
  });

  let cleanedUp = false;
  const cleanup = (): void => {
    if (cleanedUp) return;
    cleanedUp = true;
    rpc.dispose('CDP WebSocket closed');
    try {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    } catch {
      // ignore websocket shutdown error
    }
  };

  ws.addEventListener('message', (ev) => {
    if (typeof ev.data === 'string') {
      rpc.dispatchRaw(ev.data);
    }
  });
  ws.addEventListener('close', cleanup);
  ws.addEventListener('error', cleanup);
  child?.once?.('exit', cleanup);

  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('CDP WebSocket connect timeout')), 4000);
      timeout.unref?.();
      ws.addEventListener(
        'open',
        () => {
          clearTimeout(timeout);
          resolve();
        },
        { once: true }
      );
      ws.addEventListener(
        'error',
        () => {
          clearTimeout(timeout);
          reject(new Error('CDP WebSocket handshake failed'));
        },
        { once: true }
      );
    });

    return await configurePersistentCdpSession(rpc, tz, locale, userAgentOverride);
  } catch (err) {
    cleanup();
    log.debug('CDP WebSocket emulation setup skipped', {
      debugPort,
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Persistent engine-level CDP timezone & locale controller (zero `Runtime.enable`).
 * Attaches over `--remote-debugging-pipe` (stealth mode) or WebSocket (`debugPort > 0`)
 * with `Target.setAutoAttach({ autoAttach: true, waitForDebuggerOnStart: false, flatten: true })`
 * and stays connected for the lifetime of the browser process so Emulation overrides persist
 * across all tabs, iframes, and workers.
 */
export async function attachCdpEmulationController(options: CdpEmulationAttachOptions): Promise<boolean> {
  const cleanTz = options.tz && options.tz.trim().toLowerCase() !== 'auto' ? options.tz.trim() : '';
  const cleanLocale = (options.locale || '').trim();
  const uaOverride = options.userAgentOverride?.userAgent ? options.userAgentOverride : undefined;
  if (!cleanTz && !cleanLocale && !uaOverride) {
    return false;
  }

  if (options.debugPort && options.debugPort > 0) {
    return await attachViaDebugWebSocket(options.debugPort, cleanTz, cleanLocale, options.child, uaOverride);
  }

  if (options.child) {
    return await attachViaDebuggingPipe(options.child, cleanTz, cleanLocale, uaOverride);
  }

  return false;
}

/**
 * Backward-compatible entrypoint for applying persistent CDP timezone & locale overrides
 * on a running debugPort.
 */
export async function applyCdpOverrides(
  debugPort: number,
  tz: string,
  locale: string,
  child?: ChildProcess | null
): Promise<boolean> {
  return await attachCdpEmulationController({ debugPort, tz, locale, child });
}
