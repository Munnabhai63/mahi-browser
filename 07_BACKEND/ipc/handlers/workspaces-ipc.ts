import { ipcMain } from '../../../08_SECURITY/electron-bridge.js';
import { createFolder, deleteFolder, getFolders, updateFolder } from '../../../02_BROWSER/services/folder-service.js';
import { acquireProfileLock, getProfileLock, releaseProfileLock } from '../../../02_BROWSER/services/profile-lock-service.js';
import {
  createWorkspace,
  getActiveWorkspaceId,
  getWorkspaceMembers,
  getWorkspaces,
  setActiveWorkspaceId,
} from '../../../02_BROWSER/services/workspace-service.js';
import { getAccountSession, loadEncryptedSessionAsync } from '../../../08_SECURITY/account-service.js';
import { assertCapability } from '../../../08_SECURITY/freemium-guard.js';
import { sanitizeError } from '../../../08_SECURITY/sanitizer.js';
import {
  acceptWorkspaceInvitationCloud,
  consumePendingWorkspaceInviteToken,
  createTeamWorkspaceCloud,
  deleteTeamWorkspaceCloud,
  getTeamWorkspaceCloud,
  getWorkspaceAuditLogsCloud,
  getWorkspaceMembersCloud,
  inviteWorkspaceMemberCloud,
  listTeamWorkspacesCloud,
  listWorkspaceInvitationsCloud,
  listWorkspaceProfilesCloud,
  previewWorkspaceInvitationCloud,
  removeWorkspaceMemberCloud,
  revokeProfileShareCloud,
  revokeWorkspaceInvitationCloud,
  shareProfileToWorkspaceCloud,
  shouldUseCloudWorkspaceProxyAsync,
  transferWorkspaceOwnershipCloud,
  updateMemberRoleCloud,
  updateTeamWorkspaceCloud,
} from '../../../08_SECURITY/team-workspace-client.js';
import type { TeamRole, TeamWorkspaceInviteOptions } from '../../../10_CONFIG/shared/types/workspace.js';
import { getActiveUserId } from '../../commercial/session-context.js';
import {
  acceptWorkspaceInvitation,
  createTeamWorkspace,
  deleteTeamWorkspace,
  getInvitationPreviewAsync,
  getTeamWorkspace,
  getWorkspaceAuditLogs,
  getWorkspaceMembers as getTeamWorkspaceMembers,
  inviteWorkspaceMember,
  listUserTeamWorkspaces,
  listWorkspaceInvitations,
  listWorkspaceProfiles,
  removeWorkspaceMember as removeTeamWorkspaceMember,
  revokeProfileShare,
  revokeWorkspaceInvitation,
  shareProfileToWorkspace,
  transferWorkspaceOwnership,
  updateMemberRole as updateTeamMemberRole,
  updateTeamWorkspace,
} from '../../services/team-workspace-service.js';

async function resolveWorkspaceActorUserIdAsync(): Promise<string | null> {
  const active = getActiveUserId();
  if (active) return active;
  const syncSession = getAccountSession() || (await loadEncryptedSessionAsync());
  return syncSession?.account_id || null;
}

async function requireWorkspaceActorUserIdAsync(message = 'Authentication required'): Promise<string> {
  const userId = await resolveWorkspaceActorUserIdAsync();
  if (!userId) throw new Error(message);
  return userId;
}

export function registerWorkspaceIpcHandlers(): void {
  // WORKSPACES & TEAM COLLABORATION
  ipcMain.handle('workspace:getAll', async () => {
    try {
      return getWorkspaces();
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('workspace:create', async (_event, dto) => {
    try {
      return createWorkspace(dto);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('workspace:getActive', async () => {
    try {
      return getActiveWorkspaceId();
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('workspace:setActive', async (_event, id: string) => {
    try {
      return setActiveWorkspaceId(id);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('workspace:getMembers', async (_event, workspaceId: string) => {
    try {
      return getWorkspaceMembers(workspaceId);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  // PHASE 3 MULTI-USER TEAM WORKSPACES & RBAC
  ipcMain.handle('teamWorkspace:list', async () => {
    try {
      if (await shouldUseCloudWorkspaceProxyAsync()) {
        return await listTeamWorkspacesCloud();
      }
      const userId = await resolveWorkspaceActorUserIdAsync();
      if (!userId) return [];
      return listUserTeamWorkspaces(userId);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('teamWorkspace:create', async (_event, input) => {
    try {
      const userId = await requireWorkspaceActorUserIdAsync('Authentication required to create a team workspace');
      assertCapability('workspace.team');
      if (await shouldUseCloudWorkspaceProxyAsync()) {
        return await createTeamWorkspaceCloud(input);
      }
      return createTeamWorkspace(userId, input);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('teamWorkspace:get', async (_event, workspaceId: string) => {
    try {
      if (await shouldUseCloudWorkspaceProxyAsync()) {
        return await getTeamWorkspaceCloud(workspaceId);
      }
      const userId = await resolveWorkspaceActorUserIdAsync();
      if (!userId) return null;
      return getTeamWorkspace(userId, workspaceId);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('teamWorkspace:update', async (_event, workspaceId: string, updates) => {
    try {
      const userId = await requireWorkspaceActorUserIdAsync();
      if (await shouldUseCloudWorkspaceProxyAsync()) {
        return await updateTeamWorkspaceCloud(workspaceId, updates);
      }
      return updateTeamWorkspace(userId, workspaceId, updates);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('teamWorkspace:delete', async (_event, workspaceId: string) => {
    try {
      const userId = await requireWorkspaceActorUserIdAsync();
      if (await shouldUseCloudWorkspaceProxyAsync()) {
        return await deleteTeamWorkspaceCloud(workspaceId);
      }
      return deleteTeamWorkspace(userId, workspaceId);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('teamWorkspace:transferOwnership', async (_event, workspaceId: string, newOwnerId: string) => {
    try {
      const userId = await requireWorkspaceActorUserIdAsync();
      if (await shouldUseCloudWorkspaceProxyAsync()) {
        return await transferWorkspaceOwnershipCloud(workspaceId, newOwnerId);
      }
      return transferWorkspaceOwnership(userId, workspaceId, newOwnerId);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('teamWorkspace:getMembers', async (_event, workspaceId: string) => {
    try {
      const userId = await requireWorkspaceActorUserIdAsync();
      if (await shouldUseCloudWorkspaceProxyAsync()) {
        return await getWorkspaceMembersCloud(workspaceId);
      }
      return getTeamWorkspaceMembers(userId, workspaceId);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle(
    'teamWorkspace:inviteMember',
    async (_event, workspaceId: string, email: string, role: TeamRole, options?: TeamWorkspaceInviteOptions) => {
      try {
        const userId = await requireWorkspaceActorUserIdAsync();
        if (await shouldUseCloudWorkspaceProxyAsync()) {
          return await inviteWorkspaceMemberCloud(workspaceId, email, role, options);
        }
        return await inviteWorkspaceMember(userId, workspaceId, email, role, options);
      } catch (err) {
        throw new Error(sanitizeError(err));
      }
    }
  );

  ipcMain.handle('teamWorkspace:updateMemberRole', async (_event, workspaceId: string, memberUserId: string, role: TeamRole) => {
    try {
      const userId = await requireWorkspaceActorUserIdAsync();
      if (await shouldUseCloudWorkspaceProxyAsync()) {
        return await updateMemberRoleCloud(workspaceId, memberUserId, role);
      }
      return updateTeamMemberRole(userId, workspaceId, memberUserId, role);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('teamWorkspace:removeMember', async (_event, workspaceId: string, memberUserId: string) => {
    try {
      const userId = await requireWorkspaceActorUserIdAsync();
      if (await shouldUseCloudWorkspaceProxyAsync()) {
        return await removeWorkspaceMemberCloud(workspaceId, memberUserId);
      }
      return removeTeamWorkspaceMember(userId, workspaceId, memberUserId);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('teamWorkspace:listInvitations', async (_event, workspaceId: string) => {
    try {
      const userId = await requireWorkspaceActorUserIdAsync();
      if (await shouldUseCloudWorkspaceProxyAsync()) {
        return await listWorkspaceInvitationsCloud(workspaceId);
      }
      return listWorkspaceInvitations(userId, workspaceId);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('teamWorkspace:revokeInvitation', async (_event, workspaceId: string, inviteId: string) => {
    try {
      const userId = await requireWorkspaceActorUserIdAsync();
      if (await shouldUseCloudWorkspaceProxyAsync()) {
        return await revokeWorkspaceInvitationCloud(workspaceId, inviteId);
      }
      return revokeWorkspaceInvitation(userId, workspaceId, inviteId);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('teamWorkspace:previewInvitation', async (_event, token: string) => {
    try {
      if (process.env.VITEST) {
        return await getInvitationPreviewAsync(token);
      }
      return await previewWorkspaceInvitationCloud(token);
    } catch {
      return await getInvitationPreviewAsync(token);
    }
  });

  ipcMain.handle('teamWorkspace:acceptInvitation', async (_event, token: string) => {
    try {
      const userId = await requireWorkspaceActorUserIdAsync('Authentication required to accept an invitation');
      if (await shouldUseCloudWorkspaceProxyAsync()) {
        return await acceptWorkspaceInvitationCloud(token);
      }
      return acceptWorkspaceInvitation(userId, token);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('teamWorkspace:consumePendingInvite', async () => {
    try {
      return consumePendingWorkspaceInviteToken();
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('teamWorkspace:listProfiles', async (_event, workspaceId: string) => {
    try {
      const userId = await requireWorkspaceActorUserIdAsync();
      if (await shouldUseCloudWorkspaceProxyAsync()) {
        return await listWorkspaceProfilesCloud(workspaceId);
      }
      return listWorkspaceProfiles(userId, workspaceId);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('teamWorkspace:shareProfile', async (_event, workspaceId: string, input) => {
    try {
      const userId = await requireWorkspaceActorUserIdAsync();
      assertCapability('workspace.sharing');
      if (await shouldUseCloudWorkspaceProxyAsync()) {
        return await shareProfileToWorkspaceCloud(userId, workspaceId, input);
      }
      return shareProfileToWorkspace(userId, workspaceId, {
        ...input,
        encryptedKeyEnvelope: input.encryptedKeyEnvelope || `workspace_envelope_${input.cloudProfileId}`,
      });
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('teamWorkspace:revokeProfileShare', async (_event, workspaceId: string, cloudProfileId: string) => {
    try {
      const userId = await requireWorkspaceActorUserIdAsync();
      if (await shouldUseCloudWorkspaceProxyAsync()) {
        return await revokeProfileShareCloud(workspaceId, cloudProfileId);
      }
      return revokeProfileShare(userId, workspaceId, cloudProfileId);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('teamWorkspace:getAuditLogs', async (_event, workspaceId: string, limit?: number) => {
    try {
      const userId = await requireWorkspaceActorUserIdAsync();
      if (await shouldUseCloudWorkspaceProxyAsync()) {
        return await getWorkspaceAuditLogsCloud(workspaceId, limit);
      }
      return getWorkspaceAuditLogs(userId, workspaceId, limit);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  // Folders & Locks
  ipcMain.handle('folders:get', async (_event, workspaceId?: string) => {
    try {
      return getFolders(workspaceId);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('folders:create', async (_event, dto: { name: string; parentId?: string | null; color?: string; icon?: string; workspaceId?: string }) => {
    try {
      return createFolder(dto.name, dto.parentId, dto.color, dto.icon, dto.workspaceId);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('folders:update', async (_event, id: string, updates: { name?: string; parentId?: string | null; color?: string; icon?: string }) => {
    try {
      return updateFolder(id, updates);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('folders:delete', async (_event, id: string, targetFolderName?: string) => {
    try {
      return deleteFolder(id, targetFolderName);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('profileLock:get', async (_event, profileId: string) => {
    try {
      return getProfileLock(profileId);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('profileLock:acquire', async (_event, profileId: string, userId: string, userName: string, deviceId: string) => {
    try {
      return acquireProfileLock(profileId, userId, userName, deviceId);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });

  ipcMain.handle('profileLock:release', async (_event, profileId: string, userId?: string) => {
    try {
      return releaseProfileLock(profileId, userId);
    } catch (err) {
      throw new Error(sanitizeError(err));
    }
  });
}
