import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockLaunchBrowser, mockMarkCleanExit } = vi.hoisted(() => ({
  mockLaunchBrowser: vi.fn(),
  mockMarkCleanExit: vi.fn(),
}));

vi.mock('../../02_BROWSER/launcher.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../02_BROWSER/launcher.js')>();
  return {
    ...actual,
    launchBrowser: mockLaunchBrowser,
    markCleanExit: mockMarkCleanExit,
  };
});

vi.mock('../../08_SECURITY/account-service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../08_SECURITY/account-service.js')>();
  return {
    ...actual,
    getAccountSession: vi.fn(() => null),
  };
});

vi.mock('../../07_BACKEND/api/routes/local-api-auth.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../07_BACKEND/api/routes/local-api-auth.js')>();
  return {
    ...actual,
    requireUserOrAdminAuth: vi.fn(() => ({
      authenticated: true,
      role: 'user',
      scopes: ['*'],
      userId: 'audit-owner-1',
    })),
  };
});

import { ProfileSummaryCard } from '../../01_UI/components/profiles/edit/ProfileSummaryCard.js';
import { processManager } from '../../02_BROWSER/process-manager.js';
import { createProfile } from '../../02_BROWSER/services/profile-service.js';
import { platformAdapter } from '../../02_BROWSER/services/platform-adapter.js';
import { closeDatabase, initSqlEngine, setCustomDatabasePath } from '../../06_DATABASE/connection.js';
import { initializeDatabase } from '../../06_DATABASE/schema.js';
import { handleLegacyProfilesRoutes } from '../../07_BACKEND/api/routes/local-api-profiles-routes.js';
import { setActiveUserId } from '../../07_BACKEND/commercial/session-context.js';
import { getDefaultProfileSettings } from '../../10_CONFIG/shared/constants/defaults.js';

interface RecordedResponse {
  statusCode: number;
  body: string;
}

function createMockResponse(): { res: http.ServerResponse; recorded: RecordedResponse } {
  const recorded: RecordedResponse = { statusCode: 200, body: '' };
  const res = {
    writeHead(status: number) {
      recorded.statusCode = status;
      return res;
    },
    end(chunk?: string | Buffer) {
      recorded.body = chunk ? chunk.toString() : '';
      return res;
    },
  };
  return { res: res as unknown as http.ServerResponse, recorded };
}

const rootDir = path.resolve(__dirname, '../..');

describe('Pre-Release Codebase Audit & Hardening Guards', () => {
  let tempDir: string;

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-prerelease-audit-'));
    await initSqlEngine();
    setCustomDatabasePath(path.join(tempDir, 'prerelease_audit.sqlite'));
    await initializeDatabase();
  });

  afterAll(async () => {
    setActiveUserId(null);
    await closeDatabase();
    if (fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    mockLaunchBrowser.mockReset();
    mockMarkCleanExit.mockReset();
    setActiveUserId('audit-owner-1');
  });

  it('cancels an in-flight startProfile on rapid stopProfile without leaving zombie process or leaked proxy relay', async () => {
    const profile = createProfile({
      name: 'Rapid Start Stop Audit Profile',
      ownerId: 'audit-owner-1',
      settings: getDefaultProfileSettings(),
    });

    const closeTunnelMock = vi.fn();
    const terminateSpy = vi.spyOn(platformAdapter, 'terminateProcess').mockResolvedValue(true);

    let resolveLaunch!: (val: {
      process: ChildProcess;
      pid: number;
      profileId: string;
      startedAt: string;
      executablePath: string;
      storageDir: string;
      proxyTunnel: { port: number; close: () => void };
    }) => void;

    mockLaunchBrowser.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLaunch = resolve;
        }),
    );

    const startPromise = processManager.startProfile(profile.id);
    // Allow startProfile to advance through pre-checks to launchBrowser
    await vi.waitFor(() => {
      expect(mockLaunchBrowser).toHaveBeenCalledTimes(1);
    });

    const stopResult = await processManager.stopProfile(profile.id);
    expect(stopResult.success).toBe(true);

    const fakeChild = { on: vi.fn(), pid: 49211 } as unknown as ChildProcess;
    resolveLaunch({
      process: fakeChild,
      pid: 49211,
      profileId: profile.id,
      startedAt: new Date().toISOString(),
      executablePath: 'chrome.exe',
      storageDir: profile.storagePath,
      proxyTunnel: { port: 45123, close: closeTunnelMock },
    });

    const startResult = await startPromise;
    expect(startResult.success).toBe(false);
    expect(startResult.error).toContain('cancelled');
    expect(closeTunnelMock).toHaveBeenCalledTimes(1);
    expect(terminateSpy).toHaveBeenCalledWith(49211, 2000);
    expect(mockMarkCleanExit).toHaveBeenCalledWith(profile.storagePath, profile.name);
    expect(processManager.isRunning(profile.id)).toBe(false);
  });

  it('enforces profile ownership on /api/v1/profile/stop and /browser/stop compat endpoints', async () => {
    const owned = createProfile({
      name: 'Owned Compat Profile',
      ownerId: 'audit-owner-1',
      settings: getDefaultProfileSettings(),
    });
    const foreign = createProfile({
      name: 'Foreign Compat Profile',
      ownerId: 'audit-owner-2',
      settings: getDefaultProfileSettings(),
    });

    const stopSpy = vi.spyOn(processManager, 'stopProfile').mockResolvedValue({ success: true });

    const foreignMock = createMockResponse();
    const foreignHandled = await handleLegacyProfilesRoutes(
      {} as http.IncomingMessage,
      foreignMock.res,
      '/browser/stop',
      'GET',
      new URL(`http://127.0.0.1/browser/stop?profileId=${encodeURIComponent(foreign.id)}`),
    );
    expect(foreignHandled).toBe(true);
    expect(foreignMock.recorded.statusCode).toBe(404);
    expect(stopSpy).not.toHaveBeenCalled();

    const ownedMock = createMockResponse();
    const ownedHandled = await handleLegacyProfilesRoutes(
      {} as http.IncomingMessage,
      ownedMock.res,
      '/api/v1/profile/stop',
      'GET',
      new URL(`http://127.0.0.1/api/v1/profile/stop?profileId=${encodeURIComponent(owned.id)}`),
    );
    expect(ownedHandled).toBe(true);
    expect(ownedMock.recorded.statusCode).toBe(200);
    expect(stopSpy).toHaveBeenCalledWith(owned.id);
  });

  it('removes competitor branding from user/admin UI surfaces, orphaned legacy auth helpers, and stray console.log', () => {
    const cloudSyncSrc = fs.readFileSync(path.join(rootDir, '01_UI/components/CloudSyncSection.tsx'), 'utf8');
    expect(cloudSyncSrc).toContain('Encrypted Cloud Sync');
    expect(cloudSyncSrc).not.toContain('GoLogin-Style');

    const webAdminJs = fs.readFileSync(path.join(rootDir, '07_BACKEND/server/assets/web-admin.js'), 'utf8');
    expect(webAdminJs).not.toContain('GoLogin-style');
    expect(webAdminJs).not.toContain('GoLogin-Style');
    expect(webAdminJs).not.toContain('GoLogin Parity');
    expect(webAdminJs).not.toContain('MostLogin-Style');
    expect(webAdminJs).not.toContain('MostLogin Parity');
    expect(webAdminJs).not.toContain('Orbita 130 / 140 / 150');
    expect(webAdminJs).not.toContain('Qunkong Synchronizer');

    const licenseEngineSrc = fs.readFileSync(path.join(rootDir, '04_LICENSING/license-engine.ts'), 'utf8');
    expect(licenseEngineSrc).not.toContain('console.log(');

    expect(fs.existsSync(path.join(rootDir, '02_BROWSER/cdp-proxy-authenticator.ts'))).toBe(false);
    expect(fs.existsSync(path.join(rootDir, '02_BROWSER/proxy-auth-extension.ts'))).toBe(false);
  });

  it('renders both Save and Discard/Cancel actions cleanly on ProfileSummaryCard', () => {
    const defaults = getDefaultProfileSettings();
    const profile = {
      id: 'summary-card-1',
      name: 'Audit Card Profile',
      description: '',
      folder: 'General',
      tags: [],
      notes: '',
      status: 'READY' as const,
      createdAt: '2026-12-03T00:00:00.000Z',
      updatedAt: '2026-12-03T00:00:00.000Z',
      storagePath: path.join(os.tmpdir(), 'summary-card-1'),
      settings: defaults,
      pinned: false,
    };

    const dirtyHtml = renderToStaticMarkup(
      React.createElement(ProfileSummaryCard, {
        profile,
        name: profile.name,
        folder: profile.folder,
        settings: defaults,
        proxies: [],
        extensionCount: 0,
        isDirty: true,
        isSaving: false,
        onSave: vi.fn().mockResolvedValue(undefined),
        onCancel: vi.fn(),
        onLaunchOrStop: vi.fn().mockResolvedValue(undefined),
      }),
    );
    expect(dirtyHtml).toContain('Save Profile Changes');
    expect(dirtyHtml).toContain('>Discard<');

    const cleanHtml = renderToStaticMarkup(
      React.createElement(ProfileSummaryCard, {
        profile,
        name: profile.name,
        folder: profile.folder,
        settings: defaults,
        proxies: [],
        extensionCount: 0,
        isDirty: false,
        isSaving: false,
        onSave: vi.fn().mockResolvedValue(undefined),
        onCancel: vi.fn(),
        onLaunchOrStop: vi.fn().mockResolvedValue(undefined),
      }),
    );
    expect(cleanHtml).toContain('>Saved<');
    expect(cleanHtml).toContain('>Cancel<');
  });
});
