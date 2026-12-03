import type React from 'react';
import { useState, useEffect, useRef } from 'react';
import {
  Layers,
  Shield,
  Puzzle,
  PlaySquare,
  Settings,
  ScrollText,
  HelpCircle,
  Lock,
  Globe2,
  Sliders,
  Smartphone,
  Trash2,
  Activity,
  Bot,
  Users,
  Plus,
  ChevronDown,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
  Wrench,
  Sparkles,
  FolderPlus,
  Clock,
  Megaphone,
  UserPlus,
} from 'lucide-react';
import { useProfileStore } from '../stores/useProfileStore.js';
import { useSettingsStore } from '../stores/useSettingsStore.js';
import { useAccountStore } from '../stores/useAccountStore.js';
import { useLicenseStore } from '../stores/useLicenseStore.js';
import { useReviewRewardStore } from '../stores/useReviewRewardStore.js';
import { useToastStore } from '../stores/useToastStore.js';
import { useUiStore } from '../stores/useUiStore.js';
import { AccountDropdown } from './AccountDropdown.js';
import { resolveTrialDaysRemaining } from './TrialUpgradeBanner.js';
import { UpgradeModal, type UpgradePlanRequirement } from './UpgradeModal.js';
import { getLivePlanPresentation } from './account/account-plan-config.js';
import { DEFAULT_PUBLIC_PLAN_SPECS } from '../../10_CONFIG/shared/plans.js';
import {
  ANDROID_DEVICE_PRESETS,
  type AndroidPresetKey,
  buildAndroidPresetCreateDto,
} from '../utils/android-presets.js';

export type NavigationPage =
  | 'dashboard'
  | 'profiles'
  | 'cloud-phone'
  | 'diagnostics'
  | 'workspaces'
  | 'captcha'
  | 'trash-bin'
  | 'create-profile'
  | 'profile-settings'
  | 'browser-environment'
  | 'mobile-rotator'
  | 'proxies'
  | 'cookies'
  | 'history'
  | 'extensions'
  | 'automation'
  | 'workflow-builder'
  | 'import'
  | 'export'
  | 'settings'
  | 'logs'
  | 'help';

interface SidebarProps {
  currentPage: NavigationPage;
  onNavigate: (page: NavigationPage) => void;
}

interface SidebarNavItem {
  id: NavigationPage;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
  locked?: boolean;
  requiredPlan?: UpgradePlanRequirement;
  description?: string;
}

const TOOL_PAGE_IDS: ReadonlySet<NavigationPage> = new Set([
  'diagnostics',
  'captcha',
  'mobile-rotator',
  'extensions',
  'cookies',
  'history',
  'logs',
  'trash-bin',
  'browser-environment',
]);

export const Sidebar: React.FC<SidebarProps> = ({ currentPage, onNavigate }) => {
  const profiles = useProfileStore((state) => state.profiles);
  const createProfile = useProfileStore((state) => state.createProfile);
  const fetchProfiles = useProfileStore((state) => state.fetchProfiles);
  const trashProfiles = useProfileStore((state) => state.trashProfiles);
  const runningCount = profiles.filter((p) => p.status === 'RUNNING' || p.status === 'STARTING').length;
  const { settings, lockApp } = useSettingsStore();
  const { hasCapability, planLimits, currentUser, trialStatus, openAccountModal } = useAccountStore();
  const currentLicenseStatus = useLicenseStore((state) => state.currentLicenseStatus);
  const openSupportModal = useReviewRewardStore((state) => state.openSupportModal);
  const { showToast } = useToastStore();

  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const toggleSidebarCollapsed = useUiStore((s) => s.toggleSidebarCollapsed);
  const setSidebarCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const requestProfileModal = useUiStore((s) => s.requestProfileModal);
  const requestWorkspacesInvite = useUiStore((s) => s.requestWorkspacesInvite);
  const setPreferredWizardOs = useUiStore((s) => s.setPreferredWizardOs);

  const [isAddMenuOpen, setIsAddMenuOpen] = useState(false);
  const [isDeployingAndroidPreset, setIsDeployingAndroidPreset] = useState(false);
  const [isToolsOpen, setIsToolsOpen] = useState(() => TOOL_PAGE_IDS.has(currentPage));
  const [lockedModalData, setLockedModalData] = useState<{
    featureTitle: string;
    featureDescription: string;
    requiredPlan: UpgradePlanRequirement;
  } | null>(null);

  const addMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (TOOL_PAGE_IDS.has(currentPage)) {
      setIsToolsOpen(true);
    }
  }, [currentPage]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (addMenuRef.current && !addMenuRef.current.contains(e.target as Node)) {
        setIsAddMenuOpen(false);
      }
    };
    if (isAddMenuOpen) {
      document.addEventListener('mousedown', handleOutside);
    }
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isAddMenuOpen]);

  const isTeamLocked = !hasCapability('workspace.team');
  const isAutomationLocked = !hasCapability('automation.rpa');

  const isLicensePro = Boolean(currentLicenseStatus?.isValid && currentLicenseStatus?.status === 'ACTIVE');
  const planPresentation = getLivePlanPresentation({
    plan: planLimits?.plan,
    fallbackPlanName: currentUser?.planName,
    tier: planLimits?.tier,
    isPro: planLimits?.isPro,
    isLicensePro,
  });

  const activeProfilesCount = profiles.filter((p) => p.deletedAt === null || !p.deletedAt).length;
  const maxProfiles = planLimits?.maxProfiles || currentUser?.maxProfiles || (planPresentation.isPro ? 100 : 15);
  const isUnlimitedProfiles = maxProfiles >= 100000 || maxProfiles === -1;
  const remainingDays = resolveTrialDaysRemaining(trialStatus, planLimits?.expiresAt);
  const usagePercent = isUnlimitedProfiles
    ? Math.min(100, Math.max(8, activeProfilesCount))
    : Math.min(100, Math.max(activeProfilesCount > 0 ? 6 : 0, Math.round((activeProfilesCount / Math.max(1, maxProfiles)) * 100)));

  const coreNavItems: SidebarNavItem[] = [
    {
      id: 'profiles' as NavigationPage,
      label: 'All profiles',
      icon: Layers,
      badge: runningCount > 0 ? `${runningCount}` : undefined,
    },
    {
      id: 'cloud-phone' as NavigationPage,
      label: 'Mobile Profiles (Android)',
      icon: Smartphone,
    },
    {
      id: 'proxies' as NavigationPage,
      label: 'Proxies',
      icon: Shield,
      badge: 'Catalog / Add',
    },
    {
      id: 'workspaces' as NavigationPage,
      label: 'Workspaces & Team',
      icon: Users,
      badge: isTeamLocked ? DEFAULT_PUBLIC_PLAN_SPECS.mahi_ultimate.name : undefined,
      locked: isTeamLocked,
      requiredPlan: 'mahi_ultimate',
      description: 'Collaborate with team members, share isolated profiles, and enforce organization-wide role-based access control.',
    },
    {
      id: 'automation' as NavigationPage,
      label: 'Automation & API',
      icon: PlaySquare,
      badge: isAutomationLocked ? DEFAULT_PUBLIC_PLAN_SPECS.mahi_growth.name : undefined,
      locked: isAutomationLocked,
      requiredPlan: 'mahi_growth',
      description: 'Build and run automated RPA workflows, schedule repetitive tasks, and warm cookies across browser profiles.',
    },
  ];

  const toolsItems: SidebarNavItem[] = [
    { id: 'diagnostics' as NavigationPage, label: 'Diagnostics', icon: Activity },
    { id: 'captcha' as NavigationPage, label: 'Captcha Solver', icon: Bot },
    { id: 'mobile-rotator' as NavigationPage, label: 'Mobile IP Rotator', icon: Smartphone },
    { id: 'extensions' as NavigationPage, label: 'Extensions', icon: Puzzle },
    { id: 'cookies' as NavigationPage, label: 'Cookies', icon: Globe2 },
    { id: 'history' as NavigationPage, label: 'History', icon: Clock },
    { id: 'logs' as NavigationPage, label: 'Activity Logs', icon: ScrollText },
    {
      id: 'trash-bin' as NavigationPage,
      label: 'Trash Bin',
      icon: Trash2,
      badge: trashProfiles.length > 0 ? `${trashProfiles.length}` : undefined,
    },
    { id: 'browser-environment' as NavigationPage, label: 'Environment', icon: Sliders },
  ];

  const isAndroidView = currentPage === 'cloud-phone';

  const handleOpenQuickCreate = () => {
    setIsAddMenuOpen(false);
    requestProfileModal('quick-create');
    onNavigate('profiles');
  };

  const handleOpenCustomAndroidProfile = () => {
    setIsAddMenuOpen(false);
    setPreferredWizardOs('android');
    onNavigate('create-profile');
  };

  const handleDeployAndroidPreset = async (deviceModel: AndroidPresetKey) => {
    if (isDeployingAndroidPreset) return;
    setIsDeployingAndroidPreset(true);
    setIsAddMenuOpen(false);
    try {
      const dto = buildAndroidPresetCreateDto(deviceModel);
      const created = await createProfile(dto);
      if (created) {
        showToast({
          type: 'success',
          title: 'Android Device Created',
          message: `Created "${created.name}".`,
        });
        await fetchProfiles({ silent: true });
      }
    } catch (err: unknown) {
      showToast({
        type: 'error',
        title: 'Creation Failed',
        message: err instanceof Error ? err.message : 'Could not deploy Android preset',
      });
    } finally {
      setIsDeployingAndroidPreset(false);
    }
  };

  const handleOpenBulkCreate = () => {
    setIsAddMenuOpen(false);
    requestProfileModal('bulk-create');
    onNavigate('profiles');
  };

  const handleNavClick = (item: SidebarNavItem) => {
    if (item.locked) {
      setLockedModalData({
        featureTitle: item.label,
        featureDescription: item.description || '',
        requiredPlan: item.requiredPlan || 'mahi_growth',
      });
      return;
    }
    onNavigate(item.id);
  };

  return (
    <aside
      className={`${
        sidebarCollapsed ? 'w-[72px]' : 'w-[262px]'
      } bg-[#F8FAFC] dark:bg-slate-900 text-slate-700 dark:text-slate-300 flex flex-col h-full border-r border-slate-200/90 dark:border-slate-800 select-none flex-shrink-0 transition-all duration-200`}
    >
      {/* Top Strip: Collapse Toggle + Full-Width Workspace Switcher */}
      <div className="border-b border-slate-200/70 dark:border-slate-800/80">
        <div className={`px-2.5 pt-2 pb-0.5 flex items-center ${sidebarCollapsed ? 'justify-center' : 'justify-between'}`}>
          <button
            type="button"
            onClick={toggleSidebarCollapsed}
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="p-1 rounded-md text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors shrink-0"
          >
            {sidebarCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>
          {!sidebarCollapsed && (
            <span className="text-[0.625rem] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500 select-none">
              Workspace
            </span>
          )}
        </div>

        <div className="px-2 pb-2">
          <AccountDropdown onNavigate={onNavigate} collapsed={sidebarCollapsed} />
        </div>
      </div>

      {/* Primary Green Split Button: Contextual (+ Add profile / + Add Android Profile) */}
      <div className="px-2.5 pt-3 pb-2 relative" ref={addMenuRef}>
        {sidebarCollapsed ? (
          <button
            type="button"
            onClick={isAndroidView ? handleOpenCustomAndroidProfile : handleOpenQuickCreate}
            title={isAndroidView ? 'Add Android Profile' : 'Add profile (Quick Create)'}
            className="w-full h-10 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white flex items-center justify-center shadow-sm shadow-emerald-600/20 transition-all active:scale-95"
          >
            <Plus className="w-4 h-4" />
          </button>
        ) : (
          <div className="flex w-full rounded-md overflow-hidden shadow-sm shadow-emerald-600/15 bg-emerald-600">
            <button
              type="button"
              onClick={isAndroidView ? handleOpenCustomAndroidProfile : handleOpenQuickCreate}
              className="flex-1 px-3 py-2 text-[0.778rem] font-semibold text-white hover:bg-emerald-500 transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span>{isAndroidView ? 'Add Android Profile' : 'Add profile'}</span>
            </button>
            <button
              type="button"
              onClick={() => setIsAddMenuOpen((prev) => !prev)}
              aria-label={isAndroidView ? 'More Android preset options' : 'More profile creation options'}
              title={isAndroidView ? 'Quick deploy Android presets' : 'More profile creation options'}
              className="px-2 py-2 text-white/90 hover:text-white hover:bg-emerald-500 border-l border-emerald-500/60 transition-colors flex items-center justify-center"
            >
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isAddMenuOpen ? 'rotate-180' : ''}`} />
            </button>
          </div>
        )}

        {isAddMenuOpen && !sidebarCollapsed && (
          <div className="absolute left-2.5 right-2.5 top-full mt-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-lg z-40 py-1 text-xs animate-in fade-in zoom-in-95 duration-100">
            {isAndroidView ? (
              ANDROID_DEVICE_PRESETS.map((preset) => (
                <button
                  type="button"
                  key={preset.key}
                  disabled={isDeployingAndroidPreset}
                  onClick={() => void handleDeployAndroidPreset(preset.key)}
                  className="w-full px-3 py-2 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 font-medium disabled:opacity-50"
                >
                  <Smartphone className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span className="truncate">{preset.deployMenuLabel}</span>
                </button>
              ))
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddMenuOpen(false);
                    onNavigate('create-profile');
                  }}
                  className="w-full px-3 py-2 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 font-medium"
                >
                  <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Full Fingerprint Wizard</span>
                </button>
                <button
                  type="button"
                  onClick={handleOpenBulkCreate}
                  className="w-full px-3 py-2 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 font-medium"
                >
                  <Layers className="w-3.5 h-3.5 text-teal-600" />
                  <span>Bulk Create</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsAddMenuOpen(false);
                    onNavigate('import');
                  }}
                  className="w-full px-3 py-2 text-left text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2 font-medium"
                >
                  <FolderPlus className="w-3.5 h-3.5 text-slate-500" />
                  <span>Import Archive</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Core Daily Navigation + Collapsible Tools */}
      <nav className="flex-1 overflow-y-auto px-2.5 py-1.5 space-y-0.5 custom-scrollbar">
        {coreNavItems.map((item) => {
          const Icon = item.icon;
          const isActive =
            currentPage === item.id ||
            (item.id === 'profiles' &&
              (currentPage === 'create-profile' ||
                currentPage === 'profile-settings' ||
                currentPage === 'import' ||
                currentPage === 'export' ||
                currentPage === 'dashboard')) ||
            (item.id === 'automation' && currentPage === 'workflow-builder');

          return (
            <button
              type="button"
              key={item.id}
              onClick={() => handleNavClick(item)}
              title={sidebarCollapsed ? item.label : undefined}
              className={`w-full flex items-center ${
                sidebarCollapsed ? 'justify-center px-2 py-2' : 'justify-between px-2.5 py-2'
              } rounded-lg text-[0.778rem] font-medium transition-colors ${
                isActive
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 font-semibold'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    isActive ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'
                  }`}
                />
                {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
              </div>

              {!sidebarCollapsed && item.badge && (
                <span
                  className={`text-[0.625rem] font-semibold px-1.5 py-0.5 rounded-md flex items-center gap-1 shrink-0 ${
                    item.locked
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-700'
                      : isActive
                        ? 'bg-emerald-100 dark:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                  }`}
                >
                  {item.locked && <Lock className="w-2.5 h-2.5 text-amber-500" />}
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}

        {/* Collapsible Tools Group */}
        <div className="pt-2">
          <button
            type="button"
            onClick={() => {
              if (sidebarCollapsed) {
                setSidebarCollapsed(false);
                setIsToolsOpen(true);
              } else {
                setIsToolsOpen((prev) => !prev);
              }
            }}
            title={sidebarCollapsed ? 'Tools' : undefined}
            className={`w-full flex items-center ${
              sidebarCollapsed ? 'justify-center px-2 py-2' : 'justify-between px-2.5 py-1.5'
            } rounded-lg text-xs font-semibold transition-colors ${
              TOOL_PAGE_IDS.has(currentPage)
                ? 'text-emerald-700 dark:text-emerald-300 bg-emerald-50/70 dark:bg-emerald-500/10'
                : 'text-slate-500 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-800/70 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            <div className="flex items-center gap-2.5">
              <Wrench className="w-3.5 h-3.5 shrink-0" />
              {!sidebarCollapsed && <span>Tools</span>}
            </div>
            {!sidebarCollapsed && (
              isToolsOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />
            )}
          </button>

          {!sidebarCollapsed && isToolsOpen && (
            <div className="mt-1 ml-2 pl-2 border-l border-slate-200 dark:border-slate-800 space-y-0.5">
              {toolsItems.map((tool) => {
                const Icon = tool.icon;
                const isActive = currentPage === tool.id;
                return (
                  <button
                    type="button"
                    key={tool.id}
                    onClick={() => handleNavClick(tool)}
                    className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs transition-colors ${
                      isActive
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 font-semibold'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-100'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Icon className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{tool.label}</span>
                    </div>
                    {tool.badge && (
                      <span className="text-[0.625rem] font-semibold px-1.5 py-0.2 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400">
                        {tool.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </nav>

      {/* Bottom Pinned Area: Soft-Blue Plan Card + Feedback / Invite / Settings / Help */}
      <div className="p-2.5 border-t border-slate-200/80 dark:border-slate-800 space-y-2">
        {!sidebarCollapsed && (
          <div className="bg-sky-50/80 dark:bg-sky-950/40 rounded-lg p-3 border border-sky-200/70 dark:border-sky-800/70">
            <div className="flex items-center justify-between gap-2 text-[0.722rem]">
              <span className="font-semibold text-slate-800 dark:text-slate-100 truncate">
                {planPresentation.displayName}
              </span>
              <button
                type="button"
                onClick={() => openAccountModal('mahi_growth')}
                className="text-[0.722rem] font-medium text-sky-600 hover:text-sky-700 dark:text-sky-400 hover:underline shrink-0"
              >
                Upgrade plan
              </button>
            </div>

            <div className="w-full h-1.5 bg-white/90 dark:bg-slate-800 rounded-full mt-2 overflow-hidden border border-sky-100 dark:border-sky-900">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  !isUnlimitedProfiles && activeProfilesCount >= maxProfiles
                    ? 'bg-rose-500'
                    : !isUnlimitedProfiles && activeProfilesCount / Math.max(1, maxProfiles) >= 0.8
                      ? 'bg-amber-400'
                      : 'bg-sky-500'
                }`}
                style={{ width: `${usagePercent}%` }}
              />
            </div>

            <div className="mt-1.5 text-center text-[0.722rem] text-slate-500 dark:text-slate-400 tabular-nums truncate">
              {remainingDays !== null && (planPresentation.currentPlan === 'trial' || trialStatus?.isTrialActive)
                ? `${remainingDays} days left · `
                : remainingDays !== null && planLimits?.expiresAt
                  ? `${remainingDays}d left · `
                  : ''}
              {activeProfilesCount}/{isUnlimitedProfiles ? '∞' : maxProfiles} profiles
            </div>
          </div>
        )}

        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => openSupportModal('Desktop Feedback')}
            title={sidebarCollapsed ? 'Send feedback' : undefined}
            className={`w-full flex items-center ${
              sidebarCollapsed ? 'justify-center px-2 py-1.5' : 'gap-2.5 px-2.5 py-1.5'
            } rounded-lg text-xs font-medium text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-100 transition-colors`}
          >
            <Megaphone className="w-3.5 h-3.5 shrink-0" />
            {!sidebarCollapsed && <span>Send feedback</span>}
          </button>

          <button
            type="button"
            onClick={() => {
              if (isTeamLocked) {
                setLockedModalData({
                  featureTitle: 'Workspaces & Team',
                  featureDescription:
                    'Invite team members, share isolated profiles, and assign granular role permissions.',
                  requiredPlan: 'mahi_ultimate',
                });
                return;
              }
              requestWorkspacesInvite();
              onNavigate('workspaces');
            }}
            title={sidebarCollapsed ? 'Invite members' : undefined}
            className={`w-full flex items-center ${
              sidebarCollapsed ? 'justify-center px-2 py-1.5' : 'gap-2.5 px-2.5 py-1.5'
            } rounded-lg text-xs font-medium ${
              currentPage === 'workspaces'
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 font-semibold'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-100'
            } transition-colors`}
          >
            <UserPlus className="w-3.5 h-3.5 shrink-0" />
            {!sidebarCollapsed && <span>Invite members</span>}
          </button>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              title={sidebarCollapsed ? 'Settings' : undefined}
              className={`flex-1 flex items-center ${
                sidebarCollapsed ? 'justify-center px-2 py-1.5' : 'gap-2.5 px-2.5 py-1.5'
              } rounded-lg text-xs font-medium transition-colors ${
                currentPage === 'settings'
                  ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 font-semibold'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Settings className="w-3.5 h-3.5 shrink-0" />
              {!sidebarCollapsed && <span>Settings</span>}
            </button>

            {!sidebarCollapsed && settings.security.appLockEnabled && (
              <button
                type="button"
                onClick={lockApp}
                title="Lock Application"
                aria-label="Lock Application"
                className="p-1.5 text-slate-400 hover:text-rose-500 hover:bg-slate-200/60 dark:hover:bg-slate-800 rounded-lg transition-colors"
              >
                <Lock className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => onNavigate('help')}
            title={sidebarCollapsed ? 'Help & Support' : undefined}
            className={`w-full flex items-center ${
              sidebarCollapsed ? 'justify-center px-2 py-1.5' : 'gap-2.5 px-2.5 py-1.5'
            } rounded-lg text-xs font-medium transition-colors ${
              currentPage === 'help'
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 font-semibold'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-800/70 hover:text-slate-900 dark:hover:text-slate-100'
            }`}
          >
            <HelpCircle className="w-3.5 h-3.5 shrink-0" />
            {!sidebarCollapsed && <span>Help &amp; Support</span>}
          </button>
        </div>
      </div>

      {lockedModalData && (
        <UpgradeModal
          isOpen={!!lockedModalData}
          onClose={() => setLockedModalData(null)}
          featureTitle={lockedModalData.featureTitle}
          featureDescription={lockedModalData.featureDescription}
          requiredPlan={lockedModalData.requiredPlan}
        />
      )}
    </aside>
  );
};
