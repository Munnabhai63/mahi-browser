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

export interface CdpTouchEmulationOptions {
  enabled: boolean;
  maxTouchPoints?: number;
}

export interface CdpEmulationAttachOptions {
  profileId?: string;
  child?: ChildProcess | null;
  debugPort?: number;
  tz?: string;
  locale?: string;
  userAgentOverride?: CdpUserAgentOverrideOptions;
  touchEmulation?: CdpTouchEmulationOptions;
  stealthScript?: string;
}

export interface CdpTargetSummary {
  targetId: string;
  sessionId: string;
  type: string;
  url: string;
  title?: string;
}

export interface ActiveCdpBridge {
  profileId: string;
  mode: 'pipe' | 'websocket';
  debugPort?: number;
  isAlive: () => boolean;
  sendBrowser: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  sendToPage: (sessionId: string, method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  listPageTargets: (refresh?: boolean) => Promise<CdpTargetSummary[]>;
  onEvent: (handler: CdpEventHandler) => () => void;
}

const activeCdpBridgeRegistry = new Map<string, ActiveCdpBridge>();

export function getActiveCdpBridge(profileId: string): ActiveCdpBridge | undefined {
  const bridge = activeCdpBridgeRegistry.get(profileId);
  if (!bridge) return undefined;
  if (!bridge.isAlive()) {
    activeCdpBridgeRegistry.delete(profileId);
    return undefined;
  }
  return bridge;
}

interface CdpPendingRequest {
  resolve: (value: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

type CdpEventHandler = (method: string, params: Record<string, unknown>, sessionId?: string) => void;

interface CdpRpcSession {
  send: (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<Record<string, unknown>>;
  onEvent: (handler: CdpEventHandler) => () => void;
  dispatchRaw: (rawJson: string) => void;
  dispose: (reason?: string) => void;
  isDisposed: () => boolean;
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
      }, 5000);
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
      return () => {
        const idx = eventHandlers.indexOf(handler);
        if (idx >= 0) eventHandlers.splice(idx, 1);
      };
    },
    dispatchRaw,
    dispose,
    isDisposed: () => disposed,
  };
}

interface CdpTargetInfo {
  targetId?: string;
  type?: string;
  url?: string;
  title?: string;
}

async function configurePersistentCdpSession(
  rpc: CdpRpcSession,
  tz: string,
  locale: string,
  userAgentOverride?: CdpUserAgentOverrideOptions,
  stealthScript?: string,
  bridgeMeta?: {
    profileId?: string;
    mode: 'pipe' | 'websocket';
    debugPort?: number;
    isAlive: () => boolean;
  },
  touchEmulation?: CdpTouchEmulationOptions
): Promise<{ ok: boolean; bridge?: ActiveCdpBridge }> {
  const configuredSessions = new Set<string>();
  const attachedTargetIds = new Set<string>();
  const targetSessions = new Map<string, CdpTargetSummary>();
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

    const isDomTarget = targetType === 'page' || targetType === 'iframe' || !targetType;
    const setupTasks: Array<Promise<unknown>> = [];

    try {
      if (targetType === 'page' || targetType === 'iframe') {
        setupTasks.push(
          rpc
            .send(
              'Target.setAutoAttach',
              { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
              sessionId
            )
            .catch(() => undefined)
        );
      }

      if (stealthScript && isDomTarget) {
        setupTasks.push(
          rpc
            .send('Page.enable', {}, sessionId)
            .catch(() => undefined)
            .then(() =>
              rpc
                .send(
                  'Page.addScriptToEvaluateOnNewDocument',
                  { source: stealthScript, runImmediately: true },
                  sessionId
                )
                .catch((scriptErr: unknown) => {
                  log.debug('CDP Page.addScriptToEvaluateOnNewDocument skipped for target', {
                    targetType,
                    err: scriptErr instanceof Error ? scriptErr.message : String(scriptErr),
                  });
                })
            )
        );
      }

      if (tz) {
        setupTasks.push(
          rpc.send('Emulation.setTimezoneOverride', { timezoneId: tz }, sessionId).catch((tzErr: unknown) => {
            log.debug('CDP Emulation.setTimezoneOverride skipped for target', {
              targetType,
              err: tzErr instanceof Error ? tzErr.message : String(tzErr),
            });
          })
        );
      }

      if (locale) {
        setupTasks.push(
          rpc.send('Emulation.setLocaleOverride', { locale }, sessionId).catch((locErr: unknown) => {
            log.debug('CDP Emulation.setLocaleOverride skipped for target', {
              targetType,
              err: locErr instanceof Error ? locErr.message : String(locErr),
            });
          })
        );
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
        setupTasks.push(
          rpc.send('Emulation.setUserAgentOverride', uaParams, sessionId).catch((uaErr: unknown) => {
            log.debug('CDP Emulation.setUserAgentOverride skipped for target', {
              targetType,
              err: uaErr instanceof Error ? uaErr.message : String(uaErr),
            });
          })
        );
      }

      if (isDomTarget && touchEmulation?.enabled) {
        const maxTouchPoints =
          typeof touchEmulation.maxTouchPoints === 'number' && touchEmulation.maxTouchPoints > 0
            ? Math.round(touchEmulation.maxTouchPoints)
            : 5;
        setupTasks.push(
          rpc
            .send(
              'Emulation.setTouchEmulationEnabled',
              { enabled: true, maxTouchPoints },
              sessionId
            )
            .catch((touchErr: unknown) => {
              log.debug('CDP Emulation.setTouchEmulationEnabled skipped for target', {
                targetType,
                err: touchErr instanceof Error ? touchErr.message : String(touchErr),
              });
            })
        );
      }

      if (setupTasks.length > 0) {
        await Promise.allSettled(setupTasks);
      }
    } finally {
      // Chromium 138 can hold newly created window.open/popup targets waiting for debugger resumption
      // even when waitForDebuggerOnStart=false; always resume so popup tabs never stall at about:blank.
      await rpc.send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch(() => undefined);
    }

    if (targetType === 'page') {
      markPageReady();
    }
  };

  rpc.onEvent((method, params) => {
    if (method === 'Target.attachedToTarget') {
      const sessionId = typeof params.sessionId === 'string' ? params.sessionId : '';
      const info = (params.targetInfo && typeof params.targetInfo === 'object' ? params.targetInfo : {}) as CdpTargetInfo;
      if (info.targetId) {
        attachedTargetIds.add(info.targetId);
      }
      if (sessionId && info.targetId && info.type) {
        targetSessions.set(sessionId, {
          targetId: info.targetId,
          sessionId,
          type: info.type,
          url: typeof info.url === 'string' ? info.url : '',
          title: typeof info.title === 'string' ? info.title : undefined,
        });
      }
      if (sessionId) {
        void applyToTargetSession(sessionId, info.type);
      }
      return;
    }

    if (method === 'Target.targetInfoChanged') {
      const info = (params.targetInfo && typeof params.targetInfo === 'object' ? params.targetInfo : {}) as CdpTargetInfo;
      if (!info.targetId) return;
      for (const [sid, entry] of targetSessions.entries()) {
        if (entry.targetId === info.targetId) {
          targetSessions.set(sid, {
            ...entry,
            url: typeof info.url === 'string' ? info.url : entry.url,
            title: typeof info.title === 'string' ? info.title : entry.title,
            type: typeof info.type === 'string' ? info.type : entry.type,
          });
        }
      }
      return;
    }

    if (method === 'Target.detachedFromTarget') {
      const sid = typeof params.sessionId === 'string' ? params.sessionId : '';
      const targetId = typeof params.targetId === 'string' ? params.targetId : '';
      if (sid) targetSessions.delete(sid);
      if (targetId) attachedTargetIds.delete(targetId);
    }
  });

  await rpc.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  });

  const syncTargetsFromBrowser = async (): Promise<void> => {
    const targetsResult = await rpc.send('Target.getTargets', {}).catch(() => ({ targetInfos: [] }));
    const targetInfos = Array.isArray(targetsResult.targetInfos) ? (targetsResult.targetInfos as CdpTargetInfo[]) : [];

    for (const info of targetInfos) {
      if (!info?.targetId || info.type === 'browser') {
        continue;
      }
      for (const [sid, entry] of targetSessions.entries()) {
        if (entry.targetId === info.targetId) {
          targetSessions.set(sid, {
            ...entry,
            url: typeof info.url === 'string' ? info.url : entry.url,
            title: typeof info.title === 'string' ? info.title : entry.title,
            type: typeof info.type === 'string' ? info.type : entry.type,
          });
        }
      }
      if (attachedTargetIds.has(info.targetId)) {
        continue;
      }
      attachedTargetIds.add(info.targetId);
      const attached = await rpc
        .send('Target.attachToTarget', { targetId: info.targetId, flatten: true })
        .catch(() => null);
      const sid = attached && typeof attached.sessionId === 'string' ? attached.sessionId : '';
      if (sid) {
        targetSessions.set(sid, {
          targetId: info.targetId,
          sessionId: sid,
          type: info.type || 'page',
          url: typeof info.url === 'string' ? info.url : '',
          title: typeof info.title === 'string' ? info.title : undefined,
        });
        await applyToTargetSession(sid, info.type);
      }
    }
  };

  await syncTargetsFromBrowser();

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

  let bridge: ActiveCdpBridge | undefined;
  if (bridgeMeta?.profileId) {
    bridge = {
      profileId: bridgeMeta.profileId,
      mode: bridgeMeta.mode,
      debugPort: bridgeMeta.debugPort,
      isAlive: () => !rpc.isDisposed() && bridgeMeta.isAlive(),
      sendBrowser: (method, params) => rpc.send(method, params),
      sendToPage: (sessionId, method, params) => rpc.send(method, params, sessionId),
      listPageTargets: async (refresh = true) => {
        if (refresh) {
          await syncTargetsFromBrowser().catch(() => undefined);
        }
        return Array.from(targetSessions.values()).filter((t) => t.type === 'page');
      },
      onEvent: (handler) => rpc.onEvent(handler),
    };
    activeCdpBridgeRegistry.set(bridgeMeta.profileId, bridge);
  }

  return { ok: configuredSessions.size > 0 || true, bridge };
}

async function attachViaDebuggingPipe(
  child: ChildProcess,
  tz: string,
  locale: string,
  userAgentOverride?: CdpUserAgentOverrideOptions,
  stealthScript?: string,
  profileId?: string,
  touchEmulation?: CdpTouchEmulationOptions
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

  let registeredBridge: ActiveCdpBridge | undefined;
  let cleanedUp = false;
  const cleanup = (): void => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (profileId && registeredBridge && activeCdpBridgeRegistry.get(profileId) === registeredBridge) {
      activeCdpBridgeRegistry.delete(profileId);
    }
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
    const res = await configurePersistentCdpSession(
      rpc,
      tz,
      locale,
      userAgentOverride,
      stealthScript,
      {
        profileId,
        mode: 'pipe',
        isAlive: () => !cleanedUp && !pipeWrite.destroyed && child.exitCode === null,
      },
      touchEmulation
    );
    registeredBridge = res.bridge;
    return res.ok;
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
  userAgentOverride?: CdpUserAgentOverrideOptions,
  stealthScript?: string,
  profileId?: string,
  touchEmulation?: CdpTouchEmulationOptions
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

  let registeredBridge: ActiveCdpBridge | undefined;
  let cleanedUp = false;
  const cleanup = (): void => {
    if (cleanedUp) return;
    cleanedUp = true;
    if (profileId && registeredBridge && activeCdpBridgeRegistry.get(profileId) === registeredBridge) {
      activeCdpBridgeRegistry.delete(profileId);
    }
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

    const res = await configurePersistentCdpSession(
      rpc,
      tz,
      locale,
      userAgentOverride,
      stealthScript,
      {
        profileId,
        mode: 'websocket',
        debugPort,
        isAlive: () => !cleanedUp && ws.readyState === WebSocket.OPEN,
      },
      touchEmulation
    );
    registeredBridge = res.bridge;
    return res.ok;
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
  const touchEmulation: CdpTouchEmulationOptions | undefined = options.touchEmulation?.enabled
    ? options.touchEmulation
    : uaOverride?.userAgentMetadata?.mobile
      ? { enabled: true, maxTouchPoints: 5 }
      : undefined;
  const stealthScript =
    typeof options.stealthScript === 'string' && options.stealthScript.trim().length > 0
      ? options.stealthScript
      : undefined;
  if (!options.profileId && !cleanTz && !cleanLocale && !uaOverride && !stealthScript && !touchEmulation) {
    return false;
  }

  if (options.debugPort && options.debugPort > 0) {
    return await attachViaDebugWebSocket(
      options.debugPort,
      cleanTz,
      cleanLocale,
      options.child,
      uaOverride,
      stealthScript,
      options.profileId,
      touchEmulation
    );
  }

  if (options.child) {
    return await attachViaDebuggingPipe(
      options.child,
      cleanTz,
      cleanLocale,
      uaOverride,
      stealthScript,
      options.profileId,
      touchEmulation
    );
  }

  return false;
}

/**
 * Gracefully requests browser shutdown over CDP (`Browser.close`) so Chromium
 * flushes SQLite WAL files (`Default/Network/Cookies-wal`), Local State, and session state
 * cleanly before any OS signal or force-kill fallback runs.
 */
export async function closeBrowserViaCdp(
  profileId: string,
  debugPort?: number,
  timeoutMs = 2000
): Promise<boolean> {
  const effectiveTimeout = Math.max(250, Math.min(timeoutMs, 10000));
  const bridge = profileId ? getActiveCdpBridge(profileId) : undefined;

  if (bridge?.isAlive()) {
    let raceTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        bridge.sendBrowser('Browser.close', {}),
        new Promise<never>((_resolve, reject) => {
          raceTimer = setTimeout(() => reject(new Error('CDP Browser.close timeout')), effectiveTimeout);
          raceTimer.unref?.();
        }),
      ]);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Chromium often closes the debugging pipe/WebSocket immediately upon accepting Browser.close
      if (/exited|closed|destroyed|ended/i.test(msg)) {
        return true;
      }
      log.debug('Active CDP bridge Browser.close fallback to debugPort', {
        profileId,
        err: msg,
      });
    } finally {
      if (raceTimer) clearTimeout(raceTimer);
    }
  }

  if (!debugPort || !Number.isInteger(debugPort) || debugPort <= 0 || debugPort > 65535) {
    return false;
  }

  let wsUrl = '';
  try {
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), Math.min(1200, effectiveTimeout));
    abortTimer.unref?.();
    try {
      const resp = await fetch(`http://127.0.0.1:${debugPort}/json/version`, {
        signal: controller.signal,
      });
      if (resp.ok) {
        const meta = (await resp.json()) as { webSocketDebuggerUrl?: unknown };
        if (typeof meta?.webSocketDebuggerUrl === 'string' && meta.webSocketDebuggerUrl.startsWith('ws')) {
          wsUrl = meta.webSocketDebuggerUrl;
        }
      }
    } finally {
      clearTimeout(abortTimer);
    }
  } catch {
    return false;
  }

  if (!wsUrl) {
    return false;
  }

  const ws = new WebSocket(wsUrl);
  return await new Promise<boolean>((resolve) => {
    let settled = false;
    let sentClose = false;
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch {
        // ignore close error
      }
      resolve(ok);
    };

    const timer = setTimeout(() => finish(sentClose), effectiveTimeout);
    timer.unref?.();

    ws.addEventListener('open', () => {
      try {
        sentClose = true;
        ws.send(JSON.stringify({ id: 1, method: 'Browser.close', params: {} }));
      } catch {
        finish(false);
      }
    });

    ws.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') return;
      try {
        const msg = JSON.parse(ev.data) as { id?: number; error?: unknown };
        if (msg.id === 1) {
          finish(!msg.error);
        }
      } catch {
        // ignore non-JSON frame
      }
    });

    ws.addEventListener('close', () => finish(sentClose));
    ws.addEventListener('error', () => finish(false));
  });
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
