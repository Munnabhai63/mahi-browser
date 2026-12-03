import type React from 'react';
import { useState, useEffect } from 'react';
import {
  Layers,
  Play,
  Square,
  Plus,
  ArrowRight,
  Zap,
  Activity,
  Laptop,
  CheckCircle2,
  Loader2,
} from 'lucide-react';
import { useAccountStore } from '../stores/useAccountStore.js';
import { useLicenseStore } from '../stores/useLicenseStore.js';
import { useProfileStore } from '../stores/useProfileStore.js';
import { useProxyStore } from '../stores/useProxyStore.js';
import { useToastStore } from '../stores/useToastStore.js';
import { CountryFlag } from './CountryFlag.js';
import type { FleetResourceSummary } from '../../10_CONFIG/shared/types/resources.js';
import { getDefaultProfileQuotaForPlan, getPlanDisplaySummary } from '../../10_CONFIG/shared/plans.js';
import type { NavigationPage } from './Sidebar.js';

interface WorkspaceOverviewPanelProps {
  onNavigate: (page: NavigationPage) => void;
}

/**
 * Primary workspace summary widget rendering real plan entitlement, live fleet
 * CPU/RAM usage, and quick-launch controls for active local profiles.
 */
export const WorkspaceOverviewPanel: React.FC<WorkspaceOverviewPanelProps> = ({ onNavigate }) => {
  const { currentUser, planLimits, fetchPlanLimits } = useAccountStore();
  const { currentLicenseStatus, fetchCurrentStatus } = useLicenseStore();
  const { profiles, startProfile, stopProfile } = useProfileStore();
  const { proxies } = useProxyStore();
  const { showToast } = useToastStore();

  const [fleetUsage, setFleetUsage] = useState<FleetResourceSummary | null>(null);
  const [isOptimizing, setIsOptimizing] = useState(false);

  useEffect(() => {
    fetchCurrentStatus();
    fetchPlanLimits({ force: false }).catch((err) => {
      console.debug('[WorkspaceOverviewPanel] plan limits refresh failed', err);
    });

    if (window.mahiAPI) {
      window.mahiAPI.getFleetResources().then(setFleetUsage);
      const unsub = window.mahiAPI.onFleetResourceUsage((summary) => {
        setFleetUsage((prev) => {
          if (
            prev &&
            prev.activeProfilesCount === 0 &&
            summary.activeProfilesCount === 0 &&
            prev.totalMemoryMB === 0 &&
            summary.totalMemoryMB === 0
          ) {
            return prev;
          }
          return summary;
        });
      });
      return () => unsub();
    }
  }, [fetchCurrentStatus, fetchPlanLimits]);

  const handleOptimizeMemory = async () => {
    setIsOptimizing(true);
    try {
      const res = await window.mahiAPI.optimizeFleetMemory();
      showToast({
        type: 'success',
        title: '⚡ Memory Purged',
        message: res.status,
      });
    } catch {
      showToast({
        type: 'error',
        title: 'Optimization Failed',
        message: 'Could not purge memory cache.',
      });
    } finally {
      setIsOptimizing(false);
    }
  };

  const isLicensePro = Boolean(currentLicenseStatus?.isValid && currentLicenseStatus.status === 'ACTIVE');
  const {
    currentPlan,
    isBusiness,
    isPaidOrTrial: isPaidActive,
    workspaceBadgeTitle: planBadgeTitle,
  } = getPlanDisplaySummary({
    plan: planLimits?.plan,
    fallbackPlanName: currentUser?.planName,
    tier: planLimits?.tier,
    isPro: planLimits?.isPro,
    isLicensePro,
  });

  const effectiveMaxProfiles =
    planLimits?.maxProfiles ?? getDefaultProfileQuotaForPlan(currentPlan);
  const profileLimitText =
    effectiveMaxProfiles >= 100000 || effectiveMaxProfiles === -1
      ? 'Unlimited Profiles'
      : `${effectiveMaxProfiles} Profiles`;

  const expiryDate = planLimits?.expiresAt || currentLicenseStatus?.license?.expiresAt || null;
  const daysRemaining = expiryDate
    ? Math.ceil((new Date(expiryDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24))
    : null;

  const activeProfiles = profiles.filter((p) => !p.deletedAt);
  const runningProfiles = activeProfiles.filter((p) => p.status === 'RUNNING' || p.status === 'STARTING');

  return (
    <div className="space-y-6">
      {/* Workspace Welcome & Plan Summary Banner */}
      <div className="bg-white dark:bg-gradient-to-r dark:from-slate-900 dark:via-slate-900 dark:to-teal-950/40 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 shadow-xs relative overflow-hidden">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 relative z-10">
          <div className="flex items-center space-x-4">
            <div className={`w-14 h-14 rounded-2xl ${isBusiness ? 'bg-indigo-600' : 'bg-emerald-600'} flex items-center justify-center text-white font-black text-2xl shadow-md shrink-0`}>
              M
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-xl font-bold text-slate-900 dark:text-white">
                  Anti-Detect Workspace
                </h2>
                <span className={`px-2 py-0.5 rounded-full text-[0.625rem] font-bold border ${
                  isBusiness
                    ? 'bg-indigo-50 dark:bg-indigo-500/10 text-indigo-700 dark:text-indigo-400 border-indigo-200 dark:border-indigo-500/20'
                    : isPaidActive
                    ? 'bg-emerald-50 dark:bg-teal-500/10 text-emerald-700 dark:text-teal-400 border-emerald-200 dark:border-teal-500/20'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-200 dark:border-slate-700'
                }`}>
                  {planBadgeTitle}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono">
                {planBadgeTitle} Plan · {profileLimitText} · Isolated Browser Environments
              </p>
            </div>
          </div>

          {/* Quick License Status Pill */}
          <div className="flex items-center space-x-3 bg-slate-50 dark:bg-slate-950/80 p-3 rounded-2xl border border-slate-200 dark:border-slate-800">
            <div>
              <div className="text-[0.625rem] text-slate-500 dark:text-slate-400 font-semibold uppercase">Plan Status</div>
              <div className="font-bold text-xs flex items-center gap-1.5 mt-0.5">
                <span className={`flex items-center gap-1 ${
                  isBusiness ? 'text-indigo-600 dark:text-indigo-400' : isPaidActive ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-600 dark:text-slate-400'
                }`}>
                  <CheckCircle2 size={13} />
                  <span>{planBadgeTitle} {isPaidActive ? 'ACTIVE' : ''}</span>
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Paid Plan Detail Cards */}
      {isPaidActive && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xs">
            <span className="text-[11px] font-bold text-slate-400 block">Subscription Expiry</span>
            <div className="text-base font-bold text-slate-800 dark:text-white mt-1">
              {expiryDate
                ? (daysRemaining && daysRemaining > 3650 ? 'Lifetime Access' : new Date(expiryDate).toLocaleDateString())
                : 'Lifetime Access'}
            </div>
            <div className="text-[11px] text-emerald-500 font-semibold mt-0.5">
              {daysRemaining !== null ? (daysRemaining > 3650 ? 'Lifetime Protection' : `${daysRemaining} Days Remaining`) : 'No Expiry'}
            </div>
          </div>

          <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xs">
            <span className="text-[11px] font-bold text-slate-400 block">Authorized PC Limit</span>
            <div className="text-base font-bold text-slate-800 dark:text-white mt-1">
              {currentLicenseStatus?.license ? `${currentLicenseStatus.license.activeDevicesCount} / ${currentLicenseStatus.license.maxDevices} Active` : '1 / 1 Active PC'}
            </div>
            <div className="text-[11px] text-teal-400 font-semibold mt-0.5 flex items-center gap-1">
              <Laptop size={12} />
              <span>Bound to this Computer</span>
            </div>
          </div>

          <div className="p-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xs">
            <span className="text-[11px] font-bold text-slate-400 block">Active Profiles</span>
            <div className="text-base font-bold text-slate-800 dark:text-white mt-1">
              {runningProfiles.length} Running / {activeProfiles.length} Total
            </div>
            <div className="text-[11px] text-slate-400 mt-0.5">
              {profileLimitText} Plan Capacity
            </div>
          </div>
        </div>
      )}

      {/* Fleet Resource Monitor & Quick Actions */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Resource Monitor */}
        <div className="p-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xs flex items-center justify-between md:col-span-2">
          <div className="flex items-center space-x-3.5">
            <div className="w-10 h-10 rounded-xl bg-teal-500/10 text-teal-500 flex items-center justify-center">
              <Activity size={20} />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h4 className="font-bold text-xs text-slate-800 dark:text-white">Live System Resources</h4>
                <span className="text-[10px] bg-teal-500/10 text-teal-400 font-bold px-2 py-0.5 rounded-full">
                  {runningProfiles.length} Active Profiles
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Total Fleet RAM: {fleetUsage ? `${fleetUsage.totalMemoryMB} MB` : '0 MB'} · CPU: {fleetUsage ? `${fleetUsage.totalCpuPercent}%` : '0%'}
              </p>
            </div>
          </div>

          <button type="button"
            onClick={handleOptimizeMemory}
            disabled={isOptimizing}
            className="px-3.5 py-2 bg-teal-600/10 hover:bg-teal-600/20 text-teal-500 dark:text-teal-400 border border-teal-500/30 rounded-xl text-xs font-bold flex items-center space-x-1.5 transition active:scale-95"
          >
            <Zap size={14} className={isOptimizing ? 'animate-spin' : ''} />
            <span>{isOptimizing ? 'Purging...' : 'Optimize RAM'}</span>
          </button>
        </div>

        {/* Quick Launch Action */}
        <div className="p-5 bg-gradient-to-br from-teal-600 to-emerald-600 rounded-2xl text-white shadow-lg shadow-teal-600/10 flex flex-col justify-between">
          <div>
            <h4 className="font-bold text-sm">Create New Profile</h4>
            <p className="text-[11px] text-teal-100 mt-0.5">
              Launch isolated anti-detect browser fingerprint.
            </p>
          </div>
          <button type="button"
            onClick={() => onNavigate('create-profile')}
            className="mt-3 w-full py-2 bg-white text-slate-950 font-bold text-xs rounded-xl flex items-center justify-center gap-1.5 hover:bg-teal-50 transition shadow-xs"
          >
            <Plus size={15} />
            <span>New Browser Profile</span>
          </button>
        </div>
      </div>

      {/* Profiles Quick Launcher */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="font-bold text-xs text-slate-800 dark:text-white uppercase tracking-wider">
              Active Browser Profiles
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Quick launch and manage your isolated browser instances
            </p>
          </div>
          <button type="button"
            onClick={() => onNavigate('profiles')}
            className="text-xs font-bold text-teal-500 hover:text-teal-400 flex items-center gap-1 transition"
          >
            <span>View All ({activeProfiles.length})</span>
            <ArrowRight size={13} />
          </button>
        </div>

        {activeProfiles.length === 0 ? (
          <div className="p-10 border border-dashed border-slate-300 dark:border-slate-800 rounded-2xl text-center space-y-3">
            <Layers className="w-8 h-8 mx-auto text-slate-500 opacity-50" />
            <div>
              <p className="font-bold text-xs text-slate-700 dark:text-slate-200">No browser profiles yet</p>
              <p className="text-[11px] text-slate-400">Click below to create your first isolated browser.</p>
            </div>
            <button type="button"
              onClick={() => onNavigate('create-profile')}
              className="px-4 py-2 bg-teal-600 hover:bg-teal-500 text-white font-bold rounded-xl text-xs inline-flex items-center gap-1.5 shadow-sm"
            >
              <Plus size={14} />
              <span>Create First Profile</span>
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            {activeProfiles.slice(0, 5).map((profile) => {
              const isRunning = profile.status === 'RUNNING';
              const isStarting = profile.status === 'STARTING';
              const proxy = proxies.find((px) => px.id === profile.settings?.network?.proxyId);

              return (
                <div
                  key={profile.id}
                  className="p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800/80 rounded-xl flex items-center justify-between hover:border-slate-300 dark:hover:border-slate-700 transition"
                >
                  <div className="flex items-center space-x-3 truncate">
                    <div className={`w-8 h-8 rounded-lg ${isRunning ? 'bg-emerald-500' : 'bg-slate-700'} text-white font-bold text-xs flex items-center justify-center shrink-0`}>
                      {profile.name.charAt(0).toUpperCase()}
                    </div>
                    <div className="truncate">
                      <div className="flex items-center space-x-2 truncate">
                        <span className="font-bold text-xs text-slate-800 dark:text-slate-100 truncate">
                          {profile.name}
                        </span>
                        {proxy && (
                          <span
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[10px] font-bold text-slate-700 dark:text-slate-300 shadow-xs"
                            title={`Proxy Country: ${proxy.countryName || proxy.countryRegion || 'Proxy'}`}
                          >
                            <CountryFlag countryCode={proxy.countryRegion || 'US'} className="w-3.5 h-2.5" />
                            <span>{proxy.countryRegion || 'Proxy'}</span>
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-slate-400 font-mono flex items-center gap-2">
                        <span className="uppercase">{profile.settings?.browser?.engine || 'CHROME'}</span>
                        <span>·</span>
                        <span>{profile.folder || 'Workspace'}</span>
                        <span>·</span>
                        <span className={isRunning ? 'text-emerald-400 font-bold' : 'text-slate-500'}>
                          {profile.status}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center space-x-2">
                    {isRunning ? (
                      <button type="button"
                        onClick={() => stopProfile(profile.id)}
                        className="px-3 py-1.5 bg-rose-600 hover:bg-rose-500 text-white rounded-lg text-xs font-bold flex items-center gap-1 shadow-sm transition"
                      >
                        <Square size={12} />
                        <span>Stop</span>
                      </button>
                    ) : (
                      <button type="button"
                        onClick={() => startProfile(profile.id)}
                        disabled={isStarting}
                        className={`px-3.5 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-sm transition active:scale-95 ${
                          isStarting
                            ? 'bg-amber-500/10 text-amber-500 border border-amber-500/30 cursor-wait'
                            : 'bg-teal-600 hover:bg-teal-500 text-white'
                        }`}
                      >
                        {isStarting ? (
                          <>
                            <Loader2 size={12} className="animate-spin text-amber-500" />
                            <span>Starting...</span>
                          </>
                        ) : (
                          <>
                            <Play size={12} />
                            <span>Run</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
