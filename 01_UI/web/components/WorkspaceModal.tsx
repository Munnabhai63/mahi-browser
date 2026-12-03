import type React from 'react';
import { useState } from 'react';
import { Layers, Mail, ShieldCheck, X, UserPlus, Link2, Copy, Check, ExternalLink } from 'lucide-react';
import type {
  TeamRole,
  TeamWorkspaceInviteOptions,
  TeamWorkspaceInvitePreview,
  TeamWorkspaceInviteResult,
} from '../../../10_CONFIG/shared/types/workspace.js';

interface CreateWorkspaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (name: string, description?: string) => Promise<void>;
}

export const CreateWorkspaceModal: React.FC<CreateWorkspaceModalProps> = ({
  isOpen,
  onClose,
  onSubmit,
}) => {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Workspace name is required');
      return;
    }
    setIsSubmitting(true);
    setError(null);
    try {
      await onSubmit(name.trim(), description.trim() || undefined);
      setName('');
      setDescription('');
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to create workspace');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4 animate-in fade-in duration-200">
      <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl p-6 space-y-6">
        <div className="flex items-start justify-between">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-teal-500/10 border border-teal-500/30 text-teal-400 flex items-center justify-center">
              <Layers className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-100">Create Team Workspace</h3>
              <p className="text-xs text-slate-400">Isolate profiles and collaborate with team members</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-200 hover:bg-slate-800 rounded-lg"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && (
          <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-xs text-rose-400">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="ws-modal-name" className="text-xs font-semibold text-slate-300">Workspace Name *</label>
            <input
              id="ws-modal-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Media Buying Alpha Team"
              className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-teal-500/50"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="ws-modal-desc" className="text-xs font-semibold text-slate-300">Description</label>
            <textarea
              id="ws-modal-desc"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Workspace objectives and team boundaries..."
              className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-teal-500/50 resize-none"
            />
          </div>

          <div className="flex items-center justify-end space-x-3 pt-3 border-t border-slate-800/80">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold rounded-xl"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-4 py-2 bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold rounded-xl shadow-lg shadow-teal-600/20 flex items-center space-x-2"
            >
              {isSubmitting && (
                <span className="animate-spin inline-block w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full" />
              )}
              <span>Create Workspace</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface InviteMemberModalProps {
  isOpen: boolean;
  workspaceName: string;
  onClose: () => void;
  onSubmit: (
    email: string,
    role: TeamRole,
    options?: TeamWorkspaceInviteOptions
  ) => Promise<TeamWorkspaceInviteResult | undefined>;
}

export const InviteMemberModal: React.FC<InviteMemberModalProps> = ({
  isOpen,
  workspaceName,
  onClose,
  onSubmit,
}) => {
  const [inviteMode, setInviteMode] = useState<'email' | 'link'>('email');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<TeamRole>('MEMBER');
  const [maxUses, setMaxUses] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inviteResult, setInviteResult] = useState<TeamWorkspaceInviteResult | null>(null);
  const [copiedField, setCopiedField] = useState<'web' | 'app' | null>(null);

  if (!isOpen) return null;

  const handleClose = () => {
    setError(null);
    setInviteResult(null);
    setCopiedField(null);
    onClose();
  };

  const copyValue = (text: string, field: 'web' | 'app') => {
    navigator.clipboard.writeText(text).catch(() => undefined);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 2000);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inviteMode === 'email' && (!email.trim() || !email.includes('@'))) {
      setError('A valid member email address is required');
      return;
    }
    const parsedMaxUses =
      inviteMode === 'link' && maxUses.trim()
        ? Math.max(1, Number.parseInt(maxUses.trim(), 10) || 0)
        : undefined;

    setIsSubmitting(true);
    setError(null);
    try {
      const res = await onSubmit(inviteMode === 'email' ? email.trim() : '', role, {
        mode: inviteMode,
        ...(parsedMaxUses ? { maxUses: parsedMaxUses } : {}),
      });
      if (res) {
        setInviteResult(res);
      }
      setEmail('');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to send invitation');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4 animate-in fade-in duration-200">
      <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl p-6 space-y-5">
        <div className="flex items-start justify-between">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-teal-500/10 border border-teal-500/30 text-teal-400 flex items-center justify-center">
              <UserPlus className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-100">Invite Team Member</h3>
              <p className="text-xs text-slate-400">to workspace: {workspaceName}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="p-1 text-slate-400 hover:text-slate-200 hover:bg-slate-800 rounded-lg"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-950 border border-slate-800 rounded-xl">
          <button
            type="button"
            onClick={() => {
              setInviteMode('email');
              setError(null);
            }}
            className={`py-2 px-3 rounded-lg text-xs font-bold flex items-center justify-center space-x-1.5 transition-all ${
              inviteMode === 'email'
                ? 'bg-teal-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Mail className="w-3.5 h-3.5" />
            <span>Invite by Email</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setInviteMode('link');
              setError(null);
            }}
            className={`py-2 px-3 rounded-lg text-xs font-bold flex items-center justify-center space-x-1.5 transition-all ${
              inviteMode === 'link'
                ? 'bg-teal-600 text-white shadow'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>Shareable Link</span>
          </button>
        </div>

        {error && (
          <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-xs text-rose-400">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {inviteMode === 'email' ? (
            <div className="space-y-1.5">
              <label htmlFor="ws-invite-email" className="text-xs font-semibold text-slate-300 flex items-center space-x-1.5">
                <Mail className="w-3.5 h-3.5 text-slate-400" />
                <span>User Email Address *</span>
              </label>
              <input
                id="ws-invite-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="operator@company.com"
                className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-teal-500/50"
              />
            </div>
          ) : (
            <div className="space-y-1.5">
              <label htmlFor="ws-invite-maxuses" className="text-xs font-semibold text-slate-300 flex items-center space-x-1.5">
                <Link2 className="w-3.5 h-3.5 text-slate-400" />
                <span>Max Uses (Optional)</span>
              </label>
              <select
                id="ws-invite-maxuses"
                value={maxUses}
                onChange={(e) => setMaxUses(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-100 focus:outline-none focus:border-teal-500/50"
              >
                <option value="">Unlimited (until revoked or expired in 7d)</option>
                <option value="1">1 teammate</option>
                <option value="5">Up to 5 teammates</option>
                <option value="10">Up to 10 teammates</option>
                <option value="25">Up to 25 teammates</option>
              </select>
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="ws-invite-role" className="text-xs font-semibold text-slate-300 flex items-center space-x-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-slate-400" />
              <span>Assigned RBAC Role</span>
            </label>
            <select
              id="ws-invite-role"
              value={role}
              onChange={(e) => setRole(e.target.value as TeamRole)}
              className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-100 focus:outline-none focus:border-teal-500/50"
            >
              <option value="VIEWER">VIEWER (Read-only access, cannot run or edit)</option>
              <option value="MEMBER">MEMBER (Can run profiles and view assigned data)</option>
              <option value="ADMIN">ADMIN (Can manage profiles, invite members, configure proxies)</option>
            </select>
          </div>

          {inviteResult && (
            <div className="p-3.5 bg-teal-500/10 border border-teal-500/30 rounded-xl space-y-2.5">
              <div className="text-[11px] font-bold text-teal-400">
                {inviteResult.inviteMode === 'link'
                  ? 'Shareable Workspace Link Ready:'
                  : `Email Sent & Direct Link Generated for ${inviteResult.email}:`}
              </div>

              <div className="space-y-1">
                <div className="text-[10px] text-slate-400 uppercase font-semibold">Web + Auto-Launch URL</div>
                <div className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800 px-2.5 py-1.5 rounded-lg text-[11px] font-mono text-slate-200">
                  <span className="truncate">{inviteResult.inviteUrl}</span>
                  <button
                    type="button"
                    onClick={() => copyValue(inviteResult.inviteUrl, 'web')}
                    className="p-1 text-teal-400 hover:text-teal-300 shrink-0"
                    title="Copy Invite Link"
                  >
                    {copiedField === 'web' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <div className="text-[10px] text-slate-400 uppercase font-semibold">Direct Desktop App Link</div>
                <div className="flex items-center justify-between gap-2 bg-slate-950 border border-slate-800 px-2.5 py-1.5 rounded-lg text-[11px] font-mono text-slate-200">
                  <span className="truncate">{inviteResult.deepLinkUrl}</span>
                  <button
                    type="button"
                    onClick={() => copyValue(inviteResult.deepLinkUrl, 'app')}
                    className="p-1 text-teal-400 hover:text-teal-300 shrink-0"
                    title="Copy Desktop Deep-Link"
                  >
                    {copiedField === 'app' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="flex items-center justify-end space-x-3 pt-3 border-t border-slate-800/80">
            <button
              type="button"
              onClick={handleClose}
              disabled={isSubmitting}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold rounded-xl"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-4 py-2 bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold rounded-xl shadow-lg shadow-teal-600/20 flex items-center space-x-2"
            >
              {isSubmitting && (
                <span className="animate-spin inline-block w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full" />
              )}
              <span>{inviteMode === 'link' ? 'Generate Invite Link' : 'Send Invitation'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface JoinWorkspaceModalProps {
  isOpen: boolean;
  onClose: () => void;
  onPreview: (token: string) => Promise<TeamWorkspaceInvitePreview>;
  onAccept: (token: string) => Promise<void>;
}

export function extractInviteTokenFromInput(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';
  if (trimmed.includes('://') || trimmed.includes('?')) {
    try {
      const normalized =
        trimmed.startsWith('http') || trimmed.startsWith('mahibrowser:') || trimmed.startsWith('mahi:')
          ? trimmed
          : `https://mahibrowser.com/${trimmed.replace(/^\/+/, '')}`;
      const parsed = new URL(normalized);
      return (parsed.searchParams.get('inviteToken') || parsed.searchParams.get('token') || '').trim() || trimmed;
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

export const JoinWorkspaceModal: React.FC<JoinWorkspaceModalProps> = ({
  isOpen,
  onClose,
  onPreview,
  onAccept,
}) => {
  const [rawInput, setRawInput] = useState('');
  const [preview, setPreview] = useState<TeamWorkspaceInvitePreview | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const [isJoining, setIsJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const extractedToken = extractInviteTokenFromInput(rawInput);

  const handleCheck = async () => {
    if (!extractedToken) {
      setError('Paste an invite URL or token first.');
      return;
    }
    setIsChecking(true);
    setError(null);
    try {
      const p = await onPreview(extractedToken);
      setPreview(p);
      if (!p.valid) {
        setError(p.reason || 'Invalid or expired invite link.');
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to preview invite');
    } finally {
      setIsChecking(false);
    }
  };

  const handleJoin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!extractedToken) {
      setError('Paste an invite URL or token first.');
      return;
    }
    setIsJoining(true);
    setError(null);
    try {
      await onAccept(extractedToken);
      setRawInput('');
      setPreview(null);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to join workspace');
    } finally {
      setIsJoining(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 backdrop-blur-sm p-4 animate-in fade-in duration-200">
      <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl p-6 space-y-5">
        <div className="flex items-start justify-between">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-teal-500/10 border border-teal-500/30 text-teal-400 flex items-center justify-center">
              <ExternalLink className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-100">Join Team Workspace</h3>
              <p className="text-xs text-slate-400">Paste an invite link or token from a workspace admin</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-200 hover:bg-slate-800 rounded-lg"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {error && (
          <div className="p-3 bg-rose-500/10 border border-rose-500/30 rounded-xl text-xs text-rose-400">
            {error}
          </div>
        )}

        <form onSubmit={handleJoin} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="ws-join-link" className="text-xs font-semibold text-slate-300">
              Invite URL or Token *
            </label>
            <div className="flex space-x-2">
              <input
                id="ws-join-link"
                type="text"
                value={rawInput}
                onChange={(e) => {
                  setRawInput(e.target.value);
                  setPreview(null);
                  setError(null);
                }}
                placeholder="https://app.mahibrowser.com/invite?inviteToken=..."
                className="flex-1 px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-teal-500/50"
              />
              <button
                type="button"
                onClick={handleCheck}
                disabled={isChecking || !extractedToken}
                className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold rounded-xl disabled:opacity-50"
              >
                {isChecking ? '...' : 'Verify'}
              </button>
            </div>
          </div>

          {preview?.valid && (
            <div className="p-3 bg-teal-500/10 border border-teal-500/30 rounded-xl text-xs space-y-1">
              <div className="font-bold text-teal-300">Workspace: {preview.workspaceName}</div>
              <div className="text-slate-300">
                Invited by {preview.inviterName} · Role: <span className="font-bold">{preview.role}</span>
              </div>
            </div>
          )}

          <div className="flex items-center justify-end space-x-3 pt-2 border-t border-slate-800/80">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold rounded-xl"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isJoining || !extractedToken}
              className="px-4 py-2 bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold rounded-xl disabled:opacity-50"
            >
              {isJoining ? 'Joining...' : 'Join Workspace'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
