import crypto from 'node:crypto';
import { getDatabase } from '../../06_DATABASE/connection.js';
import { resolvePgClient } from '../../06_DATABASE/prisma-client.js';
import {
  type TeamRole,
  type TeamPermission,
  ROLE_PERMISSIONS,
  type TeamWorkspace,
  type TeamWorkspaceMember,
  type TeamWorkspaceInvitation,
  type TeamWorkspaceInviteOptions,
  type TeamWorkspaceInviteResult,
  type TeamWorkspaceInvitePreview,
  type TeamProfileShare,
  type TeamWorkspaceAuditLog,
} from '../../10_CONFIG/shared/types/workspace.js';
import { getEmailProvider } from '../../05_AUTH/email-service.js';
import {
  getCentralUserById,
  getCentralUserByEmail,
  getCentralUserByIdAsync,
  getCentralUserByEmailAsync,
} from '../../05_AUTH/central-auth-service.js';
import { appUrl } from '../../10_CONFIG/shared/site-config.js';
import { createLogger } from '../utils/logger.js';
const log = createLogger('team-workspace-service');

const PG_TEAM_MODELS = [
  'team_workspaces',
  'team_workspace_members',
  'team_workspace_invitations',
  'team_profile_shares',
  'team_workspace_keys',
  'team_workspace_audit_logs',
  'auth_users',
] as const;

const ROLE_ORDER_RANK: Record<string, number> = {
  OWNER: 1,
  ADMIN: 2,
  MANAGER: 3,
  MEMBER: 4,
  VIEWER: 5,
};

interface SqliteWorkspaceRow {
  id: string;
  name: string;
  description: string | null;
  owner_user_id: string;
  owner_email: string;
  owner_name: string;
  status: TeamWorkspace['status'];
  created_at: string;
  updated_at: string;
  member_count: number;
  profile_count: number;
  user_role: string;
}

interface SqliteTeamMemberRow {
  id: string;
  workspace_id: string;
  user_id: string;
  email: string;
  name: string;
  role: string;
  status: TeamWorkspaceMember['status'];
  joined_at: string;
  invited_by: string | null;
  created_at: string;
}

interface SqliteInvitationRow {
  id: string;
  workspace_id: string;
  workspace_name: string;
  email: string;
  role: string;
  invited_by: string;
  invited_by_name: string | null;
  status: TeamWorkspaceInvitation['status'];
  expires_at: string;
  created_at: string;
}

interface SqliteCloudProfileOwnerRow {
  id: string;
  owner_id: string;
  name: string;
}

interface SqliteIdRow {
  id: string;
}

interface SqliteJoinedShareRow {
  id: string;
  workspace_id: string;
  cloud_profile_id: string;
  profile_name: string;
  shared_by: string;
  shared_by_name: string | null;
  permission_level: TeamProfileShare['permissionLevel'];
  encrypted_key_envelope: string;
  created_at: string;
  locked_by_device: string | null;
  lock_expires_at: string | null;
}

interface SqliteWorkspaceAuditRow {
  id: string;
  workspace_id: string;
  user_id: string;
  user_email: string | null;
  action: string;
  target_id: string | null;
  details: string | null;
  created_at: string;
}

// ============================================================================
// PERMISSION CHECK HELPERS
// ============================================================================

export function getMemberRoleInWorkspace(userId: string, workspaceId: string): { role: TeamRole; status: string } | null {
  const db = getDatabase();
  const member = db.prepare(`
    SELECT role, status FROM team_workspace_members
    WHERE workspace_id = ? AND user_id = ?
  `).get(workspaceId, userId) as { role: TeamRole; status: string } | undefined;

  if (!member) return null;
  return { role: member.role, status: member.status };
}

export function hasWorkspacePermission(userId: string, workspaceId: string, permission: TeamPermission): boolean {
  const member = getMemberRoleInWorkspace(userId, workspaceId);
  if (member?.status !== 'ACTIVE') {
    return false;
  }

  const allowedPermissions = ROLE_PERMISSIONS[member.role] || [];
  return allowedPermissions.includes(permission);
}

export function logWorkspaceAudit(
  workspaceId: string,
  userId: string,
  action: string,
  details?: string,
  targetId?: string
): void {
  const pg = resolvePgClient(['team_workspace_audit_logs'], 'TeamWorkspaceService');
  if (pg) {
    void pg.team_workspace_audit_logs
      .create({
        data: {
          id: crypto.randomUUID(),
          workspace_id: workspaceId,
          user_id: userId,
          action,
          target_id: targetId || null,
          details: details || null,
          created_at: new Date().toISOString(),
        },
      })
      .catch((err: unknown) => {
        log.error('[WorkspaceAudit] Failed to log PG audit event:', err);
      });
    return;
  }

  try {
    const db = getDatabase();
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO team_workspace_audit_logs (id, workspace_id, user_id, action, target_id, details, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, workspaceId, userId, action, targetId || null, details || null, now);
  } catch (err) {
    log.error('[WorkspaceAudit] Failed to log audit event:', err);
  }
}

// ============================================================================
// WORKSPACE CRUD & OWNER SAFETY
// ============================================================================

export interface CreateTeamWorkspaceInput {
  name: string;
  description?: string;
  workspaceKeyEnvelope?: string;
}

export function createTeamWorkspace(ownerUserId: string, input: CreateTeamWorkspaceInput): TeamWorkspace {
  const user = getCentralUserById(ownerUserId);
  if (user?.status !== 'ACTIVE') {
    throw new Error('User not found or account is not active');
  }

  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error('Workspace name is required');
  }

  const db = getDatabase();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO team_workspaces (id, name, description, owner_user_id, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?)
  `).run(id, trimmedName, input.description?.trim() || '', ownerUserId, now, now);

  const memberId = crypto.randomUUID();
  db.prepare(`
    INSERT INTO team_workspace_members (id, workspace_id, user_id, role, status, joined_at, created_at)
    VALUES (?, ?, ?, 'OWNER', 'ACTIVE', ?, ?)
  `).run(memberId, id, ownerUserId, now, now);

  if (input.workspaceKeyEnvelope) {
    const keyId = crypto.randomUUID();
    db.prepare(`
      INSERT INTO team_workspace_keys (id, workspace_id, user_id, encrypted_workspace_key, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(keyId, id, ownerUserId, input.workspaceKeyEnvelope, now);
  }

  logWorkspaceAudit(id, ownerUserId, 'WORKSPACE_CREATED', `Workspace "${trimmedName}" created by ${user.email}`);

  return {
    id,
    name: trimmedName,
    description: input.description?.trim() || '',
    ownerUserId,
    ownerEmail: user.email,
    ownerName: user.name,
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
    memberCount: 1,
    profileCount: 0,
    userRole: 'OWNER',
    userPermissions: ROLE_PERMISSIONS.OWNER,
  };
}

export function listUserTeamWorkspaces(userId: string): TeamWorkspace[] {
  const db = getDatabase();
  const rows = db.prepare(`
    SELECT w.*, m.role as user_role, u.email as owner_email, u.name as owner_name,
      (SELECT COUNT(*) FROM team_workspace_members WHERE workspace_id = w.id AND status = 'ACTIVE') as member_count,
      (SELECT COUNT(*) FROM team_profile_shares WHERE workspace_id = w.id AND revoked_at IS NULL) as profile_count
    FROM team_workspaces w
    JOIN team_workspace_members m ON w.id = m.workspace_id
    JOIN auth_users u ON w.owner_user_id = u.id
    WHERE m.user_id = ? AND m.status = 'ACTIVE' AND w.status = 'ACTIVE'
    ORDER BY w.created_at DESC
  `).all<SqliteWorkspaceRow>(userId);

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description || '',
    ownerUserId: r.owner_user_id,
    ownerEmail: r.owner_email,
    ownerName: r.owner_name,
    status: r.status,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    memberCount: r.member_count,
    profileCount: r.profile_count,
    userRole: r.user_role as TeamRole,
    userPermissions: ROLE_PERMISSIONS[r.user_role as TeamRole] || [],
  }));
}

export function getTeamWorkspace(userId: string, workspaceId: string): TeamWorkspace | null {
  const db = getDatabase();
  const row = db.prepare(`
    SELECT w.*, m.role as user_role, u.email as owner_email, u.name as owner_name,
      (SELECT COUNT(*) FROM team_workspace_members WHERE workspace_id = w.id AND status = 'ACTIVE') as member_count,
      (SELECT COUNT(*) FROM team_profile_shares WHERE workspace_id = w.id AND revoked_at IS NULL) as profile_count
    FROM team_workspaces w
    JOIN team_workspace_members m ON w.id = m.workspace_id
    JOIN auth_users u ON w.owner_user_id = u.id
    WHERE w.id = ? AND m.user_id = ? AND m.status = 'ACTIVE' AND w.status = 'ACTIVE'
  `).get(workspaceId, userId) as SqliteWorkspaceRow | undefined;

  if (!row) return null;

  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    ownerUserId: row.owner_user_id,
    ownerEmail: row.owner_email,
    ownerName: row.owner_name,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    memberCount: row.member_count,
    profileCount: row.profile_count,
    userRole: row.user_role as TeamRole,
    userPermissions: ROLE_PERMISSIONS[row.user_role as TeamRole] || [],
  };
}

export function updateTeamWorkspace(
  userId: string,
  workspaceId: string,
  updates: { name?: string; description?: string }
): TeamWorkspace {
  if (!hasWorkspacePermission(userId, workspaceId, 'WORKSPACE_EDIT')) {
    throw new Error('Forbidden: You do not have permission to edit this workspace');
  }

  const db = getDatabase();
  const ws = getTeamWorkspace(userId, workspaceId);
  if (!ws) throw new Error('Workspace not found');

  const newName = updates.name !== undefined ? updates.name.trim() : ws.name;
  if (!newName) throw new Error('Workspace name cannot be empty');
  const newDesc = updates.description !== undefined ? updates.description.trim() : ws.description;
  const now = new Date().toISOString();

  db.prepare(`
    UPDATE team_workspaces
    SET name = ?, description = ?, updated_at = ?
    WHERE id = ?
  `).run(newName, newDesc, now, workspaceId);

  logWorkspaceAudit(workspaceId, userId, 'WORKSPACE_UPDATED', `Updated workspace details`);
  const updated = getTeamWorkspace(userId, workspaceId);
  if (!updated) throw new Error('Workspace not found');
  return updated;
}

export function deleteTeamWorkspace(userId: string, workspaceId: string): boolean {
  if (!hasWorkspacePermission(userId, workspaceId, 'WORKSPACE_DELETE')) {
    throw new Error('Forbidden: Only the workspace owner can delete the workspace');
  }

  const ws = getTeamWorkspace(userId, workspaceId);
  if (!ws) throw new Error('Workspace not found');
  if (ws.ownerUserId !== userId) {
    throw new Error('Forbidden: Only the workspace owner can delete the workspace');
  }

  const db = getDatabase();
  db.prepare('DELETE FROM team_profile_shares WHERE workspace_id = ?').run(workspaceId);
  db.prepare('DELETE FROM team_workspace_invitations WHERE workspace_id = ?').run(workspaceId);
  db.prepare('DELETE FROM team_workspace_members WHERE workspace_id = ?').run(workspaceId);
  db.prepare('DELETE FROM team_workspace_keys WHERE workspace_id = ?').run(workspaceId);
  db.prepare('DELETE FROM team_workspace_audit_logs WHERE workspace_id = ?').run(workspaceId);
  db.prepare('DELETE FROM team_workspaces WHERE id = ?').run(workspaceId);

  return true;
}

export function transferWorkspaceOwnership(userId: string, workspaceId: string, newOwnerUserId: string): boolean {
  if (!hasWorkspacePermission(userId, workspaceId, 'WORKSPACE_TRANSFER')) {
    throw new Error('Forbidden: Only the workspace owner can transfer ownership');
  }

  const ws = getTeamWorkspace(userId, workspaceId);
  if (!ws || ws.ownerUserId !== userId) {
    throw new Error('Forbidden: Only the current owner can transfer ownership');
  }

  if (userId === newOwnerUserId) {
    throw new Error('Cannot transfer ownership to yourself');
  }

  const db = getDatabase();
  const targetMember = db.prepare(`
    SELECT * FROM team_workspace_members WHERE workspace_id = ? AND user_id = ? AND status = 'ACTIVE'
  `).get(workspaceId, newOwnerUserId) as SqliteIdRow | undefined;

  if (!targetMember) {
    throw new Error('Target user must be an active member of the workspace');
  }

  const targetUser = getCentralUserById(newOwnerUserId);
  if (targetUser?.status !== 'ACTIVE') {
    throw new Error('Target user account is not active');
  }

  const now = new Date().toISOString();

  // Atomically swap ownership
  db.prepare('UPDATE team_workspaces SET owner_user_id = ?, updated_at = ? WHERE id = ?').run(
    newOwnerUserId,
    now,
    workspaceId
  );
  db.prepare('UPDATE team_workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?').run(
    'ADMIN',
    workspaceId,
    userId
  );
  db.prepare('UPDATE team_workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?').run(
    'OWNER',
    workspaceId,
    newOwnerUserId
  );

  logWorkspaceAudit(
    workspaceId,
    userId,
    'OWNERSHIP_TRANSFERRED',
    `Ownership transferred to ${targetUser.email} (${targetUser.id})`,
    newOwnerUserId
  );

  return true;
}

// ============================================================================
// MEMBERS & ROLES MANAGEMENT
// ============================================================================

export function getWorkspaceMembers(userId: string, workspaceId: string): TeamWorkspaceMember[] {
  if (!hasWorkspacePermission(userId, workspaceId, 'WORKSPACE_VIEW')) {
    throw new Error('Forbidden: You do not have permission to view members of this workspace');
  }

  const db = getDatabase();
  const rows = db.prepare(`
    SELECT m.*, u.email, u.name
    FROM team_workspace_members m
    JOIN auth_users u ON m.user_id = u.id
    WHERE m.workspace_id = ? AND m.status = 'ACTIVE'
    ORDER BY CASE m.role
      WHEN 'OWNER' THEN 1
      WHEN 'ADMIN' THEN 2
      WHEN 'MANAGER' THEN 3
      WHEN 'MEMBER' THEN 4
      WHEN 'VIEWER' THEN 5
      ELSE 6 END, u.name ASC
  `).all<SqliteTeamMemberRow>(workspaceId);

  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    userId: r.user_id,
    email: r.email,
    name: r.name,
    role: r.role as TeamRole,
    status: r.status,
    joinedAt: r.joined_at,
    invitedBy: r.invited_by || undefined,
    createdAt: r.created_at,
  }));
}

export function updateMemberRole(
  actorUserId: string,
  workspaceId: string,
  targetUserId: string,
  newRole: TeamRole
): boolean {
  if (!hasWorkspacePermission(actorUserId, workspaceId, 'MEMBER_ROLE_CHANGE')) {
    throw new Error('Forbidden: You do not have permission to change member roles');
  }

  if (newRole === 'OWNER') {
    throw new Error('Cannot assign OWNER role via role change. Use transfer workspace ownership.');
  }

  const db = getDatabase();
  const ws = db.prepare('SELECT * FROM team_workspaces WHERE id = ?').get(workspaceId) as { owner_user_id: string } | undefined;
  if (!ws) throw new Error('Workspace not found');

  if (ws.owner_user_id === targetUserId) {
    throw new Error('Cannot modify the role of the workspace owner');
  }

  const targetMember = db.prepare(`
    SELECT * FROM team_workspace_members WHERE workspace_id = ? AND user_id = ? AND status = 'ACTIVE'
  `).get(workspaceId, targetUserId) as SqliteTeamMemberRow | undefined;

  if (!targetMember) {
    throw new Error('Member not found in workspace');
  }

  const actorMember = getMemberRoleInWorkspace(actorUserId, workspaceId);
  if (!actorMember) throw new Error('Actor membership not found');

  // Non-owners cannot modify admins or owners
  if (actorMember.role !== 'OWNER' && (targetMember.role === 'ADMIN' || targetMember.role === 'OWNER')) {
    throw new Error('Forbidden: Insufficient privileges to change this member role');
  }

  db.prepare(`
    UPDATE team_workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?
  `).run(newRole, workspaceId, targetUserId);

  logWorkspaceAudit(
    workspaceId,
    actorUserId,
    'ROLE_CHANGED',
    `Changed role of user ${targetUserId} to ${newRole}`,
    targetUserId
  );

  return true;
}

export function removeWorkspaceMember(actorUserId: string, workspaceId: string, targetUserId: string): boolean {
  if (!hasWorkspacePermission(actorUserId, workspaceId, 'MEMBER_REMOVE')) {
    throw new Error('Forbidden: You do not have permission to remove members');
  }

  const db = getDatabase();
  const ws = db.prepare('SELECT * FROM team_workspaces WHERE id = ?').get(workspaceId) as { owner_user_id: string } | undefined;
  if (!ws) throw new Error('Workspace not found');

  if (ws.owner_user_id === targetUserId) {
    throw new Error('Cannot remove the workspace owner');
  }

  const targetMember = db.prepare(`
    SELECT * FROM team_workspace_members WHERE workspace_id = ? AND user_id = ? AND status = 'ACTIVE'
  `).get(workspaceId, targetUserId) as SqliteTeamMemberRow | undefined;

  if (!targetMember) {
    throw new Error('Member not found in workspace');
  }

  const actorMember = getMemberRoleInWorkspace(actorUserId, workspaceId);
  if (!actorMember) throw new Error('Actor membership not found');

  if (actorMember.role !== 'OWNER' && (targetMember.role === 'ADMIN' || targetMember.role === 'OWNER')) {
    throw new Error('Forbidden: Insufficient privileges to remove this member');
  }

  // Remove membership and associated member keys
  db.prepare('DELETE FROM team_workspace_members WHERE workspace_id = ? AND user_id = ?').run(
    workspaceId,
    targetUserId
  );
  db.prepare('DELETE FROM team_workspace_keys WHERE workspace_id = ? AND user_id = ?').run(
    workspaceId,
    targetUserId
  );

  logWorkspaceAudit(
    workspaceId,
    actorUserId,
    'MEMBER_REMOVED',
    `Removed user ${targetUserId} from workspace`,
    targetUserId
  );

  return true;
}

// ============================================================================
// INVITATION LIFECYCLE
// ============================================================================

export const OPEN_LINK_EMAIL_PREFIX = '__mahi_open_link__:';

export function buildOpenLinkSentinel(maxUses?: number): string {
  const safeMax =
    typeof maxUses === 'number' && Number.isFinite(maxUses) && maxUses > 0 ? Math.floor(maxUses) : 0;
  return `${OPEN_LINK_EMAIL_PREFIX}${safeMax}`;
}

export function parseInvitationTarget(rawEmail: string): {
  inviteMode: 'email' | 'link';
  displayEmail: string;
  maxUses?: number;
} {
  if (rawEmail.startsWith(OPEN_LINK_EMAIL_PREFIX)) {
    const parsedMax = Number.parseInt(rawEmail.slice(OPEN_LINK_EMAIL_PREFIX.length), 10);
    return {
      inviteMode: 'link',
      displayEmail: 'Anyone with link',
      maxUses: Number.isFinite(parsedMax) && parsedMax > 0 ? parsedMax : undefined,
    };
  }
  return {
    inviteMode: 'email',
    displayEmail: rawEmail,
  };
}

function maskInviteEmail(email: string): string {
  const parts = email.split('@');
  if (parts.length !== 2) return '***';
  const [local, domain] = parts;
  const maskedLocal = local.length <= 2 ? `${local[0] || '*'}*` : `${local.slice(0, 2)}***`;
  return `${maskedLocal}@${domain}`;
}

export function buildInviteLinks(rawToken: string): { inviteUrl: string; deepLinkUrl: string } {
  const encoded = encodeURIComponent(rawToken);
  return {
    inviteUrl: appUrl(`/invite?token=${encoded}`, { productionFallback: true }),
    deepLinkUrl: `mahibrowser://invite?token=${encoded}`,
  };
}

export type InviteMemberResult = TeamWorkspaceInviteResult;

export async function inviteWorkspaceMember(
  inviterUserId: string,
  workspaceId: string,
  email: string,
  role: TeamRole,
  options?: TeamWorkspaceInviteOptions
): Promise<InviteMemberResult> {
  const inviteMode: 'email' | 'link' = options?.mode === 'link' ? 'link' : 'email';
  const maxUses =
    inviteMode === 'link' &&
    typeof options?.maxUses === 'number' &&
    Number.isFinite(options.maxUses) &&
    options.maxUses > 0
      ? Math.floor(options.maxUses)
      : undefined;

  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (pg) {
    if (!(await hasWorkspacePermissionAsync(inviterUserId, workspaceId, 'MEMBER_INVITE'))) {
      throw new Error('Forbidden: You do not have permission to invite members');
    }
    if (role === 'OWNER') {
      throw new Error('Cannot invite a user as OWNER');
    }
    const inviterMember = await getMemberRoleInWorkspaceAsync(inviterUserId, workspaceId);
    if (!inviterMember) throw new Error('Inviter is not a member');
    if (inviterMember.role === 'MANAGER' && (role === 'ADMIN' || role === 'MANAGER')) {
      throw new Error('Forbidden: Managers can only invite members with MEMBER or VIEWER roles');
    }

    const ws = await pg.team_workspaces.findUnique({ where: { id: workspaceId }, select: { name: true } });
    if (!ws) throw new Error('Workspace not found');

    const now = new Date();
    let storedEmail = '';
    let normalizedEmail = '';
    if (inviteMode === 'email') {
      normalizedEmail = (email || '').trim().toLowerCase();
      if (!normalizedEmail.includes('@')) {
        throw new Error('Valid email address is required');
      }

      const existingUser = await getCentralUserByEmailAsync(normalizedEmail);
      if (existingUser) {
        const existingMember = await pg.team_workspace_members.findFirst({
          where: { workspace_id: workspaceId, user_id: existingUser.id, status: 'ACTIVE' },
        });
        if (existingMember) {
          throw new Error(`User with email "${normalizedEmail}" is already an active member of this workspace`);
        }
      }

      const pendingInvite = await pg.team_workspace_invitations.findFirst({
        where: {
          workspace_id: workspaceId,
          email: normalizedEmail,
          status: 'PENDING',
          expires_at: { gt: now.toISOString() },
        },
      });
      if (pendingInvite) {
        throw new Error(`A pending invitation for "${normalizedEmail}" already exists`);
      }
      storedEmail = normalizedEmail;
    } else {
      storedEmail = buildOpenLinkSentinel(maxUses);
    }

    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const inviteId = crypto.randomUUID();
    const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();

    await pg.team_workspace_invitations.create({
      data: {
        id: inviteId,
        workspace_id: workspaceId,
        email: storedEmail,
        role,
        token_hash: tokenHash,
        invited_by: inviterUserId,
        status: 'PENDING',
        expires_at: expiresAt,
        created_at: now.toISOString(),
      },
    });

    const { inviteUrl, deepLinkUrl } = buildInviteLinks(rawToken);
    if (inviteMode === 'email') {
      const inviter = await getCentralUserByIdAsync(inviterUserId);
      const inviterName = inviter ? inviter.name || inviter.email : 'Team Admin';
      await getEmailProvider().sendWorkspaceInvitationEmail(
        normalizedEmail,
        rawToken,
        ws.name,
        inviterName,
        inviteUrl
      );
    }

    await logWorkspaceAuditAsync(
      workspaceId,
      inviterUserId,
      'MEMBER_INVITED',
      inviteMode === 'link'
        ? `Created shareable invite link for role ${role}${maxUses ? ` (max ${maxUses} uses)` : ''}`
        : `Invited ${normalizedEmail} as ${role}`,
      inviteId
    );

    return {
      invitationId: inviteId,
      email: inviteMode === 'link' ? 'Anyone with link' : normalizedEmail,
      inviteMode,
      ...(maxUses ? { maxUses } : {}),
      role,
      token: rawToken,
      inviteUrl,
      deepLinkUrl,
      expiresAt,
    };
  }

  if (!hasWorkspacePermission(inviterUserId, workspaceId, 'MEMBER_INVITE')) {
    throw new Error('Forbidden: You do not have permission to invite members');
  }

  if (role === 'OWNER') {
    throw new Error('Cannot invite a user as OWNER');
  }

  const inviterMember = getMemberRoleInWorkspace(inviterUserId, workspaceId);
  if (!inviterMember) throw new Error('Inviter is not a member');

  // Managers can only invite MEMBER or VIEWER
  if (inviterMember.role === 'MANAGER' && (role === 'ADMIN' || role === 'MANAGER')) {
    throw new Error('Forbidden: Managers can only invite members with MEMBER or VIEWER roles');
  }

  const db = getDatabase();
  const ws = db.prepare('SELECT name FROM team_workspaces WHERE id = ?').get(workspaceId) as { name: string } | undefined;
  if (!ws) throw new Error('Workspace not found');

  let storedEmail = '';
  let normalizedEmail = '';
  if (inviteMode === 'email') {
    normalizedEmail = (email || '').trim().toLowerCase();
    if (!normalizedEmail.includes('@')) {
      throw new Error('Valid email address is required');
    }

    // Check if already an active member
    const existingUser = getCentralUserByEmail(normalizedEmail);
    if (existingUser) {
      const existingMember = db.prepare(`
        SELECT * FROM team_workspace_members WHERE workspace_id = ? AND user_id = ? AND status = 'ACTIVE'
      `).get(workspaceId, existingUser.id);
      if (existingMember) {
        throw new Error(`User with email "${normalizedEmail}" is already an active member of this workspace`);
      }
    }

    // Check if pending invitation exists
    const pendingInvite = db.prepare(`
      SELECT * FROM team_workspace_invitations
      WHERE workspace_id = ? AND email = ? AND status = 'PENDING' AND expires_at > ?
    `).get(workspaceId, normalizedEmail, new Date().toISOString()) as SqliteIdRow | undefined;

    if (pendingInvite) {
      throw new Error(`A pending invitation for "${normalizedEmail}" already exists`);
    }
    storedEmail = normalizedEmail;
  } else {
    storedEmail = buildOpenLinkSentinel(maxUses);
  }

  // Generate cryptographically secure token (256-bit)
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const inviteId = crypto.randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(); // 7 days

  db.prepare(`
    INSERT INTO team_workspace_invitations (id, workspace_id, email, role, token_hash, invited_by, status, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)
  `).run(inviteId, workspaceId, storedEmail, role, tokenHash, inviterUserId, expiresAt, now.toISOString());

  const { inviteUrl, deepLinkUrl } = buildInviteLinks(rawToken);
  if (inviteMode === 'email') {
    const inviter = getCentralUserById(inviterUserId);
    const inviterName = inviter ? (inviter.name || inviter.email) : 'Team Admin';
    await getEmailProvider().sendWorkspaceInvitationEmail(
      normalizedEmail,
      rawToken,
      ws.name,
      inviterName,
      inviteUrl
    );
  }

  logWorkspaceAudit(
    workspaceId,
    inviterUserId,
    'MEMBER_INVITED',
    inviteMode === 'link'
      ? `Created shareable invite link for role ${role}${maxUses ? ` (max ${maxUses} uses)` : ''}`
      : `Invited ${normalizedEmail} as ${role}`,
    inviteId
  );

  return {
    invitationId: inviteId,
    email: inviteMode === 'link' ? 'Anyone with link' : normalizedEmail,
    inviteMode,
    ...(maxUses ? { maxUses } : {}),
    role,
    token: rawToken,
    inviteUrl,
    deepLinkUrl,
    expiresAt,
  };
}

export function listWorkspaceInvitations(userId: string, workspaceId: string): TeamWorkspaceInvitation[] {
  if (!hasWorkspacePermission(userId, workspaceId, 'WORKSPACE_VIEW')) {
    throw new Error('Forbidden: You do not have permission to view invitations');
  }

  const db = getDatabase();
  const rows = db.prepare(`
    SELECT i.*, w.name as workspace_name, u.name as invited_by_name
    FROM team_workspace_invitations i
    JOIN team_workspaces w ON i.workspace_id = w.id
    LEFT JOIN auth_users u ON i.invited_by = u.id
    WHERE i.workspace_id = ? AND i.status = 'PENDING'
    ORDER BY i.created_at DESC
  `).all<SqliteInvitationRow>(workspaceId);

  const usageRows = db.prepare(`
    SELECT target_id, COUNT(*) as cnt
    FROM team_workspace_audit_logs
    WHERE workspace_id = ? AND action = 'INVITE_ACCEPTED' AND target_id IS NOT NULL
    GROUP BY target_id
  `).all<{ target_id: string; cnt: number }>(workspaceId);
  const usedCountByInviteId = new Map(usageRows.map((u) => [u.target_id, Number(u.cnt) || 0]));

  return rows.map((r) => {
    const parsed = parseInvitationTarget(r.email);
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      workspaceName: r.workspace_name,
      email: parsed.displayEmail,
      inviteMode: parsed.inviteMode,
      maxUses: parsed.maxUses,
      usedCount: usedCountByInviteId.get(r.id) || 0,
      role: r.role as TeamRole,
      invitedBy: r.invited_by,
      invitedByName: r.invited_by_name || 'Team Admin',
      status: r.status,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
    };
  });
}

export function revokeWorkspaceInvitation(userId: string, workspaceId: string, invitationId: string): boolean {
  if (!hasWorkspacePermission(userId, workspaceId, 'MEMBER_INVITE')) {
    throw new Error('Forbidden: You do not have permission to revoke invitations');
  }

  const db = getDatabase();
  const invite = db.prepare(`
    SELECT * FROM team_workspace_invitations WHERE id = ? AND workspace_id = ?
  `).get(invitationId, workspaceId) as SqliteInvitationRow | undefined;

  if (!invite) throw new Error('Invitation not found');
  if (invite.status !== 'PENDING') throw new Error(`Invitation is already ${invite.status}`);

  db.prepare(`
    UPDATE team_workspace_invitations SET status = 'REVOKED' WHERE id = ?
  `).run(invitationId);

  logWorkspaceAudit(workspaceId, userId, 'INVITE_REVOKED', `Revoked invitation for ${invite.email}`, invitationId);
  return true;
}

function syncMemberWorkspaceKeySqlite(workspaceId: string, targetUserId: string, sourceUserId?: string): void {
  const db = getDatabase();
  const existing = db.prepare(`
    SELECT id FROM team_workspace_keys WHERE workspace_id = ? AND user_id = ?
  `).get(workspaceId, targetUserId) as SqliteIdRow | undefined;
  if (existing) return;

  const sourceRow =
    (sourceUserId
      ? (db.prepare(`
          SELECT encrypted_workspace_key FROM team_workspace_keys WHERE workspace_id = ? AND user_id = ?
        `).get(workspaceId, sourceUserId) as { encrypted_workspace_key: string } | undefined)
      : undefined) ||
    (db.prepare(`
      SELECT k.encrypted_workspace_key
      FROM team_workspace_keys k
      JOIN team_workspaces w ON w.id = k.workspace_id
      WHERE k.workspace_id = ?
      ORDER BY CASE WHEN k.user_id = w.owner_user_id THEN 0 ELSE 1 END, k.created_at ASC
      LIMIT 1
    `).get(workspaceId) as { encrypted_workspace_key: string } | undefined);

  if (sourceRow?.encrypted_workspace_key) {
    db.prepare(`
      INSERT INTO team_workspace_keys (id, workspace_id, user_id, encrypted_workspace_key, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(crypto.randomUUID(), workspaceId, targetUserId, sourceRow.encrypted_workspace_key, new Date().toISOString());
  }
}

export function getInvitationPreview(rawToken: string): TeamWorkspaceInvitePreview {
  const token = (rawToken || '').trim();
  if (!token) {
    return { valid: false, reason: 'Invitation token is missing' };
  }
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const db = getDatabase();
  const invite = db.prepare(`
    SELECT i.*, w.name as workspace_name, u.name as invited_by_name, u.email as invited_by_email
    FROM team_workspace_invitations i
    JOIN team_workspaces w ON i.workspace_id = w.id
    LEFT JOIN auth_users u ON i.invited_by = u.id
    WHERE i.token_hash = ?
  `).get(tokenHash) as (SqliteInvitationRow & { invited_by_email?: string | null }) | undefined;

  if (!invite) {
    return { valid: false, reason: 'Invalid or unknown invitation link' };
  }
  if (invite.status === 'REVOKED') {
    return { valid: false, status: 'REVOKED', workspaceName: invite.workspace_name, reason: 'This invitation has been revoked' };
  }
  const parsed = parseInvitationTarget(invite.email);
  if (invite.status === 'ACCEPTED') {
    return {
      valid: false,
      status: 'ACCEPTED',
      workspaceName: invite.workspace_name,
      inviteMode: parsed.inviteMode,
      reason: parsed.inviteMode === 'link' ? 'This invite link has reached its maximum uses' : 'This invitation has already been accepted',
    };
  }
  if (new Date(invite.expires_at) < new Date()) {
    return { valid: false, status: 'EXPIRED', workspaceName: invite.workspace_name, reason: 'This invitation has expired' };
  }
  if (parsed.inviteMode === 'link' && parsed.maxUses) {
    const usedRow = db.prepare(`
      SELECT COUNT(*) as cnt FROM team_workspace_audit_logs
      WHERE workspace_id = ? AND action = 'INVITE_ACCEPTED' AND target_id = ?
    `).get(invite.workspace_id, invite.id) as { cnt: number } | undefined;
    if ((Number(usedRow?.cnt) || 0) >= parsed.maxUses) {
      return {
        valid: false,
        status: 'ACCEPTED',
        workspaceName: invite.workspace_name,
        inviteMode: 'link',
        reason: 'This invite link has reached its maximum uses',
      };
    }
  }

  return {
    valid: true,
    workspaceId: invite.workspace_id,
    workspaceName: invite.workspace_name,
    inviterName: invite.invited_by_name || invite.invited_by_email || 'Team Admin',
    role: invite.role as TeamRole,
    inviteMode: parsed.inviteMode,
    targetEmailMasked: parsed.inviteMode === 'email' ? maskInviteEmail(invite.email) : undefined,
    status: invite.status,
    expiresAt: invite.expires_at,
  };
}

export function acceptWorkspaceInvitation(
  userId: string,
  rawToken: string
): { success: boolean; workspaceId: string; role: TeamRole } {
  const user = getCentralUserById(userId);
  if (user?.status !== 'ACTIVE') {
    throw new Error('User not found or account is not active');
  }

  const tokenHash = crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
  const db = getDatabase();
  const invite = db.prepare(`
    SELECT * FROM team_workspace_invitations WHERE token_hash = ?
  `).get(tokenHash) as SqliteInvitationRow | undefined;

  if (!invite) {
    throw new Error('Invalid invitation token');
  }

  const parsedTarget = parseInvitationTarget(invite.email);
  const isOpenLink = parsedTarget.inviteMode === 'link';

  if (invite.status === 'REVOKED') {
    throw new Error('This invitation has been revoked');
  }

  if (invite.status === 'ACCEPTED') {
    throw new Error(isOpenLink ? 'This invite link has reached its maximum number of uses' : 'This invitation has already been accepted');
  }

  const now = new Date();
  if (new Date(invite.expires_at) < now) {
    db.prepare("UPDATE team_workspace_invitations SET status = 'EXPIRED' WHERE id = ?").run(invite.id);
    throw new Error('This invitation has expired');
  }

  let usedCount = 0;
  if (isOpenLink && parsedTarget.maxUses) {
    const usedRow = db.prepare(`
      SELECT COUNT(*) as cnt FROM team_workspace_audit_logs
      WHERE workspace_id = ? AND action = 'INVITE_ACCEPTED' AND target_id = ?
    `).get(invite.workspace_id, invite.id) as { cnt: number } | undefined;
    usedCount = Number(usedRow?.cnt) || 0;
    if (usedCount >= parsedTarget.maxUses) {
      db.prepare("UPDATE team_workspace_invitations SET status = 'ACCEPTED' WHERE id = ?").run(invite.id);
      throw new Error('This invite link has reached its maximum number of uses');
    }
  }

  // Security check: Verify recipient email matches logged-in user for targeted invites
  if (!isOpenLink && invite.email.toLowerCase() !== user.email.toLowerCase()) {
    throw new Error(`Invitation was sent to ${invite.email}. Please log in with that account to accept.`);
  }

  // Check if already an active member
  const existingMember = db.prepare(`
    SELECT * FROM team_workspace_members WHERE workspace_id = ? AND user_id = ?
  `).get(invite.workspace_id, user.id) as SqliteTeamMemberRow | undefined;

  if (existingMember && existingMember.status === 'ACTIVE') {
    if (!isOpenLink) {
      db.prepare("UPDATE team_workspace_invitations SET status = 'ACCEPTED' WHERE id = ?").run(invite.id);
    }
    syncMemberWorkspaceKeySqlite(invite.workspace_id, user.id, invite.invited_by);
    return { success: true, workspaceId: invite.workspace_id, role: existingMember.role as TeamRole };
  }

  const memberId = existingMember ? existingMember.id : crypto.randomUUID();
  const joinedAt = now.toISOString();

  if (existingMember) {
    db.prepare(`
      UPDATE team_workspace_members
      SET role = ?, status = 'ACTIVE', joined_at = ?, invited_by = ?
      WHERE id = ?
    `).run(invite.role, joinedAt, invite.invited_by, memberId);
  } else {
    db.prepare(`
      INSERT INTO team_workspace_members (id, workspace_id, user_id, role, status, invited_by, joined_at, created_at)
      VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?)
    `).run(memberId, invite.workspace_id, user.id, invite.role, invite.invited_by, joinedAt, joinedAt);
  }

  syncMemberWorkspaceKeySqlite(invite.workspace_id, user.id, invite.invited_by);

  if (!isOpenLink || (parsedTarget.maxUses && usedCount + 1 >= parsedTarget.maxUses)) {
    db.prepare("UPDATE team_workspace_invitations SET status = 'ACCEPTED' WHERE id = ?").run(invite.id);
  }

  logWorkspaceAudit(
    invite.workspace_id,
    user.id,
    'INVITE_ACCEPTED',
    `${user.email} joined workspace as ${invite.role}`,
    invite.id
  );

  return { success: true, workspaceId: invite.workspace_id, role: invite.role as TeamRole };
}

// ============================================================================
// PROFILE SHARING & ACCESS ENFORCEMENT
// ============================================================================

export interface ShareProfileInput {
  cloudProfileId: string;
  permissionLevel?: 'VIEW' | 'RUN' | 'EDIT' | 'ADMIN';
  encryptedKeyEnvelope: string;
}

export function shareProfileToWorkspace(
  userId: string,
  workspaceId: string,
  input: ShareProfileInput
): TeamProfileShare {
  if (!hasWorkspacePermission(userId, workspaceId, 'PROFILE_SHARE')) {
    throw new Error('Forbidden: You do not have permission to share profiles in this workspace');
  }

  const db = getDatabase();
  // Profile must exist
  const profile = db.prepare(`
    SELECT * FROM cloud_profiles WHERE id = ? AND status != 'DELETED'
  `).get(input.cloudProfileId) as SqliteCloudProfileOwnerRow | undefined;

  if (!profile) {
    throw new Error('Cloud profile not found');
  }

  // Must either be owner of the profile, or have ADMIN/OWNER role in the workspace
  const member = getMemberRoleInWorkspace(userId, workspaceId);
  if (profile.owner_id !== userId && member?.role !== 'OWNER' && member?.role !== 'ADMIN') {
    throw new Error('Forbidden: You can only share profiles that you own or manage');
  }

  const perm = input.permissionLevel || 'RUN';
  const now = new Date().toISOString();

  const existingShare = db.prepare(`
    SELECT * FROM team_profile_shares WHERE workspace_id = ? AND cloud_profile_id = ?
  `).get(workspaceId, input.cloudProfileId) as SqliteIdRow | undefined;

  let shareId: string;
  if (existingShare) {
    shareId = existingShare.id;
    db.prepare(`
      UPDATE team_profile_shares
      SET shared_by = ?, permission_level = ?, encrypted_key_envelope = ?, revoked_at = NULL, created_at = ?
      WHERE id = ?
    `).run(userId, perm, input.encryptedKeyEnvelope, now, shareId);
  } else {
    shareId = crypto.randomUUID();
    db.prepare(`
      INSERT INTO team_profile_shares (id, workspace_id, cloud_profile_id, shared_by, permission_level, encrypted_key_envelope, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(shareId, workspaceId, input.cloudProfileId, userId, perm, input.encryptedKeyEnvelope, now);
  }

  logWorkspaceAudit(
    workspaceId,
    userId,
    'PROFILE_SHARED',
    `Shared profile "${profile.name}" (${profile.id}) with permission ${perm}`,
    input.cloudProfileId
  );

  return {
    id: shareId,
    workspaceId,
    cloudProfileId: input.cloudProfileId,
    profileName: profile.name,
    sharedBy: userId,
    permissionLevel: perm,
    encryptedKeyEnvelope: input.encryptedKeyEnvelope,
    createdAt: now,
  };
}

export function revokeProfileShare(userId: string, workspaceId: string, cloudProfileId: string): boolean {
  if (!hasWorkspacePermission(userId, workspaceId, 'PROFILE_SHARE')) {
    throw new Error('Forbidden: You do not have permission to revoke profile shares');
  }

  const db = getDatabase();
  const share = db.prepare(`
    SELECT * FROM team_profile_shares WHERE workspace_id = ? AND cloud_profile_id = ? AND revoked_at IS NULL
  `).get(workspaceId, cloudProfileId) as SqliteIdRow | undefined;

  if (!share) throw new Error('Active profile share not found');

  db.prepare(`
    UPDATE team_profile_shares SET revoked_at = ? WHERE id = ?
  `).run(new Date().toISOString(), share.id);

  logWorkspaceAudit(
    workspaceId,
    userId,
    'SHARE_REVOKED',
    `Revoked share for profile ${cloudProfileId}`,
    cloudProfileId
  );

  return true;
}

export function listWorkspaceProfiles(userId: string, workspaceId: string): TeamProfileShare[] {
  if (!hasWorkspacePermission(userId, workspaceId, 'PROFILE_VIEW')) {
    throw new Error('Forbidden: You do not have permission to view profiles in this workspace');
  }

  const db = getDatabase();
  const rows = db.prepare(`
    SELECT s.*, p.name as profile_name, u.name as shared_by_name,
      l.device_name as locked_by_device, l.expires_at as lock_expires_at
    FROM team_profile_shares s
    JOIN cloud_profiles p ON s.cloud_profile_id = p.id
    LEFT JOIN auth_users u ON s.shared_by = u.id
    LEFT JOIN cloud_profile_locks l ON s.cloud_profile_id = l.cloud_profile_id AND l.expires_at > ?
    WHERE s.workspace_id = ? AND s.revoked_at IS NULL AND p.status != 'DELETED'
    ORDER BY s.created_at DESC
  `).all<SqliteJoinedShareRow>(new Date().toISOString(), workspaceId);

  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    cloudProfileId: r.cloud_profile_id,
    profileName: r.profile_name,
    sharedBy: r.shared_by,
    sharedByName: r.shared_by_name || 'Teammate',
    permissionLevel: r.permission_level,
    encryptedKeyEnvelope: r.encrypted_key_envelope,
    createdAt: r.created_at,
    lockStatus: {
      isLocked: Boolean(r.locked_by_device),
      lockedByDevice: r.locked_by_device || undefined,
      expiresAt: r.lock_expires_at || undefined,
    },
  }));
}

// ============================================================================
// AUDIT LOGS
// ============================================================================

export function getWorkspaceAuditLogs(
  userId: string,
  workspaceId: string,
  limit = 50
): TeamWorkspaceAuditLog[] {
  if (!hasWorkspacePermission(userId, workspaceId, 'AUDIT_VIEW')) {
    throw new Error('Forbidden: You do not have permission to view audit logs');
  }

  const db = getDatabase();
  const rows = db.prepare(`
    SELECT a.*, u.email as user_email
    FROM team_workspace_audit_logs a
    LEFT JOIN auth_users u ON a.user_id = u.id
    WHERE a.workspace_id = ?
    ORDER BY a.created_at DESC
    LIMIT ?
  `).all<SqliteWorkspaceAuditRow>(workspaceId, limit);

  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    userId: r.user_id,
    userEmail: r.user_email || undefined,
    action: r.action,
    targetId: r.target_id || undefined,
    details: r.details || undefined,
    createdAt: r.created_at,
  }));
}

// ============================================================================
// WORKSPACE KEYS (ZERO-KNOWLEDGE ENVELOPES)
// ============================================================================

export function setWorkspaceKeyEnvelope(
  userId: string,
  workspaceId: string,
  targetUserId: string,
  encryptedKey: string
): boolean {
  if (!hasWorkspacePermission(userId, workspaceId, 'MEMBER_INVITE')) {
    throw new Error('Forbidden: Cannot manage workspace key envelopes');
  }

  const db = getDatabase();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO team_workspace_keys (id, workspace_id, user_id, encrypted_workspace_key, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(workspace_id, user_id) DO UPDATE SET encrypted_workspace_key = excluded.encrypted_workspace_key
  `).run(id, workspaceId, targetUserId, encryptedKey, now);

  return true;
}

export function getWorkspaceKeyEnvelope(userId: string, workspaceId: string): string | null {
  const member = getMemberRoleInWorkspace(userId, workspaceId);
  if (member?.status !== 'ACTIVE') {
    return null;
  }

  const db = getDatabase();
  let row = db.prepare(`
    SELECT encrypted_workspace_key FROM team_workspace_keys
    WHERE workspace_id = ? AND user_id = ?
  `).get(workspaceId, userId) as { encrypted_workspace_key: string } | undefined;

  if (!row) {
    syncMemberWorkspaceKeySqlite(workspaceId, userId);
    row = db.prepare(`
      SELECT encrypted_workspace_key FROM team_workspace_keys
      WHERE workspace_id = ? AND user_id = ?
    `).get(workspaceId, userId) as { encrypted_workspace_key: string } | undefined;
  }

  return row ? row.encrypted_workspace_key : null;
}

export async function getMemberRoleInWorkspaceAsync(
  userId: string,
  workspaceId: string
): Promise<{ role: TeamRole; status: string } | null> {
  const pg = resolvePgClient(['team_workspace_members'], 'TeamWorkspaceService');
  if (!pg) return getMemberRoleInWorkspace(userId, workspaceId);

  const member = await pg.team_workspace_members.findFirst({
    where: { workspace_id: workspaceId, user_id: userId },
    select: { role: true, status: true },
  });
  return member ? { role: member.role as TeamRole, status: member.status } : null;
}

export async function hasWorkspacePermissionAsync(
  userId: string,
  workspaceId: string,
  permission: TeamPermission
): Promise<boolean> {
  const pg = resolvePgClient(['team_workspace_members'], 'TeamWorkspaceService');
  if (!pg) return hasWorkspacePermission(userId, workspaceId, permission);

  const member = await getMemberRoleInWorkspaceAsync(userId, workspaceId);
  if (member?.status !== 'ACTIVE') return false;
  return (ROLE_PERMISSIONS[member.role] || []).includes(permission);
}

export async function logWorkspaceAuditAsync(
  workspaceId: string,
  userId: string,
  action: string,
  details?: string,
  targetId?: string
): Promise<void> {
  const pg = resolvePgClient(['team_workspace_audit_logs'], 'TeamWorkspaceService');
  if (!pg) {
    logWorkspaceAudit(workspaceId, userId, action, details, targetId);
    return;
  }

  try {
    await pg.team_workspace_audit_logs.create({
      data: {
        id: crypto.randomUUID(),
        workspace_id: workspaceId,
        user_id: userId,
        action,
        target_id: targetId || null,
        details: details || null,
        created_at: new Date().toISOString(),
      },
    });
  } catch (err) {
    log.error('[WorkspaceAudit] Failed to log PG audit event:', err);
  }
}

export async function createTeamWorkspaceAsync(
  ownerUserId: string,
  input: CreateTeamWorkspaceInput
): Promise<TeamWorkspace> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) return createTeamWorkspace(ownerUserId, input);

  const user = await getCentralUserByIdAsync(ownerUserId);
  if (user?.status !== 'ACTIVE') {
    throw new Error('User not found or account is not active');
  }

  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error('Workspace name is required');
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  await pg.team_workspaces.create({
    data: {
      id,
      name: trimmedName,
      description: input.description?.trim() || '',
      owner_user_id: ownerUserId,
      status: 'ACTIVE',
      created_at: now,
      updated_at: now,
    },
  });

  await pg.team_workspace_members.create({
    data: {
      id: crypto.randomUUID(),
      workspace_id: id,
      user_id: ownerUserId,
      role: 'OWNER',
      status: 'ACTIVE',
      joined_at: now,
      created_at: now,
    },
  });

  if (input.workspaceKeyEnvelope) {
    await pg.team_workspace_keys.create({
      data: {
        id: crypto.randomUUID(),
        workspace_id: id,
        user_id: ownerUserId,
        encrypted_workspace_key: input.workspaceKeyEnvelope,
        created_at: now,
      },
    });
  }

  await logWorkspaceAuditAsync(id, ownerUserId, 'WORKSPACE_CREATED', `Workspace "${trimmedName}" created by ${user.email}`);

  return {
    id,
    name: trimmedName,
    description: input.description?.trim() || '',
    ownerUserId,
    ownerEmail: user.email,
    ownerName: user.name,
    status: 'ACTIVE',
    createdAt: now,
    updatedAt: now,
    memberCount: 1,
    profileCount: 0,
    userRole: 'OWNER',
    userPermissions: ROLE_PERMISSIONS.OWNER,
  };
}

export async function listUserTeamWorkspacesAsync(userId: string): Promise<TeamWorkspace[]> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) return listUserTeamWorkspaces(userId);

  const memberships = await pg.team_workspace_members.findMany({
    where: {
      user_id: userId,
      status: 'ACTIVE',
      workspace: { status: 'ACTIVE' },
    },
    include: {
      workspace: {
        include: {
          owner: { select: { email: true, name: true } },
        },
      },
    },
  });

  if (memberships.length === 0) return [];

  const wsIds = memberships.map((m) => m.workspace_id);
  const [activeMembers, activeShares] = await Promise.all([
    pg.team_workspace_members.findMany({
      where: { workspace_id: { in: wsIds }, status: 'ACTIVE' },
      select: { workspace_id: true },
    }),
    pg.team_profile_shares.findMany({
      where: { workspace_id: { in: wsIds }, revoked_at: null },
      select: { workspace_id: true },
    }),
  ]);

  const memberCountByWs = new Map<string, number>();
  for (const m of activeMembers) {
    memberCountByWs.set(m.workspace_id, (memberCountByWs.get(m.workspace_id) || 0) + 1);
  }
  const shareCountByWs = new Map<string, number>();
  for (const s of activeShares) {
    shareCountByWs.set(s.workspace_id, (shareCountByWs.get(s.workspace_id) || 0) + 1);
  }

  return memberships
    .sort((a, b) => b.workspace.created_at.localeCompare(a.workspace.created_at))
    .map((m) => ({
      id: m.workspace.id,
      name: m.workspace.name,
      description: m.workspace.description || '',
      ownerUserId: m.workspace.owner_user_id,
      ownerEmail: m.workspace.owner?.email || '',
      ownerName: m.workspace.owner?.name || '',
      status: m.workspace.status as TeamWorkspace['status'],
      createdAt: m.workspace.created_at,
      updatedAt: m.workspace.updated_at,
      memberCount: memberCountByWs.get(m.workspace.id) || 0,
      profileCount: shareCountByWs.get(m.workspace.id) || 0,
      userRole: m.role as TeamRole,
      userPermissions: ROLE_PERMISSIONS[m.role as TeamRole] || [],
    }));
}

export async function getTeamWorkspaceAsync(userId: string, workspaceId: string): Promise<TeamWorkspace | null> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) return getTeamWorkspace(userId, workspaceId);

  const member = await pg.team_workspace_members.findFirst({
    where: {
      workspace_id: workspaceId,
      user_id: userId,
      status: 'ACTIVE',
      workspace: { status: 'ACTIVE' },
    },
    include: {
      workspace: {
        include: {
          owner: { select: { email: true, name: true } },
        },
      },
    },
  });
  if (!member) return null;

  const [memberCount, profileCount] = await Promise.all([
    pg.team_workspace_members.count({ where: { workspace_id: workspaceId, status: 'ACTIVE' } }),
    pg.team_profile_shares.count({ where: { workspace_id: workspaceId, revoked_at: null } }),
  ]);

  return {
    id: member.workspace.id,
    name: member.workspace.name,
    description: member.workspace.description || '',
    ownerUserId: member.workspace.owner_user_id,
    ownerEmail: member.workspace.owner?.email || '',
    ownerName: member.workspace.owner?.name || '',
    status: member.workspace.status as TeamWorkspace['status'],
    createdAt: member.workspace.created_at,
    updatedAt: member.workspace.updated_at,
    memberCount,
    profileCount,
    userRole: member.role as TeamRole,
    userPermissions: ROLE_PERMISSIONS[member.role as TeamRole] || [],
  };
}

export async function updateTeamWorkspaceAsync(
  userId: string,
  workspaceId: string,
  updates: { name?: string; description?: string }
): Promise<TeamWorkspace> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) return updateTeamWorkspace(userId, workspaceId, updates);

  if (!(await hasWorkspacePermissionAsync(userId, workspaceId, 'WORKSPACE_EDIT'))) {
    throw new Error('Forbidden: You do not have permission to edit this workspace');
  }

  const ws = await getTeamWorkspaceAsync(userId, workspaceId);
  if (!ws) throw new Error('Workspace not found');

  const newName = updates.name !== undefined ? updates.name.trim() : ws.name;
  if (!newName) throw new Error('Workspace name cannot be empty');
  const newDesc = updates.description !== undefined ? updates.description.trim() : ws.description;
  const now = new Date().toISOString();

  await pg.team_workspaces.update({
    where: { id: workspaceId },
    data: { name: newName, description: newDesc, updated_at: now },
  });

  await logWorkspaceAuditAsync(workspaceId, userId, 'WORKSPACE_UPDATED', 'Updated workspace details');
  const updated = await getTeamWorkspaceAsync(userId, workspaceId);
  if (!updated) throw new Error('Workspace not found');
  return updated;
}

export async function deleteTeamWorkspaceAsync(userId: string, workspaceId: string): Promise<boolean> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) return deleteTeamWorkspace(userId, workspaceId);

  if (!(await hasWorkspacePermissionAsync(userId, workspaceId, 'WORKSPACE_DELETE'))) {
    throw new Error('Forbidden: Only the workspace owner can delete the workspace');
  }

  const ws = await getTeamWorkspaceAsync(userId, workspaceId);
  if (!ws) throw new Error('Workspace not found');
  if (ws.ownerUserId !== userId) {
    throw new Error('Forbidden: Only the workspace owner can delete the workspace');
  }

  await pg.team_profile_shares.deleteMany({ where: { workspace_id: workspaceId } });
  await pg.team_workspace_invitations.deleteMany({ where: { workspace_id: workspaceId } });
  await pg.team_workspace_members.deleteMany({ where: { workspace_id: workspaceId } });
  await pg.team_workspace_keys.deleteMany({ where: { workspace_id: workspaceId } });
  await pg.team_workspace_audit_logs.deleteMany({ where: { workspace_id: workspaceId } });
  await pg.team_workspaces.delete({ where: { id: workspaceId } });

  return true;
}

export async function transferWorkspaceOwnershipAsync(
  userId: string,
  workspaceId: string,
  newOwnerUserId: string
): Promise<boolean> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) return transferWorkspaceOwnership(userId, workspaceId, newOwnerUserId);

  if (!(await hasWorkspacePermissionAsync(userId, workspaceId, 'WORKSPACE_TRANSFER'))) {
    throw new Error('Forbidden: Only the workspace owner can transfer ownership');
  }
  const ws = await getTeamWorkspaceAsync(userId, workspaceId);
  if (!ws || ws.ownerUserId !== userId) {
    throw new Error('Forbidden: Only the current owner can transfer ownership');
  }
  if (userId === newOwnerUserId) {
    throw new Error('Cannot transfer ownership to yourself');
  }

  const targetMember = await pg.team_workspace_members.findFirst({
    where: { workspace_id: workspaceId, user_id: newOwnerUserId, status: 'ACTIVE' },
    select: { id: true },
  });
  if (!targetMember) {
    throw new Error('Target user must be an active member of the workspace');
  }

  const targetUser = await getCentralUserByIdAsync(newOwnerUserId);
  if (targetUser?.status !== 'ACTIVE') {
    throw new Error('Target user account is not active');
  }

  const now = new Date().toISOString();
  await pg.team_workspaces.update({
    where: { id: workspaceId },
    data: { owner_user_id: newOwnerUserId, updated_at: now },
  });
  await pg.team_workspace_members.updateMany({
    where: { workspace_id: workspaceId, user_id: userId },
    data: { role: 'ADMIN' },
  });
  await pg.team_workspace_members.updateMany({
    where: { workspace_id: workspaceId, user_id: newOwnerUserId },
    data: { role: 'OWNER' },
  });

  await logWorkspaceAuditAsync(
    workspaceId,
    userId,
    'OWNERSHIP_TRANSFERRED',
    `Ownership transferred to ${targetUser.email} (${targetUser.id})`,
    newOwnerUserId
  );
  return true;
}

export async function getWorkspaceMembersAsync(userId: string, workspaceId: string): Promise<TeamWorkspaceMember[]> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) return getWorkspaceMembers(userId, workspaceId);

  if (!(await hasWorkspacePermissionAsync(userId, workspaceId, 'WORKSPACE_VIEW'))) {
    throw new Error('Forbidden: You do not have permission to view members of this workspace');
  }

  const rows = await pg.team_workspace_members.findMany({
    where: { workspace_id: workspaceId, status: 'ACTIVE' },
    include: { user: { select: { email: true, name: true } } },
  });

  return rows
    .sort((a, b) => {
      const rankDiff = (ROLE_ORDER_RANK[a.role] ?? 6) - (ROLE_ORDER_RANK[b.role] ?? 6);
      if (rankDiff !== 0) return rankDiff;
      return (a.user?.name || '').localeCompare(b.user?.name || '');
    })
    .map((r) => ({
      id: r.id,
      workspaceId: r.workspace_id,
      userId: r.user_id,
      email: r.user?.email || '',
      name: r.user?.name || '',
      role: r.role as TeamRole,
      status: r.status as TeamWorkspaceMember['status'],
      joinedAt: r.joined_at,
      invitedBy: r.invited_by || undefined,
      createdAt: r.created_at,
    }));
}

export async function updateMemberRoleAsync(
  actorUserId: string,
  workspaceId: string,
  targetUserId: string,
  newRole: TeamRole
): Promise<boolean> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) return updateMemberRole(actorUserId, workspaceId, targetUserId, newRole);

  if (!(await hasWorkspacePermissionAsync(actorUserId, workspaceId, 'MEMBER_ROLE_CHANGE'))) {
    throw new Error('Forbidden: You do not have permission to change member roles');
  }
  if (newRole === 'OWNER') {
    throw new Error('Cannot assign OWNER role via role change. Use transfer workspace ownership.');
  }

  const ws = await pg.team_workspaces.findUnique({ where: { id: workspaceId }, select: { owner_user_id: true } });
  if (!ws) throw new Error('Workspace not found');
  if (ws.owner_user_id === targetUserId) {
    throw new Error('Cannot modify the role of the workspace owner');
  }

  const targetMember = await pg.team_workspace_members.findFirst({
    where: { workspace_id: workspaceId, user_id: targetUserId, status: 'ACTIVE' },
  });
  if (!targetMember) throw new Error('Member not found in workspace');

  const actorMember = await getMemberRoleInWorkspaceAsync(actorUserId, workspaceId);
  if (!actorMember) throw new Error('Actor membership not found');
  if (actorMember.role !== 'OWNER' && (targetMember.role === 'ADMIN' || targetMember.role === 'OWNER')) {
    throw new Error('Forbidden: Insufficient privileges to change this member role');
  }

  await pg.team_workspace_members.updateMany({
    where: { workspace_id: workspaceId, user_id: targetUserId },
    data: { role: newRole },
  });

  await logWorkspaceAuditAsync(
    workspaceId,
    actorUserId,
    'ROLE_CHANGED',
    `Changed role of user ${targetUserId} to ${newRole}`,
    targetUserId
  );
  return true;
}

export async function removeWorkspaceMemberAsync(
  actorUserId: string,
  workspaceId: string,
  targetUserId: string
): Promise<boolean> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) return removeWorkspaceMember(actorUserId, workspaceId, targetUserId);

  if (!(await hasWorkspacePermissionAsync(actorUserId, workspaceId, 'MEMBER_REMOVE'))) {
    throw new Error('Forbidden: You do not have permission to remove members');
  }

  const ws = await pg.team_workspaces.findUnique({ where: { id: workspaceId }, select: { owner_user_id: true } });
  if (!ws) throw new Error('Workspace not found');
  if (ws.owner_user_id === targetUserId) {
    throw new Error('Cannot remove the workspace owner');
  }

  const targetMember = await pg.team_workspace_members.findFirst({
    where: { workspace_id: workspaceId, user_id: targetUserId, status: 'ACTIVE' },
  });
  if (!targetMember) throw new Error('Member not found in workspace');

  const actorMember = await getMemberRoleInWorkspaceAsync(actorUserId, workspaceId);
  if (!actorMember) throw new Error('Actor membership not found');
  if (actorMember.role !== 'OWNER' && (targetMember.role === 'ADMIN' || targetMember.role === 'OWNER')) {
    throw new Error('Forbidden: Insufficient privileges to remove this member');
  }

  await pg.team_workspace_members.deleteMany({ where: { workspace_id: workspaceId, user_id: targetUserId } });
  await pg.team_workspace_keys.deleteMany({ where: { workspace_id: workspaceId, user_id: targetUserId } });

  await logWorkspaceAuditAsync(
    workspaceId,
    actorUserId,
    'MEMBER_REMOVED',
    `Removed user ${targetUserId} from workspace`,
    targetUserId
  );
  return true;
}

export async function listWorkspaceInvitationsAsync(
  userId: string,
  workspaceId: string
): Promise<TeamWorkspaceInvitation[]> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) return listWorkspaceInvitations(userId, workspaceId);

  if (!(await hasWorkspacePermissionAsync(userId, workspaceId, 'WORKSPACE_VIEW'))) {
    throw new Error('Forbidden: You do not have permission to view invitations');
  }

  const [rows, auditRows] = await Promise.all([
    pg.team_workspace_invitations.findMany({
      where: { workspace_id: workspaceId, status: 'PENDING' },
      include: { workspace: { select: { name: true } } },
      orderBy: { created_at: 'desc' },
    }),
    pg.team_workspace_audit_logs.findMany({
      where: { workspace_id: workspaceId, action: 'INVITE_ACCEPTED' },
      select: { target_id: true },
    }),
  ]);

  const usedCountByInviteId = new Map<string, number>();
  for (const a of auditRows) {
    if (a.target_id) {
      usedCountByInviteId.set(a.target_id, (usedCountByInviteId.get(a.target_id) || 0) + 1);
    }
  }

  const inviterIds = [...new Set(rows.map((r) => r.invited_by).filter(Boolean))];
  const inviters =
    inviterIds.length > 0
      ? await pg.auth_users.findMany({ where: { id: { in: inviterIds } }, select: { id: true, name: true } })
      : [];
  const inviterNameById = new Map(inviters.map((u) => [u.id, u.name]));

  return rows.map((r) => {
    const parsed = parseInvitationTarget(r.email);
    return {
      id: r.id,
      workspaceId: r.workspace_id,
      workspaceName: r.workspace?.name || '',
      email: parsed.displayEmail,
      inviteMode: parsed.inviteMode,
      maxUses: parsed.maxUses,
      usedCount: usedCountByInviteId.get(r.id) || 0,
      role: r.role as TeamRole,
      invitedBy: r.invited_by,
      invitedByName: inviterNameById.get(r.invited_by) || 'Team Admin',
      status: r.status as TeamWorkspaceInvitation['status'],
      expiresAt: r.expires_at,
      createdAt: r.created_at,
    };
  });
}

export async function revokeWorkspaceInvitationAsync(
  userId: string,
  workspaceId: string,
  invitationId: string
): Promise<boolean> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) return revokeWorkspaceInvitation(userId, workspaceId, invitationId);

  if (!(await hasWorkspacePermissionAsync(userId, workspaceId, 'MEMBER_INVITE'))) {
    throw new Error('Forbidden: You do not have permission to revoke invitations');
  }

  const invite = await pg.team_workspace_invitations.findFirst({
    where: { id: invitationId, workspace_id: workspaceId },
  });
  if (!invite) throw new Error('Invitation not found');
  if (invite.status !== 'PENDING') throw new Error(`Invitation is already ${invite.status}`);

  await pg.team_workspace_invitations.update({
    where: { id: invitationId },
    data: { status: 'REVOKED' },
  });

  await logWorkspaceAuditAsync(workspaceId, userId, 'INVITE_REVOKED', `Revoked invitation for ${invite.email}`, invitationId);
  return true;
}

async function syncMemberWorkspaceKeyAsync(workspaceId: string, targetUserId: string, sourceUserId?: string): Promise<void> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) {
    syncMemberWorkspaceKeySqlite(workspaceId, targetUserId, sourceUserId);
    return;
  }

  const existing = await pg.team_workspace_keys.findUnique({
    where: { workspace_id_user_id: { workspace_id: workspaceId, user_id: targetUserId } },
    select: { id: true },
  });
  if (existing) return;

  let keyValue: string | null = null;
  if (sourceUserId) {
    const inviterKey = await pg.team_workspace_keys.findUnique({
      where: { workspace_id_user_id: { workspace_id: workspaceId, user_id: sourceUserId } },
      select: { encrypted_workspace_key: true },
    });
    keyValue = inviterKey?.encrypted_workspace_key || null;
  }

  if (!keyValue) {
    const ws = await pg.team_workspaces.findUnique({
      where: { id: workspaceId },
      select: { owner_user_id: true },
    });
    if (ws?.owner_user_id) {
      const ownerKey = await pg.team_workspace_keys.findUnique({
        where: { workspace_id_user_id: { workspace_id: workspaceId, user_id: ws.owner_user_id } },
        select: { encrypted_workspace_key: true },
      });
      keyValue = ownerKey?.encrypted_workspace_key || null;
    }
  }

  if (keyValue) {
    await pg.team_workspace_keys.upsert({
      where: { workspace_id_user_id: { workspace_id: workspaceId, user_id: targetUserId } },
      update: {},
      create: {
        id: crypto.randomUUID(),
        workspace_id: workspaceId,
        user_id: targetUserId,
        encrypted_workspace_key: keyValue,
        created_at: new Date().toISOString(),
      },
    });
  }
}

export async function getInvitationPreviewAsync(rawToken: string): Promise<TeamWorkspaceInvitePreview> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) return getInvitationPreview(rawToken);

  const token = (rawToken || '').trim();
  if (!token) {
    return { valid: false, reason: 'Invitation token is missing' };
  }
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const invite = await pg.team_workspace_invitations.findUnique({
    where: { token_hash: tokenHash },
    include: { workspace: { select: { name: true } } },
  });
  if (!invite) {
    return { valid: false, reason: 'Invalid or unknown invitation link' };
  }
  const wsName = invite.workspace?.name || 'Team Workspace';
  const parsed = parseInvitationTarget(invite.email);

  if (invite.status === 'REVOKED') {
    return { valid: false, status: 'REVOKED', workspaceName: wsName, reason: 'This invitation has been revoked' };
  }
  if (invite.status === 'ACCEPTED') {
    return {
      valid: false,
      status: 'ACCEPTED',
      workspaceName: wsName,
      inviteMode: parsed.inviteMode,
      reason: parsed.inviteMode === 'link' ? 'This invite link has reached its maximum uses' : 'This invitation has already been accepted',
    };
  }
  if (new Date(invite.expires_at) < new Date()) {
    return { valid: false, status: 'EXPIRED', workspaceName: wsName, reason: 'This invitation has expired' };
  }
  if (parsed.inviteMode === 'link' && parsed.maxUses) {
    const usedCount = await pg.team_workspace_audit_logs.count({
      where: { workspace_id: invite.workspace_id, action: 'INVITE_ACCEPTED', target_id: invite.id },
    });
    if (usedCount >= parsed.maxUses) {
      return {
        valid: false,
        status: 'ACCEPTED',
        workspaceName: wsName,
        inviteMode: 'link',
        reason: 'This invite link has reached its maximum uses',
      };
    }
  }

  const inviter = await getCentralUserByIdAsync(invite.invited_by);
  return {
    valid: true,
    workspaceId: invite.workspace_id,
    workspaceName: wsName,
    inviterName: inviter ? inviter.name || inviter.email : 'Team Admin',
    role: invite.role as TeamRole,
    inviteMode: parsed.inviteMode,
    targetEmailMasked: parsed.inviteMode === 'email' ? maskInviteEmail(invite.email) : undefined,
    status: invite.status,
    expiresAt: invite.expires_at,
  };
}

export async function acceptWorkspaceInvitationAsync(
  userId: string,
  rawToken: string
): Promise<{ success: boolean; workspaceId: string; role: TeamRole }> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) return acceptWorkspaceInvitation(userId, rawToken);

  const user = await getCentralUserByIdAsync(userId);
  if (user?.status !== 'ACTIVE') {
    throw new Error('User not found or account is not active');
  }

  const tokenHash = crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
  const invite = await pg.team_workspace_invitations.findUnique({ where: { token_hash: tokenHash } });
  if (!invite) throw new Error('Invalid invitation token');

  const parsedTarget = parseInvitationTarget(invite.email);
  const isOpenLink = parsedTarget.inviteMode === 'link';

  if (invite.status === 'REVOKED') throw new Error('This invitation has been revoked');
  if (invite.status === 'ACCEPTED') {
    throw new Error(isOpenLink ? 'This invite link has reached its maximum number of uses' : 'This invitation has already been accepted');
  }

  const now = new Date();
  if (new Date(invite.expires_at) < now) {
    await pg.team_workspace_invitations.update({ where: { id: invite.id }, data: { status: 'EXPIRED' } });
    throw new Error('This invitation has expired');
  }

  let usedCount = 0;
  if (isOpenLink && parsedTarget.maxUses) {
    usedCount = await pg.team_workspace_audit_logs.count({
      where: { workspace_id: invite.workspace_id, action: 'INVITE_ACCEPTED', target_id: invite.id },
    });
    if (usedCount >= parsedTarget.maxUses) {
      await pg.team_workspace_invitations.update({ where: { id: invite.id }, data: { status: 'ACCEPTED' } });
      throw new Error('This invite link has reached its maximum number of uses');
    }
  }

  if (!isOpenLink && invite.email.toLowerCase() !== user.email.toLowerCase()) {
    throw new Error(`Invitation was sent to ${invite.email}. Please log in with that account to accept.`);
  }

  const existingMember = await pg.team_workspace_members.findFirst({
    where: { workspace_id: invite.workspace_id, user_id: user.id },
  });

  if (existingMember && existingMember.status === 'ACTIVE') {
    if (!isOpenLink) {
      await pg.team_workspace_invitations.update({ where: { id: invite.id }, data: { status: 'ACCEPTED' } });
    }
    await syncMemberWorkspaceKeyAsync(invite.workspace_id, user.id, invite.invited_by);
    return { success: true, workspaceId: invite.workspace_id, role: existingMember.role as TeamRole };
  }

  const joinedAt = now.toISOString();
  if (existingMember) {
    await pg.team_workspace_members.update({
      where: { id: existingMember.id },
      data: { role: invite.role, status: 'ACTIVE', joined_at: joinedAt, invited_by: invite.invited_by },
    });
  } else {
    await pg.team_workspace_members.create({
      data: {
        id: crypto.randomUUID(),
        workspace_id: invite.workspace_id,
        user_id: user.id,
        role: invite.role,
        status: 'ACTIVE',
        invited_by: invite.invited_by,
        joined_at: joinedAt,
        created_at: joinedAt,
      },
    });
  }

  await syncMemberWorkspaceKeyAsync(invite.workspace_id, user.id, invite.invited_by);

  if (!isOpenLink || (parsedTarget.maxUses && usedCount + 1 >= parsedTarget.maxUses)) {
    await pg.team_workspace_invitations.update({ where: { id: invite.id }, data: { status: 'ACCEPTED' } });
  }
  await logWorkspaceAuditAsync(
    invite.workspace_id,
    user.id,
    'INVITE_ACCEPTED',
    `${user.email} joined workspace as ${invite.role}`,
    invite.id
  );
  return { success: true, workspaceId: invite.workspace_id, role: invite.role as TeamRole };
}

export async function shareProfileToWorkspaceAsync(
  userId: string,
  workspaceId: string,
  input: ShareProfileInput
): Promise<TeamProfileShare> {
  const pg = resolvePgClient([...PG_TEAM_MODELS, 'cloud_profiles'], 'TeamWorkspaceService');
  if (!pg) return shareProfileToWorkspace(userId, workspaceId, input);

  if (!(await hasWorkspacePermissionAsync(userId, workspaceId, 'PROFILE_SHARE'))) {
    throw new Error('Forbidden: You do not have permission to share profiles in this workspace');
  }

  const profile = await pg.cloud_profiles.findFirst({
    where: { id: input.cloudProfileId, status: { not: 'DELETED' } },
  });
  if (!profile) throw new Error('Cloud profile not found');

  const member = await getMemberRoleInWorkspaceAsync(userId, workspaceId);
  if (profile.owner_id !== userId && member?.role !== 'OWNER' && member?.role !== 'ADMIN') {
    throw new Error('Forbidden: You can only share profiles that you own or manage');
  }

  const perm = input.permissionLevel || 'RUN';
  const now = new Date().toISOString();
  const existingShare = await pg.team_profile_shares.findFirst({
    where: { workspace_id: workspaceId, cloud_profile_id: input.cloudProfileId },
  });

  let shareId: string;
  if (existingShare) {
    shareId = existingShare.id;
    await pg.team_profile_shares.update({
      where: { id: shareId },
      data: {
        shared_by: userId,
        permission_level: perm,
        encrypted_key_envelope: input.encryptedKeyEnvelope,
        revoked_at: null,
        created_at: now,
      },
    });
  } else {
    shareId = crypto.randomUUID();
    await pg.team_profile_shares.create({
      data: {
        id: shareId,
        workspace_id: workspaceId,
        cloud_profile_id: input.cloudProfileId,
        shared_by: userId,
        permission_level: perm,
        encrypted_key_envelope: input.encryptedKeyEnvelope,
        created_at: now,
      },
    });
  }

  await logWorkspaceAuditAsync(
    workspaceId,
    userId,
    'PROFILE_SHARED',
    `Shared profile "${profile.name}" (${profile.id}) with permission ${perm}`,
    input.cloudProfileId
  );

  return {
    id: shareId,
    workspaceId,
    cloudProfileId: input.cloudProfileId,
    profileName: profile.name,
    sharedBy: userId,
    permissionLevel: perm,
    encryptedKeyEnvelope: input.encryptedKeyEnvelope,
    createdAt: now,
  };
}

export async function revokeProfileShareAsync(
  userId: string,
  workspaceId: string,
  cloudProfileId: string
): Promise<boolean> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) return revokeProfileShare(userId, workspaceId, cloudProfileId);

  if (!(await hasWorkspacePermissionAsync(userId, workspaceId, 'PROFILE_SHARE'))) {
    throw new Error('Forbidden: You do not have permission to revoke profile shares');
  }

  const share = await pg.team_profile_shares.findFirst({
    where: { workspace_id: workspaceId, cloud_profile_id: cloudProfileId, revoked_at: null },
  });
  if (!share) throw new Error('Active profile share not found');

  await pg.team_profile_shares.update({
    where: { id: share.id },
    data: { revoked_at: new Date().toISOString() },
  });

  await logWorkspaceAuditAsync(
    workspaceId,
    userId,
    'SHARE_REVOKED',
    `Revoked share for profile ${cloudProfileId}`,
    cloudProfileId
  );
  return true;
}

export async function listWorkspaceProfilesAsync(userId: string, workspaceId: string): Promise<TeamProfileShare[]> {
  const pg = resolvePgClient([...PG_TEAM_MODELS, 'cloud_profiles'], 'TeamWorkspaceService');
  if (!pg) return listWorkspaceProfiles(userId, workspaceId);

  if (!(await hasWorkspacePermissionAsync(userId, workspaceId, 'PROFILE_VIEW'))) {
    throw new Error('Forbidden: You do not have permission to view profiles in this workspace');
  }

  const nowIso = new Date().toISOString();
  const shares = await pg.team_profile_shares.findMany({
    where: {
      workspace_id: workspaceId,
      revoked_at: null,
      profile: { status: { not: 'DELETED' } },
    },
    include: {
      profile: {
        select: {
          name: true,
          lock: { select: { device_name: true, expires_at: true } },
        },
      },
    },
    orderBy: { created_at: 'desc' },
  });

  const sharerIds = [...new Set(shares.map((s) => s.shared_by).filter(Boolean))];
  const sharers =
    sharerIds.length > 0
      ? await pg.auth_users.findMany({ where: { id: { in: sharerIds } }, select: { id: true, name: true } })
      : [];
  const sharerNameById = new Map(sharers.map((u) => [u.id, u.name]));

  return shares.map((s) => {
    const activeLock = s.profile?.lock && s.profile.lock.expires_at > nowIso ? s.profile.lock : null;
    return {
      id: s.id,
      workspaceId: s.workspace_id,
      cloudProfileId: s.cloud_profile_id,
      profileName: s.profile?.name || '',
      sharedBy: s.shared_by,
      sharedByName: sharerNameById.get(s.shared_by) || 'Teammate',
      permissionLevel: s.permission_level as TeamProfileShare['permissionLevel'],
      encryptedKeyEnvelope: s.encrypted_key_envelope,
      createdAt: s.created_at,
      lockStatus: {
        isLocked: Boolean(activeLock?.device_name),
        lockedByDevice: activeLock?.device_name || undefined,
        expiresAt: activeLock?.expires_at || undefined,
      },
    };
  });
}

export async function getWorkspaceAuditLogsAsync(
  userId: string,
  workspaceId: string,
  limit = 50
): Promise<TeamWorkspaceAuditLog[]> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) return getWorkspaceAuditLogs(userId, workspaceId, limit);

  if (!(await hasWorkspacePermissionAsync(userId, workspaceId, 'AUDIT_VIEW'))) {
    throw new Error('Forbidden: You do not have permission to view audit logs');
  }

  const rows = await pg.team_workspace_audit_logs.findMany({
    where: { workspace_id: workspaceId },
    orderBy: { created_at: 'desc' },
    take: limit,
  });

  const userIds = [...new Set(rows.map((r) => r.user_id).filter(Boolean))];
  const users =
    userIds.length > 0
      ? await pg.auth_users.findMany({ where: { id: { in: userIds } }, select: { id: true, email: true } })
      : [];
  const emailById = new Map(users.map((u) => [u.id, u.email]));

  return rows.map((r) => ({
    id: r.id,
    workspaceId: r.workspace_id,
    userId: r.user_id,
    userEmail: emailById.get(r.user_id) || undefined,
    action: r.action,
    targetId: r.target_id || undefined,
    details: r.details || undefined,
    createdAt: r.created_at,
  }));
}

export async function setWorkspaceKeyEnvelopeAsync(
  userId: string,
  workspaceId: string,
  targetUserId: string,
  encryptedKey: string
): Promise<boolean> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) return setWorkspaceKeyEnvelope(userId, workspaceId, targetUserId, encryptedKey);

  if (!(await hasWorkspacePermissionAsync(userId, workspaceId, 'MEMBER_INVITE'))) {
    throw new Error('Forbidden: Cannot manage workspace key envelopes');
  }

  const now = new Date().toISOString();
  await pg.team_workspace_keys.upsert({
    where: { workspace_id_user_id: { workspace_id: workspaceId, user_id: targetUserId } },
    update: { encrypted_workspace_key: encryptedKey },
    create: {
      id: crypto.randomUUID(),
      workspace_id: workspaceId,
      user_id: targetUserId,
      encrypted_workspace_key: encryptedKey,
      created_at: now,
    },
  });
  return true;
}

export async function getWorkspaceKeyEnvelopeAsync(userId: string, workspaceId: string): Promise<string | null> {
  const pg = resolvePgClient(PG_TEAM_MODELS, 'TeamWorkspaceService');
  if (!pg) return getWorkspaceKeyEnvelope(userId, workspaceId);

  const member = await getMemberRoleInWorkspaceAsync(userId, workspaceId);
  if (member?.status !== 'ACTIVE') return null;

  let row = await pg.team_workspace_keys.findUnique({
    where: { workspace_id_user_id: { workspace_id: workspaceId, user_id: userId } },
    select: { encrypted_workspace_key: true },
  });
  if (!row) {
    await syncMemberWorkspaceKeyAsync(workspaceId, userId);
    row = await pg.team_workspace_keys.findUnique({
      where: { workspace_id_user_id: { workspace_id: workspaceId, user_id: userId } },
      select: { encrypted_workspace_key: true },
    });
  }
  return row ? row.encrypted_workspace_key : null;
}
