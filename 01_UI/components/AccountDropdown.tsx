import type React from 'react';
import { useState, useRef, useEffect } from 'react';
import {
  ChevronDown,
  Box,
  Sliders,
  Plus,
  LogOut,
  Check,
  Sparkles,
  Users,
  ShieldCheck,
} from 'lucide-react';
import { useAccountStore } from '../stores/useAccountStore.js';
import { useProfileStore } from '../stores/useProfileStore.js';
import { useLicenseStore } from '../stores/useLicenseStore.js';
import { getLivePlanPresentation } from './account/account-plan-config.js';
import type { NavigationPage } from './Sidebar.js';
import type { TeamWorkspace } from '../../10_CONFIG/shared/types/workspace.js';

interface AccountDropdownProps {
  onNavigate: (page: NavigationPage) => void;
  defaultOpen?: boolean;
  collapsed?: boolean;
}

export const AccountDropdown: React.FC<AccountDropdownProps> = ({
  onNavigate,
  defaultOpen = false,
  collapsed = false,
}) => {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [isAddingWorkspace, setIsAddingWorkspace] = useState(false);
  const [newWsName, setNewWsName] = useState('');
  const [isLoadingSession, setIsLoadingSession] = useState(false);
  const [teamWorkspaces, setTeamWorkspaces] = useState<TeamWorkspace[]>([]);

  const dropdownRef = useRef<HTMLDivElement>(null);

  const {
    currentUser,
    accountSession,
    commercialUser,
    workspaces,
    activeWorkspaceId,
    setActiveWorkspace,
    addWorkspace,
    logout,
    openAccountModal,
    accountLogout,
    planLimits,
    fetchPlanLimits,
  } = useAccountStore();

  const currentLicenseStatus = useLicenseStore((state) => state.currentLicenseStatus);
  const isLicensePro = Boolean(currentLicenseStatus?.isValid && currentLicenseStatus?.status === 'ACTIVE');
  const {
    currentPlan,
    badgeLabel: planBadgeText,
    displayName: planDisplayName,
    isPaidOrTrial,
    isTopTier,
    isPro,
  } = getLivePlanPresentation({
    plan: planLimits?.plan,
    fallbackPlanName: currentUser?.planName,
    tier: planLimits?.tier,
    isPro: planLimits?.isPro,
    isLicensePro,
  });

  useEffect(() => {
    let mounted = true;
    setIsLoadingSession(true);
    fetchPlanLimits()
      .catch((err) => {
        console.debug('[AccountDropdown] initial plan limits fetch failed', err);
      })
      .finally(() => {
        if (mounted) setIsLoadingSession(false);
      });
    return () => {
      mounted = false;
    };
  }, [fetchPlanLimits]);

  useEffect(() => {
    if (isOpen) {
      fetchPlanLimits({ force: false }).catch((err) => {
        console.debug('[AccountDropdown] dropdown plan limits refresh failed', err);
      });
      window.mahiAPI?.teamWorkspaceList?.().then((list) => {
        if (Array.isArray(list)) setTeamWorkspaces(list);
      }).catch(() => undefined);
    }
  }, [isOpen, fetchPlanLimits]);

  const userEmail = accountSession?.email || currentUser?.email || commercialUser?.email || null;
  const isUserSignedIn = Boolean(accountSession?.token || currentUser || commercialUser);

  const rawDisplayName = currentUser?.displayName;
  const emailPrefix = userEmail ? userEmail.split('@')[0] : null;
  const primaryTitle =
    rawDisplayName && rawDisplayName !== userEmail
      ? rawDisplayName
      : emailPrefix || (isPro ? 'MAHI Member' : 'Guest User');

  const maxProfiles = planLimits?.maxProfiles || currentUser?.maxProfiles || (isPro ? 100 : 15);
  const isUnlimited = maxProfiles >= 100000 || maxProfiles === -1;
  const profiles = useProfileStore((state) => state.profiles);
  const profilesCount = profiles.filter((p) => p.deletedAt === null || !p.deletedAt).length;

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
        setIsAddingWorkspace(false);
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen]);

  const handleCreateWorkspace = (e: React.FormEvent) => {
    e.preventDefault();
    if (newWsName.trim()) {
      addWorkspace(newWsName.trim());
      setNewWsName('');
      setIsAddingWorkspace(false);
    }
  };

  const activeWs = workspaces.find((w) => w.id === activeWorkspaceId) || workspaces[0];
  const workspaceLabel = activeWs ? activeWs.name : 'My Workspace';

  const badgeToneClass = isPaidOrTrial
    ? currentPlan === 'trial'
      ? 'text-sky-700 bg-sky-50 border border-sky-200 dark:text-sky-300 dark:bg-sky-950/80 dark:border-sky-800/60'
      : isTopTier
      ? 'text-emerald-700 bg-emerald-50 border border-emerald-200 dark:text-emerald-300 dark:bg-emerald-950/80 dark:border-emerald-800/60'
      : 'text-teal-700 bg-teal-50 border border-teal-200 dark:text-teal-300 dark:bg-teal-950/80 dark:border-teal-800/60'
    : 'text-slate-600 bg-slate-100 border border-slate-200 dark:text-slate-300 dark:bg-slate-800 dark:border-slate-700';

  const renderUserAvatar = (size: 'sm' | 'md' = 'sm') => {
    const initial = (workspaceLabel?.[0] || primaryTitle?.[0] || userEmail?.[0] || 'M').toUpperCase();
    const dimensionClass = size === 'md' ? 'w-9 h-9 text-sm rounded-xl' : 'w-8 h-8 text-xs rounded-lg';
    const gradientClass = isPaidOrTrial
      ? 'bg-emerald-600 text-white'
      : 'bg-slate-800 dark:bg-emerald-600 text-white';

    return (
      <div
        className={`relative flex items-center justify-center font-semibold shrink-0 select-none ${dimensionClass} ${gradientClass}`}
      >
        <span>{initial}</span>
        <span
          className={`absolute -bottom-0.5 -right-0.5 rounded-full ring-2 ring-white dark:ring-slate-900 ${
            size === 'md' ? 'w-2.5 h-2.5' : 'w-2 h-2'
          } ${isUserSignedIn ? 'bg-emerald-500' : 'bg-slate-400'}`}
          title={isUserSignedIn ? 'Connected & Synced' : 'Guest mode'}
        />
      </div>
    );
  };

  return (
    <div className="relative w-full" ref={dropdownRef}>
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className={`w-full flex items-center rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/80 transition-colors text-left group ${
          collapsed ? 'justify-center p-1.5' : 'justify-between px-2 py-1.5'
        }`}
        title={userEmail ? `${workspaceLabel} (${userEmail})` : workspaceLabel}
      >
        <div className={`flex items-center min-w-0 ${collapsed ? '' : 'space-x-2.5'}`}>
          {renderUserAvatar('sm')}
          {!collapsed && (
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-slate-900 dark:text-slate-100 text-[0.8125rem] whitespace-nowrap">
                  {workspaceLabel}
                </span>
              </div>
              <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                <span className="text-[0.6875rem] text-slate-500 dark:text-slate-400 truncate min-w-0">
                  {userEmail || primaryTitle}
                </span>
                <span className={`text-[0.5625rem] font-bold px-1.5 py-0.25 rounded uppercase tracking-wider shrink-0 ${badgeToneClass}`}>
                  {planBadgeText}
                </span>
              </div>
            </div>
          )}
        </div>
        {!collapsed && (
          <ChevronDown
            size={14}
            className={`text-slate-400 group-hover:text-slate-700 dark:group-hover:text-white transition-transform duration-150 shrink-0 ${
              isOpen ? 'rotate-180' : ''
            }`}
          />
        )}
      </button>

      {isOpen && (
        <div className="absolute left-0 top-full mt-2 w-72 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl z-50 overflow-hidden animate-in fade-in zoom-in-95 duration-150 text-slate-700 dark:text-slate-200 text-xs">
          {/* User Profile Header Card */}
          <div className="p-3.5 bg-slate-50/70 dark:bg-slate-950/70 border-b border-slate-200/80 dark:border-slate-800/80">
            <div className="flex items-center space-x-3">
              {renderUserAvatar('md')}
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1">
                  <h4 className="font-semibold text-slate-900 dark:text-white text-xs truncate" title={primaryTitle}>
                    {primaryTitle}
                  </h4>
                  <span className={`text-[0.5625rem] font-bold uppercase px-1.5 py-0.5 rounded tracking-wide shrink-0 ${badgeToneClass}`}>
                    {planBadgeText}
                  </span>
                </div>

                <p className="text-[0.6875rem] text-slate-500 dark:text-slate-400 truncate mt-0.5 font-mono" title={userEmail || 'Not signed in'}>
                  {isLoadingSession && !userEmail ? (
                    <span className="inline-block w-24 h-2.5 bg-slate-200 dark:bg-slate-800 rounded animate-pulse" />
                  ) : (
                    userEmail || 'Guest Mode (Local Only)'
                  )}
                </p>
              </div>
            </div>

            <div className="mt-3 pt-2.5 border-t border-slate-200/80 dark:border-slate-800/80">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-medium text-slate-500 dark:text-slate-400">{planDisplayName}</span>
                <span className="text-slate-500 dark:text-slate-400 text-[10.5px]">
                  <strong className="text-slate-900 dark:text-slate-200 font-semibold">{profilesCount}</strong>
                  {' '}/ {isUnlimited ? 'Unlimited' : `${maxProfiles} profiles`}
                </span>
              </div>

              <div className="w-full h-1.5 bg-slate-200 dark:bg-slate-800 rounded-full mt-1.5 overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    !isUnlimited && profilesCount >= maxProfiles
                      ? 'bg-rose-500'
                      : !isUnlimited && profilesCount / maxProfiles >= 0.8
                      ? 'bg-amber-400'
                      : 'bg-emerald-500'
                  }`}
                  style={{
                    width: isUnlimited
                      ? '25%'
                      : `${Math.min(100, Math.max(5, Math.round((profilesCount / Math.max(1, maxProfiles)) * 100)))}%`,
                  }}
                />
              </div>
            </div>
          </div>

          <div className="p-1.5 space-y-1">
            {!isPaidOrTrial ? (
              <button
                type="button"
                onClick={() => {
                  openAccountModal('mahi_growth');
                  setIsOpen(false);
                }}
                className="w-full group flex items-center justify-between px-3 py-2.5 rounded-xl bg-emerald-50 hover:bg-emerald-100/80 dark:bg-emerald-500/10 dark:hover:bg-emerald-500/20 border border-emerald-200 dark:border-emerald-500/30 text-slate-900 dark:text-slate-100 transition-all text-left"
              >
                <div className="flex items-center space-x-2.5 min-w-0">
                  <div className="w-7 h-7 rounded-lg bg-emerald-500/15 flex items-center justify-center text-emerald-600 dark:text-emerald-400 shrink-0">
                    <Sparkles size={14} />
                  </div>
                  <div className="min-w-0">
                    <span className="block text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                      Upgrade Plan
                    </span>
                    <span className="block text-[10px] text-slate-500 dark:text-slate-400 truncate">
                      Starter, Growth &amp; Ultimate tiers
                    </span>
                  </div>
                </div>
                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-600 text-white shrink-0">
                  GROWTH
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  openAccountModal('mahi_growth');
                  setIsOpen(false);
                }}
                className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/80 text-emerald-700 dark:text-emerald-400 font-semibold transition text-left"
              >
                <Box size={15} className="shrink-0" />
                <span className="truncate">{planDisplayName} Subscription Details</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                onNavigate('workspaces');
                setIsOpen(false);
              }}
              className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/80 text-slate-700 dark:text-slate-300 font-medium transition"
            >
              <Sliders size={15} className="text-slate-400 shrink-0" />
              <span>Settings &amp; Members</span>
            </button>
          </div>

          <div className="h-px bg-slate-200 dark:bg-slate-800 my-1 mx-2" />

          <div className="p-1.5 space-y-1">
            <div className="px-3 py-1 text-[11px] font-semibold text-slate-400">
              All workspaces
            </div>

            {workspaces.map((ws) => {
              const isActive = ws.id === activeWorkspaceId;
              return (
                <button
                  type="button"
                  key={ws.id}
                  onClick={() => {
                    setActiveWorkspace(ws.id);
                    setIsOpen(false);
                  }}
                  className={`w-full flex items-center justify-between px-3 py-2 rounded-xl transition ${
                    isActive
                      ? 'bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 font-semibold'
                      : 'hover:bg-slate-100 dark:hover:bg-slate-800/80 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  <div className="flex items-center space-x-2.5 min-w-0">
                    <div className={`w-2.5 h-2.5 rounded-full ${ws.color || 'bg-emerald-500'}`} />
                    <span className="truncate">{ws.name}</span>
                  </div>
                  {isActive && <Check size={14} className="text-emerald-600 dark:text-emerald-400 shrink-0" />}
                </button>
              );
            })}

            {teamWorkspaces.length > 0 && (
              <>
                <div className="px-3 pt-2 pb-1 text-[11px] font-semibold text-slate-400">
                  Team workspaces
                </div>
                {teamWorkspaces.map((tw) => (
                  <button
                    type="button"
                    key={tw.id}
                    onClick={() => {
                      onNavigate('workspaces');
                      setIsOpen(false);
                    }}
                    className="w-full flex items-center justify-between px-3 py-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/80 text-slate-700 dark:text-slate-300 transition"
                  >
                    <div className="flex items-center space-x-2.5 min-w-0">
                      <Users size={13} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <span className="truncate">{tw.name}</span>
                    </div>
                    <span className="text-[10px] font-semibold text-slate-400 uppercase shrink-0">
                      {tw.userRole || 'MEMBER'}
                    </span>
                  </button>
                ))}
              </>
            )}

            {isAddingWorkspace ? (
              <form onSubmit={handleCreateWorkspace} className="p-2 space-y-2">
                <input
                  type="text"
                  placeholder="Workspace name..."
                  value={newWsName}
                  onChange={(e) => setNewWsName(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-xs focus:outline-none focus:border-emerald-500 text-slate-900 dark:text-white"
                />
                <button
                  type="submit"
                  className="w-full py-1 bg-emerald-600 text-white rounded-lg font-semibold hover:bg-emerald-500 transition text-[11px]"
                >
                  Save
                </button>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => setIsAddingWorkspace(true)}
                className="w-full flex items-center space-x-2.5 px-3 py-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800/80 text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 transition"
              >
                <Plus size={14} />
                <span>Add workspace</span>
              </button>
            )}
          </div>

          <div className="h-px bg-slate-200 dark:bg-slate-800 my-1 mx-2" />

          <div className="p-1.5">
            {isUserSignedIn ? (
              <div className="space-y-1">
                <button
                  type="button"
                  onClick={() => {
                    openAccountModal();
                    setIsOpen(false);
                  }}
                  className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300 font-medium transition"
                >
                  <Users size={15} className="text-slate-400 shrink-0" />
                  <span>Switch Account / Manage</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await accountLogout();
                    await logout();
                    setIsOpen(false);
                  }}
                  className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl hover:bg-rose-50 dark:hover:bg-rose-500/10 text-rose-600 dark:text-rose-400 font-medium transition"
                >
                  <LogOut size={15} className="shrink-0" />
                  <span>Sign Out</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  openAccountModal();
                  setIsOpen(false);
                }}
                className="w-full flex items-center space-x-2.5 px-3 py-2 rounded-xl hover:bg-emerald-50 dark:hover:bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 font-medium transition"
              >
                <ShieldCheck size={15} className="shrink-0" />
                <span>Sign In / Free Trial</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
