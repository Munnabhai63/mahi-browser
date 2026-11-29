'use client';

import type React from 'react';
import { useState } from 'react';
import Link from 'next/link';
import { BRAND } from '../../lib/brand';
import { AuthCardShell } from './AuthCardShell';

/** Requests a password reset email via POST /api/v1/auth/forgot-password. */
export function ForgotPasswordForm() {
  const [email, setEmail] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submittedMsg, setSubmittedMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed) {
      setErrorMsg('Please enter your account email address.');
      return;
    }

    setIsLoading(true);
    setErrorMsg(null);

    try {
      const resp = await fetch(`${BRAND.apiUrl}/api/v1/auth/forgot-password`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmed }),
      });

      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data?.success !== false) {
        setSubmittedMsg(
          typeof data?.message === 'string' && data.message
            ? data.message
            : 'If an account matches that email, we sent a password reset link.'
        );
      } else {
        const errText =
          typeof data?.error === 'string'
            ? data.error
            : data?.error?.message || 'Unable to process request right now. Please try again.';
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
      eyebrow="ACCOUNT RECOVERY"
      title="Reset Your Password"
      subtitle="Enter your registered email and we will send you a secure, single-use reset link."
    >
      {errorMsg && (
        <div className="mb-6 rounded-[6px] border border-red-500/30 bg-red-950/20 px-3.5 py-2.5 text-xs text-red-200">
          {errorMsg}
        </div>
      )}

      {submittedMsg ? (
        <div className="space-y-5">
          <div className="rounded-[6px] border border-emerald-500/30 bg-emerald-950/20 px-4 py-3.5 text-xs text-emerald-200 leading-relaxed">
            {submittedMsg} Check your inbox and spam folder for the reset link.
          </div>
          <div className="flex flex-col gap-3">
            <Link
              href="/login"
              className="w-full rounded-full bg-white text-black py-3 text-center text-[14px] font-medium transition-all hover:bg-zinc-200"
            >
              Return to Sign In
            </Link>
            <button
              type="button"
              onClick={() => setSubmittedMsg(null)}
              className="w-full rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/[0.08] py-2.5 text-[13px] text-zinc-300 transition-colors"
            >
              Try a different email
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="forgot-email"
              className="block text-[11px] font-mono uppercase tracking-[0.05em] text-[#969290] mb-1.5"
            >
              Registered Email Address
            </label>
            <input
              id="forgot-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@company.com"
              className="w-full rounded-[6px] border border-white/10 bg-[#080808] px-4 py-2.5 text-[14px] text-white placeholder-zinc-500 focus:border-white/40 focus:ring-1 focus:ring-white/20 focus:outline-none transition-all"
            />
          </div>

          <div className="pt-2">
            <button
              type="submit"
              disabled={isLoading}
              className="w-full rounded-full bg-white text-black py-3 text-[14px] font-medium transition-all duration-200 hover:bg-zinc-200 active:scale-[0.98] disabled:opacity-50 shadow-lg shadow-white/5 flex items-center justify-center gap-2"
            >
              {isLoading ? 'Sending Reset Link...' : 'Send Reset Link'}
            </button>
          </div>
        </form>
      )}

      <p className="text-center text-[13px] text-zinc-400 mt-6 pt-4 border-t border-white/5">
        Remembered your password?{' '}
        <Link href="/login" className="text-white hover:underline underline-offset-4 font-medium transition-colors">
          Sign in
        </Link>
      </p>
    </AuthCardShell>
  );
}
