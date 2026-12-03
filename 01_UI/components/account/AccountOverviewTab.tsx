import type React from 'react';
import { Sparkles, Users, Zap } from 'lucide-react';
import type { AccountSession, AccountTrialStatus } from '../../../10_CONFIG/shared/types/commercial.js';
import { websiteUrl } from '../../../10_CONFIG/shared/site-config.js';
import {
  FREE_PROFILE_LIMIT,
  getDefaultProfileQuotaForPlan,
  getPlanDisplaySummary,
  TRIAL_PROFILE_LIMIT,
} from '../../../10_CONFIG/shared/plans.js';
import type { MyLicenseResponse } from '../../api-fallback.js';

interface AccountPlanLimits {
  isPro: boolean;
  plan: string;
  tier?: 'FREE' | 'PRO' | 'BUSINESS';
  maxProfiles: number;
  expiresAt: string | null;
}

interface AccountOverviewTabProps {
  accountSession: AccountSession | null;
  currentPlan: string;
  isProActive: boolean;
  planLimits: AccountPlanLimits | null;
  trialStatus: AccountTrialStatus | null;
  isActivatingTrial: boolean;
  myLicense: MyLicenseResponse | null;
  onActivateTrial: () => void;
}

export const AccountOverviewTab: React.FC<AccountOverviewTabProps> = ({
  accountSession,
  currentPlan,
  isProActive,
  planLimits,
  trialStatus,
  isActivatingTrial,
  myLicense,
  onActivateTrial,
}) => {
  const planSummary = getPlanDisplaySummary({
    plan: currentPlan,
    tier: planLimits?.tier,
    isPro: isProActive,
  });
  const effectiveMaxProfiles =
    planLimits?.maxProfiles ?? getDefaultProfileQuotaForPlan(planSummary.currentPlan);
  const profileLimitText =
    effectiveMaxProfiles >= 100000 || effectiveMaxProfiles === -1
      ? 'Unlimited Profiles'
      : `${effectiveMaxProfiles || FREE_PROFILE_LIMIT} Profiles`;

  return (
    <>
      {/* Account Summary Card */}
      <div className="p-4 rounded-2xl bg-slate-50/90 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/60">
        <div className="flex items-center justify-between mb-3">
          <div>
            <span className="text-[0.6875rem] font-semibold text-slate-500 dark:text-slate-400">ACCOUNT EMAIL</span>
            <h4 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span>{accountSession?.email}</span>
              {(accountSession?.auth_provider === 'GOOGLE' || accountSession?.google_sub) && (
                <span className="px-2 py-0.5 rounded-full text-[0.625rem] font-bold bg-sky-50 dark:bg-blue-500/10 text-sky-700 dark:text-blue-400 border border-sky-200 dark:border-blue-500/20">
                  Google Linked
                </span>
              )}
            </h4>
          </div>
          <div>
            {planSummary.isBusiness ? (
              <span className="px-3 py-1 rounded-full text-xs font-bold bg-indigo-50 dark:bg-indigo-500/20 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-500/30 flex items-center gap-1">
                <Users size={13} /> {planSummary.workspaceBadgeTitle} ACTIVE
              </span>
            ) : planSummary.isPaidOrTrial ? (
              <span className="px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-500/30 flex items-center gap-1">
                <Zap size={13} /> {planSummary.workspaceBadgeTitle}{' '}
                {planSummary.currentPlan === 'trial' && trialStatus?.daysRemaining
                  ? `(${trialStatus.daysRemaining}d left)`
                  : 'ACTIVE'}
              </span>
            ) : (
              <span className="px-3 py-1 rounded-full text-xs font-bold bg-slate-100 dark:bg-slate-700 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-600">
                FREE PLAN ({profileLimitText})
              </span>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 pt-3 border-t border-slate-200/80 dark:border-slate-700/40 text-xs">
          <div>
            <span className="text-slate-500 dark:text-slate-400 block text-[0.6875rem]">Profile Capacity</span>
            <strong className="text-slate-900 dark:text-white font-mono">
              {profileLimitText}
            </strong>
          </div>
          <div>
            <span className="text-slate-500 dark:text-slate-400 block text-[0.6875rem]">Expires On</span>
            <strong className="text-slate-900 dark:text-white font-mono">
              {planLimits?.expiresAt ? new Date(planLimits.expiresAt).toLocaleDateString() : 'Never (Free)'}
            </strong>
          </div>
        </div>

        {!planSummary.isPaidOrTrial && trialStatus?.isEligibleForTrial && (
          <div className="pt-3 border-t border-slate-200/80 dark:border-slate-700/40">
            <button
              type="button"
              disabled={isActivatingTrial}
              onClick={onActivateTrial}
              className="w-full py-2.5 px-4 rounded-xl font-bold text-xs bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm shadow-emerald-600/20 flex items-center justify-center gap-2 transition-all disabled:opacity-50"
            >
              <Sparkles size={14} />
              {isActivatingTrial
                ? 'Activating 7-Day Trial...'
                : `Start 7-Day Free Trial (${TRIAL_PROFILE_LIMIT} Profiles)`}
            </button>
          </div>
        )}
      </div>

      {/* Your Licence Block */}
      <div className="p-4 rounded-2xl bg-slate-50/70 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-700/50">
        <div className="text-xs font-bold text-slate-700 dark:text-slate-300 uppercase tracking-wider mb-2">
          Your Licence
        </div>
        {myLicense?.hasLicense ? (
          <div className="space-y-2 text-xs">
            <div className="font-mono text-xs tracking-wider bg-white dark:bg-slate-900/80 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-slate-900 dark:text-slate-100 select-all">
              {myLicense.keyMasked}
            </div>
            <div className="grid grid-cols-2 gap-2 text-[0.6875rem] text-slate-500 dark:text-slate-400 pt-1">
              <div>Plan: <span className="text-slate-800 dark:text-slate-200 font-medium">{myLicense.planName || myLicense.planId}</span></div>
              <div>Devices: <span className="text-slate-800 dark:text-slate-200 font-mono">{myLicense.devicesUsed} / {myLicense.deviceLimit}</span></div>
              <div>Valid until: <span className="text-slate-800 dark:text-slate-200 font-mono">{myLicense.validUntil ? new Date(myLicense.validUntil).toLocaleDateString() : 'Lifetime'}</span></div>
              <div>Status: <span className="text-slate-800 dark:text-slate-200 font-mono uppercase">{myLicense.status || 'ACTIVE'}</span></div>
            </div>
          </div>
        ) : (
          <div className="text-xs text-slate-500 dark:text-slate-400 space-y-1">
            <p>No licence yet. It is issued automatically after payment is approved.</p>
            <a href={websiteUrl('/pricing', { productionFallback: true })} target="_blank" rel="noopener noreferrer" className="text-emerald-600 dark:text-emerald-400 hover:underline inline-block font-medium">View Pricing</a>
          </div>
        )}
      </div>
    </>
  );
};
