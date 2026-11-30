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

import {
  ProxyCatalogSection,
  fetchProxyCatalogBundle,
  type ProxyCatalogApiBridge,
} from '../../01_UI/components/ProxyCatalogSection.js';
import { SynchronizerModal } from '../../01_UI/components/SynchronizerModal.js';
import { executeSharedProfileLaunch } from '../../01_UI/pages/Workspaces.js';
import { useProfileStore } from '../../01_UI/stores/useProfileStore.js';
import { resetToastDebounceHistoryForTests, type ToastItem } from '../../01_UI/stores/useToastStore.js';
import type { Profile } from '../../10_CONFIG/shared/types/profile.js';
import type { TeamProfileShare } from '../../10_CONFIG/shared/types/workspace.js';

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
    settings: {},
    createdAt: '2026-11-30T00:00:00.000Z',
    updatedAt: '2026-11-30T00:00:00.000Z',
    ...rest,
  } as unknown as Profile;
}

function makeShare(overrides: Partial<TeamProfileShare> = {}): TeamProfileShare {
  return {
    id: 'share-1',
    workspaceId: 'ws-1',
    cloudProfileId: 'cloud-prof-99',
    profileName: 'Shared Commerce Account',
    sharedBy: 'owner-1',
    permissionLevel: 'RUN',
    encryptedKeyEnvelope: 'env-123',
    createdAt: '2026-11-30T00:00:00.000Z',
    ...overrides,
  };
}

describe('Sprint 3.1 — Fix Broken Desktop Wires (01_UI/)', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;

  beforeEach(() => {
    resetToastDebounceHistoryForTests();
    useProfileStore.setState({ profiles: [], loading: false });
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
    vi.restoreAllMocks();
  });

  describe('1. Commercial Proxy Catalog Bridge (ProxyCatalogSection.tsx)', () => {
    it('uses window.mahiAPI (zero stale mahiBrowserAPI references anywhere in 01_UI)', () => {
      const src = fs.readFileSync(path.join(rootDir, '01_UI/components/ProxyCatalogSection.tsx'), 'utf8');
      expect(src).not.toContain('mahiBrowserAPI');
      expect(src).toContain('window.mahiAPI');
      for (const ch of [
        'getProxyCatalog',
        'getProxyProviders',
        'generateProxySession',
        'rotateProxySession',
        'releaseProxySession',
        'getProxySessions',
        'getProxyUsage',
      ]) {
        expect(src).toContain(ch);
      }
    });

    it('loads catalog, providers, sessions, and usage via window.mahiAPI bridge', async () => {
      const mockBridge: ProxyCatalogApiBridge = {
        getProxyCatalog: vi.fn(async () => ({
          providers: [],
          availableCountries: [{ code: 'US', name: 'United States', cities: ['New York', 'Miami'] }],
          supportedNetworkTypes: ['RESIDENTIAL'],
          supportedSessionTypes: ['STICKY'],
        })),
        getProxyProviders: vi.fn(async () => [
          {
            id: 'brightdata',
            name: 'BrightData',
            isConfigured: true,
            status: 'HEALTHY',
            supportedNetworks: ['RESIDENTIAL'],
            priority: 1,
          },
        ]) as unknown as ProxyCatalogApiBridge['getProxyProviders'],
        getProxySessions: vi.fn(async () => [
          {
            id: 'sess-1',
            sessionId: 'bd_us_1',
            providerId: 'brightdata',
            networkType: 'RESIDENTIAL',
            country: 'US',
            city: 'Miami',
            sessionType: 'STICKY',
            ttlMinutes: 30,
            rotationCount: 0,
            rotatable: true,
            status: 'ACTIVE',
            createdAt: '2026-11-30T00:00:00.000Z',
          },
        ]) as unknown as ProxyCatalogApiBridge['getProxySessions'],
        getProxyUsage: vi.fn(async () => ({
          userId: 'u-1',
          bytesUsed: 1024,
          bytesLimit: 1048576,
          bytesRemaining: 1047552,
          activeSessionCount: 1,
          lastUpdated: '2026-11-30T00:00:00.000Z',
        })),
        generateProxySession: vi.fn() as unknown as ProxyCatalogApiBridge['generateProxySession'],
        rotateProxySession: vi.fn() as unknown as ProxyCatalogApiBridge['rotateProxySession'],
        releaseProxySession: vi.fn() as unknown as ProxyCatalogApiBridge['releaseProxySession'],
      };

      const bundle = await fetchProxyCatalogBundle(mockBridge, 'RESIDENTIAL');
      expect(mockBridge.getProxyCatalog).toHaveBeenCalledWith({ networkType: 'RESIDENTIAL' });
      expect(mockBridge.getProxyProviders).toHaveBeenCalledTimes(1);
      expect(mockBridge.getProxySessions).toHaveBeenCalledTimes(1);
      expect(mockBridge.getProxyUsage).toHaveBeenCalledTimes(1);
      expect(bundle.countries).toHaveLength(1);
      expect(bundle.providers[0]?.id).toBe('brightdata');
      expect(bundle.sessions[0]?.id).toBe('sess-1');
      expect(bundle.usage?.activeSessionCount).toBe(1);
    });

    it('throws clear error when mahiAPI bridge is unavailable and renders empty unconfigured provider notice safely', async () => {
      await expect(fetchProxyCatalogBundle(undefined, 'RESIDENTIAL')).rejects.toThrow(
        /Commercial Proxy Catalog IPC bridge is unavailable/i
      );

      (globalThis as { window?: unknown }).window = {
        mahiAPI: {
          getProxyCatalog: vi.fn(),
        },
      };
      const html = renderToStaticMarkup(React.createElement(ProxyCatalogSection));
      expect(html).toContain('Commercial Proxy Catalog');
      expect(html).toContain('No proxy providers configured yet');
    });
  });

  describe('2. Remote Shared Profile Launch (Workspaces.tsx)', () => {
    it('downloads, restores, refreshes local profiles, and launches an uncached shared team profile', async () => {
      const toasts: Array<Omit<ToastItem, 'id'>> = [];
      const launchingStates: Array<string | null> = [];
      const downloadAndRestoreProfile = vi.fn(async (cloudId: string, opts?: { overrideName?: string }) => ({
        id: 'local-restored-77',
        name: opts?.overrideName || cloudId,
      }));
      const fetchProfiles = vi.fn(async () => {});
      const startProfile = vi.fn(async () => true);
      const onRefreshWorkspace = vi.fn(async () => {});

      const result = await executeSharedProfileLaunch({
        share: makeShare({ cloudProfileId: 'cloud-prof-99', profileName: 'Agency FB Account' }),
        canRunProfile: true,
        localProfiles: [],
        downloadAndRestoreProfile,
        fetchProfiles,
        startProfile,
        showToast: (t) => toasts.push(t),
        setLaunchingShareId: (id) => launchingStates.push(id),
        onRefreshWorkspace,
      });

      expect(result).toEqual({ launched: true, restoredFromCloud: true });
      expect(downloadAndRestoreProfile).toHaveBeenCalledWith('cloud-prof-99', {
        overrideName: 'Agency FB Account',
      });
      expect(fetchProfiles).toHaveBeenCalledWith({ silent: true });
      expect(startProfile).toHaveBeenCalledWith('local-restored-77');
      expect(onRefreshWorkspace).toHaveBeenCalledTimes(1);
      expect(launchingStates).toEqual(['cloud-prof-99', null]);
      expect(toasts.map((t) => t.title)).toEqual(['Syncing & Launching', 'Profile Launched']);
    });

    it('launches already-cached local shared profile without re-downloading from cloud', async () => {
      const toasts: Array<Omit<ToastItem, 'id'>> = [];
      const downloadAndRestoreProfile = vi.fn();
      const fetchProfiles = vi.fn(async () => {});
      const startProfile = vi.fn(async () => true);

      const result = await executeSharedProfileLaunch({
        share: makeShare({ cloudProfileId: 'prof-cached-1' }),
        canRunProfile: true,
        localProfiles: [{ id: 'prof-cached-1' }],
        downloadAndRestoreProfile,
        fetchProfiles,
        startProfile,
        showToast: (t) => toasts.push(t),
      });

      expect(result).toEqual({ launched: true, restoredFromCloud: false });
      expect(downloadAndRestoreProfile).not.toHaveBeenCalled();
      expect(startProfile).toHaveBeenCalledWith('prof-cached-1');
      expect(toasts[0]?.title).toBe('Profile Launched');
    });

    it('handles cloud restore errors cleanly with actionable toast and resets launching state', async () => {
      const toasts: Array<Omit<ToastItem, 'id'>> = [];
      const launchingStates: Array<string | null> = [];
      const downloadAndRestoreProfile = vi.fn(async () => {
        throw new Error('Wrong decryption passphrase.');
      });
      const fetchProfiles = vi.fn(async () => {});
      const startProfile = vi.fn(async () => true);

      const result = await executeSharedProfileLaunch({
        share: makeShare(),
        canRunProfile: true,
        localProfiles: [],
        downloadAndRestoreProfile,
        fetchProfiles,
        startProfile,
        showToast: (t) => toasts.push(t),
        setLaunchingShareId: (id) => launchingStates.push(id),
      });

      expect(result).toEqual({ launched: false, restoredFromCloud: false });
      expect(startProfile).not.toHaveBeenCalled();
      expect(launchingStates).toEqual(['cloud-prof-99', null]);
      const errorToast = toasts.find((t) => t.type === 'error');
      expect(errorToast?.title).toBe('Sync & Launch Failed');
      expect(errorToast?.message).toContain('Wrong decryption passphrase');
      expect(errorToast?.message).toContain('passphrase');
    });
  });

  describe('3. Synchronizer Modal Accessibility & Checkbox Labels (SynchronizerModal.tsx)', () => {
    it('binds every rendered label htmlFor cleanly to a unique matching input/select id', () => {
      useProfileStore.setState({
        profiles: [
          makeTestProfile({ id: 'master-1', name: 'Master Account', status: 'RUNNING' }),
          makeTestProfile({ id: 'slave-1', name: 'Slave Account 1', status: 'RUNNING' }),
          makeTestProfile({ id: 'slave-2', name: 'Slave Account 2', status: 'RUNNING' }),
        ],
      });

      const html = renderToStaticMarkup(React.createElement(SynchronizerModal, { isOpen: true, onClose: () => {} }));

      // Extract all <label for="..."> and control id="..." attributes in rendered markup
      const labelFors = [...html.matchAll(/<label[^>]*\sfor="([^"]+)"/g)].map((m) => m[1]);
      const controlIds = [...html.matchAll(/<(?:input|select)\b[^>]*\sid="([^"]+)"/g)].map((m) => m[1]);

      expect(labelFors.length).toBeGreaterThanOrEqual(9);
      // Every label points to an exact matching control id
      for (const targetId of labelFors) {
        expect(controlIds).toContain(targetId);
      }
      // Every label target is unique (no duplicate field-003 collisions across slave checkboxes)
      expect(new Set(labelFors).size).toBe(labelFors.length);
      expect(new Set(controlIds).size).toBe(controlIds.length);

      // Explicit verification for the 4 mirror checkboxes + unique per-slave IDs + master select + jitter range
      expect(labelFors).toContain('field-001');
      expect(labelFors).toContain('field-003-master-1');
      expect(labelFors).toContain('field-003-slave-1');
      expect(labelFors).toContain('field-003-slave-2');
      expect(labelFors).toContain('field-004');
      expect(labelFors).toContain('field-005');
      expect(labelFors).toContain('field-006');
      expect(labelFors).toContain('field-007');
      expect(labelFors).toContain('field-008');
    });
  });
});
