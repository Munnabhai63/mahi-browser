import type React from 'react';
import { useState, useEffect } from 'react';
import {
  Users,
  Plus,
  Shield,
  UserPlus,
  Mail,
  Layers,
  Trash2,
  Briefcase,
  Copy,
  Check,
  Lock,
  Unlock,
  Play,
  RefreshCw,
  Share2,
  Link2,
} from 'lucide-react';
import {
  type Workspace,
  type TeamMember,
  type TeamWorkspace,
  type TeamWorkspaceMember,
  type TeamRole,
  type TeamWorkspaceInvitation,
  type TeamWorkspaceInvitePreview,
  type TeamWorkspaceInviteResult,
  type TeamProfileShare,
  type TeamWorkspaceAuditLog,
  ROLE_PERMISSIONS,
} from '../../10_CONFIG/shared/types/workspace.js';
import { useProfileStore } from '../stores/useProfileStore.js';
import { useToastStore, type ToastItem } from '../stores/useToastStore.js';
import { useUiStore } from '../stores/useUiStore.js';
import { ConfirmModal } from '../components/ConfirmModal.js';
import { extractInviteTokenFromInput } from '../web/components/WorkspaceModal.js';

export interface SharedProfileLaunchContext {
  share: TeamProfileShare;
  workspaceId?: string;
  canRunProfile: boolean;
  localProfiles: ReadonlyArray<{ id: string }>;
  downloadAndRestoreProfile?: Window['mahiAPI']['downloadAndRestoreProfile'];
  fetchProfiles: (options?: { silent?: boolean }) => Promise<void>;
  startProfile: (id: string) => Promise<boolean>;
  showToast: (toast: Omit<ToastItem, 'id'>) => void;
  setLaunchingShareId?: (id: string | null) => void;
  onRefreshWorkspace?: () => Promise<void>;
}

export async function executeSharedProfileLaunch({
  share,
  workspaceId,
  canRunProfile,
  localProfiles,
  downloadAndRestoreProfile,
  fetchProfiles,
  startProfile,
  showToast,
  setLaunchingShareId,
  onRefreshWorkspace,
}: SharedProfileLaunchContext): Promise<{ launched: boolean; restoredFromCloud: boolean }> {
  if (!canRunProfile) {
    showToast({ type: 'error', title: 'Permission Denied', message: 'Your role does not permit running profiles.' });
    return { launched: false, restoredFromCloud: false };
  }

  if (share.lockStatus?.isLocked) {
    showToast({
      type: 'warning',
      title: 'Profile In Use',
      message: `Currently active on device: ${share.lockStatus.lockedByDevice || 'Teammate Device'}. Simultaneous launch blocked to prevent corruption.`,
    });
    return { launched: false, restoredFromCloud: false };
  }

  const displayName = share.profileName || share.cloudProfileId;
  setLaunchingShareId?.(share.cloudProfileId);

  try {
    const matchLocal = localProfiles.find((p) => p.id === share.cloudProfileId);
    if (matchLocal) {
      const launched = await startProfile(matchLocal.id);
      if (!launched) {
        return { launched: false, restoredFromCloud: false };
      }
      showToast({
        type: 'success',
        title: 'Profile Launched',
        message: `Session inherited securely for "${displayName}"`,
      });
      await onRefreshWorkspace?.();
      return { launched: true, restoredFromCloud: false };
    }

    if (!downloadAndRestoreProfile) {
      showToast({
        type: 'error',
        title: 'Cloud Sync Unavailable',
        message: 'Restoring shared cloud profiles requires the native MAHI desktop runtime.',
      });
      return { launched: false, restoredFromCloud: false };
    }

    showToast({
      type: 'info',
      title: 'Syncing & Launching',
      message: `Downloading "${displayName}" from Zero-Knowledge Cloud...`,
    });

    const restoreOpts = {
      ...(share.profileName ? { overrideName: share.profileName } : {}),
      ...(workspaceId ? { workspaceId } : {}),
    };
    const restored = await downloadAndRestoreProfile(
      share.cloudProfileId,
      Object.keys(restoreOpts).length > 0 ? restoreOpts : undefined
    );

    if (!restored?.id) {
      throw new Error('Cloud restore completed without returning a local profile ID.');
    }

    await fetchProfiles({ silent: true });
    const launched = await startProfile(restored.id);
    if (!launched) {
      return { launched: false, restoredFromCloud: true };
    }

    showToast({
      type: 'success',
      title: 'Profile Launched',
      message: `Synced and launched "${restored.name || displayName}" securely.`,
    });
    await onRefreshWorkspace?.();
    return { launched: true, restoredFromCloud: true };
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const cleanMsg = rawMsg.trim().replace(/\.+$/, '');
    showToast({
      type: 'error',
      title: 'Sync & Launch Failed',
      message: `${cleanMsg || 'Could not restore shared profile archive'}. Check your cloud sync connection and passphrase, then try again.`,
    });
    return { launched: false, restoredFromCloud: false };
  } finally {
    setLaunchingShareId?.(null);
  }
}

export const WorkspacesPage: React.FC = () => {
  const { profiles, fetchProfiles, startProfile } = useProfileStore();
  const { showToast } = useToastStore();
  const requestedWorkspacesInvite = useUiStore((s) => s.requestedWorkspacesInvite);
  const clearWorkspacesInvite = useUiStore((s) => s.clearWorkspacesInvite);

  // Local & Team Workspaces State
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [teamWorkspaces, setTeamWorkspaces] = useState<TeamWorkspace[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string>('');
  const [isTeamMode, setIsTeamMode] = useState<boolean>(true);

  // Active Team Data
  const [teamMembers, setTeamMembers] = useState<TeamWorkspaceMember[]>([]);
  const [teamInvites, setTeamInvites] = useState<TeamWorkspaceInvitation[]>([]);
  const [sharedProfiles, setSharedProfiles] = useState<TeamProfileShare[]>([]);
  const [auditLogs, setAuditLogs] = useState<TeamWorkspaceAuditLog[]>([]);

  // Local Workspace Members
  const [localMembers, setLocalMembers] = useState<TeamMember[]>([]);

  const [loading, setLoading] = useState<boolean>(true);
  const [activeTab, setActiveTab] = useState<'members' | 'shares' | 'invites' | 'audit' | 'assignments'>('members');
  const [removeMemberTarget, setRemoveMemberTarget] = useState<string | null>(null);

  // Modals
  const [showCreateWsModal, setShowCreateWsModal] = useState<boolean>(false);
  const [newWsName, setNewWsName] = useState<string>('');
  const [newWsDesc, setNewWsDesc] = useState<string>('');

  const [showInviteModal, setShowInviteModal] = useState<boolean>(false);
  const [inviteMode, setInviteMode] = useState<'email' | 'link'>('email');
  const [inviteEmail, setInviteEmail] = useState<string>('');
  const [inviteRole, setInviteRole] = useState<TeamRole>('MEMBER');
  const [inviteMaxUses, setInviteMaxUses] = useState<string>('');
  const [latestInviteResult, setLatestInviteResult] = useState<TeamWorkspaceInviteResult | null>(null);
  const [copiedField, setCopiedField] = useState<'web' | 'app' | 'token' | null>(null);

  const [showJoinModal, setShowJoinModal] = useState<boolean>(false);
  const [joinLinkInput, setJoinLinkInput] = useState<string>('');
  const [joinPreview, setJoinPreview] = useState<TeamWorkspaceInvitePreview | null>(null);
  const [isJoiningWorkspace, setIsJoiningWorkspace] = useState<boolean>(false);

  const [showShareModal, setShowShareModal] = useState<boolean>(false);
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [sharePermissionLevel, setSharePermissionLevel] = useState<'VIEW' | 'RUN' | 'EDIT' | 'ADMIN'>('RUN');
  const [isSharingProfile, setIsSharingProfile] = useState<boolean>(false);
  const [launchingShareId, setLaunchingShareId] = useState<string | null>(null);

  const [_showImportModal, _setShowImportModal] = useState<boolean>(false);
  const [_importJsonText, _setImportJsonText] = useState<string>('');

  // biome-ignore lint/correctness/useExhaustiveDependencies: loadAllData is a stable async loader defined in this scope
  useEffect(() => {
    void loadAllData();
    fetchProfiles();
  }, [fetchProfiles]);

  const loadAllData = async () => {
    setLoading(true);
    try {
      // 1. Load Local Workspaces
      if (window.mahiAPI?.workspaceGetAll) {
        const localList = await window.mahiAPI.workspaceGetAll();
        setWorkspaces(localList);
      }

      // 2. Load Team Workspaces
      if (window.mahiAPI?.teamWorkspaceList) {
        const teamList = await window.mahiAPI.teamWorkspaceList();
        setTeamWorkspaces(teamList);

        if (teamList && teamList.length > 0) {
          setIsTeamMode(true);
          const currentId = activeWorkspaceId || teamList[0].id;
          setActiveWorkspaceId(currentId);
          await loadTeamWorkspaceDetails(currentId);
        } else if (window.mahiAPI?.workspaceGetActive) {
          setIsTeamMode(false);
          const activeLocal = await window.mahiAPI.workspaceGetActive();
          setActiveWorkspaceId(activeLocal);
          if (activeLocal && window.mahiAPI?.workspaceGetMembers) {
            const mList = await window.mahiAPI.workspaceGetMembers(activeLocal);
            setLocalMembers(mList);
          }
        }
      }
    } catch (err) {
      console.error('Failed to load workspaces:', err);
    } finally {
      setLoading(false);
    }
  };

  const loadTeamWorkspaceDetails = async (wsId: string) => {
    if (!wsId || !window.mahiAPI) return;
    try {
      if (window.mahiAPI.teamWorkspaceGetMembers) {
        const m = await window.mahiAPI.teamWorkspaceGetMembers(wsId);
        setTeamMembers(m);
      }
      if (window.mahiAPI.teamWorkspaceListProfiles) {
        const p = await window.mahiAPI.teamWorkspaceListProfiles(wsId);
        setSharedProfiles(p);
      }
      if (window.mahiAPI.teamWorkspaceListInvitations) {
        const inv = await window.mahiAPI.teamWorkspaceListInvitations(wsId);
        setTeamInvites(inv);
      }
      if (window.mahiAPI.teamWorkspaceGetAuditLogs) {
        const logs = await window.mahiAPI.teamWorkspaceGetAuditLogs(wsId, 25);
        setAuditLogs(logs);
      }
    } catch (err) {
      console.error('Error fetching team workspace details:', err);
    }
  };

  const handleSwitchWorkspace = async (id: string, isTeam: boolean) => {
    setActiveWorkspaceId(id);
    setIsTeamMode(isTeam);
    if (isTeam) {
      await loadTeamWorkspaceDetails(id);
    } else if (window.mahiAPI?.workspaceSetActive) {
      await window.mahiAPI.workspaceSetActive(id);
      if (window.mahiAPI.workspaceGetMembers) {
        const mList = await window.mahiAPI.workspaceGetMembers(id);
        setLocalMembers(mList);
      }
    }
  };

  const currentTeamWorkspace = teamWorkspaces.find((w) => w.id === activeWorkspaceId);
  const currentLocalWorkspace = workspaces.find((w) => w.id === activeWorkspaceId) || workspaces[0];

  const currentUserRole: TeamRole = currentTeamWorkspace?.userRole || 'OWNER';
  const userPermissions = ROLE_PERMISSIONS[currentUserRole] || [];

  const _canEditWorkspace = userPermissions.includes('WORKSPACE_EDIT');
  const canInvite = userPermissions.includes('MEMBER_INVITE');
  const canRemoveMember = userPermissions.includes('MEMBER_REMOVE');
  const canChangeRole = userPermissions.includes('MEMBER_ROLE_CHANGE');
  const canShareProfile = userPermissions.includes('PROFILE_SHARE');
  const canRunProfile = userPermissions.includes('PROFILE_RUN');

  useEffect(() => {
    if (!requestedWorkspacesInvite || loading) return;
    clearWorkspacesInvite();
    setActiveTab('members');
    if (isTeamMode && canInvite) {
      setShowInviteModal(true);
    } else if (!isTeamMode) {
      setShowCreateWsModal(true);
      showToast({
        type: 'info',
        title: 'Create Team Workspace First',
        message: 'Create a Cloud Team Workspace to invite teammates and generate direct invite links.',
      });
    }
  }, [requestedWorkspacesInvite, loading, isTeamMode, canInvite, clearWorkspacesInvite, showToast]);

  const handleCreateWorkspace = async () => {
    if (!newWsName.trim()) return;
    try {
      if (window.mahiAPI?.teamWorkspaceCreate) {
        const created = await window.mahiAPI.teamWorkspaceCreate({
          name: newWsName.trim(),
          description: newWsDesc.trim(),
        });
        setTeamWorkspaces([created, ...teamWorkspaces]);
        setIsTeamMode(true);
        setActiveWorkspaceId(created.id);
        await loadTeamWorkspaceDetails(created.id);
        showToast({
          type: 'success',
          title: 'Team Workspace Created',
          message: `Workspace "${created.name}" is now active. You can invite teammates or create direct invite links.`,
        });
      } else if (window.mahiAPI?.workspaceCreate) {
        const created = await window.mahiAPI.workspaceCreate({
          name: newWsName.trim(),
          description: newWsDesc.trim(),
        });
        setWorkspaces([...workspaces, created]);
        setIsTeamMode(false);
        setActiveWorkspaceId(created.id);
        showToast({
          type: 'success',
          title: 'Local Workspace Created',
          message: `"${created.name}" created successfully`,
        });
      }
      setShowCreateWsModal(false);
      setNewWsName('');
      setNewWsDesc('');
    } catch (err: unknown) {
      showToast({ type: 'error', title: 'Create Failed', message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleInviteMember = async () => {
    if (inviteMode === 'email' && !inviteEmail.trim()) return;
    try {
      if (isTeamMode && window.mahiAPI?.teamWorkspaceInviteMember) {
        const parsedMaxUses =
          inviteMode === 'link' && inviteMaxUses.trim()
            ? Math.max(1, Number.parseInt(inviteMaxUses.trim(), 10) || 0)
            : undefined;
        const res = await window.mahiAPI.teamWorkspaceInviteMember(
          activeWorkspaceId,
          inviteMode === 'email' ? inviteEmail.trim() : '',
          inviteRole,
          {
            mode: inviteMode,
            ...(parsedMaxUses ? { maxUses: parsedMaxUses } : {}),
          }
        );
        setLatestInviteResult(res || null);
        await loadTeamWorkspaceDetails(activeWorkspaceId);
        showToast({
          type: 'success',
          title: inviteMode === 'link' ? 'Invite Link Created' : 'Invitation Sent',
          message:
            inviteMode === 'link'
              ? `Direct ${inviteRole} invite link is ready to copy`
              : `Invited ${inviteEmail} as ${inviteRole} (Email + direct link ready)`,
        });
      }
      if (inviteMode === 'email') {
        setInviteEmail('');
      }
    } catch (err: unknown) {
      showToast({ type: 'error', title: 'Invite Failed', message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handlePreviewJoinInvite = async () => {
    const token = extractInviteTokenFromInput(joinLinkInput);
    if (!token || !window.mahiAPI?.teamWorkspacePreviewInvitation) return;
    try {
      const preview = await window.mahiAPI.teamWorkspacePreviewInvitation(token);
      setJoinPreview(preview);
      if (!preview.valid) {
        showToast({
          type: 'error',
          title: 'Invalid Invite Link',
          message: preview.reason || 'This invite link is invalid or expired.',
        });
      }
    } catch (err: unknown) {
      showToast({ type: 'error', title: 'Preview Failed', message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleAcceptJoinInvite = async () => {
    const token = extractInviteTokenFromInput(joinLinkInput);
    if (!token || !window.mahiAPI?.teamWorkspaceAcceptInvitation) return;
    setIsJoiningWorkspace(true);
    try {
      const res = await window.mahiAPI.teamWorkspaceAcceptInvitation(token);
      if (res?.success) {
        setShowJoinModal(false);
        setJoinLinkInput('');
        setJoinPreview(null);
        await loadAllData();
        if (res.workspaceId) {
          setIsTeamMode(true);
          setActiveWorkspaceId(res.workspaceId);
          await loadTeamWorkspaceDetails(res.workspaceId);
        }
        showToast({
          type: 'success',
          title: 'Joined Team Workspace',
          message: `Joined workspace with ${res.role} permissions.`,
        });
      }
    } catch (err: unknown) {
      showToast({ type: 'error', title: 'Join Failed', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setIsJoiningWorkspace(false);
    }
  };

  const handleRevokeInvite = async (inviteId: string) => {
    try {
      if (window.mahiAPI?.teamWorkspaceRevokeInvitation) {
        await window.mahiAPI.teamWorkspaceRevokeInvitation(activeWorkspaceId, inviteId);
        await loadTeamWorkspaceDetails(activeWorkspaceId);
        showToast({ type: 'info', title: 'Invitation Revoked', message: 'Invite link invalidated' });
      }
    } catch (err: unknown) {
      showToast({ type: 'error', title: 'Revoke Failed', message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleRoleChange = async (targetUserId: string, newRole: TeamRole) => {
    try {
      if (window.mahiAPI?.teamWorkspaceUpdateMemberRole) {
        await window.mahiAPI.teamWorkspaceUpdateMemberRole(activeWorkspaceId, targetUserId, newRole);
        await loadTeamWorkspaceDetails(activeWorkspaceId);
        showToast({ type: 'success', title: 'Role Updated', message: `Role changed to ${newRole}` });
      }
    } catch (err: unknown) {
      showToast({ type: 'error', title: 'Role Change Failed', message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleRemoveMember = (targetUserId: string) => {
    setRemoveMemberTarget(targetUserId);
  };

  const handleShareProfile = async () => {
    if (!selectedProfileId) return;
    setIsSharingProfile(true);
    try {
      if (window.mahiAPI?.teamWorkspaceShareProfile) {
        await window.mahiAPI.teamWorkspaceShareProfile(activeWorkspaceId, {
          cloudProfileId: selectedProfileId,
          localProfileId: selectedProfileId,
          permissionLevel: sharePermissionLevel,
        });
        await loadTeamWorkspaceDetails(activeWorkspaceId);
        setShowShareModal(false);
        setSelectedProfileId('');
        showToast({
          type: 'success',
          title: 'Profile Shared',
          message: 'Profile synced & key-encrypted for authorized teammates',
        });
      }
    } catch (err: unknown) {
      showToast({ type: 'error', title: 'Share Failed', message: err instanceof Error ? err.message : String(err) });
    } finally {
      setIsSharingProfile(false);
    }
  };

  const handleRevokeShare = async (cloudProfileId: string) => {
    try {
      if (window.mahiAPI?.teamWorkspaceRevokeProfileShare) {
        await window.mahiAPI.teamWorkspaceRevokeProfileShare(activeWorkspaceId, cloudProfileId);
        await loadTeamWorkspaceDetails(activeWorkspaceId);
        showToast({ type: 'info', title: 'Share Revoked', message: 'Profile removed from workspace' });
      }
    } catch (err: unknown) {
      showToast({ type: 'error', title: 'Revoke Failed', message: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleLaunchSharedProfile = async (share: TeamProfileShare) => {
    await executeSharedProfileLaunch({
      share,
      workspaceId: activeWorkspaceId,
      canRunProfile,
      localProfiles: profiles,
      downloadAndRestoreProfile: window.mahiAPI?.downloadAndRestoreProfile,
      fetchProfiles,
      startProfile,
      showToast,
      setLaunchingShareId,
      onRefreshWorkspace: () => loadTeamWorkspaceDetails(activeWorkspaceId),
    });
  };

  const copyToClipboard = (text: string, field: 'web' | 'app' | 'token' = 'web') => {
    navigator.clipboard.writeText(text).catch(() => undefined);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 2000);
    showToast({
      type: 'info',
      title: field === 'web' ? 'Invite Link Copied' : field === 'app' ? 'App Link Copied' : 'Token Copied',
      message:
        field === 'web'
          ? 'Shareable URL copied — teammate can click to open or join on Web'
          : 'Copied to clipboard',
    });
  };

  const getRoleBadge = (role: TeamRole) => {
    switch (role) {
      case 'OWNER':
        return 'bg-amber-500/10 text-amber-500 border-amber-500/20';
      case 'ADMIN':
        return 'bg-purple-500/10 text-purple-400 border-purple-500/20';
      case 'MANAGER':
        return 'bg-blue-500/10 text-blue-400 border-blue-500/20';
      case 'MEMBER':
        return 'bg-teal-500/10 text-teal-400 border-teal-500/20';
      default:
        return 'bg-slate-500/10 text-slate-400 border-slate-500/20';
    }
  };

  return (
    <div className="p-8 max-w-7xl mx-auto space-y-8 overflow-y-auto h-full custom-scrollbar">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-6 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-3">
          <div className="p-3 rounded-2xl bg-gradient-to-tr from-teal-500/20 to-emerald-400/20 border border-teal-500/30 text-teal-600 dark:text-teal-400 shadow-sm">
            <Users className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-black text-slate-900 dark:text-white tracking-tight">
                Team Workspaces & Roles
              </h1>
              <span className="px-2 py-0.5 text-xs font-bold bg-emerald-50 dark:bg-teal-950/80 border border-emerald-200 dark:border-teal-700/50 text-emerald-700 dark:text-teal-400 rounded-md">
                RBAC MULTI-USER
              </span>
            </div>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
              Zero-knowledge profile sharing, distributed lock coordination, and server-enforced role permissions.
            </p>
          </div>
        </div>

        {/* Workspace Switcher & Controls */}
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl overflow-hidden shadow-sm">
            <select
              value={activeWorkspaceId}
              onChange={(e) => {
                const isTeam = teamWorkspaces.some((tw) => tw.id === e.target.value);
                handleSwitchWorkspace(e.target.value, isTeam);
              }}
              className="bg-transparent px-4 py-2.5 text-sm font-bold text-slate-800 dark:text-slate-100 focus:outline-none"
            >
              <optgroup label="Cloud Team Workspaces">
                {teamWorkspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.userRole || 'MEMBER'})
                  </option>
                ))}
              </optgroup>
              <optgroup label="Local Workspaces">
                {workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} {w.isDefault ? '(Default)' : ''}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>

          <button type="button"
            onClick={() => setShowJoinModal(true)}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-700 dark:text-slate-200 transition-all shadow-sm"
          >
            <Link2 className="w-4 h-4 text-emerald-600 dark:text-teal-400" /> Join with Link
          </button>

          <button type="button"
            onClick={() => setShowCreateWsModal(true)}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold transition-all shadow-sm"
          >
            <Plus className="w-4 h-4" /> New Workspace
          </button>

          <button type="button"
            onClick={() => loadAllData()}
            className="p-2.5 rounded-xl bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-400 hover:text-slate-100 transition-all shadow-sm"
            title="Refresh"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Metric Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-5">
        <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Active Workspace</span>
            <div className="text-xl font-black text-slate-900 dark:text-white mt-1">
              {isTeamMode ? currentTeamWorkspace?.name || 'Team Workspace' : currentLocalWorkspace?.name || 'Local'}
            </div>
            <div className="flex items-center gap-2 mt-1">
              <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${getRoleBadge(currentUserRole)}`}>
                {currentUserRole}
              </span>
              <span className="text-xs text-slate-400">{isTeamMode ? 'Cloud Multi-User' : 'Local Machine'}</span>
            </div>
          </div>
          <div className="p-3 rounded-xl bg-teal-500/10 text-teal-500">
            <Briefcase className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Active Members</span>
            <div className="text-2xl font-black text-slate-900 dark:text-white mt-1">
              {isTeamMode ? teamMembers.length : localMembers.length}
            </div>
            <span className="text-xs text-slate-400 font-medium mt-0.5 block">
              {isTeamMode
                ? `${teamMembers.filter((m) => m.role === 'ADMIN' || m.role === 'OWNER').length} Admins/Owners`
                : 'Local profiles'}
            </span>
          </div>
          <div className="p-3 rounded-xl bg-indigo-500/10 text-indigo-500">
            <Users className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Shared Profiles</span>
            <div className="text-2xl font-black text-slate-900 dark:text-white mt-1">
              {isTeamMode ? sharedProfiles.length : profiles.length}
            </div>
            <span className="text-xs text-emerald-500 font-medium mt-0.5 block">
              {isTeamMode
                ? `${sharedProfiles.filter((s) => s.lockStatus?.isLocked).length} Locked / In Use`
                : `${profiles.filter((p) => p.status === 'RUNNING').length} Running`}
            </span>
          </div>
          <div className="p-3 rounded-xl bg-emerald-500/10 text-emerald-500">
            <Layers className="w-6 h-6" />
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
          <div>
            <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Pending Invites</span>
            <div className="text-2xl font-black text-slate-900 dark:text-white mt-1">
              {isTeamMode ? teamInvites.length : 0}
            </div>
            <span className="text-xs text-slate-400 font-medium mt-0.5 block">
              {isTeamMode ? 'Single-use cryptographic tokens' : 'Local only'}
            </span>
          </div>
          <div className="p-3 rounded-xl bg-amber-500/10 text-amber-500">
            <Mail className="w-6 h-6" />
          </div>
        </div>
      </div>

      {!isTeamMode && (
        <div className="bg-emerald-50/70 dark:bg-teal-950/30 border border-emerald-200 dark:border-teal-800/50 rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">
              Upgrade this space to a Cloud Team Workspace to invite teammates
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-300">
              Personal Workspace stores profiles only on this machine. Create a Cloud Team Workspace to send email invites, share one-click join links, and sync encrypted profiles.
            </p>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => setShowJoinModal(true)}
              className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              Join via Invite Link
            </button>
            <button
              type="button"
              onClick={() => setShowCreateWsModal(true)}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm"
            >
              + Create Team Workspace
            </button>
          </div>
        </div>
      )}

      {/* Tabs Navigation */}
      <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
        <div className="flex items-center gap-2">
          <button type="button"
            onClick={() => setActiveTab('members')}
            className={`px-4 py-2 rounded-xl text-sm font-bold transition-all ${
              activeTab === 'members'
                ? 'bg-teal-500/10 text-teal-600 dark:text-teal-400 border border-teal-500/20 shadow-sm'
                : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            Members ({isTeamMode ? teamMembers.length : localMembers.length})
          </button>

          {isTeamMode && (
            <>
              <button type="button"
                onClick={() => setActiveTab('shares')}
                className={`px-4 py-2 rounded-xl text-sm font-bold transition-all ${
                  activeTab === 'shares'
                    ? 'bg-teal-500/10 text-teal-600 dark:text-teal-400 border border-teal-500/20 shadow-sm'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Shared Profiles ({sharedProfiles.length})
              </button>

              <button type="button"
                onClick={() => setActiveTab('invites')}
                className={`px-4 py-2 rounded-xl text-sm font-bold transition-all ${
                  activeTab === 'invites'
                    ? 'bg-teal-500/10 text-teal-600 dark:text-teal-400 border border-teal-500/20 shadow-sm'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Invitations ({teamInvites.length})
              </button>

              <button type="button"
                onClick={() => setActiveTab('audit')}
                className={`px-4 py-2 rounded-xl text-sm font-bold transition-all ${
                  activeTab === 'audit'
                    ? 'bg-teal-500/10 text-teal-600 dark:text-teal-400 border border-teal-500/20 shadow-sm'
                    : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Audit Trail ({auditLogs.length})
              </button>
            </>
          )}

          {!isTeamMode && (
            <button type="button"
              onClick={() => setActiveTab('assignments')}
              className={`px-4 py-2 rounded-xl text-sm font-bold transition-all ${
                activeTab === 'assignments'
                  ? 'bg-teal-500/10 text-teal-600 dark:text-teal-400 border border-teal-500/20 shadow-sm'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Assignments ({profiles.length})
            </button>
          )}
        </div>

        {/* Tab Actions */}
        <div className="flex items-center gap-2">
          {activeTab === 'members' && canInvite && isTeamMode && (
            <button type="button"
              onClick={() => setShowInviteModal(true)}
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-teal-500 to-emerald-400 hover:from-teal-400 hover:to-emerald-300 text-xs font-black text-slate-950 shadow-md shadow-teal-500/20 transition-all"
            >
              <UserPlus className="w-3.5 h-3.5" /> Invite Teammate
            </button>
          )}

          {activeTab === 'shares' && canShareProfile && (
            <button type="button"
              onClick={() => setShowShareModal(true)}
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-teal-500 to-emerald-400 hover:from-teal-400 hover:to-emerald-300 text-xs font-black text-slate-950 shadow-md shadow-teal-500/20 transition-all"
            >
              <Share2 className="w-3.5 h-3.5" /> Share Cloud Profile
            </button>
          )}
        </div>
      </div>

      {/* Tab: Members Table */}
      {activeTab === 'members' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/50 text-slate-400 uppercase text-[11px] font-bold border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-6 py-4">Teammate</th>
                <th className="px-6 py-4">Email</th>
                <th className="px-6 py-4">Role & Permissions</th>
                <th className="px-6 py-4">Joined Date</th>
                <th className="px-6 py-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
              {isTeamMode ? (
                teamMembers.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/30 transition-colors">
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-teal-500/20 text-teal-600 dark:text-teal-400 font-bold flex items-center justify-center text-xs">
                          {(m.name || m.email).charAt(0).toUpperCase()}
                        </div>
                        <div>
                          <div className="font-bold text-slate-900 dark:text-white flex items-center gap-2">
                            {m.name || m.email}
                            {m.role === 'OWNER' && <Shield className="w-3.5 h-3.5 text-amber-500" />}
                          </div>
                          <div className="text-[11px] text-slate-400">Status: {m.status}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4 text-slate-600 dark:text-slate-300 font-mono text-xs">{m.email}</td>
                    <td className="px-6 py-4">
                      {canChangeRole && m.role !== 'OWNER' ? (
                        <select
                          value={m.role}
                          onChange={(e) => handleRoleChange(m.userId, e.target.value as TeamRole)}
                          className="bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1 text-xs font-bold text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-teal-500"
                        >
                          <option value="ADMIN">ADMIN (Full admin)</option>
                          <option value="MANAGER">MANAGER (Share & run)</option>
                          <option value="MEMBER">MEMBER (Launch only)</option>
                          <option value="VIEWER">VIEWER (Read only)</option>
                        </select>
                      ) : (
                        <span className={`px-2.5 py-1 rounded-md text-xs font-bold border ${getRoleBadge(m.role)}`}>
                          {m.role}
                        </span>
                      )}
                    </td>
                    <td className="px-6 py-4 text-xs text-slate-400">
                      {new Date(m.joinedAt || m.createdAt).toLocaleDateString()}
                    </td>
                    <td className="px-6 py-4 text-right">
                      {canRemoveMember && m.role !== 'OWNER' && (
                        <button type="button"
                          onClick={() => handleRemoveMember(m.userId)}
                          className="p-1.5 rounded-lg hover:bg-rose-500/10 text-slate-400 hover:text-rose-500 transition-colors"
                          title="Remove Teammate"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              ) : (
                localMembers.map((member) => (
                  <tr key={member.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/30 transition-colors">
                    <td className="px-6 py-4 font-bold text-slate-900 dark:text-white">{member.name}</td>
                    <td className="px-6 py-4 text-slate-400 text-xs font-mono">{member.email}</td>
                    <td className="px-6 py-4 font-bold text-xs text-teal-400">{member.role}</td>
                    <td className="px-6 py-4 text-xs text-slate-400">{new Date(member.createdAt).toLocaleDateString()}</td>
                    <td className="px-6 py-4 text-right">
                      <span className="text-xs text-slate-500">Local Only</span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab: Shared Profiles */}
      {activeTab === 'shares' && isTeamMode && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/50 text-slate-400 uppercase text-[11px] font-bold border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-6 py-4">Profile</th>
                <th className="px-6 py-4">Shared By</th>
                <th className="px-6 py-4">Permission Level</th>
                <th className="px-6 py-4">Concurrency / Lock Status</th>
                <th className="px-6 py-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
              {sharedProfiles.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-6 py-8 text-center text-sm text-slate-400">
                    No profiles currently shared in this workspace. Click "Share Cloud Profile" to collaborate.
                  </td>
                </tr>
              ) : (
                sharedProfiles.map((share) => (
                  <tr key={share.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/30 transition-colors">
                    <td className="px-6 py-4">
                      <div className="flex items-center gap-2">
                        <div className="p-2 rounded-lg bg-teal-500/10 text-teal-500">
                          <Layers className="w-4 h-4" />
                        </div>
                        <div>
                          <div className="font-bold text-slate-900 dark:text-white">
                            {share.profileName || share.cloudProfileId}
                          </div>
                          <div className="text-[11px] text-slate-400 font-mono">ID: {share.cloudProfileId.slice(0, 8)}...</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-6 py-4 text-xs text-slate-400">{share.sharedByName || 'Teammate'}</td>
                    <td className="px-6 py-4">
                      <span className="px-2 py-0.5 rounded text-xs font-bold bg-teal-500/10 text-teal-400 border border-teal-500/20">
                        {share.permissionLevel}
                      </span>
                    </td>
                    <td className="px-6 py-4">
                      {share.lockStatus?.isLocked ? (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-amber-500/10 text-amber-400 border border-amber-500/20">
                          <Lock className="w-3 h-3" />
                          In Use by {share.lockStatus.lockedByDevice || 'Teammate'}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                          <Unlock className="w-3 h-3" />
                          Ready to Launch
                        </span>
                      )}
                    </td>
                    <td className="px-6 py-4 text-right space-x-2">
                      <button type="button"
                        onClick={() => handleLaunchSharedProfile(share)}
                        disabled={Boolean(share.lockStatus?.isLocked) || launchingShareId === share.cloudProfileId}
                        className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                          share.lockStatus?.isLocked || launchingShareId === share.cloudProfileId
                            ? 'bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 border border-slate-200 dark:border-slate-700 cursor-not-allowed'
                            : 'bg-emerald-50 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-100 dark:hover:bg-emerald-500/30 border border-emerald-200 dark:border-emerald-500/30'
                        }`}
                        title={
                          share.lockStatus?.isLocked
                            ? 'Profile currently in use'
                            : launchingShareId === share.cloudProfileId
                              ? 'Syncing shared profile from cloud...'
                              : 'Launch profile'
                        }
                      >
                        {launchingShareId === share.cloudProfileId ? (
                          <>
                            <RefreshCw className="w-3 h-3 animate-spin" /> Syncing...
                          </>
                        ) : (
                          <>
                            <Play className="w-3 h-3" /> Run
                          </>
                        )}
                      </button>

                      {canShareProfile && (
                        <button type="button"
                          onClick={() => handleRevokeShare(share.cloudProfileId)}
                          className="p-1.5 rounded-lg hover:bg-rose-500/10 text-slate-400 hover:text-rose-500 transition-colors"
                          title="Revoke Profile Access"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab: Invitations Table */}
      {activeTab === 'invites' && isTeamMode && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/50 text-slate-400 uppercase text-[11px] font-bold border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-6 py-4">Target / Mode</th>
                <th className="px-6 py-4">Assigned Role</th>
                <th className="px-6 py-4">Usage</th>
                <th className="px-6 py-4">Invited By</th>
                <th className="px-6 py-4">Expires At</th>
                <th className="px-6 py-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
              {teamInvites.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-8 text-center text-sm text-slate-400">
                    No pending invitations. Click "Invite Teammate" to invite by email or create a shareable link.
                  </td>
                </tr>
              ) : (
                teamInvites.map((inv) => (
                  <tr key={inv.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/30 transition-colors">
                    <td className="px-6 py-4 font-mono text-xs text-slate-800 dark:text-slate-200">
                      <span className="inline-flex items-center gap-1.5 font-semibold">
                        {inv.inviteMode === 'link' ? (
                          <Link2 className="w-3.5 h-3.5 text-emerald-600 dark:text-teal-400" />
                        ) : (
                          <Mail className="w-3.5 h-3.5 text-slate-400" />
                        )}
                        {inv.email}
                      </span>
                    </td>
                    <td className="px-6 py-4">
                      <span className={`px-2 py-0.5 rounded text-xs font-bold border ${getRoleBadge(inv.role)}`}>
                        {inv.role}
                      </span>
                    </td>
                    <td className="px-6 py-4 text-xs font-mono text-slate-500 dark:text-slate-400">
                      {inv.inviteMode === 'link' ? `${inv.usedCount || 0} / ${inv.maxUses || '∞'}` : '1-time'}
                    </td>
                    <td className="px-6 py-4 text-xs text-slate-500 dark:text-slate-400">{inv.invitedByName || 'Admin'}</td>
                    <td className="px-6 py-4 text-xs text-slate-500 dark:text-slate-400">{new Date(inv.expiresAt).toLocaleDateString()}</td>
                    <td className="px-6 py-4 text-right">
                      {canInvite && (
                        <button type="button"
                          onClick={() => handleRevokeInvite(inv.id)}
                          className="px-2.5 py-1 rounded-lg text-xs font-bold bg-rose-500/10 text-rose-500 hover:bg-rose-500/20 border border-rose-500/20 transition-colors"
                        >
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab: Audit Trail */}
      {activeTab === 'audit' && isTeamMode && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 dark:bg-slate-800/50 text-slate-400 uppercase text-[11px] font-bold border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="px-6 py-4">Action</th>
                <th className="px-6 py-4">Actor</th>
                <th className="px-6 py-4">Details</th>
                <th className="px-6 py-4 text-right">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
              {auditLogs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-6 py-8 text-center text-sm text-slate-400">
                    No audit records logged yet.
                  </td>
                </tr>
              ) : (
                auditLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/30 transition-colors">
                    <td className="px-6 py-4 font-bold text-xs text-teal-400">{log.action}</td>
                    <td className="px-6 py-4 text-xs text-slate-300 font-mono">{log.userEmail || log.userId}</td>
                    <td className="px-6 py-4 text-xs text-slate-400">{log.details || '—'}</td>
                    <td className="px-6 py-4 text-right text-xs text-slate-500 font-mono">
                      {new Date(log.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Modal: Create Workspace */}
      {showCreateWsModal && (
        <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <h3 className="text-lg font-black text-slate-900 dark:text-white">Create Multi-User Team Workspace</h3>
            <div>
              <label htmlFor="field-001" className="block text-xs font-bold text-slate-500 uppercase mb-1">Workspace Name</label>
              <input
                type="text"
                value={newWsName}
                onChange={(e) => setNewWsName(e.target.value)}
                placeholder="e.g. Agency Team North"
                className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-sm font-semibold"
              />
            </div>
            <div>
              <label htmlFor="field-002" className="block text-xs font-bold text-slate-500 uppercase mb-1">Description (Optional)</label>
              <input
                type="text"
                value={newWsDesc}
                onChange={(e) => setNewWsDesc(e.target.value)}
                placeholder="e.g. Media buying & multi-accounting team"
                className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-sm"
              />
            </div>
            <div className="flex items-center justify-end gap-3 pt-3">
              <button type="button"
                onClick={() => setShowCreateWsModal(false)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-400 hover:text-white"
              >
                Cancel
              </button>
              <button type="button"
                onClick={handleCreateWorkspace}
                className="px-5 py-2 rounded-xl bg-gradient-to-r from-teal-500 to-emerald-400 text-slate-950 font-black text-xs shadow-md shadow-teal-500/20"
              >
                Create Workspace
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Invite Teammate */}
      {showInviteModal && (
        <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <h3 className="text-lg font-black text-slate-900 dark:text-white">Invite Teammate to Workspace</h3>

            <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setInviteMode('email')}
                className={`py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                  inviteMode === 'email'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Mail className="w-3.5 h-3.5" /> Invite by Email
              </button>
              <button
                type="button"
                onClick={() => setInviteMode('link')}
                className={`py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-all ${
                  inviteMode === 'link'
                    ? 'bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Link2 className="w-3.5 h-3.5" /> Shareable Link
              </button>
            </div>

            {inviteMode === 'email' ? (
              <div>
                <label htmlFor="field-003" className="block text-xs font-bold text-slate-500 uppercase mb-1">Account Email</label>
                <input
                  id="field-003"
                  type="email"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="teammate@agency.com"
                  className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
            ) : (
              <div>
                <label htmlFor="field-003b" className="block text-xs font-bold text-slate-500 uppercase mb-1">Link Limit (Optional)</label>
                <select
                  id="field-003b"
                  value={inviteMaxUses}
                  onChange={(e) => setInviteMaxUses(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-sm font-semibold text-slate-900 dark:text-slate-100"
                >
                  <option value="">Unlimited (Anyone with link until revoked / 7 days)</option>
                  <option value="1">1 teammate</option>
                  <option value="5">Up to 5 teammates</option>
                  <option value="10">Up to 10 teammates</option>
                  <option value="25">Up to 25 teammates</option>
                </select>
              </div>
            )}

            <div>
              <label htmlFor="field-004" className="block text-xs font-bold text-slate-500 uppercase mb-1">Assign Role</label>
              <select
                id="field-004"
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as TeamRole)}
                className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-900 dark:text-slate-100"
              >
                <option value="ADMIN">ADMIN (Member invite/remove, profile share/edit/run)</option>
                <option value="MANAGER">MANAGER (Invite members, share/run profiles)</option>
                <option value="MEMBER">MEMBER (Launch assigned & shared profiles)</option>
                <option value="VIEWER">VIEWER (Read-only metadata)</option>
              </select>
            </div>

            {latestInviteResult && (
              <div className="p-3.5 bg-emerald-50 dark:bg-teal-500/10 border border-emerald-200 dark:border-teal-500/20 rounded-xl space-y-2.5">
                <span className="text-[11px] font-bold text-emerald-700 dark:text-teal-400 block">
                  {latestInviteResult.inviteMode === 'link'
                    ? 'Direct Shareable Invite Links Ready:'
                    : `Email Queued & Direct Invite Links for ${latestInviteResult.email}:`}
                </span>

                <div className="space-y-1">
                  <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                    Shareable Web + Auto-Open Link
                  </span>
                  <div className="flex items-center justify-between gap-2 font-mono text-xs text-slate-800 dark:text-slate-200 bg-white dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-2 rounded-lg">
                    <span className="truncate">{latestInviteResult.inviteUrl}</span>
                    <button
                      type="button"
                      onClick={() => copyToClipboard(latestInviteResult.inviteUrl, 'web')}
                      className="px-2 py-1 rounded bg-emerald-600 text-white text-[11px] font-bold flex items-center gap-1 shrink-0"
                    >
                      {copiedField === 'web' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      Copy Link
                    </button>
                  </div>
                </div>

                <div className="space-y-1">
                  <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400">
                    Direct MAHI Desktop App Link
                  </span>
                  <div className="flex items-center justify-between gap-2 font-mono text-xs text-slate-800 dark:text-slate-200 bg-white dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 p-2 rounded-lg">
                    <span className="truncate">{latestInviteResult.deepLinkUrl}</span>
                    <button
                      type="button"
                      onClick={() => copyToClipboard(latestInviteResult.deepLinkUrl, 'app')}
                      className="p-1 text-emerald-600 dark:text-teal-400 hover:opacity-80 shrink-0"
                      title="Copy App Link"
                    >
                      {copiedField === 'app' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-3">
              <button type="button"
                onClick={() => {
                  setShowInviteModal(false);
                  setLatestInviteResult(null);
                }}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
              >
                Close
              </button>
              <button type="button"
                onClick={handleInviteMember}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-sm"
              >
                {inviteMode === 'link' ? 'Generate Invite Link' : 'Send Invitation'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Join Workspace via Invite Link / Token */}
      {showJoinModal && (
        <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <h3 className="text-lg font-black text-slate-900 dark:text-white">Join Team Workspace</h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Paste a workspace invite link (<code className="text-emerald-600 dark:text-teal-400">https://app.mahibrowser.com/invite?...</code> or <code className="text-emerald-600 dark:text-teal-400">mahibrowser://invite?...</code>) or raw token.
            </p>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={joinLinkInput}
                onChange={(e) => {
                  setJoinLinkInput(e.target.value);
                  setJoinPreview(null);
                }}
                placeholder="Paste invite link or token..."
                className="flex-1 px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-sm text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={handlePreviewJoinInvite}
                disabled={!joinLinkInput.trim()}
                className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 disabled:opacity-50"
              >
                Verify
              </button>
            </div>
            {joinPreview?.valid && (
              <div className="p-3 rounded-xl bg-emerald-50 dark:bg-teal-500/10 border border-emerald-200 dark:border-teal-500/20 text-xs space-y-1">
                <div className="font-bold text-emerald-800 dark:text-teal-300">
                  Workspace: {joinPreview.workspaceName}
                </div>
                <div className="text-slate-600 dark:text-slate-300">
                  Invited by {joinPreview.inviterName} · Role: <span className="font-bold">{joinPreview.role}</span>
                </div>
              </div>
            )}
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setShowJoinModal(false);
                  setJoinPreview(null);
                }}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleAcceptJoinInvite}
                disabled={!joinLinkInput.trim() || isJoiningWorkspace}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-sm disabled:opacity-50"
              >
                {isJoiningWorkspace ? 'Joining...' : 'Join Workspace'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Share Cloud Profile */}
      {showShareModal && (
        <div className="fixed inset-0 bg-slate-950/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 w-full max-w-md space-y-4 shadow-2xl">
            <h3 className="text-lg font-black text-slate-900 dark:text-white">Share Profile to Workspace</h3>
            <div>
              <label htmlFor="field-005" className="block text-xs font-bold text-slate-500 uppercase mb-1">Select Profile</label>
              <select
                id="field-005"
                value={selectedProfileId}
                onChange={(e) => setSelectedProfileId(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-900 dark:text-slate-100"
              >
                <option value="">-- Choose Profile --</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.folder || 'General'})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="field-006" className="block text-xs font-bold text-slate-500 uppercase mb-1">Permission Level</label>
              <select
                id="field-006"
                value={sharePermissionLevel}
                onChange={(e) => setSharePermissionLevel(e.target.value as 'RUN' | 'VIEW' | 'EDIT' | 'ADMIN')}
                className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-sm font-bold text-slate-900 dark:text-slate-100"
              >
                <option value="RUN">RUN (Teammates can launch & sync sessions)</option>
                <option value="VIEW">VIEW (Read-only visibility)</option>
                <option value="EDIT">EDIT (Can edit settings & launch)</option>
                <option value="ADMIN">ADMIN (Full management)</option>
              </select>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Zero-Knowledge protection: Your profile snapshot & cookies are uploaded encrypted and shared with workspace members using scoped AES-256-GCM workspace keys.
            </p>
            <div className="flex items-center justify-end gap-3 pt-3">
              <button type="button"
                onClick={() => setShowShareModal(false)}
                className="px-4 py-2 rounded-xl text-xs font-bold text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
              >
                Cancel
              </button>
              <button type="button"
                onClick={handleShareProfile}
                disabled={!selectedProfileId || isSharingProfile}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-sm disabled:opacity-50"
              >
                {isSharingProfile ? 'Encrypting & Sharing...' : 'Confirm Share'}
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={Boolean(removeMemberTarget)}
        title="Remove Workspace Member"
        message="Are you sure you want to remove this member from the workspace? Their access to shared resources will be revoked."
        confirmLabel="Remove Member"
        isDestructive={true}
        onConfirm={async () => {
          if (!removeMemberTarget) return;
          const targetId = removeMemberTarget;
          setRemoveMemberTarget(null);
          try {
            if (window.mahiAPI?.teamWorkspaceRemoveMember) {
              await window.mahiAPI.teamWorkspaceRemoveMember(activeWorkspaceId, targetId);
              await loadTeamWorkspaceDetails(activeWorkspaceId);
              showToast({ type: 'info', title: 'Member Removed', message: 'User access revoked' });
            }
          } catch (err: unknown) {
            showToast({ type: 'error', title: 'Remove Failed', message: err instanceof Error ? err.message : String(err) });
          }
        }}
        onCancel={() => setRemoveMemberTarget(null)}
      />
    </div>
  );
};
