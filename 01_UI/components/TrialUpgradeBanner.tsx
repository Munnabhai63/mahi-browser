import type React from 'react';
import { X } from 'lucide-react';
import type { AccountTrialStatus } from '../../10_CONFIG/shared/types/commercial.js';
import { useAccountStore } from '../stores/useAccountStore.js';
import { useLicenseStore } from '../stores/useLicenseStore.js';
import { useUiStore } from '../stores/useUiStore.js';
import { getLivePlanPresentation } from './account/account-plan-config.js';

export function resolveTrialDaysRemaining(
  trialStatus: AccountTrialStatus | null | undefined,
  expiresAt: string | null | undefined
): number | null {
  if (
    trialStatus?.isTrialActive &&
    typeof trialStatus.daysRemaining === 'number' &&
    Number.isFinite(trialStatus.daysRemaining)
  ) {
    return Math.max(0, Math.ceil(trialStatus.daysRemaining));
  }
  if (expiresAt) {
    const diffMs = Date.parse(expiresAt) - Date.now();
    if (Number.isFinite(diffMs)) {
      return Math.max(0, Math.ceil(diffMs / 86_400_000));
    }
  }
  return null;
}

export const TrialUpgradeBanner: React.FC = () => {
  const { planLimits, currentUser, accountSession, trialStatus, openAccountModal } = useAccountStore();
  const currentLicenseStatus = useLicenseStore((s) => s.currentLicenseStatus);
  const isTrialBannerDismissed = useUiStore((s) => s.isTrialBannerDismissed);
  const dismissTrialBanner = useUiStore((s) => s.dismissTrialBanner);

  if (isTrialBannerDismissed) return null;

  const isLicensePro = Boolean(
    currentLicenseStatus?.isValid && currentLicenseStatus?.status === 'ACTIVE'
  );
  const planPresentation = getLivePlanPresentation({
    plan: planLimits?.plan,
    fallbackPlanName: currentUser?.planName,
    tier: planLimits?.tier,
    isPro: planLimits?.isPro,
    isLicensePro,
  });

  const normalizedPlan = (planLimits?.plan || '').trim().toLowerCase();
  const sessionPlan = (accountSession?.plan || '').trim().toLowerCase();
  const isTrialPlanId = normalizedPlan === 'trial' || normalizedPlan === 'trial_50';
  const canInferTrialFromSession =
    !normalizedPlan || normalizedPlan === 'professional_50' || isTrialPlanId;
  const isTrial = Boolean(
    planPresentation.badgeLabel === 'TRIAL' ||
      trialStatus?.isTrialActive ||
      isTrialPlanId ||
      (canInferTrialFromSession && sessionPlan === 'trial' && !isLicensePro)
  );
  const isPaidPlan = Boolean(planPresentation.isPro && !isTrial);

  const paidDaysLeft = isPaidPlan ? resolveTrialDaysRemaining(null, planLimits?.expiresAt) : null;
  const trialDaysLeft = isTrial ? resolveTrialDaysRemaining(trialStatus, planLimits?.expiresAt) : null;
  const isExpiringSoonPaid = Boolean(
    isPaidPlan && paidDaysLeft !== null && paidDaysLeft <= 7
  );

  // Paid accounts with >7 days left (or unlimited) keep full table viewport height
  if (isPaidPlan && !isExpiringSoonPaid) return null;

  const effectiveTrialDays = trialDaysLeft ?? (isTrial ? 7 : null);
  const message = isTrial
    ? effectiveTrialDays !== null && effectiveTrialDays > 0
      ? `Your trial account has ${effectiveTrialDays} more ${effectiveTrialDays === 1 ? 'day' : 'days'} left`
      : 'Your trial account expires today'
    : isExpiringSoonPaid
      ? paidDaysLeft !== null && paidDaysLeft > 0
        ? `Your ${planPresentation.displayName} plan expires in ${paidDaysLeft} ${paidDaysLeft === 1 ? 'day' : 'days'}`
        : `Your ${planPresentation.displayName} plan expires today`
      : 'You are on the Free plan — unlock unlimited profiles & cloud sync';

  const ctaLabel = isTrial || isExpiringSoonPaid ? 'Pay now' : 'Upgrade';
  const targetPlan = isTrial || isExpiringSoonPaid ? 'mahi_growth' : 'mahi_starter';

  return (
    <section
      aria-label="Account plan notice"
      className="h-10 px-9 bg-[#DCF2FC] dark:bg-sky-950/60 border-b border-[#CBE8F7] dark:border-sky-800/70 text-slate-800 dark:text-slate-100 flex items-center justify-center relative text-[0.778rem] shrink-0 select-none"
    >
      <div className="flex items-center justify-center gap-4 min-w-0 truncate">
        <span className="truncate font-normal">{message}</span>
        <button
          type="button"
          onClick={() => openAccountModal(targetPlan)}
          className="inline-flex items-center gap-1.5 font-medium text-[#00A971] hover:text-[#059669] dark:text-emerald-400 dark:hover:text-emerald-300 hover:underline shrink-0 cursor-pointer transition-colors"
        >
          <span>{ctaLabel}</span>
          <span
            aria-hidden="true"
            className="inline-flex items-center justify-center rounded-lg"
          >
            <svg
              width="17"
              height="12"
              viewBox="0 0 17 12"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden="true"
              className="shrink-0"
            >
              <title>{ctaLabel}</title>
              <path
                d="M1.16406 6H16.1641"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path
                d="M11.1641 11L16.1641 6L11.1641 1"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
        </button>
      </div>

      <button
        type="button"
        onClick={dismissTrialBanner}
        aria-label="Dismiss upgrade banner"
        title="Dismiss notice"
        className="absolute right-3 p-1 rounded text-slate-400/80 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-sky-200/50 dark:hover:bg-sky-900/50 transition-colors"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </section>
  );
};
