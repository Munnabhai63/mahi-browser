import crypto from 'node:crypto';
import type {
  TeamProfileShare,
  TeamRole,
  TeamWorkspace,
  TeamWorkspaceAuditLog,
  TeamWorkspaceInvitation,
  TeamWorkspaceInviteOptions,
  TeamWorkspaceInvitePreview,
  TeamWorkspaceInviteResult,
  TeamWorkspaceMember,
} from '../10_CONFIG/shared/types/workspace.js';
import { createLogger } from '../07_BACKEND/utils/logger.js';
import { getAccountSession, loadEncryptedSessionAsync } from './account-service.js';
import { deriveUserSyncKey, unwrapDataKey, wrapDataKey } from './cloud-profile-crypto.js';
import {
  getApiBaseUrl,
  getEffectiveSyncPassphraseAsync,
  getSyncAuthHeadersAsync,
} from './cloud-sync/sync-auth-config.js';
import { getProfileCloudBindingAsync, requestApi } from './cloud-sync/sync-state.js';
import { uploadProfileToCloud } from './cloud-sync/sync-upload.js';

const log = createLogger('team-workspace-client');

let pendingInviteToken: string | null = null;

export function setPendingWorkspaceInviteToken(token: string | null): void {
  const trimmed = (token || '').trim();
  pendingInviteToken = trimmed || null;
}

export function consumePendingWorkspaceInviteToken(): string | null {
  const tok = pendingInviteToken;
  pendingInviteToken = null;
  return tok;
}

export async function shouldUseCloudWorkspaceProxyAsync(): Promise<boolean> {
  if (process.env.MAHI_FORCE_CLOUD_WORKSPACE_PROXY === '1') {
    return true;
  }
  if (process.env.VITEST) {
    return false;
  }
  const syncSession = getAccountSession() || (await loadEncryptedSessionAsync());
  return Boolean(syncSession?.token);
}

interface ApiJsonResponse {
  success?: boolean;
  error?: string | { message?: string };
  message?: string;
  [key: string]: unknown;
}

async function cloudWorkspaceRequest<T extends ApiJsonResponse>(
  method: string,
  routePath: string,
  body?: unknown,
  options?: { allowUnauthenticated?: boolean }
): Promise<T> {
  const baseUrl = getApiBaseUrl();
  const payloadStr = body !== undefined ? JSON.stringify(body) : undefined;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options?.allowUnauthenticated ? {} : await getSyncAuthHeadersAsync()),
    ...(payloadStr ? { 'Content-Length': String(Buffer.byteLength(payloadStr, 'utf8')) } : {}),
  };

  const res = await requestApi(
    `${baseUrl}${routePath}`,
    { method, headers },
    payloadStr ? Buffer.from(payloadStr, 'utf8') : undefined
  );

  let parsed: ApiJsonResponse = {};
  const raw = res.body.toString('utf8').trim();
  if (raw) {
    try {
      parsed = JSON.parse(raw) as ApiJsonResponse;
    } catch {
      parsed = { error: raw };
    }
  }

  if (res.statusCode < 200 || res.statusCode >= 300) {
    const errMsg =
      (typeof parsed.error === 'string' && parsed.error) ||
      (parsed.error && typeof parsed.error === 'object' && parsed.error.message) ||
      parsed.message ||
      `Workspace API failed (HTTP ${res.statusCode})`;
    throw new Error(String(errMsg));
  }

  return parsed as T;
}

export async function fetchWorkspaceKeyEnvelopeCloud(workspaceId: string): Promise<string | null> {
  const res = await cloudWorkspaceRequest<{ keyEnvelope?: string | null }>(
    'GET',
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/key`
  );
  return typeof res.keyEnvelope === 'string' && res.keyEnvelope ? res.keyEnvelope : null;
}

async function ensureWorkspaceKeySecretCloud(workspaceId: string, ownerUserId: string): Promise<string> {
  const existing = await fetchWorkspaceKeyEnvelopeCloud(workspaceId);
  if (existing) {
    return existing;
  }

  const generatedSecret = crypto.randomBytes(32).toString('hex');
  await cloudWorkspaceRequest(
    'POST',
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/key`,
    {
      targetUserId: ownerUserId,
      encryptedKey: generatedSecret,
    }
  );
  return generatedSecret;
}

function isWrappedEnvelopeJson(value: string | undefined): value is string {
  if (!value?.startsWith('{')) return false;
  try {
    const parsed = JSON.parse(value) as { w?: string; iv?: string; tag?: string };
    return Boolean(parsed.w && parsed.iv && parsed.tag);
  } catch {
    return false;
  }
}

export async function listTeamWorkspacesCloud(): Promise<TeamWorkspace[]> {
  const res = await cloudWorkspaceRequest<{ workspaces?: TeamWorkspace[] }>('GET', '/api/v1/workspaces');
  return Array.isArray(res.workspaces) ? res.workspaces : [];
}

export async function createTeamWorkspaceCloud(input: {
  name: string;
  description?: string;
  workspaceKeyEnvelope?: string;
}): Promise<TeamWorkspace> {
  const workspaceKeyEnvelope = input.workspaceKeyEnvelope || crypto.randomBytes(32).toString('hex');
  const res = await cloudWorkspaceRequest<{ workspace: TeamWorkspace }>('POST', '/api/v1/workspaces', {
    ...input,
    workspaceKeyEnvelope,
  });
  return res.workspace;
}

export async function getTeamWorkspaceCloud(workspaceId: string): Promise<TeamWorkspace | null> {
  try {
    const res = await cloudWorkspaceRequest<{ workspace?: TeamWorkspace | null }>(
      'GET',
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`
    );
    return res.workspace || null;
  } catch {
    return null;
  }
}

export async function updateTeamWorkspaceCloud(
  workspaceId: string,
  updates: { name?: string; description?: string }
): Promise<TeamWorkspace> {
  const res = await cloudWorkspaceRequest<{ workspace: TeamWorkspace }>(
    'PUT',
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`,
    updates
  );
  return res.workspace;
}

export async function deleteTeamWorkspaceCloud(workspaceId: string): Promise<boolean> {
  await cloudWorkspaceRequest('DELETE', `/api/v1/workspaces/${encodeURIComponent(workspaceId)}`);
  return true;
}

export async function transferWorkspaceOwnershipCloud(workspaceId: string, newOwnerId: string): Promise<boolean> {
  await cloudWorkspaceRequest(
    'POST',
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/transfer-ownership`,
    { newOwnerUserId: newOwnerId }
  );
  return true;
}

export async function getWorkspaceMembersCloud(workspaceId: string): Promise<TeamWorkspaceMember[]> {
  const res = await cloudWorkspaceRequest<{ members?: TeamWorkspaceMember[] }>(
    'GET',
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members`
  );
  return Array.isArray(res.members) ? res.members : [];
}

export async function inviteWorkspaceMemberCloud(
  workspaceId: string,
  email: string,
  role: TeamRole,
  options?: TeamWorkspaceInviteOptions
): Promise<TeamWorkspaceInviteResult> {
  const mode = options?.mode === 'link' ? 'link' : 'email';
  const res = await cloudWorkspaceRequest<{ invitation: TeamWorkspaceInviteResult }>(
    'POST',
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members/invite`,
    {
      ...(mode === 'email' ? { email } : {}),
      role,
      mode,
      ...(typeof options?.maxUses === 'number' && options.maxUses > 0 ? { maxUses: options.maxUses } : {}),
    }
  );
  return res.invitation;
}

export async function updateMemberRoleCloud(
  workspaceId: string,
  memberUserId: string,
  role: TeamRole
): Promise<boolean> {
  await cloudWorkspaceRequest(
    'PUT',
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(memberUserId)}/role`,
    { role }
  );
  return true;
}

export async function removeWorkspaceMemberCloud(workspaceId: string, memberUserId: string): Promise<boolean> {
  await cloudWorkspaceRequest(
    'DELETE',
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/members/${encodeURIComponent(memberUserId)}`
  );
  return true;
}

export async function listWorkspaceInvitationsCloud(workspaceId: string): Promise<TeamWorkspaceInvitation[]> {
  const res = await cloudWorkspaceRequest<{ invitations?: TeamWorkspaceInvitation[] }>(
    'GET',
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/invitations`
  );
  return Array.isArray(res.invitations) ? res.invitations : [];
}

export async function revokeWorkspaceInvitationCloud(workspaceId: string, inviteId: string): Promise<boolean> {
  await cloudWorkspaceRequest(
    'POST',
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/invitations/${encodeURIComponent(inviteId)}/revoke`
  );
  return true;
}

export async function previewWorkspaceInvitationCloud(token: string): Promise<TeamWorkspaceInvitePreview> {
  return cloudWorkspaceRequest<TeamWorkspaceInvitePreview & ApiJsonResponse>(
    'GET',
    `/api/v1/workspaces/invitations/preview?token=${encodeURIComponent(token.trim())}`,
    undefined,
    { allowUnauthenticated: true }
  );
}

export async function acceptWorkspaceInvitationCloud(
  token: string
): Promise<{ success: boolean; workspaceId: string; role: TeamRole }> {
  const res = await cloudWorkspaceRequest<{ success: boolean; workspaceId: string; role: TeamRole } & ApiJsonResponse>(
    'POST',
    '/api/v1/workspaces/invitations/accept',
    { token: token.trim() }
  );
  return {
    success: Boolean(res.success),
    workspaceId: res.workspaceId,
    role: res.role,
  };
}

export async function listWorkspaceProfilesCloud(workspaceId: string): Promise<TeamProfileShare[]> {
  const res = await cloudWorkspaceRequest<{ profiles?: TeamProfileShare[] }>(
    'GET',
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/profiles`
  );
  return Array.isArray(res.profiles) ? res.profiles : [];
}

export async function revokeProfileShareCloud(workspaceId: string, cloudProfileId: string): Promise<boolean> {
  await cloudWorkspaceRequest(
    'DELETE',
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/profiles/${encodeURIComponent(cloudProfileId)}/share`
  );
  return true;
}

export async function getWorkspaceAuditLogsCloud(workspaceId: string, limit = 50): Promise<TeamWorkspaceAuditLog[]> {
  const res = await cloudWorkspaceRequest<{ logs?: TeamWorkspaceAuditLog[] }>(
    'GET',
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/audit-logs?limit=${encodeURIComponent(String(limit))}`
  );
  return Array.isArray(res.logs) ? res.logs : [];
}

export async function shareProfileToWorkspaceCloud(
  ownerUserId: string,
  workspaceId: string,
  input: {
    cloudProfileId: string;
    localProfileId?: string;
    permissionLevel?: 'VIEW' | 'RUN' | 'EDIT' | 'ADMIN';
    encryptedKeyEnvelope?: string;
  }
): Promise<TeamProfileShare> {
  const localCandidateId = input.localProfileId || input.cloudProfileId;
  let resolvedCloudProfileId = input.cloudProfileId;

  const existingBinding = localCandidateId ? await getProfileCloudBindingAsync(localCandidateId) : null;
  if (existingBinding?.cloudProfileId) {
    resolvedCloudProfileId = existingBinding.cloudProfileId;
  } else if (localCandidateId) {
    const uploaded = await uploadProfileToCloud(localCandidateId, { force: true });
    if (!uploaded.cloudProfile?.id) {
      throw new Error('Failed to upload profile snapshot to cloud before sharing');
    }
    resolvedCloudProfileId = uploaded.cloudProfile.id;
  }

  let envelope = input.encryptedKeyEnvelope;
  if (!isWrappedEnvelopeJson(envelope)) {
    try {
      const effectivePassphrase = await getEffectiveSyncPassphraseAsync();
      const dlSession = await cloudWorkspaceRequest<{
        data?: { encryptedDataKey?: string };
      }>('POST', '/api/v1/sync/download-session', { cloudProfileId: resolvedCloudProfileId });

      const encryptedDataKey = dlSession.data?.encryptedDataKey;
      if (!encryptedDataKey) {
        throw new Error('Missing encrypted profile key from cloud download session');
      }

      const dataKey = unwrapDataKey(encryptedDataKey, effectivePassphrase);
      const workspaceSecret = await ensureWorkspaceKeySecretCloud(workspaceId, ownerUserId);
      const saltHex = crypto.randomBytes(16).toString('hex');
      envelope = wrapDataKey(dataKey, deriveUserSyncKey(workspaceSecret, saltHex), { v: 2, s: saltHex });
    } catch (err: unknown) {
      log.warn('Failed deriving workspace shared key envelope automatically', {
        workspaceId,
        resolvedCloudProfileId,
        err: err instanceof Error ? err.message : String(err),
      });
      throw new Error(
        `Could not prepare workspace encryption key for profile sharing: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  const res = await cloudWorkspaceRequest<{ share: TeamProfileShare }>(
    'POST',
    `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/profiles/share`,
    {
      cloudProfileId: resolvedCloudProfileId,
      permissionLevel: input.permissionLevel || 'RUN',
      encryptedKeyEnvelope: envelope,
    }
  );
  return res.share;
}
