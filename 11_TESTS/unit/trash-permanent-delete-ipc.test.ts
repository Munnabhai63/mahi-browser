import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import type http from 'node:http';
import os from 'node:os';
import path from 'node:path';

type IpcHandler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

const { ipcHandlers } = vi.hoisted(() => ({
  ipcHandlers: new Map<string, IpcHandler>(),
}));

vi.mock('../../08_SECURITY/electron-bridge.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../08_SECURITY/electron-bridge.js')>();
  return {
    ...actual,
    ipcMain: {
      ...actual.ipcMain,
      handle: vi.fn((channel: string, handler: IpcHandler) => {
        ipcHandlers.set(channel, handler);
      }),
    },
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
      userId: 'owner-primary',
    })),
  };
});

import { processManager } from '../../02_BROWSER/process-manager.js';
import {
  createProfile,
  getProfileById,
  getTrashProfiles,
  softDeleteProfile,
} from '../../02_BROWSER/services/profile-service.js';
import { closeDatabase, initSqlEngine, setCustomDatabasePath } from '../../06_DATABASE/connection.js';
import { initializeDatabase } from '../../06_DATABASE/schema.js';
import { handleLegacyProfilesRoutes } from '../../07_BACKEND/api/routes/local-api-profiles-routes.js';
import { setActiveUserId } from '../../07_BACKEND/commercial/session-context.js';
import { registerProfileIpcHandlers } from '../../07_BACKEND/ipc/handlers/profiles-ipc.js';
import { getDefaultProfileSettings } from '../../10_CONFIG/shared/constants/defaults.js';

interface RecordedHttpResponse {
  statusCode: number;
  body: string;
}

function createMockResponse(): { res: http.ServerResponse; recorded: RecordedHttpResponse } {
  const recorded: RecordedHttpResponse = { statusCode: 200, body: '' };
  const mockRes = {
    writeHead(status: number) {
      recorded.statusCode = status;
      return mockRes;
    },
    end(chunk?: string | Buffer) {
      recorded.body = chunk ? chunk.toString() : '';
      return mockRes;
    },
  };
  return { res: mockRes as unknown as http.ServerResponse, recorded };
}

describe('Trash Bin Permanent Delete IPC & REST Regression', () => {
  let tempDir: string;

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-trash-perm-ipc-'));
    await initSqlEngine();
    setCustomDatabasePath(path.join(tempDir, 'trash_perm_ipc.sqlite'));
    await initializeDatabase();
    registerProfileIpcHandlers();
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
    setActiveUserId('owner-primary');
  });

  it('permanently deletes a soft-deleted Trash Bin profile via profiles:permanentDelete IPC', async () => {
    const profile = createProfile({
      name: 'Trash IPC Target',
      ownerId: 'owner-primary',
      settings: getDefaultProfileSettings(),
    });
    expect(softDeleteProfile(profile.id, 'owner-primary')).toBe(true);
    expect(getTrashProfiles('owner-primary').some((p) => p.id === profile.id)).toBe(true);

    const handler = ipcHandlers.get('profiles:permanentDelete');
    expect(handler).toBeDefined();

    const deleted = await handler?.({}, profile.id);
    expect(deleted).toBe(true);
    expect(getProfileById(profile.id, 'owner-primary', { includeDeleted: true })).toBeNull();
    expect(getTrashProfiles('owner-primary').some((p) => p.id === profile.id)).toBe(false);
  });

  it('stops a running trashed profile if flagged running before purging', async () => {
    const profile = createProfile({
      name: 'Running Trash Target',
      ownerId: 'owner-primary',
      settings: getDefaultProfileSettings(),
    });
    softDeleteProfile(profile.id, 'owner-primary');

    const isRunningSpy = vi.spyOn(processManager, 'isRunning').mockReturnValueOnce(true);
    const stopSpy = vi.spyOn(processManager, 'stopProfile').mockResolvedValueOnce({ success: true });

    const handler = ipcHandlers.get('profiles:permanentDelete');
    const deleted = await handler?.({}, profile.id);

    expect(deleted).toBe(true);
    expect(isRunningSpy).toHaveBeenCalledWith(profile.id);
    expect(stopSpy).toHaveBeenCalledWith(profile.id);
  });

  it('rejects cross-owner permanent deletion via IPC without removing another owner trash item', async () => {
    const otherProfile = createProfile({
      name: 'Other Owner Trash',
      ownerId: 'owner-secondary',
      settings: getDefaultProfileSettings(),
    });
    expect(softDeleteProfile(otherProfile.id, 'owner-secondary')).toBe(true);

    const handler = ipcHandlers.get('profiles:permanentDelete');
    await expect(handler?.({}, otherProfile.id)).rejects.toThrow(
      `Profile ${otherProfile.id} not found or access denied`,
    );

    expect(getTrashProfiles('owner-secondary').some((p) => p.id === otherProfile.id)).toBe(true);
  });

  it('keeps profiles:delete rejecting already soft-deleted profiles', async () => {
    const profile = createProfile({
      name: 'Already Soft Deleted',
      ownerId: 'owner-primary',
      settings: getDefaultProfileSettings(),
    });
    expect(softDeleteProfile(profile.id, 'owner-primary')).toBe(true);

    const deleteHandler = ipcHandlers.get('profiles:delete');
    expect(deleteHandler).toBeDefined();
    await expect(deleteHandler?.({}, profile.id)).rejects.toThrow(
      `Profile ${profile.id} not found or access denied`,
    );
  });

  it('permanently deletes a soft-deleted profile via DELETE /profiles/:id/permanent and enforces ownership', async () => {
    const owned = createProfile({
      name: 'REST Trash Target',
      ownerId: 'owner-primary',
      settings: getDefaultProfileSettings(),
    });
    const foreign = createProfile({
      name: 'Foreign REST Trash',
      ownerId: 'owner-secondary',
      settings: getDefaultProfileSettings(),
    });
    softDeleteProfile(owned.id, 'owner-primary');
    softDeleteProfile(foreign.id, 'owner-secondary');

    const okMock = createMockResponse();
    const okHandled = await handleLegacyProfilesRoutes(
      {} as http.IncomingMessage,
      okMock.res,
      `/profiles/${owned.id}/permanent`,
      'DELETE',
      new URL(`http://127.0.0.1/profiles/${owned.id}/permanent`),
    );
    expect(okHandled).toBe(true);
    expect(okMock.recorded.statusCode).toBe(200);
    expect(JSON.parse(okMock.recorded.body)).toEqual({ success: true });
    expect(getProfileById(owned.id, 'owner-primary', { includeDeleted: true })).toBeNull();

    const deniedMock = createMockResponse();
    const deniedHandled = await handleLegacyProfilesRoutes(
      {} as http.IncomingMessage,
      deniedMock.res,
      `/profiles/${foreign.id}/permanent`,
      'DELETE',
      new URL(`http://127.0.0.1/profiles/${foreign.id}/permanent`),
    );
    expect(deniedHandled).toBe(true);
    expect(deniedMock.recorded.statusCode).toBe(404);
    expect(getTrashProfiles('owner-secondary').some((p) => p.id === foreign.id)).toBe(true);
  });
});
