/**
 * Fire-and-forget Main-process client for forwarding sanitized crash/error
 * reports to Cloud Gateway (`POST /api/v1/telemetry/error`) with duplicate
 * suppression and offline fault tolerance.
 */

import { getSiteConfig } from '../../10_CONFIG/shared/site-config.js';
import {
  type ClientErrorTelemetryInput,
  sanitizeClientTelemetryPayload,
} from '../../10_CONFIG/shared/telemetry-sanitizer.js';
import { APP_VERSION } from '../../10_CONFIG/shared/version.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('telemetry-client');

const DEDUP_COOLDOWN_MS = 30_000;
const WINDOW_MS = 60_000;
const MAX_REPORTS_PER_WINDOW = 10;

const recentSignatures = new Map<string, number>();
let recentDispatchTimestamps: number[] = [];

function shouldThrottleClientReport(payload: ClientErrorTelemetryInput): boolean {
  const now = Date.now();
  recentDispatchTimestamps = recentDispatchTimestamps.filter((ts) => now - ts < WINDOW_MS);
  if (recentDispatchTimestamps.length >= MAX_REPORTS_PER_WINDOW) {
    return true;
  }

  const key = `${payload.source}|${payload.errorName}|${payload.message}`;
  const prev = recentSignatures.get(key);
  if (prev !== undefined && now - prev < DEDUP_COOLDOWN_MS) {
    return true;
  }

  recentSignatures.set(key, now);
  if (recentSignatures.size > 200) {
    const oldestKey = recentSignatures.keys().next().value;
    if (oldestKey) recentSignatures.delete(oldestKey);
  }
  recentDispatchTimestamps.push(now);
  return false;
}

export async function dispatchTelemetryReportAsync(
  input: ClientErrorTelemetryInput,
  options?: { endpointUrl?: string; allowInTest?: boolean }
): Promise<{ accepted: boolean }> {
  try {
    if (process.env.MAHI_DISABLE_ERROR_TELEMETRY === '1') {
      return { accepted: false };
    }
    if ((process.env.VITEST || process.env.NODE_ENV === 'test') && !options?.allowInTest) {
      return { accepted: false };
    }

    const sanitized = sanitizeClientTelemetryPayload({
      ...input,
      appVersion: input.appVersion || APP_VERSION,
      os: input.os || `${process.platform}-${process.arch}`,
    });

    if (shouldThrottleClientReport(sanitized)) {
      return { accepted: false };
    }

    const endpoint =
      options?.endpointUrl ||
      `${getSiteConfig({ productionFallback: true }).apiUrl.replace(/\/+$/, '')}/api/v1/telemetry/error`;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sanitized),
      signal: AbortSignal.timeout(3000),
    });
    return { accepted: res.ok };
  } catch (err) {
    log.debug('Telemetry dispatch skipped cleanly (offline or unavailable)', {
      err: err instanceof Error ? err.message : String(err),
    });
    return { accepted: false };
  }
}

export function resetTelemetryClientCooldownForTesting(): void {
  recentSignatures.clear();
  recentDispatchTimestamps = [];
}
