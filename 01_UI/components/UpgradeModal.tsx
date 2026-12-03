import type React from 'react';
import { Lock, Sparkles, Check, ArrowRight, X, Users } from 'lucide-react';
import { useAccountStore } from '../stores/useAccountStore.js';
import {
  DEFAULT_PUBLIC_PLAN_SPECS,
  FREE_PROFILE_LIMIT,
  getDefaultProfileQuotaForPlan,
  getPlanDisplaySummary,
  isPaidPlanId,
  normalizeLegacyPlanId,
  type PublicPaidPlanId,
} from '../../10_CONFIG/shared/plans.js';

export type UpgradePlanRequirement = 'PRO' | 'BUSINESS' | 'ENTERPRISE' | PublicPaidPlanId;

export interface UpgradeModalProps {
  isOpen: boolean;
  onClose: () => void;
  featureTitle?: string;
  featureDescription?: string;
  requiredPlan?: UpgradePlanRequirement;
}

function resolveTargetPlanId(requiredPlan: UpgradePlanRequirement): PublicPaidPlanId {
  if (requiredPlan === 'mahi_starter' || requiredPlan === 'mahi_growth' || requiredPlan === 'mahi_ultimate') {
    return requiredPlan;
  }
  if (requiredPlan === 'BUSINESS' || requiredPlan === 'ENTERPRISE') {
    return 'mahi_ultimate';
  }
  return 'mahi_growth';
}

export const UpgradeModal: React.FC<UpgradeModalProps> = ({
  isOpen,
  onClose,
  featureTitle = 'Premium Feature',
  featureDescription = 'This capability is included in Starter, Growth, and Ultimate plans.',
  requiredPlan = 'mahi_growth',
}) => {
  const { openAccountModal, planLimits } = useAccountStore();

  if (!isOpen) return null;

  const targetPlanId = resolveTargetPlanId(requiredPlan);
  const targetSpec = DEFAULT_PUBLIC_PLAN_SPECS[targetPlanId];
  const isTeamTarget = targetPlanId === 'mahi_ultimate';

  const handleUpgradeClick = () => {
    onClose();
    openAccountModal(targetPlanId);
  };

  const normalizedCurrent = normalizeLegacyPlanId(planLimits?.plan);
  const isSingleUserPaid = Boolean(
    !isTeamTarget &&
    normalizedCurrent &&
    normalizedCurrent !== 'free' &&
    normalizedCurrent !== 'mahi_ultimate' &&
    isPaidPlanId(normalizedCurrent)
  ) || Boolean(planLimits?.isPro && planLimits?.tier !== 'BUSINESS');

  const freeLimitCount =
    (planLimits as ({ maxProfiles?: number; freeLimit?: number } | null))?.freeLimit ||
    planLimits?.maxProfiles ||
    FREE_PROFILE_LIMIT;

  const growthSpec = DEFAULT_PUBLIC_PLAN_SPECS.mahi_growth;
  const ultimateSpec = DEFAULT_PUBLIC_PLAN_SPECS.mahi_ultimate;
  const currentPlanSummary = getPlanDisplaySummary({
    plan: planLimits?.plan,
    tier: planLimits?.tier,
    isPro: planLimits?.isPro,
  });
  const currentLimitCount =
    planLimits?.maxProfiles ?? getDefaultProfileQuotaForPlan(currentPlanSummary.currentPlan);
  const currentLimitText =
    currentLimitCount >= 100000 || currentLimitCount === -1
      ? 'Unlimited Profiles'
      : `${currentLimitCount} Profiles`;

  const starterFeatures = [
    `Up to ${DEFAULT_PUBLIC_PLAN_SPECS.mahi_starter.profileLimit} isolated browser profiles (vs ${freeLimitCount} Free)`,
    '25 proxy slots with automated health verification',
    'Local Chromium & Camoufox anti-detect fingerprint engine',
    '1 authorized desktop workstation',
  ];

  const growthFeatures = [
    `Up to ${growthSpec.profileLimit} anti-detect browser profiles (vs ${freeLimitCount} Free)`,
    'Encrypted Cloud Sync & Multi-Device Sync (25 cloud backups)',
    'Unlimited proxy configurations & Mobile 4G/5G IP rotation',
    'Visual RPA Automation & Cookie Warmer execution',
    'Multi-Window CDP Synchronizer Hub',
  ];

  const ultimateFeatures = [
    'Unlimited local anti-detect browser profiles',
    'Dedicated Team Workspaces with Multi-User Collaboration',
    'Team Member Seats with Role-Based Access Control (Admin, Manager, Operator)',
    `Multi-device cloud sync across up to ${ultimateSpec.workspaceLimit} authorized devices`,
    'Unlimited encrypted Cloud Backups & Organization Audit Logs',
    'Priority dedicated engineering support',
  ];

  const displayFeatures = targetPlanId === 'mahi_ultimate'
    ? ultimateFeatures
    : targetPlanId === 'mahi_starter'
      ? starterFeatures
      : growthFeatures;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/45 dark:bg-slate-950/75 backdrop-blur-xs animate-in fade-in select-none">
      <div className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl overflow-hidden relative">
        {/* Header bar */}
        <div className="flex items-center justify-between p-6 border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-50/70 dark:bg-slate-950/40">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-2xl bg-emerald-50 dark:bg-emerald-500/15 border border-emerald-200/80 dark:border-emerald-500/30 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h3 className="text-base font-bold text-slate-900 dark:text-white">{featureTitle}</h3>
                <span className="text-[0.625rem] font-extrabold uppercase px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30">
                  {targetSpec.name}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">Plan Entitlement Required</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-slate-700 dark:hover:text-white rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            title="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5">
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-950/70 border border-slate-200/80 dark:border-slate-800/80">
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              {featureDescription}
            </p>
          </div>

          {isTeamTarget && isSingleUserPaid && (
            <div className="p-3.5 rounded-2xl bg-sky-50/80 dark:bg-sky-950/40 border border-sky-200/80 dark:border-sky-800/50 flex items-start space-x-2.5 text-xs text-sky-900 dark:text-sky-200">
              <Users className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                Your current <strong className="text-sky-950 dark:text-sky-100">{currentPlanSummary.workspaceBadgeTitle} plan</strong> covers single-user capabilities.
                Multi-user team collaboration, member roles, and shared workspaces require the <strong className="text-slate-900 dark:text-white">{ultimateSpec.name}</strong> plan.
              </p>
            </div>
          )}

          <div>
            <div className="flex items-center space-x-2 text-xs font-bold text-slate-800 dark:text-slate-200 mb-3">
              <Sparkles className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span>Included in {targetSpec.name} Plan</span>
            </div>
            <ul className="space-y-2 text-xs text-slate-600 dark:text-slate-300">
              {displayFeatures.map((feat) => (
                <li key={feat} className="flex items-start space-x-2.5">
                  <div className="w-4 h-4 rounded-full bg-emerald-100 dark:bg-emerald-500/20 text-emerald-600 dark:text-emerald-400 flex items-center justify-center flex-shrink-0 mt-0.5">
                    <Check className="w-3 h-3" />
                  </div>
                  <span>{feat}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="flex items-center justify-between p-3.5 rounded-2xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200/70 dark:border-sky-800/40 text-xs">
            <span className="text-slate-600 dark:text-slate-400">Current Plan:</span>
            <span className="font-bold text-emerald-700 dark:text-emerald-300">
              {currentPlanSummary.workspaceBadgeTitle} ({currentLimitText})
            </span>
          </div>
        </div>

        {/* Footer CTAs */}
        <div className="px-6 py-4 bg-slate-50/90 dark:bg-slate-950/80 border-t border-slate-200/80 dark:border-slate-800/80 flex items-center justify-end space-x-3">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors"
          >
            Maybe Later
          </button>
          <button
            type="button"
            onClick={handleUpgradeClick}
            className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-sm shadow-emerald-600/20 flex items-center space-x-2 active:scale-95 transition-all"
          >
            <span>Upgrade to {targetSpec.name}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};
