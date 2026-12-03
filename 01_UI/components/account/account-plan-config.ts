import type { AccountPricingCatalog, StandardBillingCycle } from '../../../10_CONFIG/shared/types/commercial.js';
import {
  CANONICAL_PUBLIC_PAID_PLAN_IDS,
  DEFAULT_PUBLIC_PLAN_SPECS,
  formatUsdMonthlyRateText,
  getPlanDisplaySummary,
  getTermMonthsForPublicPlan,
  normalizeLegacyPlanId,
  type PublicPaidPlanId,
} from '../../../10_CONFIG/shared/plans.js';
import { getSiteConfig } from '../../../10_CONFIG/shared/site-config.js';

export type CanonicalBillingCycle = StandardBillingCycle;

export interface DesktopPlanOption {
  id: PublicPaidPlanId;
  name: string;
  profiles: number;
  concurrent: number;
  priceInr: number;
  priceUsd: number;
  billingCycle: CanonicalBillingCycle;
  durationLabel: string;
  rateSubtext: string;
  rateSubtextUsd: string;
  badge?: string;
}

export const DESKTOP_PLANS: DesktopPlanOption[] = CANONICAL_PUBLIC_PAID_PLAN_IDS.map((id) => {
  const spec = DEFAULT_PUBLIC_PLAN_SPECS[id];
  return {
    id,
    name: spec.name,
    profiles: spec.profileLimit,
    concurrent: spec.concurrentLimit,
    priceInr: spec.priceInr,
    priceUsd: spec.priceUsd,
    billingCycle: spec.defaultBillingCycle ?? 'MONTHLY',
    durationLabel: spec.termLabel,
    rateSubtext: spec.desktopRateSubtextInr,
    rateSubtextUsd: spec.desktopRateSubtextUsd,
    ...(spec.badge ? { badge: spec.badge } : {}),
  };
});

export function getAdminApiBaseUrl(): string {
  return getSiteConfig({ productionFallback: true }).apiUrl;
}

export function getErrorMessageText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err) return err;
  if (err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string') {
    return (err as { message: string }).message || fallback;
  }
  return fallback;
}

export function formatAuthError(err: unknown): string {
  if (!err) return 'An unexpected error occurred. Please try again.';
  const errRec = typeof err === 'object' ? (err as { message?: unknown; error?: unknown }) : null;
  let msg = typeof err === 'string'
    ? err
    : typeof errRec?.message === 'string'
      ? errRec.message
      : typeof errRec?.error === 'string'
        ? errRec.error
        : '';
  msg = msg.replace(/^Error invoking remote method '[^']+':\s*Error:\s*/i, '');
  msg = msg.replace(/^Error invoking remote method '[^']+':\s*/i, '');
  msg = msg.replace(/^Error:\s*/i, '');

  const lower = msg.toLowerCase();
  if (
    lower.includes('http 401') ||
    lower.includes('unauthorized') ||
    lower.includes('invalid credentials') ||
    lower.includes('password incorrect') ||
    lower.includes('user not found')
  ) {
    return 'Invalid email or password. Please verify your credentials or continue with Google.';
  }
  if (lower.includes('already exists') || lower.includes('already registered')) {
    return 'This email is already registered on MAHI Browser. Switched to Sign In — please enter your password or continue with Google.';
  }
  if (
    lower.includes('failed to fetch') ||
    lower.includes('econnrefused') ||
    lower.includes('network') ||
    lower.includes('enotfound') ||
    lower.includes('offline')
  ) {
    return 'Unable to reach MAHI authentication servers. Please check your internet connection.';
  }
  if (lower.includes('google')) {
    return 'This account was registered using Google Sign-In. Please click "Continue with Google" above.';
  }
  return msg || 'Authentication request failed. Please try again.';
}

function formatUsdMonthlySubtext(priceUsd: number, months: number, savePct: number, suffix: string): string {
  return formatUsdMonthlyRateText(priceUsd, months, savePct, suffix);
}

export function mergeDynamicPlans(pricingCatalog: AccountPricingCatalog | null): DesktopPlanOption[] {
  if (!pricingCatalog) return DESKTOP_PLANS;
  const remoteRows = [
    ...(Array.isArray(pricingCatalog.paidPlans) ? pricingCatalog.paidPlans : []),
    ...(Array.isArray(pricingCatalog.plans) ? pricingCatalog.plans : []),
    ...(Array.isArray(pricingCatalog.personal) ? pricingCatalog.personal : []),
    ...(Array.isArray(pricingCatalog.business) ? pricingCatalog.business : []),
  ];
  const starterRow = remoteRows.find((r) => r?.planId === 'mahi_starter');
  const starterMonthlyInr = starterRow
    ? (typeof starterRow.priceInr === 'number' && starterRow.priceInr > 0
        ? starterRow.priceInr
        : Math.round(((starterRow.monthlyPricePaise ?? starterRow.annualPricePaise ?? 0) / 100)))
    : (DESKTOP_PLANS.find((p) => p.id === 'mahi_starter')?.priceInr || 599);

  return DESKTOP_PLANS.map((basePlan) => {
    const remote = remoteRows.find((r) => r?.planId === basePlan.id);
    if (!remote) return basePlan;
    const months = getTermMonthsForPublicPlan(basePlan.id);
    const authoritativePaise =
      basePlan.billingCycle === 'MONTHLY'
        ? remote.monthlyPricePaise
        : remote.annualPricePaise || remote.monthlyPricePaise;
    const remotePriceInr =
      typeof remote.priceInr === 'number' && remote.priceInr > 0
        ? remote.priceInr
        : typeof authoritativePaise === 'number' && authoritativePaise > 0
          ? Math.round(authoritativePaise / 100)
          : basePlan.priceInr;
    const remotePriceUsd =
      typeof remote.priceUsd === 'number' && remote.priceUsd > 0
        ? remote.priceUsd
        : typeof remote.priceUsdCents === 'number' && remote.priceUsdCents > 0
          ? Number((remote.priceUsdCents / 100).toFixed(2))
          : basePlan.priceUsd;
    const monthlyEq = months === 1 ? remotePriceInr : Math.round(remotePriceInr / months);
    const savePct =
      months > 1 && starterMonthlyInr > 0
        ? Math.max(0, Math.round((1 - monthlyEq / starterMonthlyInr) * 100))
        : 0;
    const suffix =
      basePlan.id === 'mahi_starter'
        ? `${typeof remote.proxySlotLimit === 'number' ? remote.proxySlotLimit : 25} Proxy Slots`
        : basePlan.id === 'mahi_growth'
          ? `${typeof remote.cloudBackupLimit === 'number' ? remote.cloudBackupLimit : 25} Cloud Backups`
          : `Unlimited Backup & ${typeof remote.seatLimit === 'number' ? remote.seatLimit : 2} Devices`;

    return {
      ...basePlan,
      name: remote.displayName || basePlan.name,
      profiles:
        typeof remote.profileLimit === 'number' && remote.profileLimit > 0
          ? remote.profileLimit
          : basePlan.profiles,
      priceInr: remotePriceInr,
      priceUsd: remotePriceUsd,
      rateSubtext: `₹${monthlyEq}/mo${savePct > 0 ? ` (Save ${savePct}%)` : ''} • ${suffix}`,
      rateSubtextUsd: formatUsdMonthlySubtext(remotePriceUsd, months, savePct, suffix),
    };
  });
}

export interface LivePlanPresentation {
  currentPlan: string;
  badgeLabel: 'FREE' | 'TRIAL' | 'STARTER' | 'GROWTH' | 'ULTIMATE' | 'ENTERPRISE' | 'TEAM' | 'PRO';
  displayName: string;
  isPaidOrTrial: boolean;
  isTopTier: boolean;
  isPro: boolean;
}

/**
 * Resolves live plan badge & human-friendly plan name without emitting legacy "BUSINESS" labels.
 */
export function getLivePlanPresentation(params: {
  plan?: string | null;
  fallbackPlanName?: string | null;
  tier?: string | null;
  isPro?: boolean;
  isLicensePro?: boolean;
}): LivePlanPresentation {
  const summary = getPlanDisplaySummary(params);
  const canonical = normalizeLegacyPlanId(summary.currentPlan, {
    emptyFallback: null,
    unknownFallback: null,
  });

  if (
    canonical === 'mahi_ultimate' ||
    summary.currentPlan === 'mahi_ultimate' ||
    summary.currentPlan === 'ultimate' ||
    summary.badgeLabel === 'BUSINESS'
  ) {
    return {
      currentPlan: summary.currentPlan,
      badgeLabel: 'ULTIMATE',
      displayName: DEFAULT_PUBLIC_PLAN_SPECS.mahi_ultimate.name,
      isPaidOrTrial: true,
      isTopTier: true,
      isPro: true,
    };
  }

  if (canonical === 'mahi_growth' || summary.currentPlan === 'mahi_growth' || summary.currentPlan === 'growth') {
    return {
      currentPlan: summary.currentPlan,
      badgeLabel: 'GROWTH',
      displayName: DEFAULT_PUBLIC_PLAN_SPECS.mahi_growth.name,
      isPaidOrTrial: true,
      isTopTier: false,
      isPro: true,
    };
  }

  if (canonical === 'mahi_starter' || summary.currentPlan === 'mahi_starter' || summary.currentPlan === 'starter') {
    return {
      currentPlan: summary.currentPlan,
      badgeLabel: 'STARTER',
      displayName: DEFAULT_PUBLIC_PLAN_SPECS.mahi_starter.name,
      isPaidOrTrial: true,
      isTopTier: false,
      isPro: true,
    };
  }

  if (summary.badgeLabel === 'TRIAL') {
    return {
      currentPlan: summary.currentPlan,
      badgeLabel: 'TRIAL',
      displayName: '7-Day Trial',
      isPaidOrTrial: true,
      isTopTier: false,
      isPro: summary.isPro,
    };
  }

  if (summary.badgeLabel === 'ENTERPRISE' || summary.badgeLabel === 'TEAM') {
    return {
      currentPlan: summary.currentPlan,
      badgeLabel: summary.badgeLabel,
      displayName: summary.badgeLabel === 'TEAM' ? 'Team' : 'Enterprise',
      isPaidOrTrial: true,
      isTopTier: true,
      isPro: true,
    };
  }

  if (summary.isPaidOrTrial) {
    return {
      currentPlan: summary.currentPlan,
      badgeLabel: 'PRO',
      displayName: 'Growth',
      isPaidOrTrial: true,
      isTopTier: false,
      isPro: true,
    };
  }

  return {
    currentPlan: summary.currentPlan,
    badgeLabel: 'FREE',
    displayName: DEFAULT_PUBLIC_PLAN_SPECS.free.name,
    isPaidOrTrial: false,
    isTopTier: false,
    isPro: false,
  };
}
