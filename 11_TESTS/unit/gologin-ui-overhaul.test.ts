import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../01_UI/stores/useUiStore.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../01_UI/stores/useUiStore.js')>();
  const bound = Object.assign(
    (selector?: (state: ReturnType<typeof actual.useUiStore.getState>) => unknown) => {
      const state = actual.useUiStore.getState();
      return selector ? selector(state) : state;
    },
    actual.useUiStore
  );
  return { ...actual, useUiStore: bound };
});

vi.mock('../../01_UI/stores/useAccountStore.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../01_UI/stores/useAccountStore.js')>();
  const bound = Object.assign(
    (selector?: (state: ReturnType<typeof actual.useAccountStore.getState>) => unknown) => {
      const state = actual.useAccountStore.getState();
      return selector ? selector(state) : state;
    },
    actual.useAccountStore
  );
  return { ...actual, useAccountStore: bound };
});

import {
  ANDROID_DEVICE_PRESETS,
  buildAndroidPresetCreateDto,
} from '../../01_UI/utils/android-presets.js';
import { getLivePlanPresentation } from '../../01_UI/components/account/account-plan-config.js';
import { Sidebar } from '../../01_UI/components/Sidebar.js';
import { SupportChatWidget } from '../../01_UI/components/SupportChatWidget.js';
import { TitleBar, resolveCurrentSectionLabel } from '../../01_UI/components/TitleBar.js';
import {
  TrialUpgradeBanner,
  resolveTrialDaysRemaining,
} from '../../01_UI/components/TrialUpgradeBanner.js';
import { UpgradeModal } from '../../01_UI/components/UpgradeModal.js';
import { ProfileTable } from '../../01_UI/components/profiles/ProfileTable.js';
import { QuickProfileDrawer } from '../../01_UI/components/profiles/QuickProfileDrawer.js';
import { getDesktopAuthSuccessHtml } from '../../07_BACKEND/commercial/commercial-api-router.js';
import { useAccountStore } from '../../01_UI/stores/useAccountStore.js';
import { DEFAULT_VISIBLE_COLUMNS, useUiStore } from '../../01_UI/stores/useUiStore.js';
import { prepareCleanProfilePreferences } from '../../02_BROWSER/launcher/chromium-args-builder.js';
import { getDefaultProfileSettings } from '../../10_CONFIG/shared/constants/defaults.js';
import type { Profile } from '../../10_CONFIG/shared/types/profile.js';
import type { ProxyItem } from '../../10_CONFIG/shared/types/proxy.js';

const rootDir = path.resolve(__dirname, '../..');

function makeProfile(overrides: Partial<Profile> = {}): Profile {
  const defaults = getDefaultProfileSettings();
  return {
    id: 'prof-test-1',
    name: 'US Meta Ads 01',
    description: '',
    folder: 'General',
    tags: [],
    notes: '',
    status: 'READY',
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    storagePath: path.join(os.tmpdir(), 'mahi-test-profile'),
    settings: defaults,
    pinned: false,
    ...overrides,
  };
}

function makeProxy(overrides: Partial<ProxyItem> = {}): ProxyItem {
  return {
    id: 'px-us-1',
    name: 'US New York Resi',
    protocol: 'socks5',
    host: '203.0.113.10',
    port: 1080,
    countryRegion: 'US',
    countryName: 'United States',
    status: 'CONNECTED',
    latencyMs: 64,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    ...overrides,
  };
}

describe('GoLogin-Grade 4-Layer Desktop UI Overhaul (UI-1..UI-4)', () => {
  afterEach(() => {
    useUiStore.setState({
      sidebarCollapsed: false,
      visibleColumns: { ...DEFAULT_VISIBLE_COLUMNS },
      requestedProfileModal: null,
      quickDrawerProfileId: null,
      activeProfileFolderTab: 'ALL',
      isTrialBannerDismissed: false,
      requestedWorkspacesInvite: false,
      hideMyProxy: false,
      proxySortMode: 'recent-added',
      recentProxyUsedAt: {},
    });
    useAccountStore.setState({
      planLimits: null,
      trialStatus: null,
      currentUser: null,
      accountSession: null,
    });
  });

  it('UI-1: useUiStore manages sidebar collapse, column visibility, modal intents, quick drawer, and proxy preferences', () => {
    const store = useUiStore.getState();
    expect(store.sidebarCollapsed).toBe(false);
    expect(DEFAULT_VISIBLE_COLUMNS).toEqual({
      state: true,
      notes: true,
      proxyType: true,
      proxyLocation: true,
      tags: false,
      lastEdited: false,
    });

    store.toggleSidebarCollapsed();
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);

    store.toggleColumn('tags');
    expect(useUiStore.getState().visibleColumns.tags).toBe(true);
    store.resetColumns();
    expect(useUiStore.getState().visibleColumns.tags).toBe(false);

    store.requestProfileModal('quick-create');
    expect(useUiStore.getState().requestedProfileModal).toBe('quick-create');
    store.clearRequestedProfileModal();
    expect(useUiStore.getState().requestedProfileModal).toBeNull();

    store.openQuickDrawer('prof-test-1');
    expect(useUiStore.getState().quickDrawerProfileId).toBe('prof-test-1');
    store.closeQuickDrawer();
    expect(useUiStore.getState().quickDrawerProfileId).toBeNull();

    store.toggleHideMyProxy();
    expect(useUiStore.getState().hideMyProxy).toBe(true);
    store.setProxySortMode('recent-used');
    expect(useUiStore.getState().proxySortMode).toBe('recent-used');
    store.markProxyUsed('px-us-1');
    expect(useUiStore.getState().recentProxyUsedAt['px-us-1']).toBeGreaterThan(0);
  });

  it('UI-1: getLivePlanPresentation maps plans without emitting legacy BUSINESS badge', () => {
    const ultimate = getLivePlanPresentation({ plan: 'mahi_ultimate', isPro: true });
    expect(ultimate.badgeLabel).toBe('ULTIMATE');
    expect(ultimate.badgeLabel).not.toBe('BUSINESS');

    const legacyBiz = getLivePlanPresentation({ plan: 'BUSINESS', isPro: true });
    expect(legacyBiz.badgeLabel).toBe('ULTIMATE');

    const growth = getLivePlanPresentation({ plan: 'mahi_growth', isPro: true });
    expect(growth.badgeLabel).toBe('GROWTH');

    const free = getLivePlanPresentation({ plan: 'plan_free', isPro: false });
    expect(free.badgeLabel).toBe('FREE');

    const trial = getLivePlanPresentation({ plan: 'trial', tier: 'trial', isPro: false });
    expect(trial.badgeLabel).toBe('TRIAL');
  });

  it('UI-1 & UI-2: Sidebar, ProfileToolbar, and Electron main deep-link run handler match real wiring', () => {
    const sidebarSrc = fs.readFileSync(path.join(rootDir, '01_UI/components/Sidebar.tsx'), 'utf8');
    expect(sidebarSrc).toContain('Add profile');
    expect(sidebarSrc).toContain('rounded-md');
    expect(sidebarSrc).toContain('Full Fingerprint Wizard');
    expect(sidebarSrc).toContain('Bulk Create');
    expect(sidebarSrc).toContain('Import Archive');
    expect(sidebarSrc).toContain('Workspaces & Team');
    expect(sidebarSrc).toContain('Automation & API');
    expect(sidebarSrc).toContain('Mobile Profiles (Android)');

    const accountDropdownSrc = fs.readFileSync(
      path.join(rootDir, '01_UI/components/AccountDropdown.tsx'),
      'utf8'
    );
    expect(accountDropdownSrc).toContain('whitespace-nowrap');

    const toolbarSrc = fs.readFileSync(
      path.join(rootDir, '01_UI/components/profiles/ProfileToolbar.tsx'),
      'utf8'
    );
    expect(toolbarSrc).toContain('Run with Sync');
    expect(toolbarSrc).toContain('Edit bookmarks');
    expect(toolbarSrc).toContain('Edit extensions');
    expect(toolbarSrc).toContain('Columns');

    const mainSrc = fs.readFileSync(path.join(rootDir, '07_BACKEND/index.ts'), 'utf8');
    expect(mainSrc).toContain("parsed.hostname === 'run'");
    expect(mainSrc).toContain('processManager.startProfile(targetProfileId)');
  });

  it('UI-1: prepareCleanProfilePreferences syncs ProfileBookmark entries into Chromium Default/Bookmarks', () => {
    const tempUserDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-ui-bookmarks-'));
    try {
      prepareCleanProfilePreferences(tempUserDataDir, 'Test Profile', 'https://example.com', [
        { title: 'Mahi Ads', url: 'https://ads.example.com' },
      ]);
      const bookmarksPath = path.join(tempUserDataDir, 'Default', 'Bookmarks');
      const prefsPath = path.join(tempUserDataDir, 'Default', 'Preferences');
      expect(fs.existsSync(bookmarksPath)).toBe(true);
      const bookmarksJson = JSON.parse(fs.readFileSync(bookmarksPath, 'utf8'));
      expect(bookmarksJson.roots.bookmark_bar.children[0]).toMatchObject({
        name: 'Mahi Ads',
        url: 'https://ads.example.com',
        type: 'url',
      });
      const prefsJson = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
      expect(prefsJson.bookmark_bar.show_on_all_tabs).toBe(true);
    } finally {
      fs.rmSync(tempUserDataDir, { recursive: true, force: true });
    }
  });

  it('UI-2 & UI-4: ProfileTable eliminates Actions column and renders hover Settings >, ... menu, + Add note, and Choose location or proxy', () => {
    const profileNoProxy = makeProfile();
    const profileWithProxy = makeProfile({
      id: 'prof-test-2',
      name: 'UK Shopify Ops',
      status: 'RUNNING',
      pinned: true,
      notes: 'Account warmed 14d',
      settings: {
        ...getDefaultProfileSettings(),
        network: {
          directConnection: false,
          proxyId: 'px-us-1',
          webrtc: 'proxy_only',
        },
      },
    });
    const proxy = makeProxy();
    const noopAsync = vi.fn().mockResolvedValue(undefined);
    const noop = vi.fn();

    const html = renderToStaticMarkup(
      React.createElement(ProfileTable, {
        profilesCount: 2,
        loading: false,
        filteredProfiles: [profileWithProxy, profileNoProxy],
        paginatedProfiles: [profileWithProxy, profileNoProxy],
        proxies: [proxy],
        proxyMap: new Map([[proxy.id, proxy]]),
        visibleColumns: DEFAULT_VISIBLE_COLUMNS,
        selectedIdSet: new Set(),
        mobileModeEnabled: false,
        launchingMobileId: null,
        syncStatuses: {},
        syncProgressMap: {},
        fleetResources: {},
        pingingProxyIds: {},
        searchQuery: '',
        activeFolderTab: 'ALL',
        onClearFilter: noop,
        onToggleSelectAll: noop,
        onToggleSelect: noop,
        instantCreating: false,
        onInstantCreate: noop,
        currentPage: 1,
        pageSize: 50,
        totalPages: 1,
        onPrevPage: noop,
        onNextPage: noop,
        onContextMenu: noop,
        onOpenMoreMenu: noop,
        onOpenQuickSettings: noop,
        onRunOrStop: noop,
        onSaveNote: noopAsync,
        onPingProxy: noop,
        onAssignProxy: noopAsync,
        onOpenAddProxy: noop,
        onOpenEditProxy: noop,
        onPasteFromClipboard: noop,
        onNavigateToProxies: noop,
        onOpenSettings: noop,
        onOpenFolderForProfile: noop,
        onOpenShareForProfile: noop,
        onClone: noop,
        onOpenCookies: noop,
        onOpenHistory: noop,
        onCopyRunLink: noop,
        onCopyProfileId: noop,
        onTogglePin: noop,
        onDelete: noop,
        onOpenAutomationForProfile: noop,
        contextMenu: { x: 100, y: 120, profile: profileWithProxy },
        onCloseContextMenu: noop,
      })
    );

    expect(html).not.toContain('<th class="py-2.5 px-4 font-medium">Actions</th>');
    expect(html).toContain('aria-label="Run and quick actions"');
    expect(html).toContain('>Run<');
    expect(html).toContain('border-emerald-500');
    expect(html).toContain('opacity-0 group-hover:opacity-100');
    expect(html).toContain('Settings');
    expect(html).toContain('Open quick profile settings');
    expect(html).toContain('+ Add note');
    expect(html).toContain('Account warmed 14d');
    expect(html).toContain('Choose location or proxy');
    expect(html).toContain('US New York Resi');
    expect(html).toContain('bg-emerald-500');
    expect(html).toContain('Copy &quot;Run&quot; link');
    expect(html).toContain('Copy ID');
    expect(html).toContain('Unpin');
    expect(html).toContain('Automation');
  });

  it('UI-3: QuickProfileDrawer renders Profile essentials, Based on IP toggles, Refresh fingerprint, and 5 accordion sections', () => {
    const profile = makeProfile();
    const proxy = makeProxy({ status: 'FAILED', latencyMs: 0 });
    const noopAsync = vi.fn().mockResolvedValue(undefined);
    const noop = vi.fn();

    const html = renderToStaticMarkup(
      React.createElement(QuickProfileDrawer, {
        profile,
        proxies: [proxy],
        proxy,
        folders: ['ALL', 'General', 'E-Commerce'],
        onClose: noop,
        onUpdateProfile: vi.fn().mockResolvedValue(profile),
        onCreateFolder: noopAsync,
        onRunOrStop: noop,
        onRefreshFingerprint: noopAsync,
        onOpenProxySelector: noop,
        onPasteProxyFromClipboard: noopAsync,
        onAssignProxy: noopAsync,
        onTestProxy: noopAsync,
        onOpenCookies: noop,
        onOpenHistory: noop,
        onOpenFullSettings: noop,
        onClone: noop,
        onDelete: noop,
        onShowToast: noop,
      })
    );

    expect(html).toContain('Profile essentials');
    expect(html).toContain('US Meta Ads 01');
    expect(html).toContain('+ Add note');
    expect(html).toContain('Based on IP');
    expect(html).toContain('+ Add cookies');
    expect(html).toContain('↻ Refresh fingerprint');
    expect(html).toContain('Profile Overview');
    expect(html).toContain('Proxy &amp; Location');
    expect(html).toContain('Browser');
    expect(html).toContain('Storage');
    expect(html).toContain('Hardware');
    expect(html).toContain('bg-rose-500');
    // Must anchor below the 36px Electron titleBarOverlay (top-9) so Run/Full/Close never collide with window controls
    expect(html).toContain('top-9 bottom-0 right-0');
    expect(html).not.toContain('inset-y-0 right-0');
  });

  it('Chrome/Shell: renders TitleBar breadcrumb & Invite pill, contextual Trial/Free banner, soft-blue Sidebar card, and floating SupportChatWidget', () => {
    expect(resolveCurrentSectionLabel('profiles', 'ALL')).toBe('All profiles');
    expect(resolveCurrentSectionLabel('profiles', 'E-Commerce')).toBe('E-Commerce');
    expect(resolveCurrentSectionLabel('proxies', 'ALL')).toBe('Proxies');

    useUiStore.getState().setActiveProfileFolderTab('Agency');
    const titleBarHtml = renderToStaticMarkup(
      React.createElement(TitleBar, { currentPage: 'profiles', onNavigate: vi.fn() })
    );
    expect(titleBarHtml).toContain('My Workspace');
    expect(titleBarHtml).toContain('Agency');
    expect(titleBarHtml).toContain('Invite &amp; Earn');

    useAccountStore.setState({
      planLimits: { isPro: false, plan: 'trial', maxProfiles: 50, expiresAt: null },
      trialStatus: { isTrialActive: true, daysRemaining: 7, isEligibleForTrial: false },
    });
    expect(resolveTrialDaysRemaining({ isTrialActive: true, daysRemaining: 7 }, null)).toBe(7);

    const trialBannerHtml = renderToStaticMarkup(React.createElement(TrialUpgradeBanner));
    expect(trialBannerHtml).toContain('Your trial account has 7 more days left');
    expect(trialBannerHtml).toContain('Pay now');
    expect(trialBannerHtml).toContain('viewBox="0 0 17 12"');
    expect(trialBannerHtml).toContain('bg-[#DCF2FC]');

    // Trial session on legacy professional_50 plan ID must still render the Trial banner
    useAccountStore.setState({
      planLimits: { isPro: true, plan: 'professional_50', tier: 'PRO', maxProfiles: 50, expiresAt: null },
      accountSession: { token: 't', account_id: 'a1', email: 'trial@mahi.local', plan: 'trial', profile_quota: 50, saved_at: '2026-12-02T00:00:00.000Z' },
      trialStatus: { isTrialActive: true, daysRemaining: 7, isEligibleForTrial: false },
    });
    const legacyTrialBannerHtml = renderToStaticMarkup(React.createElement(TrialUpgradeBanner));
    expect(legacyTrialBannerHtml).toContain('Your trial account has 7 more days left');
    expect(legacyTrialBannerHtml).toContain('Pay now');

    const sidebarHtml = renderToStaticMarkup(
      React.createElement(Sidebar, { currentPage: 'profiles', onNavigate: vi.fn() })
    );
    expect(sidebarHtml).toContain('bg-sky-50/80');
    expect(sidebarHtml).toContain('Upgrade plan');
    expect(sidebarHtml).toContain('Send feedback');
    expect(sidebarHtml).toContain('Invite members');

    // Paid plan hides trial/upgrade banner automatically for maximum table height
    useAccountStore.setState({
      planLimits: { isPro: true, plan: 'mahi_ultimate', maxProfiles: 1000000, expiresAt: null },
      accountSession: null,
      trialStatus: { isTrialActive: false, daysRemaining: 0, isEligibleForTrial: false },
    });
    const paidBannerHtml = renderToStaticMarkup(React.createElement(TrialUpgradeBanner));
    expect(paidBannerHtml).toBe('');

    // Paid plan expiring within 7 days surfaces crisp Pay now reminder
    useAccountStore.setState({
      planLimits: {
        isPro: true,
        plan: 'mahi_ultimate',
        maxProfiles: 1000000,
        expiresAt: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      },
      accountSession: null,
      trialStatus: { isTrialActive: false, daysRemaining: 0, isEligibleForTrial: false },
    });
    const expiringPaidBannerHtml = renderToStaticMarkup(React.createElement(TrialUpgradeBanner));
    expect(expiringPaidBannerHtml).toContain('Your Ultimate plan expires in 5 days');
    expect(expiringPaidBannerHtml).toContain('Pay now');

    // Free plan shows clean upgrade banner unless dismissed
    useAccountStore.setState({
      planLimits: { isPro: false, plan: 'plan_free', maxProfiles: 20, expiresAt: null },
    });
    const freeBannerHtml = renderToStaticMarkup(React.createElement(TrialUpgradeBanner));
    expect(freeBannerHtml).toContain('You are on the Free plan');
    expect(freeBannerHtml).toContain('Upgrade');

    useUiStore.getState().dismissTrialBanner();
    expect(renderToStaticMarkup(React.createElement(TrialUpgradeBanner))).toBe('');

    const supportHtml = renderToStaticMarkup(React.createElement(SupportChatWidget));
    expect(supportHtml).toContain('bg-emerald-500');
    expect(supportHtml).toContain('Open support chat');

    const mainSrc = fs.readFileSync(path.join(rootDir, '07_BACKEND/index.ts'), 'utf8');
    expect(mainSrc).toContain("titleBarStyle: 'hidden'");
    expect(mainSrc).toContain('titleBarOverlay:');
    expect(mainSrc).toContain('height: 40');

    const indexCss = fs.readFileSync(path.join(rootDir, '01_UI/index.css'), 'utf8');
    expect(indexCss).toContain('font-size: 18px');
    expect(trialBannerHtml).toContain('h-10');
    expect(sidebarHtml).toContain('w-[262px]');

    // Contextual Sidebar CTA on Mobile Profiles (Android) switches to Add Android Profile & App omits duplicate Header
    const androidSidebarHtml = renderToStaticMarkup(
      React.createElement(Sidebar, { currentPage: 'cloud-phone', onNavigate: vi.fn() })
    );
    expect(androidSidebarHtml).toContain('Add Android Profile');
    expect(androidSidebarHtml).not.toContain('>Add profile<');

    const appSrc = fs.readFileSync(path.join(rootDir, '01_UI/App.tsx'), 'utf8');
    expect(appSrc).toContain("currentPage !== 'profiles' && currentPage !== 'cloud-phone'");

    expect(ANDROID_DEVICE_PRESETS.map((p) => p.key)).toEqual(['pixel8', 'galaxyS23', 'xiaomi14']);
    const pixelDto = buildAndroidPresetCreateDto('pixel8', 101);
    expect(pixelDto.settings?.mobile?.enable).toBe(true);
    expect(pixelDto.settings?.fingerprint?.maxTouchPoints).toBe(5);
    expect(pixelDto.settings?.fingerprint?.webglVendor).toBe('ARM');
  });

  it('uses MAHI light-first + emerald theme across Upgrade, Auth, Google OAuth handoff & Payment modals', () => {
    const upgradeHtml = renderToStaticMarkup(
      React.createElement(UpgradeModal, {
        isOpen: true,
        onClose: vi.fn(),
        featureTitle: 'Workspaces & Team',
        featureDescription: 'Collaborate with team members safely.',
        requiredPlan: 'mahi_ultimate',
      })
    );
    expect(upgradeHtml).toContain('bg-white dark:bg-slate-900');
    expect(upgradeHtml).toContain('text-slate-900 dark:text-white');
    expect(upgradeHtml).toContain('bg-emerald-600');
    expect(upgradeHtml).toContain('Upgrade to Ultimate');

    const oauthHtml = getDesktopAuthSuccessHtml({
      handoff: 'handoff_light_theme_123',
      code: 'code_light_theme_123',
      email: 'user@mahibrowser.com',
      plan: 'starter',
    });
    expect(oauthHtml).toContain('#f8fafc');
    expect(oauthHtml).toContain('#ffffff');
    expect(oauthHtml).toContain('#059669');
    expect(oauthHtml).not.toContain('#020617');

    const convertedDesktopFiles = [
      '01_UI/components/AccountModal.tsx',
      '01_UI/components/account/AccountAuthView.tsx',
      '01_UI/components/account/AccountBillingTab.tsx',
      '01_UI/components/account/AccountOverviewTab.tsx',
      '01_UI/components/account/AccountSessionsTab.tsx',
      '01_UI/components/account/AccountSecurityTab.tsx',
      '01_UI/components/WelcomeWizardModal.tsx',
      '01_UI/components/StarterProfilesSection.tsx',
      '01_UI/components/TrustpilotReviewCard.tsx',
      '01_UI/components/SupportFeedbackModal.tsx',
      '01_UI/components/AppLockModal.tsx',
      '01_UI/components/UpdateModal.tsx',
      '01_UI/components/ErrorBoundary.tsx',
      '01_UI/components/WorkspaceOverviewPanel.tsx',
      '01_UI/components/ToastContainer.tsx',
    ];
    for (const relPath of convertedDesktopFiles) {
      const src = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
      expect(src, `${relPath} should define light-mode surface`).toMatch(/bg-(white|slate-50)/);
      expect(src, `${relPath} should preserve dark-mode surface pair`).toMatch(/dark:bg-slate-(900|950)/);
      expect(src, `${relPath} should not contain un-paired solid dark card`).not.toMatch(
        /(?<!dark:|hover:|focus:)bg-slate-(900|950)(?![/\w-])/
      );
    }

    const profilesListSrc = fs.readFileSync(path.join(rootDir, '01_UI/pages/ProfilesList.tsx'), 'utf8');
    expect(profilesListSrc).toContain('bg-slate-50 dark:bg-slate-950');
  });
});
