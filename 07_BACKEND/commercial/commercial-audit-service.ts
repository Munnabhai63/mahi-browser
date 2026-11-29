import crypto from 'node:crypto';
import { getDatabase, type SqliteWrapper } from '../../06_DATABASE/connection.js';
import type { CommercialAuditLog, CommercialAuditResult, CommercialRole } from '../../10_CONFIG/shared/types/commercial.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('commercial-audit-service');
const MAX_SQLITE_AUDIT_ROWS = 10_000;
const AUDIT_PRUNE_CHECK_INTERVAL = 250;
let auditInsertCountSincePrune = 0;

function pruneSqliteAuditLogsIfOversized(db: SqliteWrapper): void {
  try {
    const countRow = db.prepare('SELECT COUNT(*) as c FROM commercial_audit_logs').get() as { c?: number } | undefined;
    const total = Number(countRow?.c ?? 0);
    if (total > MAX_SQLITE_AUDIT_ROWS + 2_000) {
      db.prepare(`
        DELETE FROM commercial_audit_logs
        WHERE id IN (
          SELECT id FROM commercial_audit_logs
          ORDER BY created_at DESC
          LIMIT -1 OFFSET ?
        )
      `).run(MAX_SQLITE_AUDIT_ROWS);
    }
  } catch (err) {
    log.debug('Skipped SQLite commercial_audit_logs pruning', {
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

interface SqliteCommercialAuditRow {
  id: string;
  actor_id: string;
  actor_name: string;
  actor_role: string;
  action: string;
  target_type: string;
  target_id: string | null;
  details: string;
  ip_address: string | null;
  result: string;
  created_at: string;
}

function ensureAuditTable(db: SqliteWrapper): void {
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS commercial_audit_logs (
        id TEXT PRIMARY KEY,
        actor_id TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        actor_role TEXT NOT NULL,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT,
        details TEXT,
        ip_address TEXT,
        result TEXT NOT NULL DEFAULT 'SUCCESS',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_comm_audit_actor ON commercial_audit_logs(actor_id);
      CREATE INDEX IF NOT EXISTS idx_comm_audit_action ON commercial_audit_logs(action);
      CREATE INDEX IF NOT EXISTS idx_comm_audit_created ON commercial_audit_logs(created_at);
    `);
  } catch (err) {
    log.debug('Skipped commercial_audit_logs DDL ensure', {
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

export function logCommercialAudit(params: {
  actorId: string;
  actorName: string;
  actorRole: CommercialRole;
  action: string;
  targetType: string;
  targetId?: string;
  details: string;
  ipAddress?: string;
  result?: CommercialAuditResult;
}): CommercialAuditLog {
  const db = getDatabase();
  ensureAuditTable(db);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const result = params.result || 'SUCCESS';

  // Sanitize details to never log raw passwords, authorization tokens, or full secrets
  const sanitizedDetails = params.details
    .replace(/("?password"?\s*[:=]\s*)"[^"]+"/gi, '$1"***"')
    .replace(/("?token"?\s*[:=]\s*)"[^"]+"/gi, '$1"***"')
    .replace(/("?secret"?\s*[:=]\s*)"[^"]+"/gi, '$1"***"');

  db.prepare(`
    INSERT INTO commercial_audit_logs (
      id, actor_id, actor_name, actor_role, action,
      target_type, target_id, details, ip_address, result, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    params.actorId,
    params.actorName,
    params.actorRole,
    params.action,
    params.targetType,
    params.targetId || null,
    sanitizedDetails,
    params.ipAddress || '127.0.0.1',
    result,
    now
  );

  auditInsertCountSincePrune++;
  if (auditInsertCountSincePrune >= AUDIT_PRUNE_CHECK_INTERVAL) {
    auditInsertCountSincePrune = 0;
    pruneSqliteAuditLogsIfOversized(db);
  }

  return {
    id,
    actorId: params.actorId,
    actorName: params.actorName,
    actorRole: params.actorRole,
    action: params.action,
    targetType: params.targetType,
    targetId: params.targetId,
    details: sanitizedDetails,
    ipAddress: params.ipAddress || '127.0.0.1',
    result,
    createdAt: now,
  };
}

export function getCommercialAuditLogs(filter?: {
  action?: string;
  actorRole?: string;
  result?: string;
  searchQuery?: string;
  limit?: number;
  offset?: number;
}): { logs: CommercialAuditLog[]; total: number } {
  const db = getDatabase();
  ensureAuditTable(db);
  let query = 'SELECT * FROM commercial_audit_logs WHERE 1=1';
  let countQuery = 'SELECT COUNT(*) as count FROM commercial_audit_logs WHERE 1=1';
  const params: Array<string | number> = [];
  const countParams: Array<string | number> = [];

  if (filter?.action) {
    query += ' AND action = ?';
    countQuery += ' AND action = ?';
    params.push(filter.action);
    countParams.push(filter.action);
  }

  if (filter?.actorRole) {
    query += ' AND actor_role = ?';
    countQuery += ' AND actor_role = ?';
    params.push(filter.actorRole);
    countParams.push(filter.actorRole);
  }

  if (filter?.result) {
    query += ' AND result = ?';
    countQuery += ' AND result = ?';
    params.push(filter.result);
    countParams.push(filter.result);
  }

  if (filter?.searchQuery) {
    const term = `%${filter.searchQuery}%`;
    query += ' AND (actor_name LIKE ? OR action LIKE ? OR details LIKE ? OR target_type LIKE ?)';
    countQuery += ' AND (actor_name LIKE ? OR action LIKE ? OR details LIKE ? OR target_type LIKE ?)';
    params.push(term, term, term, term);
    countParams.push(term, term, term, term);
  }

  query += ' ORDER BY created_at DESC';

  const limit = Math.min(100, Math.max(1, filter?.limit || 50));
  const offset = Math.max(0, filter?.offset || 0);

  query += ' LIMIT ? OFFSET ?';
  params.push(limit, offset);

  const total = db.prepare(countQuery).get<{ count: number }>(...countParams)?.count || 0;
  const rows = db.prepare(query).all<SqliteCommercialAuditRow>(...params);

  const logs = rows.map((r) => ({
    id: r.id,
    actorId: r.actor_id,
    actorName: r.actor_name,
    actorRole: r.actor_role as CommercialRole,
    action: r.action,
    targetType: r.target_type,
    targetId: r.target_id || undefined,
    details: r.details,
    ipAddress: r.ip_address || undefined,
    result: r.result as CommercialAuditResult,
    createdAt: r.created_at,
  }));

  return { logs, total };
}
