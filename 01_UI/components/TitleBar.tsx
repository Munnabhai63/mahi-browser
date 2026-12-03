import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Gift, Sparkles, UserPlus, Users } from 'lucide-react';
import { useAccountStore } from '../stores/useAccountStore.js';
import { useReviewRewardStore } from '../stores/useReviewRewardStore.js';
import { useToastStore } from '../stores/useToastStore.js';
import { useUiStore } from '../stores/useUiStore.js';
import { BrandLogo } from './BrandLogo.js';
import type { NavigationPage } from './Sidebar.js';

export interface TitleBarProps {
  currentPage: NavigationPage;
  onNavigate: (page: NavigationPage) => void;
}

const PAGE_SECTION_LABELS: Record<NavigationPage, string> = {
  dashboard: 'Dashboard',
  profiles: 'All profiles',
  'cloud-phone': 'Mobile Profiles (Android)',
  proxies: 'Proxies',
  workspaces: 'Workspaces & Team',
  automation: 'Automation & API',
  'workflow-builder': 'Workflow Builder',
  diagnostics: 'Diagnostics',
  captcha: 'Captcha Solver',
  'mobile-rotator': 'Mobile IP Rotator',
  extensions: 'Extensions',
  cookies: 'Cookies',
  history: 'History',
  logs: 'Activity Logs',
  'trash-bin': 'Trash Bin',
  'browser-environment': 'Environment',
  'create-profile': 'Create Profile',
  'profile-settings': 'Profile Settings',
  import: 'Import Profile',
  export: 'Export Profile',
  settings: 'Settings',
  help: 'Help & Support',
};

export function resolveCurrentSectionLabel(
  currentPage: NavigationPage,
  activeProfileFolderTab: string
): string {
  if (currentPage === 'profiles') {
    if (!activeProfileFolderTab || activeProfileFolderTab === 'ALL') return 'All profiles';
    if (activeProfileFolderTab === 'ANDROID_MOBILE') return 'Mobile Profiles (Android)';
    if (activeProfileFolderTab === 'CLOUD_SYNC') return 'Cloud Sync';
    if (activeProfileFolderTab === 'STARTER_TEMPLATES') return 'Templates';
    return activeProfileFolderTab;
  }
  return PAGE_SECTION_LABELS[currentPage] || 'All profiles';
}

export const TitleBar: React.FC<TitleBarProps> = ({ currentPage, onNavigate }) => {
  const workspaces = useAccountStore((s) => s.workspaces);
  const activeWorkspaceId = useAccountStore((s) => s.activeWorkspaceId);
  const openAccountModal = useAccountStore((s) => s.openAccountModal);
  const activeProfileFolderTab = useUiStore((s) => s.activeProfileFolderTab);
  const requestWorkspacesInvite = useUiStore((s) => s.requestWorkspacesInvite);
  const openReviewCard = useReviewRewardStore((s) => s.openCard);
  const claimStatus = useReviewRewardStore((s) => s.claimStatus);
  const { showToast } = useToastStore();

  const [isInviteOpen, setIsInviteOpen] = useState(false);
  const inviteMenuRef = useRef<HTMLDivElement>(null);

  const activeWs = workspaces.find((w) => w.id === activeWorkspaceId) || workspaces[0];
  const workspaceName = activeWs?.name || 'My Workspace';
  const sectionLabel = resolveCurrentSectionLabel(currentPage, activeProfileFolderTab);

  const isDesktop = typeof window !== 'undefined' && Boolean(window.mahiAPI?.isDesktop);
  const isMac =
    typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent || '');

  useEffect(() => {
    if (!isInviteOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (inviteMenuRef.current && !inviteMenuRef.current.contains(e.target as Node)) {
        setIsInviteOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsInviteOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isInviteOpen]);

  const handleInviteTeam = () => {
    setIsInviteOpen(false);
    requestWorkspacesInvite();
    onNavigate('workspaces');
  };

  const handleOpenReward = () => {
    setIsInviteOpen(false);
    if (claimStatus === 'APPROVED') {
      showToast({
        type: 'success',
        title: 'Bonus Already Credited',
        message: 'Your MAHI Browser reward credit has already been applied to this account.',
      });
      return;
    }
    openReviewCard(1);
  };

  const handleOpenPlans = () => {
    setIsInviteOpen(false);
    openAccountModal('mahi_growth');
  };

  return (
    <header
      className={`h-9 bg-white dark:bg-slate-900 border-b border-slate-200/80 dark:border-slate-800 grid grid-cols-[1fr_auto_1fr] items-center select-none shrink-0 z-40 app-region-drag ${
        isDesktop ? (isMac ? 'pl-20 pr-3' : 'pl-3 pr-[142px]') : 'px-3'
      }`}
    >
      {/* Left Brand Mark */}
      <div className="flex items-center gap-2 min-w-0">
        <BrandLogo variant="mark" size={18} className="shrink-0" />
        <span className="text-[0.6875rem] font-semibold tracking-tight text-slate-500 dark:text-slate-400 truncate">
          MAHI BROWSER
        </span>
      </div>

      {/* Center Dynamic Breadcrumb */}
      <nav
        aria-label="Workspace breadcrumb"
        className="flex items-center gap-1.5 text-xs app-region-no-drag min-w-0 max-w-[44vw]"
      >
        <button
          type="button"
          onClick={() => onNavigate('profiles')}
          title="Go to workspace profiles"
          className="text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 truncate transition-colors"
        >
          {workspaceName}
        </button>
        <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
        <button
          type="button"
          onClick={() => onNavigate(currentPage)}
          className="font-medium text-slate-800 dark:text-slate-100 hover:text-emerald-600 dark:hover:text-emerald-400 truncate transition-colors"
        >
          {sectionLabel}
        </button>
      </nav>

      {/* Right Referral / Invite Pill (just left of native window controls) */}
      <div className="flex items-center justify-end relative app-region-no-drag" ref={inviteMenuRef}>
        <button
          type="button"
          onClick={() => setIsInviteOpen((prev) => !prev)}
          title="Invite team members or claim bonus credits"
          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[0.722rem] font-medium bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200/80 dark:bg-sky-950/60 dark:hover:bg-sky-900/70 dark:text-sky-300 dark:border-sky-800 transition-colors whitespace-nowrap"
        >
          <Users className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
          <span>Invite &amp; Earn</span>
        </button>

        {isInviteOpen && (
          <div className="absolute right-0 top-full mt-1.5 w-64 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl z-50 p-1.5 text-xs">
            <div className="px-2.5 py-1.5 border-b border-slate-100 dark:border-slate-800 mb-1">
              <div className="font-semibold text-slate-900 dark:text-slate-100">
                Collaborate &amp; Earn Bonus
              </div>
              <div className="text-[0.6875rem] text-slate-500 dark:text-slate-400">
                Invite team seats or unlock free account credit.
              </div>
            </div>

            <button
              type="button"
              onClick={handleInviteTeam}
              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-left transition-colors"
            >
              <UserPlus className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0" />
              <div className="min-w-0">
                <div className="font-medium">Invite Team Members</div>
                <div className="text-[0.625rem] text-slate-400 truncate">
                  Open Workspaces &amp; send invite links
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={handleOpenReward}
              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 text-left transition-colors"
            >
              <Gift className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <div className="min-w-0">
                <div className="font-medium">Earn Free Bonus Credit</div>
                <div className="text-[0.625rem] text-slate-400 truncate">
                  Claim +5 profiles or +7 free days
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={handleOpenPlans}
              className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-left transition-colors"
            >
              <Sparkles className="w-4 h-4 text-amber-500 shrink-0" />
              <div className="min-w-0">
                <div className="font-medium">Upgrade Workspace Plan</div>
                <div className="text-[0.625rem] text-slate-400 truncate">
                  Starter, Growth &amp; Ultimate tiers
                </div>
              </div>
            </button>
          </div>
        )}
      </div>
    </header>
  );
};
