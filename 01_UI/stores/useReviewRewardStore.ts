import { create } from 'zustand';
import type {
  ReviewClaimStatus,
  ReviewRewardClaimRecord,
  ReviewRewardType,
} from '../../10_CONFIG/shared/types/commercial.js';
import {
  isReviewTriggerEligible,
  shouldShowReviewHeaderBadge,
} from '../utils/review-reward-utils.js';

const STORAGE_FIRST_SEEN_KEY = 'mahi_review_first_seen_at';
const STORAGE_LAUNCH_COUNT_KEY = 'mahi_review_launch_count';
const STORAGE_DISMISSED_AT_KEY = 'mahi_review_dismissed_at';

function readStoredNumber(key: string): number | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function writeStoredNumber(key: string, value: number): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, String(Math.floor(value)));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function parseIsoTimestampMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

export type ReviewModalStep = 1 | 2 | 'submitted';

export interface ReviewRewardState {
  firstSeenAtMs: number | null;
  successfulLaunchCount: number;
  dismissedAtMs: number | null;
  claimStatus: ReviewClaimStatus | 'NONE';
  claim: ReviewRewardClaimRecord | null;
  rewardEligibleType: ReviewRewardType | null;
  rewardAmount: number | null;
  isPaidUser: boolean;
  isLifetimeUser: boolean;
  isAuthenticated: boolean;
  isCardOpen: boolean;
  isCardMinimized: boolean;
  step: ReviewModalStep;
  isLoadingStatus: boolean;
  isSubmittingClaim: boolean;
  submitError: string | null;
  submitMessage: string | null;
  isSupportModalOpen: boolean;
  supportInitialSubject: string;

  initialize: (opts?: { accountCreatedAt?: string | null; sessionSavedAt?: string | null }) => Promise<void>;
  refreshStatus: () => Promise<void>;
  recordLaunch: (count?: number) => void;
  setStep: (step: ReviewModalStep) => void;
  openCard: (startStep?: ReviewModalStep) => void;
  minimizeCard: () => void;
  dismissForCooldown: () => void;
  submitClaim: (reviewerNameOrUrl: string) => Promise<boolean>;
  openSupportModal: (initialSubject?: string) => void;
  closeSupportModal: () => void;
  clearSubmitFeedback: () => void;
}

export const useReviewRewardStore = create<ReviewRewardState>((set, get) => ({
  firstSeenAtMs: null,
  successfulLaunchCount: 0,
  dismissedAtMs: null,
  claimStatus: 'NONE',
  claim: null,
  rewardEligibleType: null,
  rewardAmount: null,
  isPaidUser: false,
  isLifetimeUser: false,
  isAuthenticated: false,
  isCardOpen: false,
  isCardMinimized: false,
  step: 1,
  isLoadingStatus: false,
  isSubmittingClaim: false,
  submitError: null,
  submitMessage: null,
  isSupportModalOpen: false,
  supportInitialSubject: '',

  initialize: async (opts) => {
    const now = Date.now();
    const candidates = [
      readStoredNumber(STORAGE_FIRST_SEEN_KEY),
      parseIsoTimestampMs(opts?.accountCreatedAt),
      parseIsoTimestampMs(opts?.sessionSavedAt),
    ].filter((val): val is number => typeof val === 'number' && val > 0);

    const earliestSeen = candidates.length > 0 ? Math.min(...candidates) : now;
    writeStoredNumber(STORAGE_FIRST_SEEN_KEY, earliestSeen);

    let launchCount = readStoredNumber(STORAGE_LAUNCH_COUNT_KEY) ?? 0;
    try {
      const statsRes = await window.mahiAPI?.getTotalProfileLaunchCount?.();
      if (statsRes && typeof statsRes.totalLaunches === 'number' && Number.isFinite(statsRes.totalLaunches)) {
        launchCount = Math.max(launchCount, Math.floor(statsRes.totalLaunches));
      }
    } catch {
      // Ignore stats lookup failure
    }
    if (launchCount > 0) {
      writeStoredNumber(STORAGE_LAUNCH_COUNT_KEY, launchCount);
    }

    const dismissedAtMs = readStoredNumber(STORAGE_DISMISSED_AT_KEY);
    set({
      firstSeenAtMs: earliestSeen,
      successfulLaunchCount: launchCount,
      dismissedAtMs,
    });

    await get().refreshStatus();
  },

  refreshStatus: async () => {
    set({ isLoadingStatus: true });
    try {
      const res = await window.mahiAPI?.accountGetReviewClaimStatus?.();
      if (!res?.success) {
        const state = get();
        const isEligible = isReviewTriggerEligible({
          firstSeenAtMs: state.firstSeenAtMs,
          successfulLaunchCount: state.successfulLaunchCount,
          dismissedAtMs: state.dismissedAtMs,
          claimStatus: state.claimStatus,
        });
        set({
          isLoadingStatus: false,
          isAuthenticated: false,
          isCardOpen: state.isCardMinimized ? false : isEligible,
        });
        return;
      }

      const nextStatus: ReviewClaimStatus | 'NONE' = res.claim?.status || 'NONE';
      const state = get();
      const autoEligible = isReviewTriggerEligible({
        firstSeenAtMs: state.firstSeenAtMs,
        successfulLaunchCount: state.successfulLaunchCount,
        dismissedAtMs: state.dismissedAtMs,
        claimStatus: nextStatus,
      });

      let nextStep: ReviewModalStep = state.step;
      if (nextStatus === 'PENDING') {
        nextStep = 'submitted';
      } else if (nextStatus === 'REJECTED' && state.step === 'submitted') {
        nextStep = 2;
      }

      const recommendedReward = res.recommendedRewardType || res.claim?.rewardType || 'PROFILE_QUOTA_5';
      const paidFlag = res.isPaidUser === true;
      const lifetimeFlag = paidFlag && recommendedReward === 'PROFILE_QUOTA_5';

      set({
        isLoadingStatus: false,
        isAuthenticated: true,
        claimStatus: nextStatus,
        claim: res.claim || null,
        rewardEligibleType: recommendedReward,
        rewardAmount: recommendedReward === 'SUBSCRIPTION_DAYS_7' ? 7 : 5,
        isPaidUser: paidFlag,
        isLifetimeUser: lifetimeFlag,
        step: nextStep,
        isCardOpen:
          nextStatus === 'APPROVED'
            ? false
            : state.isCardOpen || (!state.isCardMinimized && autoEligible),
      });
    } catch {
      set({ isLoadingStatus: false });
    }
  },

  recordLaunch: (count = 1) => {
    const increment = Number.isFinite(count) && count > 0 ? Math.floor(count) : 1;
    const state = get();
    const nextLaunches = state.successfulLaunchCount + increment;
    writeStoredNumber(STORAGE_LAUNCH_COUNT_KEY, nextLaunches);

    const autoEligible = isReviewTriggerEligible({
      firstSeenAtMs: state.firstSeenAtMs,
      successfulLaunchCount: nextLaunches,
      dismissedAtMs: state.dismissedAtMs,
      claimStatus: state.claimStatus,
    });

    set({
      successfulLaunchCount: nextLaunches,
      isCardOpen: state.isCardOpen || (!state.isCardMinimized && autoEligible),
    });
  },

  setStep: (step) => set({ step, submitError: null }),

  openCard: (startStep) => {
    const state = get();
    if (state.claimStatus === 'APPROVED') return;
    const resolvedStep: ReviewModalStep =
      startStep ??
      (state.claimStatus === 'PENDING' ? 'submitted' : state.claimStatus === 'REJECTED' ? 2 : 1);
    set({
      isCardOpen: true,
      isCardMinimized: false,
      step: resolvedStep,
      submitError: null,
    });
  },

  minimizeCard: () => set({ isCardOpen: false, isCardMinimized: true }),

  dismissForCooldown: () => {
    const now = Date.now();
    writeStoredNumber(STORAGE_DISMISSED_AT_KEY, now);
    set({
      dismissedAtMs: now,
      isCardOpen: false,
      isCardMinimized: true,
    });
  },

  submitClaim: async (reviewerNameOrUrl) => {
    const trimmed = reviewerNameOrUrl.trim();
    if (trimmed.length < 2) {
      set({ submitError: 'Please enter your Trustpilot display name or review URL.' });
      return false;
    }

    set({ isSubmittingClaim: true, submitError: null, submitMessage: null });
    try {
      const res = await window.mahiAPI?.accountSubmitReviewClaim?.({
        platform: 'trustpilot',
        reviewerNameOrUrl: trimmed,
      });

      if (!res?.success || !res.claim) {
        set({
          isSubmittingClaim: false,
          submitError: res?.error || 'Could not submit your claim. Please verify you are signed in and try again.',
        });
        return false;
      }

      set({
        isSubmittingClaim: false,
        claim: res.claim,
        claimStatus: res.claim.status,
        step: 'submitted',
        submitMessage:
          res.message ||
          'Thank you! Your claim has been received and will be credited once verified.',
      });
      return true;
    } catch (err: unknown) {
      set({
        isSubmittingClaim: false,
        submitError: err instanceof Error ? err.message : 'Failed to submit claim',
      });
      return false;
    }
  },

  openSupportModal: (initialSubject = '') =>
    set({
      isSupportModalOpen: true,
      supportInitialSubject: initialSubject,
      isCardOpen: false,
      isCardMinimized: true,
    }),

  closeSupportModal: () => set({ isSupportModalOpen: false }),

  clearSubmitFeedback: () => set({ submitError: null, submitMessage: null }),
}));

export function selectShowHeaderReviewBadge(state: ReviewRewardState): boolean {
  return shouldShowReviewHeaderBadge({
    firstSeenAtMs: state.firstSeenAtMs,
    successfulLaunchCount: state.successfulLaunchCount,
    dismissedAtMs: state.dismissedAtMs,
    claimStatus: state.claimStatus,
  });
}
