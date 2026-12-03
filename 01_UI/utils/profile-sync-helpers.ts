import type { Profile, ProfileSettings } from '../../10_CONFIG/shared/types/profile.js';

export interface ActivateProfilesWithSyncParams {
  selectedProfiles: Profile[];
  selectedIds: string[];
  bulkStartProfiles: (ids: string[], staggerMs?: number) => Promise<unknown>;
  fetchProfiles: (options?: { silent?: boolean }) => Promise<unknown>;
  showToast: (toast: {
    type: 'success' | 'info' | 'warning' | 'error';
    title: string;
    message: string;
  }) => void;
}

/**
 * Starts any stopped selected profiles, refreshes store state, and immediately
 * activates the Multi-Window CDP Synchronizer across the selected windows.
 */
export async function activateProfilesWithSync({
  selectedProfiles,
  selectedIds,
  bulkStartProfiles,
  fetchProfiles,
  showToast,
}: ActivateProfilesWithSyncParams): Promise<string[]> {
  const stoppedIds = selectedProfiles
    .filter((p) => p.status !== 'RUNNING' && p.status !== 'STARTING')
    .map((p) => p.id);

  if (stoppedIds.length > 0) {
    showToast({
      type: 'info',
      title: 'Launching Profiles for Sync',
      message: `Starting ${stoppedIds.length} profile(s)...`,
    });
    await bulkStartProfiles(stoppedIds, 800);
    await new Promise<void>((resolve) => setTimeout(resolve, 650));
  }

  await fetchProfiles({ silent: true });

  const orderedSelectedIds =
    selectedIds.length >= 2 ? [...selectedIds] : selectedProfiles.map((p) => p.id);
  const [masterId, ...slaveIds] = orderedSelectedIds;

  if (masterId && slaveIds.length > 0 && window.mahiAPI?.synchronizerStart) {
    try {
      await window.mahiAPI.synchronizerStart(masterId, slaveIds, {
        syncClicks: true,
        syncTyping: true,
        syncScroll: true,
        syncNavigation: true,
        humanDelayMinMs: 0,
        humanDelayMaxMs: 0,
      });
      const masterName = selectedProfiles.find((p) => p.id === masterId)?.name || 'Master';
      showToast({
        type: 'success',
        title: 'Synchronizer Active',
        message: `Mirroring "${masterName}" to ${slaveIds.length} window(s).`,
      });
    } catch (err) {
      showToast({
        type: 'warning',
        title: 'Profiles Started — Sync Needs Attention',
        message: err instanceof Error ? err.message : 'Activate mirroring from the Synchronizer modal.',
      });
    }
  }

  return orderedSelectedIds;
}

/**
 * Preserves user-configured browser and network settings when regenerating a
 * profile fingerprint.
 */
export function mergePreservedProfileSettings(
  existing: Partial<ProfileSettings> | undefined,
  fresh: ProfileSettings
): ProfileSettings {
  const prevBrowser = existing?.browser;
  return {
    ...fresh,
    browser: {
      ...fresh.browser,
      startupUrl: prevBrowser?.startupUrl || fresh.browser.startupUrl,
      startupUrls: prevBrowser?.startupUrls ?? fresh.browser.startupUrls,
      homepage: prevBrowser?.homepage || fresh.browser.homepage,
      bookmarks: prevBrowser?.bookmarks,
      customExecutablePath: prevBrowser?.customExecutablePath ?? fresh.browser.customExecutablePath,
      enableExtensions: prevBrowser?.enableExtensions ?? fresh.browser.enableExtensions,
      enableSystemExtensions:
        prevBrowser?.enableSystemExtensions ?? fresh.browser.enableSystemExtensions,
      googleServicesEnabled:
        prevBrowser?.googleServicesEnabled ?? fresh.browser.googleServicesEnabled,
      restoreSessionOnStartup:
        prevBrowser?.restoreSessionOnStartup ?? fresh.browser.restoreSessionOnStartup,
      imagesEnabled: prevBrowser?.imagesEnabled ?? fresh.browser.imagesEnabled,
      mediaAutoplayEnabled: prevBrowser?.mediaAutoplayEnabled ?? fresh.browser.mediaAutoplayEnabled,
      disableEncryption: prevBrowser?.disableEncryption ?? fresh.browser.disableEncryption,
    },
    network: existing?.network || fresh.network,
  };
}
