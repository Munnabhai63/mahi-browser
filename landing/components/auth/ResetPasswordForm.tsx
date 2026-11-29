'use client';

import type React from 'react';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { BRAND } from '../../lib/brand';
import { AuthCardShell } from './AuthCardShell';

/** Completes password reset using query token via POST /api/v1/auth/reset-password. */
export function ResetPasswordForm() {
  const [token, setToken] = useState<string | null>(null);
  const [tokenChecked, setTokenChecked] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isResetComplete, setIsResetComplete] = useState(false);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const rawToken = params.get('token')?.trim() || null;
      setToken(rawToken);
      setTokenChecked(true);
    }
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!token) {
      setErrorMsg('Missing password reset token. Please request a new reset link.');
      return;
    }
    if (newPassword.length < 8) {
      setErrorMsg('Password must be at least 8 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setIsLoading(true);
    try {
      const resp = await fetch(`${BRAND.apiUrl}/api/v1/auth/reset-password`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, newPassword }),
      });

      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data?.success) {
        setIsResetComplete(true);
      } else {
        const errText =
          typeof data?.error === 'string'
            ? data.error
            : data?.error?.message || 'Unable to reset password. The link may have expired.';
        setErrorMsg(errText);
      }
    } catch {
      setErrorMsg('Network error connecting to MAHI Cloud Auth Gateway.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <AuthCardShell
      eyebrow="PASSWORD UPDATE"
      title="Choose New Password"
      subtitle="Enter a strong password of at least 8 characters to regain access to your MAHI Cloud account."
    >
      {errorMsg && (
        <div className="mb-6 rounded-[6px] border border-red-500/30 bg-red-950/20 px-3.5 py-2.5 text-xs text-red-200">
          {errorMsg}
        </div>
      )}

      {isResetComplete ? (
        <div className="space-y-5">
          <div className="rounded-[6px] border border-emerald-500/30 bg-emerald-950/20 px-4 py-3.5 text-xs text-emerald-200 leading-relaxed">
            Your password has been updated and previous active sessions were revoked for security.
          </div>
          <Link
            href="/login"
            className="block w-full rounded-full bg-white text-black py-3 text-center text-[14px] font-medium transition-all hover:bg-zinc-200"
          >
            Continue to Sign In
          </Link>
        </div>
      ) : tokenChecked && !token ? (
        <div className="space-y-5">
          <div className="rounded-[6px] border border-amber-500/30 bg-amber-950/20 px-4 py-3.5 text-xs text-amber-200 leading-relaxed">
            This password reset link is missing a verification token or is incomplete. Please request a fresh link.
          </div>
          <Link
            href="/forgot-password"
            className="block w-full rounded-full bg-white text-black py-3 text-center text-[14px] font-medium transition-all hover:bg-zinc-200"
          >
            Request New Reset Link
          </Link>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="reset-password"
              className="block text-[11px] font-mono uppercase tracking-[0.05em] text-[#969290] mb-1.5"
            >
              New Password (Min 8 Characters)
            </label>
            <input
              id="reset-password"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="••••••••••••"
              className="w-full rounded-[6px] border border-white/10 bg-[#080808] px-4 py-2.5 text-[14px] text-white placeholder-zinc-500 focus:border-white/40 focus:ring-1 focus:ring-white/20 focus:outline-none transition-all"
            />
          </div>

          <div>
            <label
              htmlFor="reset-password-confirm"
              className="block text-[11px] font-mono uppercase tracking-[0.05em] text-[#969290] mb-1.5"
            >
              Confirm New Password
            </label>
            <input
              id="reset-password-confirm"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="••••••••••••"
              className="w-full rounded-[6px] border border-white/10 bg-[#080808] px-4 py-2.5 text-[14px] text-white placeholder-zinc-500 focus:border-white/40 focus:ring-1 focus:ring-white/20 focus:outline-none transition-all"
            />
          </div>

          <div className="pt-2">
            <button
              type="submit"
              disabled={isLoading || !tokenChecked}
              className="w-full rounded-full bg-white text-black py-3 text-[14px] font-medium transition-all duration-200 hover:bg-zinc-200 active:scale-[0.98] disabled:opacity-50 shadow-lg shadow-white/5 flex items-center justify-center gap-2"
            >
              {isLoading ? 'Updating Password...' : 'Update Password'}
            </button>
          </div>
        </form>
      )}

      <p className="text-center text-[13px] text-zinc-400 mt-6 pt-4 border-t border-white/5">
        Need a new reset email?{' '}
        <Link href="/forgot-password" className="text-white hover:underline underline-offset-4 font-medium transition-colors">
          Resend link
        </Link>
      </p>
    </AuthCardShell>
  );
}
