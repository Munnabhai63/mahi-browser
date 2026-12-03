import type React from 'react';
import { useState, useEffect, useRef, useCallback, startTransition, Suspense, lazy } from 'react';
import { Sidebar, type NavigationPage } from './components/Sidebar.js';
import { Header } from './components/Header.js';
import { TitleBar } from './components/TitleBar.js';
import { TrialUpgradeBanner } from './components/TrialUpgradeBanner.js';
import { SupportChatWidget } from './components/SupportChatWidget.js';
import { ToastContainer } from './components/ToastContainer.js';
import { AppLockModal } from './components/AppLockModal.js';
import { PageLoadingFallback } from './components/PageFallback.js';
import { useAccountStore } from './stores/useAccountStore.js';

// Lazy-loaded Modals
const CommandPaletteModal = lazy(() =>
  import('./components/CommandPaletteModal.js').then((m) => ({ default: m.CommandPaletteModal }))
);
const SynchronizerModal = lazy(() =>
  import('./components/SynchronizerModal.js').then((m) => ({ default: m.SynchronizerModal }))
);
const WelcomeWizardModal = lazy(() =>
  import('./components/WelcomeWizardModal.js').then((m) => ({ default: m.WelcomeWizardModal }))
);
const UpdateModal = lazy(() =>
  import('./components/UpdateModal.js').then((m) => ({ default: m.UpdateModal }))
);
const EngineDownloadModal = lazy(() =>
  import('./components/EngineDownloadModal.js').then((m) => ({ default: m.EngineDownloadModal }))
);
const AccountModal = lazy(() =>
  import('./components/AccountModal.js').then((m) => ({ default: m.AccountModal }))
);
const TrustpilotReviewCard = lazy(() =>
  import('./components/TrustpilotReviewCard.js').then((m) => ({ default: m.TrustpilotReviewCard }))
);
const SupportFeedbackModal = lazy(() =>
  import('./components/SupportFeedbackModal.js').then((m) => ({ default: m.SupportFeedbackModal }))
);

// Lazy-loaded Pages
const Dashboard = lazy(() => import('./pages/Dashboard.js').then((m) => ({ default: m.Dashboard })));
const ProfilesList = lazy(() => import('./pages/ProfilesList.js').then((m) => ({ default: m.ProfilesList })));
const TrashBin = lazy(() => import('./pages/TrashBin.js').then((m) => ({ default: m.TrashBin })));
const CreateProfileWizard = lazy(() =>
  import('./pages/CreateProfileWizard.js').then((m) => ({ default: m.CreateProfileWizard }))
);
const ProfileSettingsPage = lazy(() =>
  import('./pages/ProfileSettings.js').then((m) => ({ default: m.ProfileSettingsPage }))
);
const BrowserEnvironmentPage = lazy(() =>
  import('./pages/BrowserEnvironment.js').then((m) => ({ default: m.BrowserEnvironmentPage }))
);
const ProxyManagerPage = lazy(() =>
  import('./pages/ProxyManager.js').then((m) => ({ default: m.ProxyManagerPage }))
);
const CookieManagerPage = lazy(() =>
  import('./pages/CookieManager.js').then((m) => ({ default: m.CookieManagerPage }))
);
const HistoryManagerPage = lazy(() =>
  import('./pages/HistoryManager.js').then((m) => ({ default: m.HistoryManagerPage }))
);
const ExtensionManagerPage = lazy(() =>
  import('./pages/ExtensionManager.js').then((m) => ({ default: m.ExtensionManagerPage }))
);
const AutomationListPage = lazy(() =>
  import('./pages/AutomationList.js').then((m) => ({ default: m.AutomationListPage }))
);
const WorkflowBuilderPage = lazy(() =>
  import('./pages/WorkflowBuilder.js').then((m) => ({ default: m.WorkflowBuilderPage }))
);
const Diagnostics = lazy(() => import('./pages/Diagnostics.js').then((m) => ({ default: m.Diagnostics })));
const CaptchaSettings = lazy(() =>
  import('./pages/CaptchaSettings.js').then((m) => ({ default: m.CaptchaSettings }))
);
const WorkspacesPage = lazy(() => import('./pages/Workspaces.js').then((m) => ({ default: m.WorkspacesPage })));
const ImportProfilePage = lazy(() =>
  import('./pages/ImportProfileModal.js').then((m) => ({ default: m.ImportProfilePage }))
);
const ExportProfilePage = lazy(() =>
  import('./pages/ExportProfileModal.js').then((m) => ({ default: m.ExportProfilePage }))
);
const AppSettingsPage = lazy(() => import('./pages/AppSettings.js').then((m) => ({ default: m.AppSettingsPage })));
const ActivityLogsPage = lazy(() =>
  import('./pages/ActivityLogs.js').then((m) => ({ default: m.ActivityLogsPage }))
);
const MobileRotator = lazy(() => import('./pages/MobileRotator.js').then((m) => ({ default: m.MobileRotator })));
const CloudPhoneManager = lazy(() =>
  import('./pages/CloudPhoneManager.js').then((m) => ({ default: m.CloudPhoneManager }))
);
const HelpAboutPage = lazy(() => import('./pages/HelpAbout.js').then((m) => ({ default: m.HelpAboutPage })));




import { useProfileStore } from './stores/useProfileStore.js';
import { useLogStore } from './stores/useLogStore.js';
import { useSettingsStore } from './stores/useSettingsStore.js';
import { useToastStore } from './stores/useToastStore.js';
import { useReviewRewardStore } from './stores/useReviewRewardStore.js';

export const App: React.FC = () => {
  const [currentPage, setCurrentPage] = useState<NavigationPage>('profiles');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const lastAuthIdentityRef = useRef<string | undefined>(undefined);
  const pendingWorkspaceInviteRef = useRef<string | null>(null);
  const processingWorkspaceInviteRef = useRef<boolean>(false);

  const fetchProfiles = useProfileStore((state) => state.fetchProfiles);
  const handleStatusChange = useProfileStore((state) => state.handleStatusChange);
  const fetchLogs = useLogStore((state) => state.fetchLogs);
  const addLog = useLogStore((state) => state.addLog);
  const fetchSettings = useSettingsStore((state) => state.fetchSettings);

  const currentUser = useAccountStore((state) => state.currentUser);
  const commercialUser = useAccountStore((state) => state.commercialUser);
  const accountSession = useAccountStore((state) => state.accountSession);
  const isAccountModalOpen = useAccountStore((state) => state.isAccountModalOpen);
  const closeAccountModal = useAccountStore((state) => state.closeAccountModal);

  useEffect(() => {
    void useReviewRewardStore.getState().initialize({
      accountCreatedAt: commercialUser?.createdAt,
      sessionSavedAt: accountSession?.saved_at,
    });
  }, [accountSession?.saved_at, commercialUser?.createdAt]);

  const handleNavigate = useCallback((page: NavigationPage) => {
    startTransition(() => {
      setCurrentPage(page);
    });
  }, []);

  const processWorkspaceInviteToken = useCallback(async (rawToken: string) => {
    const token = rawToken.trim();
    if (!token || processingWorkspaceInviteRef.current || !window.mahiAPI?.teamWorkspaceAcceptInvitation) {
      return;
    }

    const session =
      useAccountStore.getState().accountSession ||
      (await window.mahiAPI.accountGetSession?.().catch(() => null));
    if (!session?.token) {
      pendingWorkspaceInviteRef.current = token;
      useToastStore.getState().showToast({
        type: 'info',
        title: 'Workspace Invite Received',
        message: 'Sign in to your MAHI account to join this team workspace.',
      });
      useAccountStore.getState().openAccountModal();
      return;
    }

    processingWorkspaceInviteRef.current = true;
    try {
      const result = await window.mahiAPI.teamWorkspaceAcceptInvitation(token);
      pendingWorkspaceInviteRef.current = null;
      if (result?.success) {
        useToastStore.getState().showToast({
          type: 'success',
          title: 'Joined Team Workspace',
          message: `You now have ${result.role || 'MEMBER'} access to the workspace.`,
        });
        await useAccountStore.getState().fetchPlanLimits({ force: true }).catch(() => undefined);
        handleNavigate('workspaces');
      }
    } catch (err: unknown) {
      pendingWorkspaceInviteRef.current = null;
      useToastStore.getState().showToast({
        type: 'error',
        title: 'Workspace Invite Error',
        message: err instanceof Error ? err.message : 'Could not accept workspace invitation.',
      });
    } finally {
      processingWorkspaceInviteRef.current = false;
    }
  }, [handleNavigate]);

  useEffect(() => {
    // 1. Immediately restore desktop account session and plan limits from persistent storage
    useAccountStore.getState().fetchPlanLimits().then(() => {
      const state = useAccountStore.getState();
      const hasSession = Boolean(state.accountSession?.token || state.currentUser);
      const firstLaunchHandled = localStorage.getItem('mahi_first_launch_seen');
      if (!hasSession && !firstLaunchHandled) {
        localStorage.setItem('mahi_first_launch_seen', 'true');
        useAccountStore.getState().openAccountModal();
      }
    }).catch((err) => {
      console.warn('[App] Entitlements evaluation notice:', err);
    });

    // Attempt auto-login if saved license exists
    useAccountStore.getState().commercialLogin('AUTO', 'LICENSE_MODE').catch((err) => {
      console.debug('[App] Auto commercial login notice:', err);
    });

    // Initial data load for all users (Free and Pro)
    fetchProfiles();
    fetchLogs();
    fetchSettings();

    // Listen to real-time events from main process
    if (window.mahiAPI) {
      const unsubStatus = window.mahiAPI.onProfileStatusChanged((data) => {
        handleStatusChange(data);
      });

      const unsubLogs = window.mahiAPI.onActivityLogAdded((log) => {
        addLog(log);
      });

      const unsubToast = window.mahiAPI.onToastShow?.((data) => {
        useToastStore.getState().showToast(data);
      });

      const unsubTimezoneMismatch = window.mahiAPI.onProfileTimezoneMismatch?.((data) => {
        useToastStore.getState().showToast({
          type: 'warning',
          title: 'Timezone Mismatch Detected',
          message: `Profile "${data.profileName}" uses ${data.profileTimezone}, but proxy exit is ${data.proxyTimezone}.`,
          duration: 10000,
          action: {
            label: 'Sync Timezone',
            onClick: () => {
              const matchedProfile = useProfileStore.getState().profiles.find((p) => p.id === data.profileId);
              useProfileStore.getState().updateProfile(data.profileId, {
                settings: {
                  locale: {
                    timezone: data.proxyTimezone,
                    language: data.suggestedLanguage || matchedProfile?.settings?.locale?.language || 'en-US',
                    languagesList: data.suggestedLanguagesList || matchedProfile?.settings?.locale?.languagesList || [data.suggestedLanguage || 'en-US'],
                  },
                },
              });
            },
          },
        });
      });

      const unsubAccount = window.mahiAPI.onAccountStatusChanged?.(() => {
        useAccountStore
          .getState()
          .fetchPlanLimits({ force: false, skipServer: true })
          .catch((err) => {
            console.debug('[App] Account limits sync notice:', err);
          });
        fetchProfiles({ silent: true });
      });

      const unsubWorkspaceInvite = window.mahiAPI.onWorkspaceInviteReceived?.((payload) => {
        if (payload?.token) {
          void processWorkspaceInviteToken(payload.token);
        }
      });

      window.mahiAPI.teamWorkspaceConsumePendingInvite?.().then((pendingToken) => {
        if (pendingToken) {
          void processWorkspaceInviteToken(pendingToken);
        }
      }).catch(() => undefined);

      const handleWindowFocus = () => {
        useAccountStore.getState().fetchPlanLimits({ force: false }).catch((err) => {
          console.debug('[App] Focus limits sync notice:', err);
        });
      };
      window.addEventListener('focus', handleWindowFocus);

      return () => {
        unsubStatus();
        unsubLogs();
        unsubToast?.();
        unsubTimezoneMismatch?.();
        unsubAccount?.();
        unsubWorkspaceInvite?.();
        window.removeEventListener('focus', handleWindowFocus);
      };
    }
  }, [addLog, fetchLogs, fetchProfiles, fetchSettings, handleStatusChange, processWorkspaceInviteToken]);

  const authIdentity = `${currentUser?.email ?? ''}|${commercialUser?.id ?? ''}`;

  // When user auth identity changes after mount, refresh profiles silently and auto-accept pending invite
  useEffect(() => {
    if (lastAuthIdentityRef.current === undefined) {
      lastAuthIdentityRef.current = authIdentity;
      return;
    }
    if (lastAuthIdentityRef.current !== authIdentity) {
      lastAuthIdentityRef.current = authIdentity;
      fetchProfiles({ silent: true });
    }
    if (accountSession?.token && pendingWorkspaceInviteRef.current) {
      void processWorkspaceInviteToken(pendingWorkspaceInviteRef.current);
    }
  }, [authIdentity, accountSession?.token, fetchProfiles, processWorkspaceInviteToken]);

  const [isSynchronizerOpen, setIsSynchronizerOpen] = useState(false);

  // Global Keyboard Shortcuts (Ctrl+K, Ctrl+N, Ctrl+,, Ctrl+F)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
        e.preventDefault();
        setIsSearchOpen((prev) => !prev);
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'n') {
        e.preventDefault();
        setCurrentPage('create-profile');
      } else if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        setCurrentPage('settings');
      } else if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault();
        setIsSearchOpen(true);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Fast Profile Launch / Switch via:
  // 1) Hold Space + Number (e.g. Space + 1)
  // 2) Hold Shift + Number (e.g. Shift + 1)
  // 3) Number + Space (e.g. 1 then Space)
  useEffect(() => {
    let digitBuffer = '';
    let bufferTimer: NodeJS.Timeout | null = null;
    let isSpaceDown = false;

    const triggerQuickSwitch = async (profileNum: number) => {
      if (Number.isNaN(profileNum) || profileNum <= 0) return;
      try {
        const res = await window.mahiAPI.quickSwitchProfile(profileNum);
        if (!res.success) {
          useToastStore.getState().showToast({
            type: 'error',
            title: 'Quick Switch',
            message: res.error || `Profile ${profileNum} does not exist.`,
          });
        } else if (res.action === 'FOCUSED') {
          useToastStore.getState().showToast({
            type: 'info',
            title: 'Profile Focused',
            message: `Switched to running "${res.profile?.name || `Profile ${profileNum}`}"`,
          });
        } else if (res.action === 'LAUNCHED') {
          useToastStore.getState().showToast({
            type: 'success',
            title: 'Profile Launched',
            message: `Launched "${res.profile?.name || `Profile ${profileNum}`}"`,
          });
        }
      } catch (err: unknown) {
        useToastStore.getState().showToast({
          type: 'error',
          title: 'Launch Error',
          message: err instanceof Error ? err.message : 'Failed to switch profile',
        });
      }
    };

    const handleQuickSwitchKeyDown = async (e: KeyboardEvent) => {
      // 1. Input Safety: If user is typing in input, textarea, select, or contenteditable, ignore completely
      const activeEl = document.activeElement;
      const tag = activeEl ? (activeEl.tagName || '').toUpperCase() : '';
      const isInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (activeEl as HTMLElement)?.isContentEditable;
      if (isInput) {
        digitBuffer = '';
        return;
      }

      if (e.key === ' ' || e.code === 'Space') {
        isSpaceDown = true;
      }

      // Check if Shift or Space is being held while pressing digit
      const digitMatch = e.code?.match(/^Digit([0-9])$/) || e.code?.match(/^Numpad([0-9])$/);
      if (digitMatch && (isSpaceDown || e.shiftKey)) {
        e.preventDefault();
        const num = parseInt(digitMatch[1], 10);
        if (num > 0) {
          digitBuffer = '';
          await triggerQuickSwitch(num);
          return;
        }
      }

      // 2. Accumulate digits for Number + Space sequence
      if (e.key >= '0' && e.key <= '9') {
        digitBuffer += e.key;
        if (bufferTimer) clearTimeout(bufferTimer);
        bufferTimer = setTimeout(() => {
          digitBuffer = '';
        }, 1200);
        return;
      }

      // 3. Trigger on Space
      if ((e.key === ' ' || e.code === 'Space') && digitBuffer.length > 0) {
        e.preventDefault();
        const profileNum = parseInt(digitBuffer, 10);
        digitBuffer = '';
        if (bufferTimer) clearTimeout(bufferTimer);
        await triggerQuickSwitch(profileNum);
      }
    };

    const handleQuickSwitchKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ' || e.code === 'Space') {
        isSpaceDown = false;
      }
    };

    window.addEventListener('keydown', handleQuickSwitchKeyDown);
    window.addEventListener('keyup', handleQuickSwitchKeyUp);
    return () => {
      window.removeEventListener('keydown', handleQuickSwitchKeyDown);
      window.removeEventListener('keyup', handleQuickSwitchKeyUp);
    };
  }, []);


  return (
    <div className="flex flex-col h-screen w-screen overflow-hidden bg-slate-50 dark:bg-slate-950 font-sans">
      {/* Custom Top Title Bar (Breadcrumb + Invite & Earn Pill) */}
      <TitleBar currentPage={currentPage} onNavigate={handleNavigate} />

      <div className="flex flex-1 min-h-0 overflow-hidden">
      {/* â•â•â• AUTH GATE: shown when user is not logged in. Blocks entire app â•â•â• */}


      {/* App Lock PIN Screen */}
      <AppLockModal />

      {/* Navigation Sidebar */}
      <Sidebar currentPage={currentPage} onNavigate={handleNavigate} />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col h-full min-w-0 overflow-hidden bg-white dark:bg-slate-950">
        {/* Contextual Trial / Free Upgrade Banner */}
        <TrialUpgradeBanner />

        {currentPage !== 'profiles' && currentPage !== 'cloud-phone' && (
          <Header
            currentPage={currentPage}
            onNavigate={handleNavigate}
            onOpenSearch={() => setIsSearchOpen(true)}
          />
        )}

        <main className="flex-1 min-h-0 overflow-hidden bg-white dark:bg-slate-950">
          <Suspense fallback={<PageLoadingFallback />}>
            {currentPage === 'dashboard' && <Dashboard onNavigate={handleNavigate} />}
            {currentPage === 'profiles' && <ProfilesList onNavigate={handleNavigate} />}
            {currentPage === 'diagnostics' && <Diagnostics />}
            {currentPage === 'workspaces' && <WorkspacesPage />}
            {currentPage === 'captcha' && <CaptchaSettings />}
            {currentPage === 'trash-bin' && <TrashBin onNavigate={handleNavigate} />}

            {currentPage === 'create-profile' && <CreateProfileWizard onNavigate={handleNavigate} />}

            {currentPage === 'profile-settings' && <ProfileSettingsPage onNavigate={handleNavigate} />}
            {currentPage === 'browser-environment' && <BrowserEnvironmentPage onNavigate={handleNavigate} />}
            {currentPage === 'mobile-rotator' && <MobileRotator />}
            {currentPage === 'cloud-phone' && <CloudPhoneManager onNavigate={handleNavigate} />}
            {currentPage === 'proxies' && <ProxyManagerPage onNavigate={handleNavigate} />}

            {currentPage === 'cookies' && <CookieManagerPage onNavigate={handleNavigate} />}
            {currentPage === 'history' && <HistoryManagerPage onNavigate={handleNavigate} />}
            {currentPage === 'extensions' && <ExtensionManagerPage onNavigate={handleNavigate} />}
            {currentPage === 'automation' && <AutomationListPage onNavigate={handleNavigate} />}
            {currentPage === 'workflow-builder' && <WorkflowBuilderPage onNavigate={handleNavigate} />}
            {currentPage === 'import' && <ImportProfilePage onNavigate={handleNavigate} />}
            {currentPage === 'export' && <ExportProfilePage onNavigate={handleNavigate} />}
            {currentPage === 'settings' && <AppSettingsPage onNavigate={handleNavigate} />}

            {currentPage === 'logs' && <ActivityLogsPage onNavigate={handleNavigate} />}

            {currentPage === 'help' && <HelpAboutPage onNavigate={handleNavigate} />}
          </Suspense>
        </main>
      </div>
    </div>

      {/* Global Modals & Notifications */}
      <Suspense fallback={null}>
        <WelcomeWizardModal onNavigate={handleNavigate} />
        <UpdateModal />
        <EngineDownloadModal />
        {isSearchOpen && (
          <CommandPaletteModal
            isOpen={isSearchOpen}
            onClose={() => setIsSearchOpen(false)}
            onNavigate={handleNavigate}
            onOpenCreateProfile={() => handleNavigate('create-profile')}
            onOpenSynchronizer={() => setIsSynchronizerOpen(true)}
          />
        )}
        {isSynchronizerOpen && (
          <SynchronizerModal
            isOpen={isSynchronizerOpen}
            onClose={() => setIsSynchronizerOpen(false)}
          />
        )}
        {isAccountModalOpen && (
          <AccountModal
            isOpen={isAccountModalOpen}
            onClose={closeAccountModal}
          />
        )}
        <TrustpilotReviewCard />
        <SupportFeedbackModal />
      </Suspense>
      <SupportChatWidget />
      <ToastContainer />
    </div>
  );
};


