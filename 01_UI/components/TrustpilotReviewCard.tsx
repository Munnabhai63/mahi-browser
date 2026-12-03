import type React from 'react';
import { useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  ExternalLink,
  Gift,
  Heart,
  LifeBuoy,
  Minus,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import { useAccountStore } from '../stores/useAccountStore.js';
import { useReviewRewardStore } from '../stores/useReviewRewardStore.js';
import { useToastStore } from '../stores/useToastStore.js';
import {
  TRUSTPILOT_EVALUATE_URL,
  getReviewRewardSummary,
} from '../utils/review-reward-utils.js';

export const TrustpilotReviewCard: React.FC = () => {
  const {
    isCardOpen,
    step,
    claimStatus,
    claim,
    isPaidUser,
    isLifetimeUser,
    isAuthenticated,
    isLoadingStatus,
    isSubmittingClaim,
    submitError,
    submitMessage,
    setStep,
    minimizeCard,
    dismissForCooldown,
    submitClaim,
    openSupportModal,
    refreshStatus,
    clearSubmitFeedback,
  } = useReviewRewardStore();

  const { accountSession, openAccountModal, fetchPlanLimits } = useAccountStore();
  const { showToast } = useToastStore();

  const [reviewerInput, setReviewerInput] = useState<string>(claim?.reviewerNameOrUrl || '');
  const [hasOpenedTrustpilot, setHasOpenedTrustpilot] = useState<boolean>(false);

  if (!isCardOpen || claimStatus === 'APPROVED') {
    return null;
  }

  const reward = getReviewRewardSummary(isPaidUser, isLifetimeUser);
  const isSignedIn = isAuthenticated || Boolean(accountSession?.token);

  const handleOpenTrustpilot = async () => {
    setHasOpenedTrustpilot(true);
    try {
      const res = await window.mahiAPI?.openExternalUrl?.(TRUSTPILOT_EVALUATE_URL);
      if (!res?.success) {
        showToast({
          type: 'error',
          title: 'Could not open Trustpilot',
          message: res?.error || 'Please visit https://www.trustpilot.com/evaluate/mahibrowser.com',
        });
      }
    } catch {
      showToast({
        type: 'error',
        title: 'Could not open browser',
        message: 'Please visit https://www.trustpilot.com/evaluate/mahibrowser.com',
      });
    }
  };

  const handleSubmitClaim = async (event: React.FormEvent) => {
    event.preventDefault();
    const ok = await submitClaim(reviewerInput);
    if (ok) {
      showToast({
        type: 'success',
        title: 'Claim Submitted',
        message: `Your ${reward.badge} reward will be credited once verified.`,
      });
    }
  };

  const handleRefreshClaimStatus = async () => {
    await refreshStatus();
    const nextState = useReviewRewardStore.getState();
    if (nextState.claimStatus === 'APPROVED') {
      await fetchPlanLimits?.();
      showToast({
        type: 'success',
        title: 'Review Reward Credited!',
        message: `${reward.headline} has been added to your account.`,
      });
    } else if (nextState.claimStatus === 'REJECTED') {
      setStep(2);
    }
  };

  return (
    <aside
      aria-label="Feedback and Trustpilot community reward"
      className="fixed bottom-5 right-5 z-40 w-[368px] max-w-[calc(100vw-2rem)] rounded-2xl border border-slate-200 dark:border-slate-700/80 bg-white/95 dark:bg-slate-900/95 backdrop-blur-xl shadow-2xl text-slate-700 dark:text-slate-200 overflow-hidden"
    >
      {/* Card Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/90 bg-slate-50/90 dark:bg-slate-950/60">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200 dark:border-emerald-500/30 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
            <Gift size={14} />
          </div>
          <div>
            <p className="text-xs font-bold text-slate-900 dark:text-white leading-tight">
              {step === 'submitted'
                ? 'Review Reward Status'
                : step === 2
                  ? 'Share an Honest Review'
                  : 'Quick Check-In'}
            </p>
            <p className="text-[0.625rem] font-medium text-emerald-600 dark:text-emerald-400 leading-tight">
              Thank-you reward: {reward.headline}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={minimizeCard}
            title="Minimize to header"
            aria-label="Minimize review prompt"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition"
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            onClick={dismissForCooldown}
            title="Dismiss for 14 days"
            aria-label="Dismiss review prompt for 14 days"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition"
          >
            <X size={14} />
          </button>
        </div>
      </div>

      {/* Card Body */}
      <div className="p-4">
        {step === 1 && (
          <div className="space-y-3.5">
            <div>
              <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                How is your experience with MAHI Browser?
              </h4>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                Whether something needs fixing or things are running smoothly, your honest feedback guides our roadmap.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-2">
              <button
                type="button"
                onClick={() => {
                  clearSubmitFeedback();
                  setStep(2);
                }}
                className="w-full flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition shadow-xs"
              >
                <Heart size={14} />
                <span>Loving It!</span>
              </button>

              <button
                type="button"
                onClick={() => openSupportModal('Needs improvement / Issue report')}
                className="w-full flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 transition"
              >
                <LifeBuoy size={14} className="text-amber-500 dark:text-amber-400" />
                <span>Needs Improvement / Issue</span>
              </button>
            </div>

            <div className="flex items-center justify-between pt-1 text-[0.6875rem] text-slate-500">
              <span>Honest feedback reward: {reward.badge}</span>
              <button
                type="button"
                onClick={dismissForCooldown}
                className="text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 underline underline-offset-2 transition"
              >
                Not now
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3">
            {claimStatus === 'REJECTED' && (
              <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-[0.6875rem] text-amber-800 dark:text-amber-200 leading-relaxed">
                <span className="font-semibold">Update needed:</span>{' '}
                {claim?.rejectionReason
                  ? claim.rejectionReason
                  : 'We could not match your previous Trustpilot display name or review link.'}{' '}
                Please update it below to resubmit.
              </div>
            )}

            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              We&apos;d appreciate an <span className="font-semibold text-slate-900 dark:text-white">honest review</span> on Trustpilot sharing your real experience with MAHI Browser.
            </p>

            <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/25 text-[0.6875rem] text-emerald-800 dark:text-emerald-200">
              <span className="font-semibold text-emerald-700 dark:text-emerald-300">Reward: {reward.headline}</span>
              <p className="mt-0.5 text-emerald-700/80 dark:text-emerald-200/80">{reward.detail}</p>
            </div>

            <button
              type="button"
              onClick={handleOpenTrustpilot}
              className="w-full flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition"
            >
              <ExternalLink size={14} />
              <span>Write Honest Review on Trustpilot</span>
            </button>

            {!isSignedIn ? (
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2">
                <p className="text-[0.6875rem] text-slate-600 dark:text-slate-300">
                  Sign in to your MAHI account so we can attach {reward.badge} to your account.
                </p>
                <button
                  type="button"
                  onClick={() => openAccountModal()}
                  className="w-full px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition"
                >
                  Sign In to Claim Reward
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmitClaim} className="space-y-2.5 pt-1">
                <div>
                  <label
                    htmlFor="trustpilot-claim-input"
                    className="block text-[0.6875rem] font-semibold text-slate-700 dark:text-slate-300 mb-1"
                  >
                    Your Trustpilot display name or review URL
                  </label>
                  <input
                    id="trustpilot-claim-input"
                    type="text"
                    value={reviewerInput}
                    onChange={(e) => {
                      setReviewerInput(e.target.value);
                      if (submitError) clearSubmitFeedback();
                    }}
                    placeholder={
                      hasOpenedTrustpilot
                        ? 'e.g. Alex M. or https://www.trustpilot.com/reviews/...'
                        : 'Paste your Trustpilot name or review URL'
                    }
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700/80 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
                  />
                </div>

                {submitError && (
                  <p className="text-[0.6875rem] text-rose-600 dark:text-rose-400">{submitError}</p>
                )}

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      clearSubmitFeedback();
                      setStep(1);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[0.6875rem] text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition"
                  >
                    <ArrowLeft size={12} />
                    <span>Back</span>
                  </button>

                  <button
                    type="submit"
                    disabled={isSubmittingClaim}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-xs font-semibold text-white transition"
                  >
                    <Send size={12} />
                    <span>
                      {isSubmittingClaim
                        ? 'Submitting...'
                        : claimStatus === 'REJECTED'
                          ? 'Resubmit Claim'
                          : `Claim ${reward.badge}`}
                    </span>
                  </button>
                </div>
              </form>
            )}
          </div>
        )}

        {step === 'submitted' && (
          <div className="space-y-3">
            <div className="flex items-start gap-2.5 p-3 rounded-xl bg-sky-50 dark:bg-blue-500/10 border border-sky-200 dark:border-blue-500/25">
              {claimStatus === 'PENDING' ? (
                <Clock size={16} className="text-sky-600 dark:text-blue-400 shrink-0 mt-0.5" />
              ) : (
                <CheckCircle2 size={16} className="text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
              )}
              <div className="space-y-1 text-xs">
                <p className="font-semibold text-slate-900 dark:text-white">Claim Under Verification</p>
                <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                  {submitMessage ||
                    `We received your Trustpilot submission (${claim?.reviewerNameOrUrl || 'submitted'}). ${reward.headline} will unlock right after verification.`}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={handleRefreshClaimStatus}
                disabled={isLoadingStatus}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-[0.6875rem] font-medium text-slate-700 dark:text-slate-200 transition disabled:opacity-60"
              >
                <RefreshCw size={12} className={isLoadingStatus ? 'animate-spin' : ''} />
                <span>Refresh Status</span>
              </button>

              <button
                type="button"
                onClick={minimizeCard}
                className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800/80 dark:hover:bg-slate-700 text-[0.6875rem] font-medium text-slate-600 dark:text-slate-300 transition"
              >
                Hide
              </button>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
