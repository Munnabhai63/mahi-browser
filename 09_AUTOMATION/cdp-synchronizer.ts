import http from 'node:http';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { Socket } from 'node:net';
import {
  getActiveCdpBridge,
  getProfileDebugPort,
  type ActiveCdpBridge,
  type CdpTargetSummary,
} from '../02_BROWSER/launcher.js';
import { processManager } from '../02_BROWSER/process-manager.js';
import { logActivity } from '../07_BACKEND/services/audit-service.js';
import { createLogger } from '../07_BACKEND/utils/logger.js';

const log = createLogger('cdp-synchronizer');

export interface SynchronizerMirrorConfig {
  syncClicks: boolean;
  syncTyping: boolean;
  syncScroll: boolean;
  syncNavigation: boolean;
  humanDelayMinMs: number;
  humanDelayMaxMs: number;
}

const DEFAULT_SYNC_CONFIG: SynchronizerMirrorConfig = {
  syncClicks: true,
  syncTyping: true,
  syncScroll: true,
  syncNavigation: true,
  humanDelayMinMs: 0,
  humanDelayMaxMs: 0,
};

export interface CdpTabInfo {
  id: string;
  title: string;
  type: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

export interface SlaveSyncStatus {
  slaveId: string;
  status: 'CONNECTED' | 'DISCONNECTED' | 'ERROR';
  lastError?: string;
  lastMirroredAt?: string;
}

interface CdpMasterAction {
  type?: 'CLICK' | 'TYPE' | 'KEY' | 'SCROLL' | string;
  payload?: {
    xRatio?: number;
    yRatio?: number;
    button?: number;
    value?: string;
    key?: string;
    scrollYRatio?: number;
  };
}

function getCdpSyncErrMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ─────────────────────────────────────────────────────────────────────────────
// Minimal CDP WebSocket Client
// Uses Node.js built-in http module for WebSocket upgrade.
// Works reliably in Electron's main process (Node.js 20) regardless of
// whether globalThis.WebSocket exists. Only handles text frames (sufficient
// for Chrome DevTools Protocol JSON messages).
// ─────────────────────────────────────────────────────────────────────────────
class CdpWsClient {
  private socket: Socket | null = null;
  private _readyState: number = 0; // 0=CONNECTING, 1=OPEN, 3=CLOSED
  private _onMessage: ((data: string) => void) | null = null;
  private recvBuf: Buffer = Buffer.alloc(0);

  get readyState(): number {
    return this._readyState;
  }

  set onMessage(handler: (data: string) => void) {
    this._onMessage = handler;
  }

  /**
   * Opens a WebSocket connection to a Chrome DevTools Protocol endpoint.
   * Returns a connected client ready to send/receive.
   */
  static connect(wsUrl: string, timeoutMs: number = 4000): Promise<CdpWsClient> {
    return new Promise((resolve, reject) => {
      const client = new CdpWsClient();
      let resolved = false;

      try {
        const url = new URL(wsUrl);
        const key = crypto.randomBytes(16).toString('base64');

        const req = http.request({
          hostname: url.hostname,
          port: url.port || 80,
          path: url.pathname + (url.search || ''),
          method: 'GET',
          headers: {
            Connection: 'Upgrade',
            Upgrade: 'websocket',
            'Sec-WebSocket-Key': key,
            'Sec-WebSocket-Version': '13',
          },
        });

        req.on('upgrade', (_res, socket, head) => {
          client.socket = socket;
          client._readyState = 1;
          client.recvBuf = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);

          socket.on('data', (chunk: Buffer) => {
            client.recvBuf = Buffer.concat([client.recvBuf, chunk]);
            client.parseFrames();
          });

          socket.on('close', () => {
            client._readyState = 3;
          });

          socket.on('error', () => {
            client._readyState = 3;
          });

          if (!resolved) {
            resolved = true;
            resolve(client);
          }
        });

        req.on('error', (err) => {
          client._readyState = 3;
          if (!resolved) {
            resolved = true;
            reject(err);
          }
        });

        req.setTimeout(timeoutMs, () => {
          req.destroy();
          client._readyState = 3;
          if (!resolved) {
            resolved = true;
            reject(new Error('WebSocket connect timeout'));
          }
        });

        req.end();
      } catch (err) {
        client._readyState = 3;
        if (!resolved) {
          resolved = true;
          reject(err);
        }
      }
    });
  }

  /** Parse incoming WebSocket frames from the receive buffer. */
  private parseFrames(): void {
    while (this.recvBuf.length >= 2) {
      const opcode = this.recvBuf[0] & 0x0f;
      const masked = (this.recvBuf[1] & 0x80) !== 0;
      let payloadLen = this.recvBuf[1] & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.recvBuf.length < 4) return;
        payloadLen = this.recvBuf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.recvBuf.length < 10) return;
        payloadLen = this.recvBuf.readUInt32BE(6); // lower 32 bits (sufficient for CDP)
        offset = 10;
      }

      if (masked) offset += 4;
      if (this.recvBuf.length < offset + payloadLen) return;

      let payload = this.recvBuf.subarray(offset, offset + payloadLen);
      if (masked) {
        const maskKey = this.recvBuf.subarray(offset - 4, offset);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i % 4];
        }
      }

      // Advance buffer past this frame
      this.recvBuf = Buffer.from(this.recvBuf.subarray(offset + payloadLen));

      if (opcode === 1 && this._onMessage) {
        // Text frame
        try {
          this._onMessage(payload.toString('utf8'));
        } catch (err) {
          log.warn('CDP WebSocket message handler failed', {
            err: err instanceof Error ? err.message : String(err),
          });
        }
      } else if (opcode === 8) {
        // Close frame
        this._readyState = 3;
        try {
          this.socket?.end();
        } catch (err) {
          log.debug('Error closing CDP WebSocket on close frame', {
            err: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }
      // Opcode 9 (ping) → we could send pong but CDP doesn't use them
    }
  }

  /** Send a text frame (client→server: masked as per RFC 6455). */
  send(data: string): void {
    if (this._readyState !== 1 || !this.socket) return;

    const payload = Buffer.from(data, 'utf8');
    const mask = crypto.randomBytes(4);
    let header: Buffer;

    if (payload.length < 126) {
      header = Buffer.alloc(6);
      header[0] = 0x81; // FIN + text opcode
      header[1] = 0x80 | payload.length;
      mask.copy(header, 2);
    } else if (payload.length < 65536) {
      header = Buffer.alloc(8);
      header[0] = 0x81;
      header[1] = 0x80 | 126;
      header.writeUInt16BE(payload.length, 2);
      mask.copy(header, 4);
    } else {
      header = Buffer.alloc(14);
      header[0] = 0x81;
      header[1] = 0x80 | 127;
      header.writeUInt32BE(0, 2);
      header.writeUInt32BE(payload.length, 6);
      mask.copy(header, 10);
    }

    // Mask the payload
    const masked = Buffer.from(payload);
    for (let i = 0; i < masked.length; i++) {
      masked[i] ^= mask[i % 4];
    }

    try {
      this.socket.write(Buffer.concat([header, masked]));
    } catch (err) {
      log.warn('Failed writing frame to CDP WebSocket', {
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** Close the WebSocket connection gracefully. */
  close(): void {
    if (this._readyState === 3) return;
    this._readyState = 3;
    if (this.socket) {
      // Send a masked close frame
      const frame = Buffer.alloc(6);
      frame[0] = 0x88; // FIN + close opcode
      frame[1] = 0x80; // MASK + 0 length
      crypto.randomBytes(4).copy(frame, 2);
      try {
        this.socket.write(frame);
      } catch (err) {
        log.debug('Failed sending CDP WebSocket close frame', {
          err: err instanceof Error ? err.message : String(err),
        });
      }
      try {
        this.socket.end();
      } catch (err) {
        log.debug('Failed ending CDP WebSocket socket', {
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// CDP Synchronizer — Real Multi-Window Action Mirroring
//
// Architecture:
//   Master Browser ──(CDP Runtime.addBinding)──► CdpSynchronizer
//       │
//       │  (captures: click, type, key, scroll)
//       ▼
//   CdpSynchronizer ──(CDP Input/Runtime)──► Slave Browser(s)
//
// The master browser gets a capture script injected via CDP that detects
// user actions and sends them back through Runtime.addBinding. The
// synchronizer then dispatches equivalent actions to all slave browsers
// via CDP WebSocket.
// ─────────────────────────────────────────────────────────────────────────────

export class CdpSynchronizer extends EventEmitter {
  private active = false;
  private isPausedState = false;
  private masterProfileId: string | null = null;
  private slaveProfileIds: string[] = [];
  private slaveStatuses: Map<string, SlaveSyncStatus> = new Map();
  private pollTimer: NodeJS.Timeout | null = null;
  private lastMasterUrl: string | null = null;
  private slaveWsCache: Map<string, CdpWsClient> = new Map();
  private masterWs: CdpWsClient | null = null;
  private masterEventUnsub: (() => void) | null = null;
  private masterAttachedSessionIds: Set<string> = new Set();
  private config: SynchronizerMirrorConfig = { ...DEFAULT_SYNC_CONFIG };
  private slaveActionQueues: Map<string, Promise<void>> = new Map();
  private msgId = 1;

  public isRunning(): boolean {
    return this.active;
  }

  public isPaused(): boolean {
    return this.isPausedState;
  }

  public pause(): void {
    if (!this.active) return;
    this.isPausedState = true;
    this.emit('sync-paused');
  }

  public resume(): void {
    if (!this.active) return;
    this.isPausedState = false;
    this.emit('sync-resumed');
  }

  public getMasterProfileId(): string | null {
    return this.masterProfileId;
  }

  public getSlaveProfileIds(): string[] {
    return [...this.slaveProfileIds];
  }

  public getSlaveStatuses(): SlaveSyncStatus[] {
    return this.slaveProfileIds
      .filter((id) => id !== this.masterProfileId)
      .map((id) => {
        const bridge = getActiveCdpBridge(id);
        const found = this.slaveStatuses.get(id);
        if (found) {
          if (found.status === 'DISCONNECTED' && bridge?.isAlive()) {
            return { ...found, status: 'CONNECTED', lastError: undefined };
          }
          return found;
        }
        if (bridge?.isAlive()) {
          return { slaveId: id, status: 'CONNECTED' };
        }
        const cached = this.slaveWsCache.get(id);
        return {
          slaveId: id,
          status: cached && cached.readyState === 1 ? 'CONNECTED' : 'DISCONNECTED',
        };
      });
  }

  public async reconnectSlave(slaveId: string): Promise<boolean> {
    const bridge = getActiveCdpBridge(slaveId);
    if (bridge?.isAlive()) {
      const targets = await bridge.listPageTargets(true);
      const ok = targets.length > 0;
      this.slaveStatuses.set(slaveId, {
        slaveId,
        status: ok ? 'CONNECTED' : 'ERROR',
        lastError: ok ? undefined : 'No active browser page target available',
      });
      return ok;
    }

    const existing = this.slaveWsCache.get(slaveId);
    if (existing) {
      try {
        existing.close();
      } catch (err) {
        log.debug('Error closing stale slave CDP socket on reconnect', {
          slaveId,
          err: err instanceof Error ? err.message : String(err),
        });
      }
      this.slaveWsCache.delete(slaveId);
    }
    const ws = await this.getSlaveWs(slaveId);
    const ok = !!ws && ws.readyState === 1;
    this.slaveStatuses.set(slaveId, {
      slaveId,
      status: ok ? 'CONNECTED' : 'ERROR',
      lastError: ok ? undefined : 'Failed to connect CDP socket',
    });
    return ok;
  }

  public async addSlave(slaveId: string): Promise<boolean> {
    if (!this.slaveProfileIds.includes(slaveId)) {
      this.slaveProfileIds.push(slaveId);
    }
    return this.reconnectSlave(slaveId);
  }

  public removeSlave(slaveId: string): void {
    this.slaveProfileIds = this.slaveProfileIds.filter((id) => id !== slaveId);
    const ws = this.slaveWsCache.get(slaveId);
    if (ws) {
      try {
        ws.close();
      } catch (err) {
        log.debug('Error closing slave CDP socket on removal', {
          slaveId,
          err: err instanceof Error ? err.message : String(err),
        });
      }
      this.slaveWsCache.delete(slaveId);
    }
    this.slaveStatuses.delete(slaveId);
  }

  private nextId(): number {
    return this.msgId++;
  }

  public updateConfig(config: Partial<SynchronizerMirrorConfig>): void {
    this.config = { ...this.config, ...config };
  }

  /**
   * Starts the CDP synchronizer: connects to master browser, injects action
   * capture script, and prepares connections to slave browsers.
   */
  public async start(
    masterProfileId: string,
    slaveProfileIds: string[],
    config?: Partial<SynchronizerMirrorConfig>
  ): Promise<boolean> {
    // Clean up any previous session
    this.stop();

    this.active = true;
    this.isPausedState = false;
    this.masterProfileId = masterProfileId;
    this.slaveProfileIds = slaveProfileIds;
    this.config = { ...DEFAULT_SYNC_CONFIG, ...(config || {}) };
    this.slaveStatuses.clear();
    this.slaveActionQueues.clear();
    this.lastMasterUrl = null;
    this.msgId = 1;

    try {
      logActivity(
        'SYSTEM',
        'INFO',
        'CDP_SYNCHRONIZER_STARTED',
        `CDP Native Synchronizer active for Master: ${masterProfileId} with ${slaveProfileIds.length} Slaves.`
      );
    } catch (err) {
      log.debug('Audit log write skipped when starting CDP synchronizer', {
        err: err instanceof Error ? err.message : String(err),
      });
    }

    // Initialize slave statuses
    for (const slaveId of slaveProfileIds) {
      if (slaveId !== masterProfileId) {
        const bridge = getActiveCdpBridge(slaveId);
        this.slaveStatuses.set(slaveId, {
          slaveId,
          status: bridge?.isAlive() ? 'CONNECTED' : 'DISCONNECTED',
        });
      }
    }

    // Connect to master browser and inject capture script
    await this.connectToMaster();

    // Pre-connect to slave browsers when using WebSocket fallback
    for (const slaveId of slaveProfileIds) {
      if (slaveId !== masterProfileId && !getActiveCdpBridge(slaveId)?.isAlive()) {
        this.getSlaveWs(slaveId).catch((err) => {
          log.debug('Slave CDP pre-connect skipped', {
            slaveId,
            err: err instanceof Error ? err.message : String(err),
          });
        });
      }
    }

    // Start background URL watcher (catches omnibox navigation, bookmarks, etc.)
    this.startMasterUrlWatcher();

    return true;
  }

  public stop(): void {
    this.active = false;
    this.isPausedState = false;
    this.masterProfileId = null;
    this.slaveProfileIds = [];
    this.slaveStatuses.clear();
    this.slaveActionQueues.clear();
    this.lastMasterUrl = null;
    this.masterAttachedSessionIds.clear();

    if (this.masterEventUnsub) {
      try {
        this.masterEventUnsub();
      } catch {
        // ignore unsubscribe cleanup failure
      }
      this.masterEventUnsub = null;
    }

    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }

    // Close master WebSocket
    if (this.masterWs) {
      try {
        this.masterWs.close();
      } catch (err) {
        log.debug('Error closing master CDP socket on stop', {
          err: err instanceof Error ? err.message : String(err),
        });
      }
      this.masterWs = null;
    }

    // Close all slave WebSocket connections
    for (const [slaveId, ws] of this.slaveWsCache) {
      try {
        ws.close();
      } catch (err) {
        log.debug('Error closing slave CDP socket on stop', {
          slaveId,
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }
    this.slaveWsCache.clear();
  }

  // ─── Master Browser Connection & Action Capture ───────────────────────────

  private async attachMasterBridgeSession(
    bridge: ActiveCdpBridge,
    sessionId: string,
    captureScript: string
  ): Promise<void> {
    if (!sessionId || this.masterAttachedSessionIds.has(sessionId)) return;
    this.masterAttachedSessionIds.add(sessionId);

    try {
      await bridge.sendToPage(sessionId, 'Runtime.enable', {});
      await bridge.sendToPage(sessionId, 'Page.enable', {});
      await bridge.sendToPage(sessionId, 'Runtime.addBinding', { name: '__mahiSync' });
      await bridge.sendToPage(sessionId, 'Page.addScriptToEvaluateOnNewDocument', {
        source: captureScript,
      });
      await bridge.sendToPage(sessionId, 'Runtime.evaluate', {
        expression: captureScript,
      });
    } catch (err) {
      this.masterAttachedSessionIds.delete(sessionId);
      log.debug('Failed attaching capture script to master page target', {
        sessionId,
        err: getCdpSyncErrMsg(err),
      });
    }
  }

  /**
   * Connects to the master browser via active CDP pipe/WebSocket bridge (preferred)
   * or legacy `/json/list` WebSocket discovery, enables required domains, adds a
   * JavaScript binding for action capture, and injects the capture script.
   */
  private async connectToMaster(): Promise<void> {
    if (!this.masterProfileId) return;

    try {
      const captureScript = this.getMasterCaptureScript();
      const bridge = getActiveCdpBridge(this.masterProfileId);

      if (bridge?.isAlive()) {
        this.masterEventUnsub = bridge.onEvent((method, params, sessionId) => {
          if (!this.active) return;

          if (
            method === 'Runtime.bindingCalled' &&
            params?.name === '__mahiSync' &&
            typeof params.payload === 'string'
          ) {
            try {
              const action = JSON.parse(params.payload) as CdpMasterAction;
              this.handleMasterAction(action);
            } catch (err) {
              log.debug('Ignored malformed master CDP bridge event payload', {
                err: getCdpSyncErrMsg(err),
              });
            }
            return;
          }

          if (method === 'Target.attachedToTarget') {
            const info = (params?.targetInfo && typeof params.targetInfo === 'object'
              ? params.targetInfo
              : {}) as { type?: string };
            const attachedSid = typeof params?.sessionId === 'string' ? params.sessionId : '';
            if (info.type === 'page' && attachedSid) {
              void this.attachMasterBridgeSession(bridge, attachedSid, captureScript);
            }
            return;
          }

          if (method === 'Target.detachedFromTarget') {
            const detachedSid = typeof params?.sessionId === 'string' ? params.sessionId : '';
            if (detachedSid) {
              this.masterAttachedSessionIds.delete(detachedSid);
            }
            return;
          }

          if (method === 'Page.frameNavigated' && sessionId) {
            const frame = (params?.frame && typeof params.frame === 'object'
              ? params.frame
              : {}) as { parentId?: unknown };
            if (!frame.parentId && this.masterAttachedSessionIds.has(sessionId)) {
              void bridge
                .sendToPage(sessionId, 'Runtime.evaluate', { expression: captureScript })
                .catch(() => {
                  // non-fatal reinject check
                });
            }
          }
        });

        const targets = await bridge.listPageTargets(true);
        const pageTargets = targets.filter((t) => !t.url.startsWith('devtools://'));
        await Promise.allSettled(
          pageTargets.map((t) => this.attachMasterBridgeSession(bridge, t.sessionId, captureScript))
        );
        return;
      }

      const tabs = await this.getTabsForProfile(this.masterProfileId);
      const masterWsUrl = tabs?.[0]?.webSocketDebuggerUrl;
      if (!masterWsUrl) return;

      const ws = await CdpWsClient.connect(masterWsUrl);
      this.masterWs = ws;

      // Enable required CDP domains
      ws.send(JSON.stringify({ id: this.nextId(), method: 'Runtime.enable' }));
      ws.send(JSON.stringify({ id: this.nextId(), method: 'Page.enable' }));

      // Create a binding that the injected script can call to send actions back
      // Runtime.addBinding survives page navigations automatically
      ws.send(JSON.stringify({
        id: this.nextId(),
        method: 'Runtime.addBinding',
        params: { name: '__mahiSync' },
      }));

      // Inject capture script for all future navigations
      ws.send(JSON.stringify({
        id: this.nextId(),
        method: 'Page.addScriptToEvaluateOnNewDocument',
        params: { source: captureScript },
      }));

      // Inject into the currently loaded page immediately
      ws.send(JSON.stringify({
        id: this.nextId(),
        method: 'Runtime.evaluate',
        params: { expression: captureScript },
      }));

      // Listen for binding calls from the injected script
      ws.onMessage = (data: string) => {
        try {
          const msg = JSON.parse(data);
          if (
            msg.method === 'Runtime.bindingCalled' &&
            msg.params?.name === '__mahiSync'
          ) {
            const action = JSON.parse(msg.params.payload);
            this.handleMasterAction(action);
          }
        } catch (err) {
          log.debug('Ignored malformed master CDP event payload', {
            err: err instanceof Error ? err.message : String(err),
          });
        }
      };
    } catch (err) {
      // Master connection failed — URL watcher still works as fallback
      log.warn('Could not connect CDP to master browser; URL watcher fallback active', {
        err: err instanceof Error ? err.message : String(err),
      });
      try {
        logActivity(
          'SYSTEM',
          'WARNING',
          'CDP_MASTER_CONNECT_FAILED',
          `Could not connect CDP to master browser: ${err}`
        );
      } catch (auditErr) {
        log.debug('Audit log write skipped after CDP master connect failure', {
          err: auditErr instanceof Error ? auditErr.message : String(auditErr),
        });
      }
    }
  }

  /**
   * Generates the JavaScript capture script injected into the master browser.
   * This script detects user actions (click, type, key, scroll) and sends
   * them back through the __mahiSync CDP binding.
   */
  private getMasterCaptureScript(): string {
    return `(function(){
  if(window.__mahiSyncCapture)return;
  window.__mahiSyncCapture=true;

  function send(a){try{window.__mahiSync(JSON.stringify(a))}catch(e){void 0; /* non-fatal page sync bridge */}}

  /* ── Click ── */
  document.addEventListener('click',function(e){
    send({
      type:'CLICK',
      payload:{
        xRatio:e.clientX/Math.max(1,window.innerWidth),
        yRatio:e.clientY/Math.max(1,window.innerHeight),
        button:e.button||0
      },
      timestamp:Date.now()
    });
  },true);

  /* ── Paste ── */
  document.addEventListener('paste',function(e){
    try{
      var txt=e.clipboardData?e.clipboardData.getData('text/plain'):'';
      if(txt){
        window.__mahiSyncPasteAt=Date.now();
        send({type:'TYPE',payload:{value:txt},timestamp:Date.now()});
      }
    }catch(err){void 0;}
  },true);

  /* ── Text Input ── */
  document.addEventListener('input',function(e){
    if((e.inputType==='insertText'||e.inputType==='insertCompositionText')&&e.data){
      send({type:'TYPE',payload:{value:e.data},timestamp:Date.now()});
    }else if(e.inputType==='insertFromPaste'&&e.data&&(!window.__mahiSyncPasteAt||Date.now()-window.__mahiSyncPasteAt>50)){
      send({type:'TYPE',payload:{value:e.data},timestamp:Date.now()});
    }else if(e.inputType==='deleteContentBackward'){
      send({type:'KEY',payload:{key:'Backspace'},timestamp:Date.now()});
    }
  },true);

  /* ── Special Keys ── */
  document.addEventListener('keydown',function(e){
    if(e.key==='Enter'||e.key==='Tab'){
      send({type:'KEY',payload:{key:e.key},timestamp:Date.now()});
    }
  },true);

  /* ── Scroll (debounced 100ms) ── */
  var _st;
  window.addEventListener('scroll',function(){
    clearTimeout(_st);
    _st=setTimeout(function(){
      var maxS=Math.max(1,document.documentElement.scrollHeight-window.innerHeight);
      send({type:'SCROLL',payload:{scrollYRatio:window.scrollY/maxS},timestamp:Date.now()});
    },100);
  },true);
})();`;
  }

  /**
   * Handles an action captured from the master browser and dispatches
   * it to all slave browsers via CDP.
   */
  private handleMasterAction(action: CdpMasterAction): void {
    if (!this.active) return;

    if (action.type === 'CLICK' && action.payload) {
      this.dispatchCdpClick(
        action.payload.xRatio ?? 0,
        action.payload.yRatio ?? 0,
        action.payload.button || 0
      );
    } else if (action.type === 'TYPE' && action.payload) {
      this.dispatchCdpType(action.payload.value || '', false);
    } else if (action.type === 'KEY' && action.payload) {
      this.dispatchCdpKey(action.payload.key || 'Enter');
    } else if (action.type === 'SCROLL' && action.payload) {
      this.dispatchCdpScroll(action.payload.scrollYRatio || 0);
    }
  }

  // ─── Slave Browser Connections ────────────────────────────────────────────

  /**
   * Gets or creates a cached WebSocket connection to a slave browser's active tab.
   */
  private async getSlaveWs(slaveId: string): Promise<CdpWsClient | null> {
    // Check cache
    const cached = this.slaveWsCache.get(slaveId);
    if (cached && cached.readyState === 1) return cached;

    // Clean stale entry
    if (cached) {
      try {
        cached.close();
      } catch (err) {
        log.debug('Error closing stale cached slave CDP socket', {
          slaveId,
          err: err instanceof Error ? err.message : String(err),
        });
      }
      this.slaveWsCache.delete(slaveId);
    }

    // Connect to first page tab
    try {
      const tabs = await this.getTabsForProfile(slaveId);
      if (!tabs || tabs.length === 0 || !tabs[0].webSocketDebuggerUrl) return null;

      const ws = await CdpWsClient.connect(tabs[0].webSocketDebuggerUrl);
      if (ws.readyState === 1) {
        this.slaveWsCache.set(slaveId, ws);
        return ws;
      }
    } catch (err) {
      log.debug('Failed connecting slave CDP WebSocket', {
        slaveId,
        err: err instanceof Error ? err.message : String(err),
      });
    }

    return null;
  }

  // ─── CDP Tab Discovery ────────────────────────────────────────────────────

  private pickPrimaryPageTarget(targets: CdpTargetSummary[]): CdpTargetSummary | undefined {
    const valid = targets.filter((t) => t.type === 'page' && !t.url.startsWith('devtools://'));
    if (valid.length === 0) return undefined;
    return (
      valid.find(
        (t) =>
          t.url &&
          t.url !== 'about:blank' &&
          !t.url.startsWith('chrome://newtab') &&
          !t.url.startsWith('chrome-error://')
      ) || valid[valid.length - 1]
    );
  }

  /**
   * Fetches active tabs list from active CDP pipe/WebSocket bridge (preferred)
   * or Chrome HTTP `/json/list` endpoint.
   */
  public async getTabsForProfile(profileId: string): Promise<CdpTabInfo[]> {
    const bridge = getActiveCdpBridge(profileId);
    if (bridge?.isAlive()) {
      const targets = await bridge.listPageTargets(true);
      const valid = targets.filter((t) => !t.url.startsWith('devtools://'));
      if (valid.length > 0 || !processManager.getDebugPort(profileId)) {
        return valid.map((t) => ({
          id: t.targetId,
          title: t.title || '',
          type: t.type,
          url: t.url,
        }));
      }
    }

    const port = processManager.getDebugPort(profileId) || getProfileDebugPort(profileId);
    if (!port || port <= 0) {
      return [];
    }

    return new Promise((resolve) => {
      const req = http.get(`http://127.0.0.1:${port}/json/list`, (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          try {
            const tabs = JSON.parse(body);
            if (Array.isArray(tabs)) {
              resolve(tabs.filter((t) => t.type === 'page'));
            } else {
              resolve([]);
            }
          } catch {
            resolve([]);
          }
        });
      });

      req.on('error', () => {
        resolve([]);
      });
      req.setTimeout(800, () => {
        req.destroy();
        resolve([]);
      });
    });
  }

  // ─── URL Navigation Watcher ───────────────────────────────────────────────

  /**
   * Polls the master browser tab URL every 450ms. When the URL changes
   * (e.g. user types in omnibox, clicks a bookmark), it replicates the
   * navigation to all slave windows.
   */
  private startMasterUrlWatcher(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);

    this.pollTimer = setInterval(async () => {
      if (!this.active || !this.masterProfileId || !this.config.syncNavigation) return;

      try {
        const masterTabs = await this.getTabsForProfile(this.masterProfileId);
        if (!masterTabs || masterTabs.length === 0) return;

        const candidateTab =
          masterTabs.find(
            (t) =>
              t.url &&
              !t.url.startsWith('chrome://newtab') &&
              t.url !== 'about:blank' &&
              !t.url.startsWith('devtools://')
          ) || masterTabs[0];
        const masterUrl = candidateTab?.url;
        if (
          !masterUrl ||
          masterUrl.startsWith('chrome://newtab') ||
          masterUrl === 'about:blank' ||
          masterUrl.startsWith('devtools://')
        ) {
          return;
        }

        if (masterUrl !== this.lastMasterUrl) {
          this.lastMasterUrl = masterUrl;
          await this.replicateUrlToSlaves(masterUrl);
        }
      } catch (err) {
        log.debug('Master CDP URL watcher iteration failed', {
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }, 450);
    this.pollTimer.unref?.();
  }

  // ─── Action Dispatch to Slaves ────────────────────────────────────────────

  private enqueueSlaveTask(slaveId: string, task: () => Promise<boolean>): Promise<boolean> {
    const prev = this.slaveActionQueues.get(slaveId) ?? Promise.resolve();
    const resultPromise = prev
      .catch(() => {
        // keep queue alive if an earlier slave send rejected
      })
      .then(task);
    this.slaveActionQueues.set(
      slaveId,
      resultPromise.then(
        () => undefined,
        () => undefined
      )
    );
    return resultPromise;
  }

  private async dispatchToSlaves(
    emitMetric: boolean,
    sender: (
      send: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>,
      isBridge: boolean
    ) => Promise<void>
  ): Promise<void> {
    if (!this.active || this.isPausedState) return;

    const minDelay = Math.max(0, Math.round(this.config.humanDelayMinMs || 0));
    const maxDelay = Math.max(minDelay, Math.round(this.config.humanDelayMaxMs || minDelay));
    const slaves = this.slaveProfileIds.filter((id) => id !== this.masterProfileId);
    if (slaves.length === 0) return;

    const outcomes = await Promise.all(
      slaves.map((slaveId) =>
        this.enqueueSlaveTask(slaveId, async () => {
          if (!this.active || this.isPausedState) return false;
          try {
            if (maxDelay > 0) {
              const jitter =
                maxDelay > minDelay
                  ? minDelay + Math.floor(Math.random() * (maxDelay - minDelay + 1))
                  : minDelay;
              if (jitter > 0) {
                await new Promise<void>((resolve) => setTimeout(resolve, jitter));
              }
            }

            const bridge = getActiveCdpBridge(slaveId);
            if (bridge?.isAlive()) {
              let targets = await bridge.listPageTargets(false);
              if (targets.length === 0) {
                targets = await bridge.listPageTargets(true);
              }
              const target = this.pickPrimaryPageTarget(targets);
              if (!target) {
                this.slaveStatuses.set(slaveId, {
                  slaveId,
                  status: 'DISCONNECTED',
                  lastError: 'WebSocket socket closed or unavailable',
                });
                return false;
              }

              const runWithSession = async (sessionId: string): Promise<void> => {
                await sender(
                  (method, params = {}) => bridge.sendToPage(sessionId, method, params),
                  true
                );
              };

              try {
                await runWithSession(target.sessionId);
              } catch (firstErr) {
                const refreshed = await bridge.listPageTargets(true);
                const retryTarget = this.pickPrimaryPageTarget(refreshed);
                if (retryTarget && retryTarget.sessionId !== target.sessionId) {
                  await runWithSession(retryTarget.sessionId);
                } else {
                  throw firstErr;
                }
              }

              this.slaveStatuses.set(slaveId, {
                slaveId,
                status: 'CONNECTED',
                lastMirroredAt: new Date().toISOString(),
              });
              return true;
            }

            const ws = await this.getSlaveWs(slaveId);
            if (ws?.readyState !== 1) {
              this.slaveStatuses.set(slaveId, {
                slaveId,
                status: 'DISCONNECTED',
                lastError: 'WebSocket socket closed or unavailable',
              });
              return false;
            }

            await sender(async (method, params = {}) => {
              ws.send(JSON.stringify({ id: this.nextId(), method, params }));
              return {};
            }, false);

            this.slaveStatuses.set(slaveId, {
              slaveId,
              status: 'CONNECTED',
              lastMirroredAt: new Date().toISOString(),
            });
            return true;
          } catch (err: unknown) {
            this.slaveStatuses.set(slaveId, {
              slaveId,
              status: 'ERROR',
              lastError: getCdpSyncErrMsg(err),
            });
            this.slaveWsCache.delete(slaveId);
            return false;
          }
        })
      )
    );

    if (emitMetric && outcomes.some(Boolean)) {
      this.emit('action-mirrored');
    }
  }

  /**
   * Navigates all slave profiles to the target URL using CDP Page.navigate.
   */
  public async replicateUrlToSlaves(targetUrl: string, emitMetric: boolean = true): Promise<void> {
    if (!this.active || this.isPausedState || !this.config.syncNavigation) return;
    if (!targetUrl || targetUrl.startsWith('chrome://')) return;

    await this.dispatchToSlaves(emitMetric, async (send) => {
      await send('Page.navigate', { url: targetUrl });
    });
  }

  /**
   * Dispatches a mouse click to all slave tabs using viewport-relative
   * coordinates. Uses trusted Input.dispatchMouseEvent over active CDP bridges
   * and falls back to DOM MouseEvent when only a fire-and-forget socket exists.
   */
  public async dispatchCdpClick(
    xRatio: number,
    yRatio: number,
    button: number = 0,
    emitMetric: boolean = true
  ): Promise<void> {
    if (!this.active || this.isPausedState || !this.config.syncClicks) return;

    const safeXRatio = Number.isFinite(xRatio) ? Math.max(0, Math.min(1, xRatio)) : 0;
    const safeYRatio = Number.isFinite(yRatio) ? Math.max(0, Math.min(1, yRatio)) : 0;
    const cdpButton = button === 2 ? 'right' : button === 1 ? 'middle' : 'left';
    const buttonsMask = button === 2 ? 2 : button === 1 ? 4 : 1;

    await this.dispatchToSlaves(emitMetric, async (send, isBridge) => {
      if (isBridge) {
        let width = 1280;
        let height = 800;
        let isVisible = true;
        try {
          const evalRes = await send('Runtime.evaluate', {
            expression:
              'JSON.stringify({w:window.innerWidth||1280,h:window.innerHeight||800,v:document.visibilityState==="visible"})',
            returnByValue: true,
          });
          const rawVal = (evalRes?.result as { value?: unknown } | undefined)?.value;
          if (typeof rawVal === 'string') {
            const parsed = JSON.parse(rawVal) as { w?: number; h?: number; v?: boolean };
            if (typeof parsed.w === 'number' && parsed.w > 0) width = parsed.w;
            if (typeof parsed.h === 'number' && parsed.h > 0) height = parsed.h;
            if (typeof parsed.v === 'boolean') isVisible = parsed.v;
          }
        } catch {
          // Fallback to 1280x800 when viewport evaluation is unavailable
        }
        const x = Math.max(0, Math.round(safeXRatio * width));
        const y = Math.max(0, Math.round(safeYRatio * height));
        if (isVisible) {
          try {
            await send('Input.dispatchMouseEvent', {
              type: 'mouseMoved',
              x,
              y,
              button: 'none',
              pointerType: 'mouse',
            });
            await send('Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x,
              y,
              button: cdpButton,
              clickCount: 1,
              buttons: buttonsMask,
              pointerType: 'mouse',
            });
            await send('Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x,
              y,
              button: cdpButton,
              clickCount: 1,
              buttons: 0,
              pointerType: 'mouse',
            });
            return;
          } catch (mouseErr) {
            const msg = getCdpSyncErrMsg(mouseErr);
            if (!msg.toLowerCase().includes('timeout')) {
              throw mouseErr;
            }
            // If an occluded/minimized Chromium window stalls Viz frame ack on Input.dispatchMouseEvent,
            // fall through to DOM MouseEvent dispatch so mirrored clicks still apply reliably.
            log.debug('CDP Input.dispatchMouseEvent timed out; falling back to DOM click', {
              err: msg,
            });
          }
        }
      }

      await send('Runtime.evaluate', {
        expression: `(function(){
  var x=Math.round(${safeXRatio}*window.innerWidth);
  var y=Math.round(${safeYRatio}*window.innerHeight);
  var el=document.elementFromPoint(x,y);
  if(el){
    var o={bubbles:true,cancelable:true,view:window,clientX:x,clientY:y,button:${button}};
    el.dispatchEvent(new MouseEvent('mousedown',o));
    el.dispatchEvent(new MouseEvent('mouseup',o));
    el.dispatchEvent(new MouseEvent('click',o));
    if(el.matches&&el.matches('input,textarea,select,[contenteditable]'))el.focus();
  }
})()`,
      });
    });
  }

  /**
   * Dispatches text input and Enter key to all slave tabs via CDP.
   */
  public async dispatchCdpType(
    text: string,
    isEnter: boolean = false,
    emitMetric: boolean = true
  ): Promise<void> {
    if (!this.active || this.isPausedState || !this.config.syncTyping) return;

    await this.dispatchToSlaves(emitMetric, async (send) => {
      if (text) {
        await send('Input.insertText', { text });
      }
      if (isEnter) {
        if (text) {
          await new Promise<void>((resolve) => setTimeout(resolve, 25));
        }
        await send('Input.dispatchKeyEvent', {
          type: 'rawKeyDown',
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
          unmodifiedText: '\r',
          text: '\r',
          key: 'Enter',
          code: 'Enter',
        });
        await send('Input.dispatchKeyEvent', {
          type: 'keyUp',
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
          key: 'Enter',
          code: 'Enter',
        });
      }
    });
  }

  /**
   * Dispatches a keyboard event (Enter, Backspace, Tab) to all slave tabs.
   */
  public async dispatchCdpKey(
    key: string,
    emitMetric: boolean = true
  ): Promise<void> {
    if (!this.active || this.isPausedState || !this.config.syncTyping) return;

    const keyMap: Record<
      string,
      { keyCode: number; key: string; code: string; text?: string }
    > = {
      Enter: { keyCode: 13, key: 'Enter', code: 'Enter', text: '\r' },
      Backspace: { keyCode: 8, key: 'Backspace', code: 'Backspace' },
      Tab: { keyCode: 9, key: 'Tab', code: 'Tab' },
    };

    const info = keyMap[key];
    if (!info) return;

    await this.dispatchToSlaves(emitMetric, async (send) => {
      await send('Input.dispatchKeyEvent', {
        type: info.key === 'Enter' ? 'keyDown' : 'rawKeyDown',
        windowsVirtualKeyCode: info.keyCode,
        nativeVirtualKeyCode: info.keyCode,
        key: info.key,
        code: info.code,
        ...(info.text ? { text: info.text, unmodifiedText: info.text } : {}),
      });
      await send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        windowsVirtualKeyCode: info.keyCode,
        nativeVirtualKeyCode: info.keyCode,
        key: info.key,
        code: info.code,
      });
    });
  }

  /**
   * Dispatches scroll to all slave tabs using Runtime.evaluate.
   */
  public async dispatchCdpScroll(
    scrollYRatio: number,
    emitMetric: boolean = true
  ): Promise<void> {
    if (!this.active || this.isPausedState || !this.config.syncScroll) return;

    const safeRatio = Number.isFinite(scrollYRatio) ? Math.max(0, Math.min(1, scrollYRatio)) : 0;

    await this.dispatchToSlaves(emitMetric, async (send) => {
      await send('Runtime.evaluate', {
        expression: `window.scrollTo({top:${safeRatio}*Math.max(0,document.documentElement.scrollHeight-window.innerHeight),behavior:'auto'})`,
      });
    });
  }
}

export const cdpSynchronizer = new CdpSynchronizer();
