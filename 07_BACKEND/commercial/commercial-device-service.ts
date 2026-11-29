import crypto from 'node:crypto';
import os from 'node:os';
import { getDatabase, type SqliteWrapper } from '../../06_DATABASE/connection.js';
import { resolvePgClient } from '../../06_DATABASE/prisma-client.js';
import type { CommercialDevice, CommercialDeviceStatus, CommercialRole } from '../../10_CONFIG/shared/types/commercial.js';
import {
  getDeviceId,
  getLegacyDeviceId,
  getDeviceName,
  collectHardwareSignals,
  isSameDevice,
  type HardwareSignals,
} from '../../03_HARDWARE/device-id.js';
import { logCommercialAudit, logCommercialAuditAsync } from './commercial-audit-service.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('commercial-device-service');

const DEVICE_LIMIT_AUDIT_COOLDOWN_MS = 15 * 60 * 1000;
const MAX_COOLDOWN_ENTRIES = 5_000;
const deviceLimitAuditCooldown = new Map<string, number>();

function shouldLogDeviceLimitDenied(userId: string, deviceId: string): boolean {
  const key = `${userId}:${deviceId}`;
  const nowMs = Date.now();
  const lastLoggedAt = deviceLimitAuditCooldown.get(key);
  if (lastLoggedAt !== undefined && nowMs - lastLoggedAt < DEVICE_LIMIT_AUDIT_COOLDOWN_MS) {
    return false;
  }
  if (deviceLimitAuditCooldown.size >= MAX_COOLDOWN_ENTRIES) {
    deviceLimitAuditCooldown.clear();
  }
  deviceLimitAuditCooldown.set(key, nowMs);
  return true;
}

interface SqliteCommercialDeviceRow {
  id: string;
  user_id: string;
  license_id: string | null;
  device_id: string;
  device_name: string;
  os_info: string;
  client_version: string;
  ip_address: string | null;
  activated_at: string;
  last_seen_at: string;
  status: string;
  legacy_device_id?: string | null;
  hardware_signals_json?: string | null;
}

function ensureDeviceColumns(db: SqliteWrapper): void {
  try {
    const cols = db.prepare('PRAGMA table_info(commercial_devices)').all() as { name: string }[];
    const colNames = new Set(cols.map((c) => c.name));
    if (!colNames.has('status')) db.exec("ALTER TABLE commercial_devices ADD COLUMN status TEXT NOT NULL DEFAULT 'ACTIVE'");
    if (!colNames.has('license_id')) db.exec('ALTER TABLE commercial_devices ADD COLUMN license_id TEXT');
    if (!colNames.has('os_info')) db.exec('ALTER TABLE commercial_devices ADD COLUMN os_info TEXT');
    if (!colNames.has('client_version')) db.exec('ALTER TABLE commercial_devices ADD COLUMN client_version TEXT');
    if (!colNames.has('activated_at')) db.exec('ALTER TABLE commercial_devices ADD COLUMN activated_at TEXT');
    if (!colNames.has('legacy_device_id')) db.exec('ALTER TABLE commercial_devices ADD COLUMN legacy_device_id TEXT');
    if (!colNames.has('hardware_signals_json')) db.exec('ALTER TABLE commercial_devices ADD COLUMN hardware_signals_json TEXT');
  } catch (err) {
    log.debug('Skipped commercial_devices column ensure', {
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

export function registerOrUpdateDevice(params: {
  userId: string;
  licenseId?: string;
  deviceId?: string;
  legacyDeviceId?: string;
  hardwareSignals?: Partial<HardwareSignals>;
  deviceName?: string;
  maxAllowedDevices?: number;
  ipAddress?: string;
}): { success: boolean; device?: CommercialDevice; message?: string } {
  const db = getDatabase();
  ensureDeviceColumns(db);
  const usingDefaultMachine = !params.deviceId;
  const deviceId = params.deviceId || getDeviceId();
  const legacyDeviceId = params.legacyDeviceId ?? (usingDefaultMachine ? getLegacyDeviceId() : undefined);
  const hardwareSignals = params.hardwareSignals ?? (usingDefaultMachine ? collectHardwareSignals() : undefined);
  const signalsJson = hardwareSignals ? JSON.stringify(hardwareSignals) : null;
  const deviceName = params.deviceName || getDeviceName();
  const osInfo = `${os.type()} ${os.release()} (${os.arch()})`;
  const clientVersion = '1.0.0';
  const now = new Date().toISOString();
  const maxAllowed = params.maxAllowedDevices && params.maxAllowedDevices > 0 ? params.maxAllowedDevices : 1;

  // Check if device already exists for this user (exact ID, legacy v1.2.2 ID, or 2-of-3 fuzzy hardware match)
  const userRows = db.prepare(
    'SELECT * FROM commercial_devices WHERE user_id = ?'
  ).all<SqliteCommercialDeviceRow>(params.userId);

  let existing: SqliteCommercialDeviceRow | undefined = userRows.find((r) => r.device_id === deviceId);
  if (!existing) {
    existing = userRows.find((r) => {
      let parsedSignals: Partial<HardwareSignals> | undefined;
      if (r.hardware_signals_json) {
        try {
          parsedSignals = JSON.parse(r.hardware_signals_json);
        } catch (parseErr) {
          log.warn('Failed parsing stored device hardware_signals_json', {
            deviceId: r.device_id,
            err: parseErr instanceof Error ? parseErr.message : String(parseErr),
          });
        }
      }
      return isSameDevice(
        { deviceId, legacyDeviceId, signals: hardwareSignals },
        { deviceId: r.device_id, legacyDeviceId: r.legacy_device_id || undefined, signals: parsedSignals }
      );
    });
  }

  if (existing) {
    if (existing.status === 'REVOKED') {
      return {
        success: false,
        message: 'This device has been revoked. Please contact an administrator or remove other devices to reactivate.',
      };
    }

    // Update last seen, heartbeat, and seamlessly upgrade legacy/fuzzy binding to current stable deviceId
    db.prepare(`
      UPDATE commercial_devices
      SET last_seen_at = ?,
          device_id = ?,
          legacy_device_id = COALESCE(?, legacy_device_id),
          hardware_signals_json = COALESCE(?, hardware_signals_json),
          device_name = ?,
          ip_address = ?,
          status = 'ACTIVE'
      WHERE id = ?
    `).run(
      now,
      deviceId,
      legacyDeviceId || null,
      signalsJson,
      deviceName,
      params.ipAddress || existing.ip_address || '127.0.0.1',
      existing.id
    );

    const updatedDevice = getDeviceRecordById(existing.id);
    if (!updatedDevice) {
      throw new Error(`Device ${existing.id} could not be retrieved`);
    }
    return {
      success: true,
      device: updatedDevice,
      message: 'Device active.',
    };
  }

  // Count current active devices for this user
  const activeCount = (db.prepare(
    "SELECT COUNT(*) as count FROM commercial_devices WHERE user_id = ? AND status = 'ACTIVE'"
  ).get(params.userId) as { count?: number } | undefined)?.count || 0;

  if (activeCount >= maxAllowed) {
    if (shouldLogDeviceLimitDenied(params.userId, deviceId)) {
      logCommercialAudit({
        actorId: params.userId,
        actorName: 'User',
        actorRole: 'USER',
        action: 'DEVICE_LIMIT_DENIED',
        targetType: 'DEVICE',
        targetId: deviceId,
        details: `Device activation denied. Active devices (${activeCount}/${maxAllowed}) reached for device "${deviceName}"`,
        ipAddress: params.ipAddress,
        result: 'WARNING',
      });
    }

    return {
      success: false,
      message: `Device activation limit reached (${activeCount}/${maxAllowed}). Please remove an existing device first.`,
    };
  }

  const id = `dev_${crypto.randomUUID()}`;
  db.prepare(`
    INSERT INTO commercial_devices (
      id, user_id, license_id, device_id, legacy_device_id, hardware_signals_json, device_name, os_info, client_version, ip_address, activated_at, last_seen_at, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?)
  `).run(
    id,
    params.userId,
    params.licenseId || null,
    deviceId,
    legacyDeviceId || null,
    signalsJson,
    deviceName,
    osInfo,
    clientVersion,
    params.ipAddress || '127.0.0.1',
    now,
    now,
    now
  );

  logCommercialAudit({
    actorId: params.userId,
    actorName: 'User',
    actorRole: 'USER',
    action: 'DEVICE_ACTIVATED',
    targetType: 'DEVICE',
    targetId: deviceId,
    details: `New device activated: "${deviceName}" (ID: ${deviceId})`,
    ipAddress: params.ipAddress,
    result: 'SUCCESS',
  });

  const createdDevice = getDeviceRecordById(id);
  if (!createdDevice) {
    throw new Error(`Activated device ${id} could not be retrieved`);
  }
  return {
    success: true,
    device: createdDevice,
    message: 'Device registered successfully.',
  };
}

export function getUserDevices(userId: string): CommercialDevice[] {
  const db = getDatabase();
  const rows = db.prepare('SELECT * FROM commercial_devices WHERE user_id = ? ORDER BY activated_at DESC').all<SqliteCommercialDeviceRow>(userId);
  return rows.map(mapRowToDevice);
}

export function getAllCommercialDevices(filter?: { status?: string; searchQuery?: string }): CommercialDevice[] {
  const db = getDatabase();
  let query = 'SELECT * FROM commercial_devices WHERE 1=1';
  const params: string[] = [];

  if (filter?.status) {
    query += ' AND status = ?';
    params.push(filter.status);
  }

  if (filter?.searchQuery) {
    const term = `%${filter.searchQuery}%`;
    query += ' AND (device_name LIKE ? OR device_id LIKE ? OR user_id LIKE ?)';
    params.push(term, term, term);
  }

  query += ' ORDER BY last_seen_at DESC';
  const rows = db.prepare(query).all<SqliteCommercialDeviceRow>(...params);
  return rows.map(mapRowToDevice);
}

export function getDeviceRecordById(id: string): CommercialDevice | null {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM commercial_devices WHERE id = ?').get(id) as SqliteCommercialDeviceRow | undefined;
  if (!row) return null;
  return mapRowToDevice(row);
}

export function revokeCommercialDevice(
  deviceId: string,
  actor: { id: string; name: string; role: CommercialRole },
  userId?: string
): boolean {
  const db = getDatabase();
  let res: { changes: number };
  if (userId) {
    res = db.prepare("UPDATE commercial_devices SET status = 'REVOKED' WHERE device_id = ? AND user_id = ?").run(deviceId, userId);
  } else {
    res = db.prepare("UPDATE commercial_devices SET status = 'REVOKED' WHERE device_id = ?").run(deviceId);
  }

  if (res.changes > 0) {
    logCommercialAudit({
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: 'DEVICE_REVOKED',
      targetType: 'DEVICE',
      targetId: deviceId,
      details: `Revoked authorization for device ID: ${deviceId}`,
      result: 'WARNING',
    });
    return true;
  }
  return false;
}

export function deleteCommercialDevice(deviceId: string, userId: string): boolean {
  const db = getDatabase();
  const res = db.prepare('DELETE FROM commercial_devices WHERE device_id = ? AND user_id = ?').run(deviceId, userId);
  return res.changes > 0;
}

/**
 * Phase 23: 1-Click HWID & Machine Unbind (GoLogin Parity)
 * Completely clears all device locks for a user so they can sign in from new hardware immediately.
 */
export function resetAllUserDevices(
  userId: string,
  actor?: { id: string; name: string; role: CommercialRole }
): { success: boolean; unbindCount: number } {
  const db = getDatabase();
  const countRow = db.prepare('SELECT COUNT(*) as count FROM commercial_devices WHERE user_id = ?').get(userId) as { count?: number } | undefined;
  const unbindCount = typeof countRow?.count === 'number' ? countRow.count : 0;
  db.prepare('DELETE FROM commercial_devices WHERE user_id = ?').run(userId);

  if (actor) {
    logCommercialAudit({
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: 'USER_DEVICES_RESET_ALL',
      targetType: 'USER',
      targetId: userId,
      details: `1-Click HWID unbind executed: removed ${unbindCount} active device bindings for user ${userId}`,
      result: 'SUCCESS',
    });
  }

  return { success: true, unbindCount };
}

function findMatchingDeviceRow<T extends { device_id: string; legacy_device_id?: string | null; hardware_signals_json?: string | null }>(
  userRows: T[],
  deviceId: string,
  legacyDeviceId?: string,
  hardwareSignals?: Partial<HardwareSignals>
): T | undefined {
  const exact = userRows.find((r) => r.device_id === deviceId);
  if (exact) return exact;
  return userRows.find((r) => {
    let parsedSignals: Partial<HardwareSignals> | undefined;
    if (r.hardware_signals_json) {
      try {
        parsedSignals = JSON.parse(r.hardware_signals_json);
      } catch (parseErr) {
        log.warn('Failed parsing stored device hardware_signals_json', {
          deviceId: r.device_id,
          err: parseErr instanceof Error ? parseErr.message : String(parseErr),
        });
      }
    }
    return isSameDevice(
      { deviceId, legacyDeviceId, signals: hardwareSignals },
      { deviceId: r.device_id, legacyDeviceId: r.legacy_device_id || undefined, signals: parsedSignals }
    );
  });
}

function resolveDeviceIdentityParams(params: {
  userId: string;
  licenseId?: string;
  deviceId?: string;
  legacyDeviceId?: string;
  hardwareSignals?: Partial<HardwareSignals>;
  deviceName?: string;
  maxAllowedDevices?: number;
  ipAddress?: string;
}) {
  const usingDefaultMachine = !params.deviceId;
  const deviceId = params.deviceId || getDeviceId();
  const legacyDeviceId = params.legacyDeviceId ?? (usingDefaultMachine ? getLegacyDeviceId() : undefined);
  const hardwareSignals = params.hardwareSignals ?? (usingDefaultMachine ? collectHardwareSignals() : undefined);
  return {
    deviceId,
    legacyDeviceId,
    signalsJson: hardwareSignals ? JSON.stringify(hardwareSignals) : null,
    hardwareSignals,
    deviceName: params.deviceName || getDeviceName(),
    osInfo: `${os.type()} ${os.release()} (${os.arch()})`,
    clientVersion: '1.0.0',
    now: new Date().toISOString(),
    maxAllowed: params.maxAllowedDevices && params.maxAllowedDevices > 0 ? params.maxAllowedDevices : 1,
  };
}

export async function registerOrUpdateDeviceAsync(params: {
  userId: string;
  licenseId?: string;
  deviceId?: string;
  legacyDeviceId?: string;
  hardwareSignals?: Partial<HardwareSignals>;
  deviceName?: string;
  maxAllowedDevices?: number;
  ipAddress?: string;
}): Promise<{ success: boolean; device?: CommercialDevice; message?: string }> {
  const pg = resolvePgClient(['commercial_devices'], 'CommercialDeviceService');
  if (!pg) {
    return registerOrUpdateDevice(params);
  }

  const resolved = resolveDeviceIdentityParams(params);
  const userRows = await pg.commercial_devices.findMany({ where: { user_id: params.userId } });
  const existing = findMatchingDeviceRow(userRows, resolved.deviceId, resolved.legacyDeviceId, resolved.hardwareSignals);

  if (existing) {
    if (existing.status === 'REVOKED') {
      return {
        success: false,
        message: 'This device has been revoked. Please contact an administrator or remove other devices to reactivate.',
      };
    }

    const updated = await pg.commercial_devices.update({
      where: { id: existing.id },
      data: {
        last_seen_at: resolved.now,
        device_id: resolved.deviceId,
        legacy_device_id: resolved.legacyDeviceId ?? existing.legacy_device_id,
        hardware_signals_json: resolved.signalsJson ?? existing.hardware_signals_json,
        device_name: resolved.deviceName,
        ip_address: params.ipAddress || existing.ip_address || '127.0.0.1',
        status: 'ACTIVE',
      },
    });
    return { success: true, device: mapRowToDevice(updated), message: 'Device active.' };
  }

  const activeCount = userRows.filter((r) => r.status === 'ACTIVE').length;
  if (activeCount >= resolved.maxAllowed) {
    if (shouldLogDeviceLimitDenied(params.userId, resolved.deviceId)) {
      await logCommercialAuditAsync({
        actorId: params.userId,
        actorName: 'User',
        actorRole: 'USER',
        action: 'DEVICE_LIMIT_DENIED',
        targetType: 'DEVICE',
        targetId: resolved.deviceId,
        details: `Device activation denied. Active devices (${activeCount}/${resolved.maxAllowed}) reached for device "${resolved.deviceName}"`,
        ipAddress: params.ipAddress,
        result: 'WARNING',
      });
    }
    return {
      success: false,
      message: `Device activation limit reached (${activeCount}/${resolved.maxAllowed}). Please remove an existing device first.`,
    };
  }

  const id = `dev_${crypto.randomUUID()}`;
  const created = await pg.commercial_devices.create({
    data: {
      id,
      user_id: params.userId,
      license_id: params.licenseId || null,
      device_id: resolved.deviceId,
      legacy_device_id: resolved.legacyDeviceId || null,
      hardware_signals_json: resolved.signalsJson,
      device_name: resolved.deviceName,
      os_info: resolved.osInfo,
      client_version: resolved.clientVersion,
      ip_address: params.ipAddress || '127.0.0.1',
      activated_at: resolved.now,
      last_seen_at: resolved.now,
      status: 'ACTIVE',
      created_at: resolved.now,
    },
  });

  await logCommercialAuditAsync({
    actorId: params.userId,
    actorName: 'User',
    actorRole: 'USER',
    action: 'DEVICE_ACTIVATED',
    targetType: 'DEVICE',
    targetId: resolved.deviceId,
    details: `New device activated: "${resolved.deviceName}" (ID: ${resolved.deviceId})`,
    ipAddress: params.ipAddress,
    result: 'SUCCESS',
  });

  return { success: true, device: mapRowToDevice(created), message: 'Device registered successfully.' };
}

export async function getUserDevicesAsync(userId: string): Promise<CommercialDevice[]> {
  const pg = resolvePgClient(['commercial_devices'], 'CommercialDeviceService');
  if (!pg) return getUserDevices(userId);
  const rows = await pg.commercial_devices.findMany({
    where: { user_id: userId },
    orderBy: { activated_at: 'desc' },
  });
  return rows.map(mapRowToDevice);
}

export async function getAllCommercialDevicesAsync(filter?: {
  status?: string;
  searchQuery?: string;
}): Promise<CommercialDevice[]> {
  const pg = resolvePgClient(['commercial_devices'], 'CommercialDeviceService');
  if (!pg) return getAllCommercialDevices(filter);
  const where: Record<string, unknown> = {};
  if (filter?.status) where.status = filter.status;
  if (filter?.searchQuery) {
    where.OR = [
      { device_name: { contains: filter.searchQuery, mode: 'insensitive' } },
      { device_id: { contains: filter.searchQuery, mode: 'insensitive' } },
      { user_id: { contains: filter.searchQuery, mode: 'insensitive' } },
    ];
  }
  const rows = await pg.commercial_devices.findMany({
    where,
    orderBy: { last_seen_at: 'desc' },
  });
  return rows.map(mapRowToDevice);
}

export async function getDeviceRecordByIdAsync(id: string): Promise<CommercialDevice | null> {
  const pg = resolvePgClient(['commercial_devices'], 'CommercialDeviceService');
  if (!pg) return getDeviceRecordById(id);
  const row = await pg.commercial_devices.findUnique({ where: { id } });
  return row ? mapRowToDevice(row) : null;
}

export async function revokeCommercialDeviceAsync(
  deviceId: string,
  actor: { id: string; name: string; role: CommercialRole },
  userId?: string
): Promise<boolean> {
  const pg = resolvePgClient(['commercial_devices'], 'CommercialDeviceService');
  if (!pg) return revokeCommercialDevice(deviceId, actor, userId);
  const res = await pg.commercial_devices.updateMany({
    where: userId ? { device_id: deviceId, user_id: userId } : { device_id: deviceId },
    data: { status: 'REVOKED' },
  });
  if (res.count > 0) {
    await logCommercialAuditAsync({
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: 'DEVICE_REVOKED',
      targetType: 'DEVICE',
      targetId: deviceId,
      details: `Revoked authorization for device ID: ${deviceId}`,
      result: 'WARNING',
    });
    return true;
  }
  return false;
}

export async function deleteCommercialDeviceAsync(deviceId: string, userId: string): Promise<boolean> {
  const pg = resolvePgClient(['commercial_devices'], 'CommercialDeviceService');
  if (!pg) return deleteCommercialDevice(deviceId, userId);
  const res = await pg.commercial_devices.deleteMany({
    where: { device_id: deviceId, user_id: userId },
  });
  return res.count > 0;
}

export async function resetAllUserDevicesAsync(
  userId: string,
  actor?: { id: string; name: string; role: CommercialRole }
): Promise<{ success: boolean; unbindCount: number }> {
  const pg = resolvePgClient(['commercial_devices'], 'CommercialDeviceService');
  if (!pg) return resetAllUserDevices(userId, actor);
  const res = await pg.commercial_devices.deleteMany({ where: { user_id: userId } });
  if (actor) {
    await logCommercialAuditAsync({
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: 'USER_DEVICES_RESET_ALL',
      targetType: 'USER',
      targetId: userId,
      details: `1-Click HWID unbind executed: removed ${res.count} active device bindings for user ${userId}`,
      result: 'SUCCESS',
    });
  }
  return { success: true, unbindCount: res.count };
}

function mapRowToDevice(r: SqliteCommercialDeviceRow): CommercialDevice {
  return {
    id: r.id,
    userId: r.user_id,
    licenseId: r.license_id || undefined,
    deviceId: r.device_id,
    deviceName: r.device_name,
    osInfo: r.os_info,
    clientVersion: r.client_version,
    ipAddress: r.ip_address || undefined,
    activatedAt: r.activated_at,
    lastSeenAt: r.last_seen_at,
    status: r.status as CommercialDeviceStatus,
  };
}
