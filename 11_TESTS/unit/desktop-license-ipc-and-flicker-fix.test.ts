import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fetchMyLicense } from '../../01_UI/api-fallback.js';
import { useProfileStore } from '../../01_UI/stores/useProfileStore.js';
import { useAccountStore } from '../../01_UI/stores/useAccountStore.js';
import {
  clearEncryptedSession,
  refreshAccountPlanLimits,
  saveEncryptedSession,
  writeCachedStatus,
} from '../../08_SECURITY/account-service.js';
import type { MahiBrowserAPI, Profile, MyLicenseSummary } from '../../10_CONFIG/shared/types/ipc.js';

interface TestWindowStub {
  mahiAPI?: Partial<MahiBrowserAPI>;
  localStorage?: Storage;
}

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get length(): number {
      return store.size;
    },
    clear(): void {
      store.clear();
    },
    getItem(key: string): string | null {
      return store.get(key) ?? null;
    },
    key(index: number): string | null {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    },
  };
}

describe('MAHI Browser v1.5.0 Desktop License IPC & Render Flicker Regression Suite', () => {
  const originalWindow = (globalThis as { window?: unknown }).window;
  const originalLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    useProfileStore.setState({ profiles: [], loading: false });
    useAccountStore.setState({
      currentUser: null,
      accountSession: null,
      commercialUser: null,
      planLimits: { isPro: false, plan: 'free', maxProfiles: 15, expiresAt: null },
      isLoading: false,
      error: null,
    });
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
    if (originalLocalStorage === undefined) {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    } else {
      (globalThis as { localStorage?: unknown }).localStorage = originalLocalStorage;
    }
    globalThis.fetch = originalFetch;
    clearEncryptedSession();
    vi.restoreAllMocks();
  });

  describe('1. License Lookup IPC Routing (Zero 401 Calls to 127.0.0.1:32123)', () => {
    it('routes desktop fetchMyLicense() through window.mahiAPI.getMyLicense with 0 HTTP fetch calls', async () => {
      const ipcSummary: MyLicenseSummary = {
        plan: 'PRO',
        isPro: true,
        status: 'ACTIVE',
        maxProfiles: 200,
        expiresAt: '2027-01-01T00:00:00.000Z',
        source: 'desktop-ipc',
      };
      const getMyLicenseMock = vi.fn(async () => ipcSummary);
      const fetchSpy = vi.fn(async () => new Response('{}', { status: 401 }));
      const storage = createMemoryStorage();

      const windowStub: TestWindowStub = {
        mahiAPI: {
          isDesktop: true,
          getMyLicense: getMyLicenseMock,
        },
        localStorage: storage,
      };
      (globalThis as { window?: unknown }).window = windowStub;
      (globalThis as { localStorage?: unknown }).localStorage = storage;
      globalThis.fetch = fetchSpy as unknown as typeof fetch;

      const result = await fetchMyLicense();

      expect(getMyLicenseMock).toHaveBeenCalledTimes(1);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(result).toEqual(ipcSummary);
    });

    it('skips HTTP /me/license requests when localStorage has no auth token', async () => {
      const fetchSpy = vi.fn(async () => new Response('{}', { status: 401 }));
      const storage = createMemoryStorage();

      const windowStub: TestWindowStub = {
        localStorage: storage,
      };
      (globalThis as { window?: unknown }).window = windowStub;
      (globalThis as { localStorage?: unknown }).localStorage = storage;
      globalThis.fetch = fetchSpy as unknown as typeof fetch;

      const result = await fetchMyLicense();

      expect(result).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('returns null without retrying /me/license or throwing when /api/v1/me/license returns 401', async () => {
      const fetchSpy = vi.fn(async () =>
        new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      const storage = createMemoryStorage({ mahi_local_api_token: 'stale-token-123' });

      const windowStub: TestWindowStub = {
        localStorage: storage,
      };
      (globalThis as { window?: unknown }).window = windowStub;
      (globalThis as { localStorage?: unknown }).localStorage = storage;
      globalThis.fetch = fetchSpy as unknown as typeof fetch;

      const result = await fetchMyLicense();

      expect(result).toBeNull();
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const requestedUrl = String((fetchSpy.mock.calls[0] as unknown[] | undefined)?.[0] ?? '');
      expect(requestedUrl).toContain('/api/v1/me/license');
      expect(requestedUrl).not.toMatch(/32123\/me\/license$/);
    });
  });

  describe('2. Profile Background Refresh Loading Flicker Prevention', () => {
    it('does not toggle loading=true when fetchProfiles({ silent: true }) or non-empty refresh runs', async () => {
      const sampleProfile: Profile = {
        id: 'prof_flicker_1',
        name: 'Primary Profile',
        os: 'windows',
        status: 'stopped',
        tags: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };

      const getProfilesMock = vi.fn(async () => [sampleProfile]);
      (globalThis as { window?: unknown }).window = {
        mahiAPI: { getProfiles: getProfilesMock },
      } as TestWindowStub;

      const observedLoadingValues: boolean[] = [];
      const unsubscribe = useProfileStore.subscribe((state) => {
        observedLoadingValues.push(state.loading);
      });

      // Silent fetch on empty store must never flash loading=true
      await useProfileStore.getState().fetchProfiles({ silent: true });
      expect(observedLoadingValues).not.toContain(true);
      expect(useProfileStore.getState().profiles).toHaveLength(1);

      // Non-silent background refresh with existing profiles must also keep loading=false
      observedLoadingValues.length = 0;
      await useProfileStore.getState().fetchProfiles();
      expect(observedLoadingValues).not.toContain(true);
      expect(useProfileStore.getState().loading).toBe(false);

      unsubscribe();
    });
  });

  describe('3. Account State Reference Stability & Offline/Event Sync Guard', () => {
    it('preserves currentUser object reference across no-op fetchPlanLimits syncs', async () => {
      const accountGetPlanLimitsMock = vi.fn(async () => ({
        isPro: true,
        plan: 'pro',
        maxProfiles: 100,
        expiresAt: '2027-06-01T00:00:00.000Z',
      }));
      const accountGetSessionMock = vi.fn(async () => ({
        token: 'tok_stable_1',
        account_id: 'acc_stable_1',
        email: 'stable@mahibrowser.com',
        plan: 'pro',
        profile_quota: 100,
        saved_at: '2026-06-01T00:00:00.000Z',
      }));
      const licenseGetStatusMock = vi.fn(async () => ({
        isValid: true,
        status: 'ACTIVE',
        plan: 'PRO',
        expiresAt: '2027-06-01T00:00:00.000Z',
      }));

      (globalThis as { window?: unknown }).window = {
        mahiAPI: {
          accountGetPlanLimits: accountGetPlanLimitsMock,
          accountGetSession: accountGetSessionMock,
          licenseGetStatus: licenseGetStatusMock,
        },
      } as TestWindowStub;

      await useAccountStore.getState().fetchPlanLimits({ force: false });
      const firstUser = useAccountStore.getState().currentUser;
      const firstLimits = useAccountStore.getState().planLimits;
      expect(firstUser?.email).toBe('stable@mahibrowser.com');

      await useAccountStore.getState().fetchPlanLimits({ force: false });
      expect(useAccountStore.getState().currentUser).toBe(firstUser);
      expect(useAccountStore.getState().planLimits).toBe(firstLimits);
    });

    it('refreshAccountPlanLimits(false, true) skips network server requests while returning cached limits', async () => {
      const tempAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-account-skip-'));
      const prevAppData = process.env.APPDATA;
      process.env.APPDATA = tempAppData;

      try {
        saveEncryptedSession({
          token: 'tok_cached_1',
          account_id: 'acc_cached_1',
          email: 'cached@mahibrowser.com',
          sync_key: null,
          saved_at: new Date().toISOString(),
        });
        writeCachedStatus({
          account_id: 'acc_cached_1',
          hwid: 'test-hwid',
          plan: 'pro',
          profile_limit: 100,
          sync_allowed: true,
          expires_at: null,
          server_time: Date.now(),
          verified_at: Date.now(),
          sig: 'sig-placeholder',
        });

        const fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
        globalThis.fetch = fetchSpy as unknown as typeof fetch;

        const limits = await refreshAccountPlanLimits(false, true);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(limits).toBeDefined();
      } finally {
        clearEncryptedSession();
        process.env.APPDATA = prevAppData;
        fs.rmSync(tempAppData, { recursive: true, force: true });
      }
    });
  });
});
