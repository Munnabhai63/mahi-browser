/**
 * MAHI Browser — Demo Lead Management Service
 * Handles Enterprise / Team Demo Requests from landing page leads.
 * Enforces server-side validation and administrative lead lifecycle.
 */

import crypto from 'node:crypto';
import { getDatabase } from '../../06_DATABASE/connection.js';
import { resolvePgClient } from '../../06_DATABASE/prisma-client.js';
import { logCommercialAudit, logCommercialAuditAsync } from './commercial-audit-service.js';

export type DemoRequestStatus = 'NEW' | 'CONTACTED' | 'SCHEDULED' | 'COMPLETED' | 'CLOSED';

export interface SqliteDemoRequestRow {
  id: string;
  full_name: string;
  email: string;
  company_name: string | null;
  team_size: string | null;
  use_case: string | null;
  contact_method: string | null;
  preferred_datetime: string | null;
  message: string | null;
  status: string;
  admin_notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface DemoRequest {
  id: string;
  fullName: string;
  email: string;
  companyName: string;
  teamSize: string;
  useCase: string;
  contactMethod: string;
  preferredDatetime?: string;
  message?: string;
  status: DemoRequestStatus;
  adminNotes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateDemoRequestDTO {
  fullName: string;
  email: string;
  companyName?: string;
  teamSize?: string;
  useCase?: string;
  contactMethod?: string;
  preferredDatetime?: string;
  message?: string;
}

export function createDemoRequest(dto: CreateDemoRequestDTO): { success: boolean; data?: DemoRequest; error?: string } {
  const db = getDatabase();
  const fullName = (dto.fullName || '').trim();
  const email = (dto.email || '').trim().toLowerCase();

  if (!fullName || fullName.length < 2) {
    return { success: false, error: 'Full name is required (min 2 characters).' };
  }

  if (!email?.includes('@') || email.length < 5) {
    return { success: false, error: 'A valid business email address is required.' };
  }

  const id = `demo_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const companyName = (dto.companyName || '').trim();
  const teamSize = (dto.teamSize || '1-5').trim();
  const useCase = (dto.useCase || 'Multi-Account Management').trim();
  const contactMethod = (dto.contactMethod || 'Email').trim();
  const preferredDatetime = (dto.preferredDatetime || '').trim();
  const message = (dto.message || '').trim();
  const status: DemoRequestStatus = 'NEW';

  try {
    db.prepare(`
      INSERT INTO demo_requests (
        id, full_name, email, company_name, team_size, use_case,
        contact_method, preferred_datetime, message, status, admin_notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)
    `).run(
      id, fullName, email, companyName, teamSize, useCase,
      contactMethod, preferredDatetime, message, status, now, now
    );

    logCommercialAudit({
      actorId: 'anonymous_visitor',
      actorName: fullName,
      actorRole: 'USER',
      action: 'DEMO_REQUEST_SUBMITTED',
      targetType: 'DEMO_REQUEST',
      targetId: id,
      details: `Demo requested by ${fullName} (${email}, Company: ${companyName || 'N/A'}, Team: ${teamSize})`,
    });

    const created: DemoRequest = {
      id,
      fullName,
      email,
      companyName,
      teamSize,
      useCase,
      contactMethod,
      preferredDatetime,
      message,
      status,
      createdAt: now,
      updatedAt: now,
    };

    return { success: true, data: created };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to submit demo request' };
  }
}

export function getDemoRequests(statusFilter?: DemoRequestStatus): DemoRequest[] {
  const db = getDatabase();
  let query = 'SELECT * FROM demo_requests';
  const params: string[] = [];

  if (statusFilter) {
    query += ' WHERE status = ?';
    params.push(statusFilter);
  }

  query += ' ORDER BY created_at DESC';

  try {
    const rows = db.prepare(query).all<SqliteDemoRequestRow>(...params);
    return rows.map((r) => ({
      id: r.id,
      fullName: r.full_name,
      email: r.email,
      companyName: r.company_name || '',
      teamSize: r.team_size || '',
      useCase: r.use_case || '',
      contactMethod: r.contact_method || '',
      preferredDatetime: r.preferred_datetime || '',
      message: r.message || '',
      status: r.status as DemoRequestStatus,
      adminNotes: r.admin_notes || '',
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  } catch {
    return [];
  }
}

export function updateDemoRequestStatus(
  id: string,
  status: DemoRequestStatus,
  adminNotes?: string,
  actorName = 'Admin'
): { success: boolean; data?: DemoRequest; error?: string } {
  const db = getDatabase();
  const now = new Date().toISOString();

  try {
    const existing = db.prepare('SELECT id FROM demo_requests WHERE id = ?').get(id);
    if (!existing) {
      return { success: false, error: 'Demo request not found' };
    }

    if (adminNotes !== undefined) {
      db.prepare(`
        UPDATE demo_requests
        SET status = ?, admin_notes = ?, updated_at = ?
        WHERE id = ?
      `).run(status, adminNotes, now, id);
    } else {
      db.prepare(`
        UPDATE demo_requests
        SET status = ?, updated_at = ?
        WHERE id = ?
      `).run(status, now, id);
    }

    logCommercialAudit({
      actorId: 'admin',
      actorName,
      actorRole: 'ADMIN',
      action: 'DEMO_REQUEST_STATUS_UPDATED',
      targetType: 'DEMO_REQUEST',
      targetId: id,
      details: `Demo request ${id} updated to status ${status}`,
    });

    const updated = db.prepare('SELECT * FROM demo_requests WHERE id = ?').get<SqliteDemoRequestRow>(id);
    if (!updated) {
      return { success: false, error: 'Demo request not found after update' };
    }
    return {
      success: true,
      data: mapRowToDemoRequest(updated),
    };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function mapRowToDemoRequest(r: SqliteDemoRequestRow): DemoRequest {
  return {
    id: r.id,
    fullName: r.full_name,
    email: r.email,
    companyName: r.company_name || '',
    teamSize: r.team_size || '',
    useCase: r.use_case || '',
    contactMethod: r.contact_method || '',
    preferredDatetime: r.preferred_datetime || undefined,
    message: r.message || undefined,
    status: r.status as DemoRequestStatus,
    adminNotes: r.admin_notes || undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function createDemoRequestAsync(
  dto: CreateDemoRequestDTO
): Promise<{ success: boolean; data?: DemoRequest; error?: string }> {
  const pg = resolvePgClient(['demo_requests'], 'DemoService');
  if (!pg) {
    return createDemoRequest(dto);
  }

  const fullName = (dto.fullName || '').trim();
  const email = (dto.email || '').trim().toLowerCase();
  if (!fullName || fullName.length < 2) {
    return { success: false, error: 'Full name is required (min 2 characters).' };
  }
  if (!email?.includes('@') || email.length < 5) {
    return { success: false, error: 'A valid business email address is required.' };
  }

  const id = `demo_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  const companyName = (dto.companyName || '').trim();
  const teamSize = (dto.teamSize || '1-5').trim();
  const useCase = (dto.useCase || 'Multi-Account Management').trim();
  const contactMethod = (dto.contactMethod || 'Email').trim();
  const preferredDatetime = (dto.preferredDatetime || '').trim();
  const message = (dto.message || '').trim();
  const status: DemoRequestStatus = 'NEW';

  try {
    const row = await pg.demo_requests.create({
      data: {
        id,
        full_name: fullName,
        email,
        company_name: companyName,
        team_size: teamSize,
        use_case: useCase,
        contact_method: contactMethod,
        preferred_datetime: preferredDatetime,
        message,
        status,
        admin_notes: '',
        created_at: now,
        updated_at: now,
      },
    });

    await logCommercialAuditAsync({
      actorId: 'anonymous_visitor',
      actorName: fullName,
      actorRole: 'USER',
      action: 'DEMO_REQUEST_SUBMITTED',
      targetType: 'DEMO_REQUEST',
      targetId: id,
      details: `Demo requested by ${fullName} (${email}, Company: ${companyName || 'N/A'}, Team: ${teamSize})`,
    });

    return { success: true, data: mapRowToDemoRequest(row) };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : 'Failed to submit demo request' };
  }
}

export async function getDemoRequestsAsync(statusFilter?: DemoRequestStatus): Promise<DemoRequest[]> {
  const pg = resolvePgClient(['demo_requests'], 'DemoService');
  if (!pg) {
    return getDemoRequests(statusFilter);
  }
  const rows = await pg.demo_requests.findMany({
    where: statusFilter ? { status: statusFilter } : undefined,
    orderBy: { created_at: 'desc' },
  });
  return rows.map(mapRowToDemoRequest);
}

export async function updateDemoRequestStatusAsync(
  id: string,
  status: DemoRequestStatus,
  adminNotes?: string,
  actorName = 'Admin'
): Promise<{ success: boolean; data?: DemoRequest; error?: string }> {
  const pg = resolvePgClient(['demo_requests'], 'DemoService');
  if (!pg) {
    return updateDemoRequestStatus(id, status, adminNotes, actorName);
  }

  try {
    const existing = await pg.demo_requests.findUnique({ where: { id } });
    if (!existing) {
      return { success: false, error: 'Demo request not found' };
    }

    const updated = await pg.demo_requests.update({
      where: { id },
      data: {
        status,
        ...(adminNotes !== undefined ? { admin_notes: adminNotes } : {}),
        updated_at: new Date().toISOString(),
      },
    });

    await logCommercialAuditAsync({
      actorId: 'admin',
      actorName,
      actorRole: 'ADMIN',
      action: 'DEMO_REQUEST_STATUS_UPDATED',
      targetType: 'DEMO_REQUEST',
      targetId: id,
      details: `Demo request ${id} updated to status ${status}`,
    });

    return { success: true, data: mapRowToDemoRequest(updated) };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}
