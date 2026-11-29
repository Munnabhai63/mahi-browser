import type { ReviewClaimStatus, ReviewRewardType } from '../../10_CONFIG/shared/types/commercial.js';

export const TRUSTPILOT_EVALUATE_URL = 'https://www.trustpilot.com/evaluate/mahibrowser.com';
export const REVIEW_MIN_DAYS_ACTIVE = 3;
export const REVIEW_MIN_LAUNCHES = 5;
export const REVIEW_DISMISS_COOLDOWN_DAYS = 14;
export const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface ReviewTriggerInput {
  firstSeenAtMs: number | null;
  successfulLaunchCount: number;
  dismissedAtMs: number | null;
  claimStatus: ReviewClaimStatus | 'NONE' | null;
  nowMs?: number;
}

export interface ReviewRewardSummary {
  rewardType: ReviewRewardType;
  badge: string;
  headline: string;
  detail: string;
}

export function isReviewDismissedRecently(dismissedAtMs: number | null, nowMs = Date.now()): boolean {
  if (typeof dismissedAtMs !== 'number' || !Number.isFinite(dismissedAtMs) || dismissedAtMs <= 0) {
    return false;
  }
  const elapsed = nowMs - dismissedAtMs;
  if (elapsed < 0) return false;
  return elapsed < REVIEW_DISMISS_COOLDOWN_DAYS * MS_PER_DAY;
}

export function getReviewActiveDays(firstSeenAtMs: number | null, nowMs = Date.now()): number {
  if (typeof firstSeenAtMs !== 'number' || !Number.isFinite(firstSeenAtMs) || firstSeenAtMs <= 0) {
    return 0;
  }
  return Math.max(0, (nowMs - firstSeenAtMs) / MS_PER_DAY);
}

export function isReviewMilestoneMet(
  firstSeenAtMs: number | null,
  successfulLaunchCount: number,
  nowMs = Date.now(),
): boolean {
  const daysActive = getReviewActiveDays(firstSeenAtMs, nowMs);
  const launches = Number.isFinite(successfulLaunchCount) ? Math.max(0, successfulLaunchCount) : 0;
  return daysActive >= REVIEW_MIN_DAYS_ACTIVE || launches >= REVIEW_MIN_LAUNCHES;
}

export function isReviewTriggerEligible(input: ReviewTriggerInput): boolean {
  const nowMs = input.nowMs ?? Date.now();
  if (input.claimStatus === 'APPROVED' || input.claimStatus === 'PENDING') {
    return false;
  }
  if (isReviewDismissedRecently(input.dismissedAtMs, nowMs)) {
    return false;
  }
  return isReviewMilestoneMet(input.firstSeenAtMs, input.successfulLaunchCount, nowMs);
}

export function shouldShowReviewHeaderBadge(input: ReviewTriggerInput): boolean {
  const nowMs = input.nowMs ?? Date.now();
  if (input.claimStatus === 'APPROVED') {
    return false;
  }
  if (input.claimStatus === 'PENDING' || input.claimStatus === 'REJECTED') {
    return true;
  }
  if (isReviewDismissedRecently(input.dismissedAtMs, nowMs)) {
    return false;
  }
  return isReviewMilestoneMet(input.firstSeenAtMs, input.successfulLaunchCount, nowMs);
}

export function getReviewRewardSummary(isPaidUser: boolean, isLifetime = false): ReviewRewardSummary {
  if (isPaidUser && !isLifetime) {
    return {
      rewardType: 'SUBSCRIPTION_DAYS_7',
      badge: '+7 Extra Days',
      headline: '+7 Extra Subscription Days',
      detail: 'Once verified, your active paid subscription will be extended by 7 extra days.',
    };
  }
  return {
    rewardType: 'PROFILE_QUOTA_5',
    badge: '+5 Bonus Profiles',
    headline: '+5 Bonus Profiles',
    detail: isLifetime
      ? 'Once verified, +5 permanent profile slots are added to your Lifetime account.'
      : 'Once verified, your Free plan quota increases by +5 bonus profiles (to 20 total).',
  };
}
