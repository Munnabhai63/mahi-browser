import crypto from 'node:crypto';
import { getDatabase } from '../../06_DATABASE/connection.js';
import { resolvePgClient } from '../../06_DATABASE/prisma-client.js';
import type { ActivityLogItem, ActivityLogFilter, LogCategory, LogSeverity } from '../../10_CONFIG/shared/types/logs.js';
import { sanitizeSensitiveString, sanitizeObject } from '../../08_SECURITY/sanitizer.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('audit-service');

type LogListener = (log: ActivityLogItem) => void;
const listeners: Set<LogListener> = new Set();

export function addLogListener(listener: LogListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notifyAuditListeners(logItem: ActivityLogItem): void {
  for (const listener of listeners) {
    try {
      listener(logItem);
    } catch (listenerErr) {
      log.debug('Audit log listener threw asynchronously', {
        err: listenerErr instanceof Error ? listenerErr.message : String(listenerErr),
      });
    }
  }
}

function buildAuditLogItem(
  category: LogCategory,
  severity: LogSeverity,
  action: string,
  details: string,
  profileId?: string,
  profileName?: string,
  metadata?: Record<string, unknown>
): { item: ActivityLogItem; metaJson: string | null } {
  const id = crypto.randomUUID();
  const timestamp = new Date().toISOString();
  const cleanDetails = sanitizeSensitiveString(details);
  const cleanMeta = metadata ? sanitizeObject(metadata) : null;
  const metaJson = cleanMeta ? JSON.stringify(cleanMeta) : null;
  return {
    item: {
      id,
      timestamp,
      category,
      severity,
      action,
      details: cleanDetails,
      profileId,
      profileName,
      metadata: cleanMeta || undefined,
    },
    metaJson,
  };
}

export async function logActivityAsync(
  category: LogCategory,
  severity: LogSeverity,
  action: string,
  details: string,
  profileId?: string,
  profileName?: string,
  metadata?: Record<string, unknown>
): Promise<ActivityLogItem> {
  const pg = resolvePgClient(['audit_logs'], 'AuditService');
  if (!pg) {
    return logActivity(category, severity, action, details, profileId, profileName, metadata);
  }

  const { item, metaJson } = buildAuditLogItem(category, severity, action, details, profileId, profileName, metadata);
  await pg.audit_logs.create({
    data: {
      id: item.id,
      timestamp: item.timestamp,
      category: item.category,
      severity: item.severity,
      action: item.action,
      details: item.details,
      profile_id: item.profileId || null,
      profile_name: item.profileName || null,
      metadata_json: metaJson,
    },
  });
  notifyAuditListeners(item);
  return item;
}

export function logActivity(
  category: LogCategory,
  severity: LogSeverity,
  action: string,
  details: string,
  profileId?: string,
  profileName?: string,
  metadata?: Record<string, unknown>
): ActivityLogItem {
  const { item: logItem, metaJson } = buildAuditLogItem(
    category,
    severity,
    action,
    details,
    profileId,
    profileName,
    metadata
  );

  const pg = resolvePgClient(['audit_logs'], 'AuditService');
  if (pg) {
    void pg.audit_logs
      .create({
        data: {
          id: logItem.id,
          timestamp: logItem.timestamp,
          category: logItem.category,
          severity: logItem.severity,
          action: logItem.action,
          details: logItem.details,
          profile_id: logItem.profileId || null,
          profile_name: logItem.profileName || null,
          metadata_json: metaJson,
        },
      })
      .catch((err: unknown) => {
        log.warn('Failed persisting activity log to PostgreSQL', {
          action,
          err: err instanceof Error ? err.message : String(err),
        });
      });
    notifyAuditListeners(logItem);
    return logItem;
  }

  const db = getDatabase();
  db.prepare(`
    INSERT INTO audit_logs (id, timestamp, category, severity, action, details, profile_id, profile_name, metadata_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    logItem.id,
    logItem.timestamp,
    logItem.category,
    logItem.severity,
    logItem.action,
    logItem.details,
    logItem.profileId || null,
    logItem.profileName || null,
    metaJson
  );

  notifyAuditListeners(logItem);
  return logItem;
}

export async function getActivityLogsAsync(filter: ActivityLogFilter = {}): Promise<ActivityLogItem[]> {
  const pg = resolvePgClient(['audit_logs'], 'AuditService');
  if (!pg) {
    return getActivityLogs(filter);
  }

  const where: Record<string, unknown> = {};
  if (filter.category) where.category = filter.category;
  if (filter.severity) where.severity = filter.severity;
  if (filter.profileId) where.profile_id = filter.profileId;
  if (filter.searchQuery) {
    where.OR = [
      { action: { contains: filter.searchQuery, mode: 'insensitive' } },
      { details: { contains: filter.searchQuery, mode: 'insensitive' } },
      { profile_name: { contains: filter.searchQuery, mode: 'insensitive' } },
    ];
  }

  const rows = await pg.audit_logs.findMany({
    where,
    orderBy: { timestamp: 'desc' },
    take: filter.limit || 200,
  });

  return rows.map((row) => ({
    id: row.id,
    timestamp: row.timestamp,
    category: row.category as LogCategory,
    severity: row.severity as LogSeverity,
    action: row.action,
    details: row.details,
    profileId: row.profile_id || undefined,
    profileName: row.profile_name || undefined,
    metadata: row.metadata_json ? (JSON.parse(row.metadata_json) as Record<string, unknown>) : undefined,
  }));
}

export function getActivityLogs(filter: ActivityLogFilter = {}): ActivityLogItem[] {
  const db = getDatabase();
  let query = 'SELECT * FROM audit_logs WHERE 1=1';
  const params: unknown[] = [];

  if (filter.category) {
    query += ' AND category = ?';
    params.push(filter.category);
  }
  if (filter.severity) {
    query += ' AND severity = ?';
    params.push(filter.severity);
  }
  if (filter.profileId) {
    query += ' AND profile_id = ?';
    params.push(filter.profileId);
  }
  if (filter.searchQuery) {
    query += ' AND (action LIKE ? OR details LIKE ? OR profile_name LIKE ?)';
    const term = `%${filter.searchQuery}%`;
    params.push(term, term, term);
  }

  query += ' ORDER BY timestamp DESC LIMIT ?';
  params.push(filter.limit || 200);

  const rows = db.prepare(query).all(...params) as {
    id: string;
    timestamp: string;
    category: string;
    severity: string;
    action: string;
    details: string;
    profile_id: string | null;
    profile_name: string | null;
    metadata_json: string | null;
  }[];

  return rows.map((row) => ({
    id: row.id,
    timestamp: row.timestamp,
    category: row.category as LogCategory,
    severity: row.severity as LogSeverity,
    action: row.action,
    details: row.details,
    profileId: row.profile_id || undefined,
    profileName: row.profile_name || undefined,
    metadata: row.metadata_json ? JSON.parse(row.metadata_json) : undefined,
  }));
}

export function clearActivityLogs(): boolean {
  const db = getDatabase();
  db.prepare('DELETE FROM audit_logs').run();
  return true;
}

export async function clearActivityLogsAsync(): Promise<boolean> {
  const pg = resolvePgClient(['audit_logs'], 'AuditService');
  if (!pg) return clearActivityLogs();
  await pg.audit_logs.deleteMany({});
  return true;
}
