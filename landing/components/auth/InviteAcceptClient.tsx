'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { BRAND } from '../../lib/brand';
import type { TeamWorkspaceInvitePreview } from '../../../10_CONFIG/shared/types/workspace';

export function InviteAcceptClient() {
  const [token, setToken] = useState<string>('');
  const [preview, setPreview] = useState<TeamWorkspaceInvitePreview | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState<boolean>(true);
  const [isAccepting, setIsAccepting] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const resolved = (params.get('inviteToken') || params.get('token') || '').trim();
    setToken(resolved);
    if (!resolved) {
      setIsLoadingPreview(false);
      setPreview({ valid: false, reason: 'No invitation token was found in this URL.' });
      return;
    }

    let cancelled = false;
    fetch(`${BRAND.apiUrl}/api/v1/workspaces/invitations/preview?token=${encodeURIComponent(resolved)}`, {
      cache: 'no-store',
    })
      .then((resp) => resp.json())
      .then((data: TeamWorkspaceInvitePreview) => {
        if (!cancelled) {
          setPreview(data);
          setIsLoadingPreview(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPreview({ valid: false, reason: 'Unable to verify invitation details right now.' });
          setIsLoadingPreview(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const handleAcceptOnWeb = async () => {
    if (!token) return;
    setIsAccepting(true);
    setErrorMsg(null);

    try {
      const resp = await fetch(`${BRAND.apiUrl}/api/v1/workspaces/invitations/accept`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      });

      if (resp.status === 401) {
        const redirectTarget = `/invite?inviteToken=${encodeURIComponent(token)}`;
        window.location.href = `/login?redirect=${encodeURIComponent(redirectTarget)}`;
        return;
      }

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data?.success) {
        setErrorMsg(
          (typeof data?.error === 'string' && data.error) ||
            data?.error?.message ||
            data?.message ||
            'Could not accept invitation.'
        );
        return;
      }

      setSuccessMsg('Workspace joined! Opening Web Cloud Console...');
      setTimeout(() => {
        window.location.href = `${BRAND.appUrl}/?inviteToken=${encodeURIComponent(token)}`;
      }, 600);
    } catch {
      setErrorMsg('Network error accepting invitation. Try opening in MAHI Browser App.');
    } finally {
      setIsAccepting(false);
    }
  };

  const deepLinkUrl = token ? `mahibrowser://invite?token=${encodeURIComponent(token)}` : 'mahibrowser://invite';
  const webConsoleInviteUrl = token
    ? `${BRAND.appUrl}/?inviteToken=${encodeURIComponent(token)}`
    : BRAND.appUrl;

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6 text-slate-900">
      <div className="w-full max-w-md bg-white border border-slate-200 rounded-2xl shadow-lg p-7 space-y-5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white font-bold flex items-center justify-center text-lg">
            M
          </div>
          <div>
            <p className="font-bold text-slate-900 text-sm">MAHI Browser</p>
            <p className="text-xs text-slate-500">Team Workspace Invitation</p>
          </div>
        </div>

        {isLoadingPreview ? (
          <div className="py-10 text-center text-sm text-slate-500">Verifying workspace invitation...</div>
        ) : !preview?.valid ? (
          <div className="space-y-4">
            <h1 className="text-xl font-bold text-slate-900">Invitation Unavailable</h1>
            <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-sm text-rose-700">
              {preview?.reason || 'This workspace invite link is invalid, revoked, or expired.'}
            </div>
            <Link
              href="/"
              className="block w-full text-center py-2.5 rounded-xl border border-slate-300 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Back to Home
            </Link>
          </div>
        ) : (
          <div className="space-y-4">
            <div>
              <h1 className="text-xl font-bold text-slate-900">Join {preview.workspaceName || 'Team Workspace'}</h1>
              <p className="text-sm text-slate-600 mt-1">
                <span className="font-semibold text-slate-800">{preview.inviterName || 'A teammate'}</span> invited
                you to collaborate on shared browser profiles.
              </p>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2.5 text-sm">
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Workspace</span>
                <span className="font-semibold text-slate-900">{preview.workspaceName}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500">Role</span>
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-bold">
                  {preview.role || 'MEMBER'}
                </span>
              </div>
              {preview.targetEmailMasked && (
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Recipient</span>
                  <span className="font-mono text-xs text-slate-700">{preview.targetEmailMasked}</span>
                </div>
              )}
            </div>

            {errorMsg && (
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-medium text-rose-700">
                {errorMsg}
              </div>
            )}
            {successMsg && (
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-medium text-emerald-700">
                {successMsg}
              </div>
            )}

            <div className="space-y-2.5 pt-1">
              <a
                href={deepLinkUrl}
                className="block w-full text-center py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-sm shadow-sm transition-colors"
              >
                Open in MAHI Browser Desktop
              </a>

              <button
                type="button"
                onClick={handleAcceptOnWeb}
                disabled={isAccepting}
                className="w-full py-2.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 font-semibold text-sm transition-colors disabled:opacity-60"
              >
                {isAccepting ? 'Joining Workspace...' : 'Accept & Join on Web'}
              </button>

              <div className="flex items-center justify-between text-xs text-slate-500 pt-2">
                <a href={webConsoleInviteUrl} className="text-emerald-700 font-semibold hover:underline">
                  Open Web Console
                </a>
                <Link href="/download" className="text-slate-600 hover:text-slate-900 font-medium hover:underline">
                  Download Desktop App
                </Link>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
