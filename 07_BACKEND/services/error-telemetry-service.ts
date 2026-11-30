/**
 * Real-Time Crash & Error Telemetry Service
 *
 * Accepts sanitized crash/error summaries from Desktop Main, Desktop Renderer,
 * and Fastify Cloud Gateway, deduplicates them deterministically into existing
 * `audit_logs` (PostgreSQL with RLS on Cloud Gateway, SQLite in desktop/tests),
 * and optionally forwards sanitized events to Sentry when `SENTRY_DSN` is set.
 */

import crypto from 'node:crypto';
import { getDatabase } from '../../06_DATABASE/connection.js';
import { resolvePgClient } from '../../06_DATABASE/prisma-client.js';
import {
  type ClientErrorTelemetryInput,
  type ErrorTelemetrySeverity,
  type ErrorTelemetrySource,
  sanitizeTelemetryText,
  truncateTelemetryText,
} from '../../10_CONFIG/shared/telemetry-sanitizer.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('error-telemetry');

export const ERROR_TELEMETRY_CATEGORY = 'ERROR_TELEMETRY';

export interface TelemetryIngestInput extends ClientErrorTelemetryInput {}

export interface ErrorTelemetryMetadata {
  source: ErrorTelemetrySource;
  appVersion: string;
  os: string;
  errorName: string;
  message: string;
  stackHash: string;
  stackPreview?: string;
  route?: string;
  statusCode?: number;
  component?: string;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
  sentryForwarded: boolean;
}

export interface ErrorTelemetryRecord {
  id: string;
  severity: ErrorTelemetrySeverity;
  source: ErrorTelemetrySource;
  appVersion: string;
  os: string;
  errorName: string;
  message: string;
  stackHash: string;
  stackPreview?: string;
  route?: string;
  statusCode?: number;
  component?: string;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
  sentryForwarded: boolean;
}

export interface ErrorTelemetryListResult {
  store: 'postgres' | 'sqlite';
  items: ErrorTelemetryRecord[];
  summary: {
    totalGroups: number;
    totalOccurrences: number;
    bySource: Record<ErrorTelemetrySource, number>;
  };
}

function normalizeForFingerprint(text: string): string {
  return text
    .toLowerCase()
    .replace(/0x[0-9a-f]+/gi, '0xADDR')
    .replace(/\b\d+\b/g, 'N')
    .replace(/\s+/g, ' ')
    .trim();
}

export function computeErrorStackHash(input: {
  source: ErrorTelemetrySource;
  errorName: string;
  message: string;
  stack?: string;
  explicitHash?: string;
}): string {
  if (input.explicitHash && /^[a-fA-F0-9]{8,64}$/.test(input.explicitHash.trim())) {
    return input.explicitHash.trim().toLowerCase().slice(0, 32);
  }
  const topFrames = (input.stack || '')
    .split(/\r?\n/)
    .slice(0, 5)
    .map(normalizeForFingerprint)
    .join('|');
  const seed = [
    input.source,
    normalizeForFingerprint(input.errorName),
    topFrames || normalizeForFingerprint(input.message),
  ].join('::');
  return crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16);
}

export function buildTelemetryRecordId(source: ErrorTelemetrySource, appVersion: string, stackHash: string): string {
  const digest = crypto
    .createHash('sha256')
    .update(`${source}|${appVersion}|${stackHash}`)
    .digest('hex')
    .slice(0, 28);
  return `errtel_${digest}`;
}

export function parseSentryDsn(dsn: string): { storeUrl: string; publicKey: string } | null {
  try {
    const parsed = new URL(dsn.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const publicKey = decodeURIComponent(parsed.username || '');
    const pathParts = parsed.pathname.split('/').filter(Boolean);
    const projectId = pathParts.pop();
    if (!publicKey || !projectId || !/^\d+$/.test(projectId)) return null;
    const prefix = pathParts.length ? `/${pathParts.join('/')}` : '';
    return {
      storeUrl: `${parsed.protocol}//${parsed.host}${prefix}/api/${projectId}/store/`,
      publicKey,
    };
  } catch {
    return null;
  }
}

async function forwardToSentryIfConfigured(record: {
  errorName: string;
  message: string;
  stackPreview?: string;
  source: ErrorTelemetrySource;
  appVersion: string;
  os: string;
  stackHash: string;
  route?: string;
  severity: ErrorTelemetrySeverity;
}): Promise<boolean> {
  const rawDsn = (process.env.SENTRY_DSN || '').trim();
  if (!rawDsn) return false;
  const parsed = parseSentryDsn(rawDsn);
  if (!parsed) return false;

  const eventPayload = {
    event_id: crypto.randomUUID().replace(/-/g, ''),
    platform: record.source === 'desktop-renderer' ? 'javascript' : 'node',
    level: record.severity === 'WARNING' ? 'warning' : record.severity === 'CRITICAL' ? 'fatal' : 'error',
    release: `mahi-browser@${record.appVersion}`,
    environment: process.env.NODE_ENV || 'production',
    fingerprint: [record.source, record.stackHash],
    tags: {
      source: record.source,
      os: record.os,
      stackHash: record.stackHash,
      ...(record.route ? { route: record.route } : {}),
    },
    exception: {
      values: [
        {
          type: record.errorName,
          value: record.message,
        },
      ],
    },
    extra: {
      stackPreview: record.stackPreview || '',
    },
  };

  try {
    const res = await fetch(parsed.storeUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=mahi-telemetry/1.0, sentry_key=${parsed.publicKey}`,
      },
      body: JSON.stringify(eventPayload),
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch (err) {
    log.debug('Optional Sentry telemetry forward skipped', {
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

function buildSanitizedTelemetryData(rawInput: TelemetryIngestInput): {
  id: string;
  now: string;
  severity: ErrorTelemetrySeverity;
  action: string;
  details: string;
  meta: ErrorTelemetryMetadata;
} {
  const source: ErrorTelemetrySource = rawInput.source;
  const appVersion = truncateTelemetryText((rawInput.appVersion || '0.0.0').trim(), 40) || '0.0.0';
  const os = sanitizeTelemetryText(rawInput.os || 'unknown', 80) || 'unknown';
  const errorName = sanitizeTelemetryText(rawInput.errorName || 'Error', 120) || 'Error';
  const message = sanitizeTelemetryText(rawInput.message || 'Unknown error', 500) || 'Unknown error';
  const stackPreview = rawInput.stack ? sanitizeTelemetryText(rawInput.stack, 1800) : undefined;
  const route = rawInput.route ? sanitizeTelemetryText(rawInput.route, 200) : undefined;
  const component = rawInput.component ? sanitizeTelemetryText(rawInput.component, 120) : undefined;
  const statusCode = typeof rawInput.statusCode === 'number' ? rawInput.statusCode : undefined;
  const severity: ErrorTelemetrySeverity = rawInput.severity || (source === 'desktop-main' || (statusCode ?? 0) >= 500 ? 'CRITICAL' : 'ERROR');

  const stackHash = computeErrorStackHash({
    source,
    errorName,
    message,
    stack: stackPreview,
    explicitHash: rawInput.stackHash,
  });

  const now = new Date().toISOString();
  const id = buildTelemetryRecordId(source, appVersion, stackHash);
  const action = truncateTelemetryText(`${source}:${errorName}`, 140);
  const details = truncateTelemetryText(`[${source}] ${errorName}: ${message}`, 550);

  return {
    id,
    now,
    severity,
    action,
    details,
    meta: {
      source,
      appVersion,
      os,
      errorName,
      message,
      stackHash,
      ...(stackPreview ? { stackPreview } : {}),
      ...(route ? { route } : {}),
      ...(statusCode !== undefined ? { statusCode } : {}),
      ...(component ? { component } : {}),
      count: 1,
      firstSeenAt: now,
      lastSeenAt: now,
      sentryForwarded: false,
    },
  };
}

function mergeTelemetryMeta(existingMetaJson: string | null | undefined, incoming: ErrorTelemetryMetadata): ErrorTelemetryMetadata {
  let prevCount = 0;
  let prevFirstSeen = incoming.firstSeenAt;
  let prevForwarded = false;
  if (existingMetaJson) {
    try {
      const parsed = JSON.parse(existingMetaJson) as Partial<ErrorTelemetryMetadata>;
      prevCount = typeof parsed.count === 'number' && parsed.count > 0 ? parsed.count : 1;
      if (typeof parsed.firstSeenAt === 'string' && parsed.firstSeenAt) {
        prevFirstSeen = parsed.firstSeenAt;
      }
      prevForwarded = Boolean(parsed.sentryForwarded);
    } catch {
      prevCount = 1;
    }
  }
  return {
    ...incoming,
    count: prevCount + 1,
    firstSeenAt: prevFirstSeen,
    lastSeenAt: incoming.lastSeenAt,
    sentryForwarded: incoming.sentryForwarded || prevForwarded,
  };
}

function rowToTelemetryRecord(row: {
  id: string;
  timestamp: string;
  severity: string;
  action: string;
  details: string;
  profile_id: string | null;
  profile_name: string | null;
  metadata_json: string | null;
}): ErrorTelemetryRecord {
  let meta: Partial<ErrorTelemetryMetadata> = {};
  if (row.metadata_json) {
    try {
      meta = JSON.parse(row.metadata_json) as Partial<ErrorTelemetryMetadata>;
    } catch {
      meta = {};
    }
  }

  const rawSource = meta.source || row.action.split(':')[0];
  const source: ErrorTelemetrySource =
    rawSource === 'desktop-main' || rawSource === 'desktop-renderer' || rawSource === 'gateway'
      ? rawSource
      : 'gateway';

  const severity: ErrorTelemetrySeverity =
    row.severity === 'WARNING' || row.severity === 'CRITICAL' ? row.severity : 'ERROR';

  return {
    id: row.id,
    severity,
    source,
    appVersion: String(meta.appVersion || row.profile_name || 'unknown'),
    os: String(meta.os || 'unknown'),
    errorName: String(meta.errorName || row.action.split(':').slice(1).join(':') || 'Error'),
    message: String(meta.message || row.details || ''),
    stackHash: String(meta.stackHash || row.profile_id || ''),
    ...(meta.stackPreview ? { stackPreview: meta.stackPreview } : {}),
    ...(meta.route ? { route: meta.route } : {}),
    ...(typeof meta.statusCode === 'number' ? { statusCode: meta.statusCode } : {}),
    ...(meta.component ? { component: meta.component } : {}),
    count: typeof meta.count === 'number' && meta.count > 0 ? meta.count : 1,
    firstSeenAt: String(meta.firstSeenAt || row.timestamp),
    lastSeenAt: String(meta.lastSeenAt || row.timestamp),
    sentryForwarded: Boolean(meta.sentryForwarded),
  };
}

/**
 * Persists a sanitized telemetry report into `audit_logs` (deduplicated by `source + appVersion + stackHash`).
 */
export async function recordErrorTelemetryAsync(input: TelemetryIngestInput): Promise<ErrorTelemetryRecord> {
  const prepared = buildSanitizedTelemetryData(input);
  const sentryForwarded = await forwardToSentryIfConfigured({
    errorName: prepared.meta.errorName,
    message: prepared.meta.message,
    stackPreview: prepared.meta.stackPreview,
    source: prepared.meta.source,
    appVersion: prepared.meta.appVersion,
    os: prepared.meta.os,
    stackHash: prepared.meta.stackHash,
    route: prepared.meta.route,
    severity: prepared.severity,
  });
  prepared.meta.sentryForwarded = sentryForwarded;

  const pg = resolvePgClient(['audit_logs'], 'ErrorTelemetryService');
  if (pg) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const existing = await pg.audit_logs.findUnique({ where: { id: prepared.id } });
      if (!existing) {
        try {
          const created = await pg.audit_logs.create({
            data: {
              id: prepared.id,
              timestamp: prepared.now,
              category: ERROR_TELEMETRY_CATEGORY,
              severity: prepared.severity,
              action: prepared.action,
              details: prepared.details,
              profile_id: prepared.meta.stackHash,
              profile_name: prepared.meta.appVersion,
              metadata_json: JSON.stringify(prepared.meta),
            },
          });
          return rowToTelemetryRecord(created);
        } catch (createErr: unknown) {
          const errCode = (createErr as { code?: string })?.code;
          if (errCode === 'P2002' && attempt < 2) continue;
          throw createErr;
        }
      }

      const mergedMeta = mergeTelemetryMeta(existing.metadata_json, prepared.meta);
      const updated = await pg.audit_logs.update({
        where: { id: prepared.id },
        data: {
          timestamp: prepared.now,
          severity: prepared.severity,
          action: prepared.action,
          details: prepared.details,
          profile_id: mergedMeta.stackHash,
          profile_name: mergedMeta.appVersion,
          metadata_json: JSON.stringify(mergedMeta),
        },
      });
      return rowToTelemetryRecord(updated);
    }
    throw new Error('Failed persisting deduplicated error telemetry record to PostgreSQL');
  }

  const db = getDatabase();
  const existingRow = db
    .prepare('SELECT metadata_json FROM audit_logs WHERE id = ?')
    .get(prepared.id) as { metadata_json: string | null } | undefined;

  const finalMeta = existingRow ? mergeTelemetryMeta(existingRow.metadata_json, prepared.meta) : prepared.meta;
  const finalMetaJson = JSON.stringify(finalMeta);

  db.prepare(`
    INSERT INTO audit_logs (id, timestamp, category, severity, action, details, profile_id, profile_name, metadata_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      timestamp = excluded.timestamp,
      severity = excluded.severity,
      action = excluded.action,
      details = excluded.details,
      profile_id = excluded.profile_id,
      profile_name = excluded.profile_name,
      metadata_json = excluded.metadata_json
  `).run(
    prepared.id,
    prepared.now,
    ERROR_TELEMETRY_CATEGORY,
    prepared.severity,
    prepared.action,
    prepared.details,
    finalMeta.stackHash,
    finalMeta.appVersion,
    finalMetaJson
  );

  return rowToTelemetryRecord({
    id: prepared.id,
    timestamp: prepared.now,
    severity: prepared.severity,
    action: prepared.action,
    details: prepared.details,
    profile_id: finalMeta.stackHash,
    profile_name: finalMeta.appVersion,
    metadata_json: finalMetaJson,
  });
}

export async function listErrorTelemetryAsync(filter?: {
  source?: string;
  appVersion?: string;
  search?: string;
  limit?: number;
}): Promise<ErrorTelemetryListResult> {
  const limit = Math.max(1, Math.min(200, filter?.limit || 100));
  const pg = resolvePgClient(['audit_logs'], 'ErrorTelemetryService');

  let rawRows: Array<{
    id: string;
    timestamp: string;
    severity: string;
    action: string;
    details: string;
    profile_id: string | null;
    profile_name: string | null;
    metadata_json: string | null;
  }> = [];
  let store: 'postgres' | 'sqlite' = 'sqlite';

  if (pg) {
    store = 'postgres';
    rawRows = await pg.audit_logs.findMany({
      where: { category: ERROR_TELEMETRY_CATEGORY },
      orderBy: { timestamp: 'desc' },
      take: 300,
    });
  } else {
    const db = getDatabase();
    rawRows = db
      .prepare('SELECT * FROM audit_logs WHERE category = ? ORDER BY timestamp DESC LIMIT ?')
      .all(ERROR_TELEMETRY_CATEGORY, 300) as typeof rawRows;
  }

  let items = rawRows.map(rowToTelemetryRecord);

  const bySource: Record<ErrorTelemetrySource, number> = {
    'desktop-main': 0,
    'desktop-renderer': 0,
    gateway: 0,
  };
  let totalOccurrences = 0;
  for (const item of items) {
    bySource[item.source] += item.count;
    totalOccurrences += item.count;
  }
  const totalGroups = items.length;

  if (filter?.source && filter.source !== 'ALL') {
    items = items.filter((item) => item.source === filter.source);
  }
  if (filter?.appVersion) {
    items = items.filter((item) => item.appVersion === filter.appVersion);
  }
  if (filter?.search) {
    const q = filter.search.toLowerCase();
    items = items.filter(
      (item) =>
        item.errorName.toLowerCase().includes(q) ||
        item.message.toLowerCase().includes(q) ||
        item.stackHash.toLowerCase().includes(q) ||
        item.appVersion.toLowerCase().includes(q) ||
        (item.route || '').toLowerCase().includes(q)
    );
  }

  items.sort((a, b) => {
    const timeDiff = b.lastSeenAt.localeCompare(a.lastSeenAt);
    if (timeDiff !== 0) return timeDiff;
    return b.count - a.count;
  });

  return {
    store,
    items: items.slice(0, limit),
    summary: {
      totalGroups,
      totalOccurrences,
      bySource,
    },
  };
}
