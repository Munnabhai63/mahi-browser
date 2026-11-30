import {
  type ClientErrorTelemetryInput,
  type ErrorTelemetrySeverity,
  sanitizeClientTelemetryPayload,
} from '../../10_CONFIG/shared/telemetry-sanitizer.js';
import { APP_VERSION } from '../../10_CONFIG/shared/version.js';

const DEDUP_COOLDOWN_MS = 30_000;
const WINDOW_MS = 60_000;
const MAX_REPORTS_PER_WINDOW = 10;

const recentSignatures = new Map<string, number>();
let recentDispatchTimestamps: number[] = [];
let globalHooksInstalled = false;

function getRendererOsLabel(): string {
  if (typeof navigator === 'undefined') return 'browser';
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return (nav.userAgentData?.platform || nav.platform || 'browser').slice(0, 80);
}

function shouldThrottleRendererReport(payload: ClientErrorTelemetryInput): boolean {
  const now = Date.now();
  recentDispatchTimestamps = recentDispatchTimestamps.filter((ts) => now - ts < WINDOW_MS);
  if (recentDispatchTimestamps.length >= MAX_REPORTS_PER_WINDOW) {
    return true;
  }

  const key = `${payload.errorName}|${payload.message}`;
  const prev = recentSignatures.get(key);
  if (prev !== undefined && now - prev < DEDUP_COOLDOWN_MS) {
    return true;
  }

  recentSignatures.set(key, now);
  if (recentSignatures.size > 100) {
    const oldestKey = recentSignatures.keys().next().value;
    if (oldestKey) recentSignatures.delete(oldestKey);
  }
  recentDispatchTimestamps.push(now);
  return false;
}

export function reportRendererError(params: {
  errorName?: string;
  message: string;
  stack?: string;
  component?: string;
  severity?: ErrorTelemetrySeverity;
}): void {
  try {
    const sanitized = sanitizeClientTelemetryPayload({
      source: 'desktop-renderer',
      appVersion: APP_VERSION,
      os: getRendererOsLabel(),
      errorName: params.errorName || 'RendererError',
      message: params.message || 'Unhandled renderer error',
      ...(params.stack ? { stack: params.stack } : {}),
      ...(params.component ? { component: params.component } : {}),
      route: typeof window !== 'undefined' ? window.location?.hash || window.location?.pathname || '/' : '/',
      severity: params.severity || 'ERROR',
    });

    if (shouldThrottleRendererReport(sanitized)) {
      return;
    }

    if (typeof window !== 'undefined' && typeof window.mahiAPI?.reportErrorTelemetry === 'function') {
      void Promise.resolve(window.mahiAPI.reportErrorTelemetry(sanitized)).catch(() => undefined);
    }
  } catch {
    // Telemetry must never throw or disrupt renderer execution
  }
}

export function installGlobalRendererErrorHooks(): void {
  if (globalHooksInstalled || typeof window === 'undefined') return;
  globalHooksInstalled = true;

  window.addEventListener('error', (event: ErrorEvent) => {
    const errObj = event.error instanceof Error ? event.error : null;
    reportRendererError({
      errorName: errObj?.name || 'WindowError',
      message: errObj?.message || event.message || 'Unhandled window error',
      stack: errObj?.stack || (event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : undefined),
      component: 'window.onerror',
    });
  });

  window.addEventListener('unhandledrejection', (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    const isErr = reason instanceof Error;
    reportRendererError({
      errorName: isErr ? reason.name || 'UnhandledRejection' : 'UnhandledRejection',
      message: isErr ? reason.message : typeof reason === 'string' ? reason : 'Unhandled promise rejection',
      stack: isErr ? reason.stack : undefined,
      component: 'window.unhandledrejection',
    });
  });
}

export function resetRendererTelemetryForTesting(): void {
  recentSignatures.clear();
  recentDispatchTimestamps = [];
  globalHooksInstalled = false;
}
