import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../01_UI/stores/useProfileStore.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../01_UI/stores/useProfileStore.js')>();
  const boundMock = Object.assign(
    (selector?: (state: ReturnType<typeof actual.useProfileStore.getState>) => unknown) => {
      const state = actual.useProfileStore.getState();
      return selector ? selector(state) : state;
    },
    actual.useProfileStore
  );
  return { ...actual, useProfileStore: boundMock };
});

vi.mock('../../01_UI/stores/useAccountStore.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../01_UI/stores/useAccountStore.js')>();
  const boundMock = Object.assign(
    (selector?: (state: ReturnType<typeof actual.useAccountStore.getState>) => unknown) => {
      const state = actual.useAccountStore.getState();
      return selector ? selector(state) : state;
    },
    actual.useAccountStore
  );
  return { ...actual, useAccountStore: boundMock };
});

import { fallbackMahiAPI } from '../../01_UI/api-fallback.js';
import { AccountDropdown } from '../../01_UI/components/AccountDropdown.js';
import { ConfirmModal } from '../../01_UI/components/ConfirmModal.js';
import { UpgradeModal } from '../../01_UI/components/UpgradeModal.js';
import { WorkspaceOverviewPanel } from '../../01_UI/components/WorkspaceOverviewPanel.js';
import { CloudPhoneManager } from '../../01_UI/pages/CloudPhoneManager.js';
import { useAccountStore } from '../../01_UI/stores/useAccountStore.js';
import { useLicenseStore } from '../../01_UI/stores/useLicenseStore.js';
import { useProfileStore } from '../../01_UI/stores/useProfileStore.js';
import { useProxyStore } from '../../01_UI/stores/useProxyStore.js';
import type { Profile } from '../../10_CONFIG/shared/types/profile.js';

const rootDir = path.resolve(__dirname, '../..');

function makeTestProfile(overrides: Partial<Profile> & { id: string; name: string }): Profile {
  const { id, name, ...rest } = overrides;
  return {
    id,
    name,
    browserEngine: 'chrome',
    os: 'windows',
    status: 'STOPPED',
    folder: 'General',
    tags: [],
    notes: '',
    settings: {
      browser: {
        engine: 'chromium',
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36',
      },
      mobile: {
        enable: true,
        touchPoints: 5,
        deviceScaleFactor: 2.6,
        mobileScreenWidth: 412,
        mobileScreenHeight: 915,
      },
    },
    createdAt: '2026-11-30T00:00:00.000Z',
    updatedAt: '2026-11-30T00:00:00.000Z',
    ...rest,
  } as unknown as Profile;
}

describe('Layer 3 Sprint 3.2: UI Consolidation, Legacy Copy Cleanup & Fallback Hardening', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    useProfileStore.setState({
      profiles: [
        makeTestProfile({
          id: 'android-pixel-8',
          name: 'Pixel 8 Mobile',
          tags: ['Android'],
        }),
      ],
    });
    useProxyStore.setState({ proxies: [] });
    useLicenseStore.setState({
      currentLicenseStatus: { isValid: false, status: 'NOT_ACTIVATED' },
    });
    useAccountStore.setState({
      accountSession: null,
      currentUser: null,
      planLimits: { isPro: false, plan: 'free', tier: 'FREE', maxProfiles: 15, expiresAt: null },
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  describe('1. Cloud Android Stream stub removal & Header/Sidebar alignment', () => {
    it('renders GoLogin-grade clean Android table UI without hero banners or stubbed Cloud Phone Virtualizer controls', () => {
      const html = renderToStaticMarkup(
        React.createElement(CloudPhoneManager, { onNavigate: () => {} })
      );

      expect(html).toContain('All profiles');
      expect(html).toContain('Quick Deploy');
      expect(html).toContain('Pixel 8 Mobile');
      expect(html).toContain('>Run<');
      expect(html).toContain('+ Add note');
      expect(html).not.toContain('Mobile Anti-Detect Profiles (Android)');
      expect(html).not.toContain('1-Click Android Device Templates');
      expect(html).not.toContain('Local Mobile Anti-Detect Engine');
      expect(html).not.toContain('GoLogin &amp; MostLogin Presets');
      expect(html).not.toContain('Cloud Stream');
      expect(html).not.toContain('30 Min Included / mo');
      expect(html).not.toContain('Cloud Phone Virtualizer');
      expect(html).not.toContain('Cloud Phone Worker Not Configured');

      useProfileStore.setState({ profiles: [] });
      const emptyHtml = renderToStaticMarkup(
        React.createElement(CloudPhoneManager, { onNavigate: () => {} })
      );
      expect(emptyHtml).toContain('No Android profiles yet');
      expect(emptyHtml).toContain('+ Google Pixel 8');
      expect(emptyHtml).toContain('+ Samsung Galaxy S23');
      expect(emptyHtml).toContain('+ Xiaomi 14 Pro');
      expect(emptyHtml).toContain('Add Android Profile');
    });

    it('keeps cloud-phone navigation route ID while removing _cycleTheme and cloud streaming copy from Header/Sidebar', () => {
      const headerSrc = fs.readFileSync(path.join(rootDir, '01_UI/components/Header.tsx'), 'utf8');
      const sidebarSrc = fs.readFileSync(path.join(rootDir, '01_UI/components/Sidebar.tsx'), 'utf8');

      expect(headerSrc).not.toContain('_cycleTheme');
      expect(headerSrc).not.toContain('cloud phone streaming');
      expect(headerSrc).toContain("'cloud-phone': { title: 'Mobile Anti-Detect (Android)'");
      expect(sidebarSrc).toContain("id: 'cloud-phone' as NavigationPage");
      expect(sidebarSrc).toContain("label: 'Mobile Profiles (Android)'");
    });
  });

  describe('2. Live plan lineup & Workspace framing cleanup', () => {
    it('renders UpgradeModal using canonical Starter, Growth, and Ultimate plan names instead of PRO/BUSINESS/100+', () => {
      const growthHtml = renderToStaticMarkup(
        React.createElement(UpgradeModal, {
          isOpen: true,
          onClose: () => {},
          featureTitle: 'Automation Workflows',
          requiredPlan: 'mahi_growth',
        })
      );

      expect(growthHtml).toContain('Growth');
      expect(growthHtml).toContain('Upgrade to Growth');
      expect(growthHtml).toContain('Up to 100 anti-detect browser profiles');
      expect(growthHtml).not.toContain('MAHI PRO');

      const ultimateHtml = renderToStaticMarkup(
        React.createElement(UpgradeModal, {
          isOpen: true,
          onClose: () => {},
          featureTitle: 'Workspaces &amp; Team',
          requiredPlan: 'BUSINESS',
        })
      );

      expect(ultimateHtml).toContain('Ultimate');
      expect(ultimateHtml).toContain('Upgrade to Ultimate');
      expect(ultimateHtml).not.toContain('100 to 300+');
    });

    it('renders AccountDropdown with Starter/Growth/Ultimate CTA and no PRO/100+ legacy strings', () => {
      const html = renderToStaticMarkup(
        React.createElement(AccountDropdown, { onNavigate: () => {}, defaultOpen: true })
      );

      expect(html).toContain('Starter, Growth &amp; Ultimate tiers');
      expect(html).toContain('Sign In / Free Trial');
      expect(html).not.toContain('Upgrade to MAHI PRO');
      expect(html).not.toContain('7-Day PRO Trial');
      expect(html).not.toContain('100+ profiles');
    });

    it('replaces StudentWorkspaceDashboard with WorkspaceOverviewPanel matching live user plan', () => {
      expect(fs.existsSync(path.join(rootDir, '01_UI/components/StudentWorkspaceDashboard.tsx'))).toBe(false);

      useAccountStore.setState({
        planLimits: {
          isPro: true,
          plan: 'mahi_growth',
          tier: 'PRO',
          maxProfiles: 100,
          expiresAt: '2027-01-01T00:00:00.000Z',
        },
      });

      const html = renderToStaticMarkup(
        React.createElement(WorkspaceOverviewPanel, { onNavigate: () => {} })
      );

      expect(html).toContain('Anti-Detect Workspace');
      expect(html).toContain('100 Profiles');
      expect(html).not.toContain('Premium Secure Workspace');
      expect(html.toLowerCase()).not.toContain('student');
    });
  });

  describe('3. ConfirmModal deduplication & Clean Create/Import/Export navigation', () => {
    it('removes duplicate 01_UI/web/components/ConfirmModal.tsx and shares one ConfirmModal across desktop and web pages', () => {
      expect(fs.existsSync(path.join(rootDir, '01_UI/web/components/ConfirmModal.tsx'))).toBe(false);

      const webPages = [
        '01_UI/web/pages/DeveloperPage.tsx',
        '01_UI/web/pages/DevicesPage.tsx',
        '01_UI/web/pages/ProfilesPage.tsx',
        '01_UI/web/pages/ProxiesPage.tsx',
        '01_UI/web/pages/WorkspacesPage.tsx',
      ];
      for (const relPath of webPages) {
        const src = fs.readFileSync(path.join(rootDir, relPath), 'utf8');
        expect(src).toContain('../../components/ConfirmModal.js');
      }

      const pendingHtml = renderToStaticMarkup(
        React.createElement(ConfirmModal, {
          isOpen: true,
          title: 'Delete Resource?',
          message: 'Permanent deletion check.',
          confirmVariant: 'danger',
          isPending: true,
          onConfirm: () => {},
          onCancel: () => {},
        })
      );

      expect(pendingHtml).toContain('Processing...');
      expect(pendingHtml).toContain('disabled=""');
    });

    it('streamlines ProfileToolbar and Sidebar actions with Export, + Add profile split menu, and removes duplicate Advanced Setup button', () => {
      const toolbarSrc = fs.readFileSync(
        path.join(rootDir, '01_UI/components/profiles/ProfileToolbar.tsx'),
        'utf8'
      );
      const sidebarSrc = fs.readFileSync(
        path.join(rootDir, '01_UI/components/Sidebar.tsx'),
        'utf8'
      );
      expect(toolbarSrc).not.toContain('Advanced Setup');
      expect(toolbarSrc).toContain("onNavigate('export')");
      expect(toolbarSrc).toContain('Bulk Import');
      expect(sidebarSrc).toContain('Add profile');
      expect(sidebarSrc).toContain('Quick Create');
      expect(sidebarSrc).toContain('Import Archive');
    });
  });

  describe('4. Hardened api-fallback.ts (no silent fake successes)', () => {
    it('fails honestly with DESKTOP_REQUIRED or false on native-only operations when IPC and daemon are unavailable', async () => {
      globalThis.fetch = vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:32123'));

      expect(await fallbackMahiAPI.verifyAppPin('1234')).toBe(false);
      expect(await fallbackMahiAPI.setAppPin('1234')).toBe(false);

      const balance = await fallbackMahiAPI.captchaCheckBalance('2captcha', 'test-key');
      expect(balance.success).toBe(false);
      expect(balance.balance).toBe(0);
      expect(balance.error).toContain('DESKTOP_REQUIRED');

      const captcha = await fallbackMahiAPI.captchaSolve({
        type: 'turnstile',
        siteKey: '0x123',
        pageUrl: 'https://example.com',
      });
      expect(captcha.success).toBe(false);
      expect(captcha.token).toBeUndefined();
      expect(captcha.error).toContain('DESKTOP_REQUIRED');

      await expect(
        fallbackMahiAPI.exportProfile({
          profileId: 'p1',
          targetFilePath: 'C:/tmp/out.mahi-profile',
        })
      ).rejects.toThrow('DESKTOP_REQUIRED');

      const crossImport = await fallbackMahiAPI.importCrossPlatformProfiles({
        platform: 'DOLPHIN',
        jsonData: '[]',
      });
      expect(crossImport.success).toBe(false);
      expect(crossImport.errors?.[0]).toContain('DESKTOP_REQUIRED');

      await expect(fallbackMahiAPI.diagnosticsAudit('p1')).rejects.toThrow('DESKTOP_REQUIRED');

      const uploadRes = await fallbackMahiAPI.uploadProfileToCloud('p1');
      expect(uploadRes.success).toBe(false);
      expect(uploadRes.error).toContain('DESKTOP_REQUIRED');

      await expect(fallbackMahiAPI.downloadAndRestoreProfile('cp-1')).rejects.toThrow('DESKTOP_REQUIRED');

      const engineStatus = await fallbackMahiAPI.getManagedEngineStatus();
      expect(engineStatus.installed).toBe(false);
      expect(engineStatus.stage).toBe('IDLE');

      const syncAllowed = await fallbackMahiAPI.getCloudSyncAllowed();
      expect(syncAllowed.allowed).toBe(false);

      const installRes = await fallbackMahiAPI.installUpdate();
      expect(installRes.success).toBe(false);
      expect(installRes.error).toContain('DESKTOP_REQUIRED');

      const switchRes = await fallbackMahiAPI.accountSwitchDevice();
      expect(switchRes.success).toBe(false);
      expect(switchRes.message).toContain('DESKTOP_REQUIRED');

      const vaultRes = await fallbackMahiAPI.importMasterVault('{}');
      expect(vaultRes.success).toBe(false);
      expect(vaultRes.message).toContain('DESKTOP_REQUIRED');
    });
  });
});
