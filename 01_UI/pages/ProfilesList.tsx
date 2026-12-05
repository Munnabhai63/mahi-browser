import type React from 'react';
import { useEffect, useState, useMemo, useCallback, startTransition, Suspense, lazy } from 'react';
import { useProfileStore } from '../stores/useProfileStore.js';
import { useProxyStore } from '../stores/useProxyStore.js';
import { useToastStore } from '../stores/useToastStore.js';
import { reduceSyncProgressMap } from '../utils/phase1-ui-helpers.js';
import {
  activateProfilesWithSync,
  mergePreservedProfileSettings,
} from '../utils/profile-sync-helpers.js';
import type { Profile, ProfileBookmark } from '../../10_CONFIG/shared/types/profile.js';
import type { ProxyItem } from '../../10_CONFIG/shared/types/proxy.js';
import {
  getDefaultProfileSettings,
  generateConsistentEnvironmentSettings,
} from '../../10_CONFIG/shared/constants/defaults.js';
import { ConfirmModal } from '../components/ConfirmModal.js';
import type { NavigationPage } from '../components/Sidebar.js';
import { getFlagEmoji, getCountryNameFromCode } from '../components/CountryFlag.js';
import { useAccountStore } from '../stores/useAccountStore.js';
import { useAutomationStore } from '../stores/useAutomationStore.js';
import { useUiStore } from '../stores/useUiStore.js';
import { PageLoadingFallback } from '../components/PageFallback.js';
import { parseProxyString } from '../components/profiles/profile-proxy-utils.js';
import { ProfileToolbar, type MobileRotatorSummary } from '../components/profiles/ProfileToolbar.js';
import { ProfileTable } from '../components/profiles/ProfileTable.js';
import { QuickCreateModal, BulkCreateModal } from '../components/profiles/ProfileCreationModals.js';
import { StaggerLaunchModal, BulkProxyModal } from '../components/profiles/ProfileBulkModals.js';
import {
  BulkFolderModal,
  BulkTagsModal,
  BulkExtensionsModal,
  BulkBookmarksModal,
  BulkRenameModal,
  BulkShareModal,
  BulkAutomationModal,
} from '../components/profiles/ProfileExtendedBulkModals.js';
import { UniversalProxyModal } from '../components/profiles/ProfileToolsModals.js';
import { QuickProfileDrawer } from '../components/profiles/QuickProfileDrawer.js';

const ProxyConfigModal = lazy(() =>
  import('../components/ProxyConfigModal.js').then((m) => ({ default: m.ProxyConfigModal }))
);
const UniversalBulkImportModal = lazy(() =>
  import('../components/UniversalBulkImportModal.js').then((m) => ({ default: m.UniversalBulkImportModal }))
);
const SynchronizerModal = lazy(() =>
  import('../components/SynchronizerModal.js').then((m) => ({ default: m.SynchronizerModal }))
);
const CloudSyncSection = lazy(() =>
  import('../components/CloudSyncSection.js').then((m) => ({ default: m.CloudSyncSection }))
);
const StarterProfilesSection = lazy(() =>
  import('../components/StarterProfilesSection.js').then((m) => ({ default: m.StarterProfilesSection }))
);

interface ProfilesListProps {
  onNavigate: (page: NavigationPage) => void;
}

export const ProfilesList: React.FC<ProfilesListProps> = ({ onNavigate }) => {
  const {
    profiles,
    loading,
    filter,
    setFilter,
    fetchProfiles,
    createProfile,
    bulkCreateProfiles,
    startProfileDetailed,
    stopProfile,
    bulkStartProfiles,
    bulkStopProfiles,
    bulkUpdateProfiles,
    bulkAssignProxies,
    deleteProfile,
    cloneProfile,
    setSelectedProfileId,
    updateProfile,
  } = useProfileStore();

  const { proxies, fetchProxies, parseAndCreateProxy } = useProxyStore();
  const { showToast } = useToastStore();
  const {
    accountSession,
    unassignedGuestProfiles,
    checkUnassignedGuestProfiles,
    claimGuestProfiles,
    dismissGuestProfilesBanner,
    hasCapability,
  } = useAccountStore();
  const { workflows, fetchWorkflows, runWorkflow, runWorkflowBatch } = useAutomationStore();
  const {
    visibleColumns,
    toggleColumn,
    resetColumns,
    requestedProfileModal,
    clearRequestedProfileModal,
    quickDrawerProfileId,
    openQuickDrawer,
    closeQuickDrawer,
    setActiveProfileFolderTab,
    markProxyUsed,
  } = useUiStore();

  const [isClaimingGuest, setIsClaimingGuest] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [actionTargetIds, setActionTargetIds] = useState<string[] | null>(null);
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [isQuickCreateOpen, setIsQuickCreateOpen] = useState(false);
  const [quickCreating, setQuickCreating] = useState(false);
  const [isBulkModalOpen, setIsBulkModalOpen] = useState(false);
  const [isBulking, setIsBulking] = useState(false);
  const [isUniversalImportOpen, setIsUniversalImportOpen] = useState(false);
  const [isSynchronizerModalOpen, setIsSynchronizerModalOpen] = useState(false);
  const [syncInitialProfileIds, setSyncInitialProfileIds] = useState<string[] | undefined>(undefined);
  const [activeFolderTab, setActiveFolderTab] = useState<string>('ALL');
  const [savedFolderNames, setSavedFolderNames] = useState<string[]>([]);
  const [syncStatuses, setSyncStatuses] = useState<Record<string, string>>({});
  const [syncProgressMap, setSyncProgressMap] = useState<Record<string, { percent: number; stage: string }>>({});
  const [pingingProxyIds, setPingingProxyIds] = useState<Record<string, boolean>>({});
  const [isStaggerLaunchModalOpen, setIsStaggerLaunchModalOpen] = useState(false);
  const [isStaggerLaunching, setIsStaggerLaunching] = useState(false);
  const [staggerProgress, setStaggerProgress] = useState<{
    completed: number;
    total: number;
    profileId: string;
    pid?: number;
    error?: string;
  } | null>(null);
  const [isBulkProxyModalOpen, setIsBulkProxyModalOpen] = useState(false);
  const [isBulkProxySaving, setIsBulkProxySaving] = useState(false);
  const [isBulkFolderModalOpen, setIsBulkFolderModalOpen] = useState(false);
  const [isBulkTagsModalOpen, setIsBulkTagsModalOpen] = useState(false);
  const [isBulkExtensionsModalOpen, setIsBulkExtensionsModalOpen] = useState(false);
  const [isBulkBookmarksModalOpen, setIsBulkBookmarksModalOpen] = useState(false);
  const [isBulkRenameModalOpen, setIsBulkRenameModalOpen] = useState(false);
  const [isBulkShareModalOpen, setIsBulkShareModalOpen] = useState(false);
  const [isBulkAutomationModalOpen, setIsBulkAutomationModalOpen] = useState(false);
  const [isBulkActionSaving, setIsBulkActionSaving] = useState(false);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);
  const [isBulkDeleteModalOpen, setIsBulkDeleteModalOpen] = useState(false);
  const [universalProxyModalProfile, setUniversalProxyModalProfile] = useState<Profile | null>(null);
  const [isSyncActive, setIsSyncActive] = useState(false);
  const [mobileModeEnabled, setMobileModeEnabled] = useState(false);
  const [isTogglingMobileMode, setIsTogglingMobileMode] = useState(false);
  const [launchingMobileId, setLaunchingMobileId] = useState<string | null>(null);
  const [mobileConflictTarget, setMobileConflictTarget] = useState<{
    targetProfile: Profile;
    runningProfileId: string;
    runningProfileName: string;
  } | null>(null);
  const [isSwitchingMobileProfile, setIsSwitchingMobileProfile] = useState(false);
  const [mobileRotatorSummary, setMobileRotatorSummary] = useState<MobileRotatorSummary | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; profile: Profile } | null>(null);
  const [isFolderOverflowOpen, setIsFolderOverflowOpen] = useState(false);
  const [fleetResources, setFleetResources] = useState<Record<string, { pid?: number; memoryMB: number; cpuPercent: number }>>({});
  const [isOptimizingMemory, setIsOptimizingMemory] = useState(false);
  const [proxyConfigTarget, setProxyConfigTarget] = useState<{
    profile: Profile;
    initialProxy?: ProxyItem;
  } | null>(null);
  const [savingProxy, setSavingProxy] = useState(false);
  const [instantCreating, setInstantCreating] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 50;

  useEffect(() => {
    if (requestedProfileModal === 'quick-create') {
      setIsQuickCreateOpen(true);
      clearRequestedProfileModal();
    } else if (requestedProfileModal === 'bulk-create') {
      setIsBulkModalOpen(true);
      clearRequestedProfileModal();
    } else if (requestedProfileModal === 'universal-import') {
      setIsUniversalImportOpen(true);
      clearRequestedProfileModal();
    }
  }, [requestedProfileModal, clearRequestedProfileModal]);

  useEffect(() => {
    if (window.mahiAPI?.getFolders) {
      window.mahiAPI
        .getFolders()
        .then((list) => {
          if (Array.isArray(list)) {
            setSavedFolderNames(list.map((f) => f.name).filter(Boolean));
          }
        })
        .catch(() => {
          /* ignore optional folder preload */
        });
    }
  }, []);

  useEffect(() => {
    if (accountSession?.token) {
      checkUnassignedGuestProfiles().catch((err) => { console.debug('[ProfilesList] guest profile probe failed', err); });
    }
  }, [accountSession?.token, checkUnassignedGuestProfiles]);

  useEffect(() => {
    if (window.mahiAPI?.getAllProfilesSyncStatus) {
      window.mahiAPI.getAllProfilesSyncStatus().then(setSyncStatuses).catch((err) => {
        console.debug('[ProfilesList] Non-critical sync status fetch notice:', err);
      });
    }
  }, []);

  useEffect(() => {
    const unsub = window.mahiAPI?.onSyncProgress?.((ev) => {
      if (ev?.profileId) {
        setSyncProgressMap((prev) => reduceSyncProgressMap(prev, ev));
      }
    });
    return () => {
      unsub?.();
    };
  }, []);

  useEffect(() => {
    const handleGlobalClick = () => {
      setContextMenu(null);
      setIsFolderOverflowOpen(false);
    };
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setContextMenu(null);
        setIsFolderOverflowOpen(false);
      }
    };
    window.addEventListener('click', handleGlobalClick);
    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => {
      window.removeEventListener('click', handleGlobalClick);
      window.removeEventListener('keydown', handleGlobalKeyDown);
    };
  }, []);

  useEffect(() => {
    if (window.mahiAPI) {
      window.mahiAPI.getFleetResources().then((summary) => {
        if (summary?.profiles) {
          setFleetResources((prev) =>
            Object.keys(prev).length === 0 && Object.keys(summary.profiles).length === 0 ? prev : summary.profiles
          );
        }
      });
      const unsub = window.mahiAPI.onFleetResourceUsage((summary) => {
        if (summary?.profiles) {
          setFleetResources((prev) =>
            Object.keys(prev).length === 0 && Object.keys(summary.profiles).length === 0 ? prev : summary.profiles
          );
        }
      });
      return () => unsub();
    }
  }, []);

  const refreshMobileModeStatus = useCallback(async () => {
    try {
      if (!window.mahiAPI?.mobileRotatorGetConfig) return;
      const [cfg, adbStatus, devices] = await Promise.all([
        window.mahiAPI.mobileRotatorGetConfig(),
        window.mahiAPI.mobileRotatorGetAdbStatus ? window.mahiAPI.mobileRotatorGetAdbStatus() : Promise.resolve(null),
        window.mahiAPI.mobileRotatorGetDevices ? window.mahiAPI.mobileRotatorGetDevices() : Promise.resolve([]),
      ]);
      if (cfg && typeof cfg === 'object') {
        setMobileModeEnabled(Boolean(cfg.mobileModeEnabled));
      }
      const deviceList = Array.isArray(devices) ? devices : [];
      const authorizedCount = deviceList.filter((d) => d?.status === 'device').length;
      setMobileRotatorSummary({
        installed: Boolean(adbStatus?.installed),
        authorizedCount,
        method: cfg?.method === 'webhook' ? 'webhook' : 'adb',
        webhookConfigured: Boolean(cfg?.webhookUrl && String(cfg.webhookUrl).trim()),
      });
    } catch (err) {
      console.debug('[ProfilesList] optional mobile rotator probe failed', err);
    }
  }, []);

  useEffect(() => {
    fetchProfiles({ silent: useProfileStore.getState().profiles.length > 0 });
    fetchProxies({ silent: useProxyStore.getState().proxies.length > 0 });
    refreshMobileModeStatus();

    const checkSync = async () => {
      try {
        if (window.mahiAPI) {
          const st = await window.mahiAPI.synchronizerGetStatus();
          if (st) setIsSyncActive(Boolean(st.enabled));
        }
      } catch (err) {
        console.debug('[ProfilesList] synchronizer status poll failed', err);
      }
    };
    checkSync();
    const syncInterval = setInterval(checkSync, 2000);
    return () => clearInterval(syncInterval);
  }, [refreshMobileModeStatus, fetchProxies, fetchProfiles]);

  useEffect(() => {
    setCurrentPage(1);
  }, []);

  const proxyMap = useMemo(() => {
    const map = new Map<string, ProxyItem>();
    for (const px of proxies) map.set(px.id, px);
    return map;
  }, [proxies]);

  const quickDrawerProfile = useMemo(
    () => (quickDrawerProfileId ? profiles.find((p) => p.id === quickDrawerProfileId) || null : null),
    [quickDrawerProfileId, profiles]
  );

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedProfiles = useMemo(
    () => profiles.filter((p) => selectedIdSet.has(p.id)),
    [profiles, selectedIdSet]
  );

  const effectiveTargetIds = useMemo(
    () => actionTargetIds ?? selectedIds,
    [actionTargetIds, selectedIds]
  );
  const effectiveTargetIdSet = useMemo(() => new Set(effectiveTargetIds), [effectiveTargetIds]);
  const effectiveTargetProfiles = useMemo(
    () => profiles.filter((p) => effectiveTargetIdSet.has(p.id)),
    [profiles, effectiveTargetIdSet]
  );

  const runningCount = useMemo(
    () => profiles.filter((p) => p.status === 'RUNNING' || p.status === 'STARTING').length,
    [profiles]
  );

  const folders = useMemo(
    () => [
      'ALL',
      'General',
      ...Array.from(
        new Set([
          ...savedFolderNames,
          ...profiles.map((p) => p.folder || 'General'),
        ])
      ).filter((name) => name !== 'General' && name !== 'ALL'),
    ],
    [profiles, savedFolderNames]
  );

  const filteredProfiles = useMemo(
    () =>
      profiles
        .filter((p) => {
          if (activeFolderTab === 'ANDROID_MOBILE') {
            const isAndroid =
              p.settings?.browser?.userAgent?.includes('Android') ||
              p.settings?.mobile?.enable ||
              p.tags?.includes('Android');
            if (!isAndroid) return false;
          } else if (activeFolderTab !== 'ALL' && (p.folder || 'General') !== activeFolderTab) {
            return false;
          }
          if (filter.searchQuery) {
            const q = filter.searchQuery.toLowerCase();
            const matchName = p.name.toLowerCase().includes(q);
            const matchNotes = (p.notes || '').toLowerCase().includes(q);
            const matchFolder = (p.folder || '').toLowerCase().includes(q);
            if (!matchName && !matchNotes && !matchFolder) return false;
          }
          return true;
        })
        .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))),
    [profiles, activeFolderTab, filter.searchQuery]
  );

  const totalPages = Math.max(1, Math.ceil(filteredProfiles.length / pageSize));
  const paginatedProfiles = useMemo(
    () =>
      filteredProfiles.length > pageSize
        ? filteredProfiles.slice((currentPage - 1) * pageSize, currentPage * pageSize)
        : filteredProfiles,
    [filteredProfiles, currentPage]
  );

  const handlePingProxy = useCallback(async (proxyId: string, e?: React.MouseEvent) => {
    e?.stopPropagation();
    setPingingProxyIds((prev) => {
      if (prev[proxyId]) return prev;
      return { ...prev, [proxyId]: true };
    });
    try {
      await useProxyStore.getState().testProxy({ proxyId });
    } finally {
      setPingingProxyIds((prev) => ({ ...prev, [proxyId]: false }));
    }
  }, []);

  const handleOptimizeMemory = useCallback(async () => {
    setIsOptimizingMemory(true);
    try {
      const res = await window.mahiAPI.optimizeFleetMemory();
      showToast({ type: 'success', title: '⚡ Memory Optimized', message: res.status });
    } catch {
      showToast({ type: 'error', title: 'Optimization Failed', message: 'Could not purge background memory cache.' });
    } finally {
      setIsOptimizingMemory(false);
    }
  }, [showToast]);

  const handleLaunchWithMobileMode = useCallback(
    async (p: Profile) => {
      setLaunchingMobileId(p.id);
      try {
        const res = await startProfileDetailed(p.id, { suppressConflictToast: true });
        if (!res.success && res.code === 'MOBILE_MODE_CONFLICT' && res.runningProfileId) {
          setMobileConflictTarget({
            targetProfile: p,
            runningProfileId: res.runningProfileId,
            runningProfileName: res.runningProfileName || 'another profile',
          });
        }
      } finally {
        setLaunchingMobileId(null);
      }
    },
    [startProfileDetailed]
  );

  const handleQuickCreateSubmit = useCallback(
    async (data: { name: string; folder: string; proxyId: string; notes: string }, runImmediately: boolean) => {
      setQuickCreating(true);
      const defaults = getDefaultProfileSettings();
      try {
        const newP = await createProfile({
          name: data.name,
          folder: data.folder,
          notes: data.notes,
          tags: ['Workspace'],
          settings: {
            ...defaults,
            network: { ...defaults.network, proxyId: data.proxyId || undefined },
          },
        });
        if (newP) {
          setIsQuickCreateOpen(false);
          if (runImmediately) await handleLaunchWithMobileMode(newP);
        }
      } catch (err) {
        console.debug('[ProfilesList] quick create failed (store handled toast)', err);
      } finally {
        setQuickCreating(false);
      }
    },
    [createProfile, handleLaunchWithMobileMode]
  );

  const handleBulkCreateSubmit = useCallback(
    async (data: {
      count: number;
      namePrefix: string;
      folder: string;
      osType: 'random' | 'windows' | 'mac';
      proxyId?: string;
    }) => {
      setIsBulking(true);
      try {
        const res = await bulkCreateProfiles(data);
        if (res && res.length > 0) setIsBulkModalOpen(false);
      } catch (err) {
        console.debug('[ProfilesList] bulk create failed (store handled toast)', err);
      } finally {
        setIsBulking(false);
      }
    },
    [bulkCreateProfiles]
  );

  const handleApplyRawProxyToProfile = useCallback(
    async (profile: Profile, rawInput: string) => {
      try {
        const result = await parseAndCreateProxy(rawInput.trim(), `${profile.name} Proxy`);
        if (result?.proxy) {
          const settings = profile.settings || getDefaultProfileSettings();
          await updateProfile(profile.id, {
            settings: {
              ...settings,
              network: { ...settings.network, proxyId: result.proxy.id, directConnection: false },
            },
          });
          showToast({
            type: 'success',
            title: 'Proxy Assigned',
            message: `Proxy successfully linked to "${profile.name}"!`,
          });
          setUniversalProxyModalProfile(null);
        }
      } catch (err: unknown) {
        showToast({ type: 'error', title: 'Assignment Failed', message: err instanceof Error ? err.message : 'Failed to assign proxy' });
      }
    },
    [parseAndCreateProxy, updateProfile, showToast]
  );

  const handleToggleMobileMode = useCallback(async () => {
    if (!window.mahiAPI?.mobileRotatorSaveConfig) return;
    setIsTogglingMobileMode(true);
    const next = !mobileModeEnabled;
    try {
      await window.mahiAPI.mobileRotatorSaveConfig({ mobileModeEnabled: next });
      setMobileModeEnabled(next);
      await refreshMobileModeStatus();
      if (next) {
        const activeRunning = profiles.filter((p) => p.status === 'RUNNING' || p.status === 'STARTING');
        showToast({
          type: activeRunning.length > 1 ? 'warning' : 'success',
          title: 'Mobile Mode ON',
          message:
            activeRunning.length > 1
              ? `Currently ${activeRunning.length} profiles are running. Stop them to use single-profile IP rotation.`
              : 'Direct profiles will auto-rotate your mobile IP, save it to Notes, and enforce 1 profile at a time.',
        });
      } else {
        showToast({ type: 'info', title: 'Mobile Mode OFF', message: 'Switched back to multi-profile desktop mode.' });
      }
    } catch (err: unknown) {
      showToast({
        type: 'error',
        title: 'Mobile Mode Toggle Failed',
        message: err instanceof Error ? err.message : 'Could not update Mobile Mode configuration',
      });
    } finally {
      setIsTogglingMobileMode(false);
    }
  }, [mobileModeEnabled, profiles, refreshMobileModeStatus, showToast]);

  const handleConfirmMobileStopAndSwitch = useCallback(async () => {
    if (!mobileConflictTarget) return;
    const { targetProfile, runningProfileId } = mobileConflictTarget;
    setIsSwitchingMobileProfile(true);
    try {
      const stopped = await stopProfile(runningProfileId);
      setMobileConflictTarget(null);
      if (stopped) await handleLaunchWithMobileMode(targetProfile);
    } finally {
      setIsSwitchingMobileProfile(false);
    }
  }, [mobileConflictTarget, stopProfile, handleLaunchWithMobileMode]);

  const handleRunOrStop = useCallback(
    async (p: Profile) => {
      if (p.status === 'RUNNING' || p.status === 'STARTING') await stopProfile(p.id);
      else await handleLaunchWithMobileMode(p);
    },
    [stopProfile, handleLaunchWithMobileMode]
  );

  const handleClone = useCallback(
    async (p: Profile) => {
      await cloneProfile({
        sourceProfileId: p.id,
        newName: `${p.name} (Copy)`,
        copyCookies: true,
        copyHistory: false,
        copyExtensions: true,
        copyBrowserSettings: true,
      });
    },
    [cloneProfile]
  );

  const handleExecuteStaggeredLaunch = useCallback(
    async (delayMs: number) => {
      if (selectedIds.length === 0) return;
      setIsStaggerLaunching(true);
      setStaggerProgress({ completed: 0, total: selectedIds.length, profileId: '' });

      const unsub = window.mahiAPI?.onBatchProgress ? window.mahiAPI.onBatchProgress((p) => setStaggerProgress(p)) : () => {};
      try {
        await bulkStartProfiles(selectedIds, delayMs);
        setIsStaggerLaunchModalOpen(false);
      } catch (err: unknown) {
        showToast({ type: 'error', title: 'Batch Launch Error', message: err instanceof Error ? err.message : 'Failed during batch launch' });
      } finally {
        unsub();
        setIsStaggerLaunching(false);
        setStaggerProgress(null);
      }
    },
    [selectedIds, bulkStartProfiles, showToast]
  );

  const handleBulkStop = useCallback(async () => {
    if (selectedIds.length === 0) return;
    await bulkStopProfiles(selectedIds);
  }, [selectedIds, bulkStopProfiles]);

  const handleExecuteBulkProxyAssign = useCallback(
    async (data: { mode: 'single' | 'round-robin' | 'clear'; selectedProxyIds: string[]; rawInput: string }) => {
      if (selectedIds.length === 0) return;
      setIsBulkProxySaving(true);
      try {
        const finalProxyIds = [...data.selectedProxyIds];
        if (data.rawInput.trim()) {
          const lines = data.rawInput.split('\n').map((l) => l.trim()).filter(Boolean);
          for (let i = 0; i < lines.length; i++) {
            try {
              const parsed = await parseAndCreateProxy(lines[i], `Bulk Proxy ${i + 1}`);
              if (parsed?.proxy) finalProxyIds.push(parsed.proxy.id);
            } catch (err) {
              console.debug('[ProfilesList] bulk proxy line parse skipped', { lineIndex: i, err });
            }
          }
        }
        await bulkAssignProxies({
          profileIds: selectedIds,
          proxyIds: finalProxyIds,
          distributionMode: data.mode,
        });
        setIsBulkProxyModalOpen(false);
      } catch (err: unknown) {
        showToast({ type: 'error', title: 'Proxy Assignment Failed', message: err instanceof Error ? err.message : 'Failed to assign proxies' });
      } finally {
        setIsBulkProxySaving(false);
      }
    },
    [selectedIds, parseAndCreateProxy, bulkAssignProxies, showToast]
  );

  const handleInstantCreate = useCallback(async () => {
    if (instantCreating) return;
    setInstantCreating(true);
    const defaults = getDefaultProfileSettings();
    try {
      await createProfile({
        name: `Profile ${profiles.length + 1}`,
        folder: activeFolderTab !== 'ALL' ? activeFolderTab : 'General',
        tags: ['Workspace'],
        settings: defaults,
      });
    } catch (err) {
      console.debug('[ProfilesList] instant create failed (store handled toast)', err);
    } finally {
      setInstantCreating(false);
    }
  }, [instantCreating, createProfile, profiles.length, activeFolderTab]);

  const parseAndApplyProxy = useCallback(
    async (profileId: string, rawText: string) => {
      const s = rawText.trim();
      if (!s) {
        try {
          const { updateProfile: upd } = useProfileStore.getState();
          const defaults = getDefaultProfileSettings();
          await upd(profileId, { settings: { network: { ...defaults.network, directConnection: true, proxyId: undefined } } });
          await fetchProfiles();
          showToast({ type: 'info', title: 'Direct Connection', message: 'Proxy removed.' });
        } catch (err) {
          console.debug('[ProfilesList] direct connection proxy clear failed', err);
        }
        return;
      }

      const parsed = parseProxyString(s);
      if (!parsed) {
        showToast({
          type: 'error',
          title: 'Invalid Proxy Format',
          message: 'Paste format: ip:port:user:pass or host:port or protocol://user:pass@host:port',
        });
        return;
      }

      setSavingProxy(true);
      try {
        showToast({ type: 'info', title: 'Testing Proxy...', message: `Checking ${parsed.host}:${parsed.port}...` });
        const testRes = await window.mahiAPI.testProxy({
          host: parsed.host,
          port: parsed.port,
          protocol: parsed.protocol,
          username: parsed.username,
          password: parsed.password,
          autoDetectProtocol: !parsed.protocolExplicit,
        });
        const resolvedProtocol = testRes.success && testRes.detectedProtocol ? testRes.detectedProtocol : parsed.protocol;
        const countryCode = testRes.countryCode || 'US';
        const countryName = testRes.country || getCountryNameFromCode(countryCode) || 'United States';
        const publicIp = testRes.ip || parsed.host;

        const { createProxy } = useProxyStore.getState();
        const newProxy = await createProxy({
          name: `${resolvedProtocol.toUpperCase()} · ${parsed.host}:${parsed.port}`,
          protocol: resolvedProtocol,
          host: parsed.host,
          port: parsed.port,
          username: parsed.username || '',
          password: parsed.password || '',
          countryRegion: countryCode,
          countryName,
          ip: publicIp,
        });
        if (newProxy) {
          markProxyUsed(newProxy.id);
          const { updateProfile: upd } = useProfileStore.getState();
          const defaults = getDefaultProfileSettings();
          await upd(profileId, {
            settings: { network: { ...defaults.network, directConnection: false, proxyId: newProxy.id } },
          });
          await fetchProxies();
          await fetchProfiles();
          showToast({
            type: testRes.success ? 'success' : 'warning',
            title: testRes.success ? `Proxy Verified (${resolvedProtocol.toUpperCase()})` : 'Proxy Applied',
            message: `${getFlagEmoji(countryCode)} ${countryName} • ${testRes.latencyMs || 0}ms`,
          });
        }
      } catch (err: unknown) {
        showToast({ type: 'error', title: 'Proxy Error', message: err instanceof Error ? err.message : String(err) });
      } finally {
        setSavingProxy(false);
      }
    },
    [fetchProfiles, fetchProxies, showToast, markProxyUsed]
  );

  const handlePasteFromClipboard = useCallback(
    async (profileId: string) => {
      if (savingProxy) return;
      try {
        const text = await navigator.clipboard.readText();
        if (!text?.trim()) {
          showToast({ type: 'error', title: 'Clipboard Empty', message: 'Copy a proxy string first, then click paste.' });
          return;
        }
        await parseAndApplyProxy(profileId, text.trim());
      } catch {
        showToast({ type: 'error', title: 'Clipboard Access', message: 'Please click the cell to paste manually.' });
      }
    },
    [savingProxy, parseAndApplyProxy, showToast]
  );

  const handleClaimGuest = useCallback(async () => {
    setIsClaimingGuest(true);
    try {
      const res = await claimGuestProfiles();
      if (res.success) {
        showToast({
          type: 'success',
          title: 'Profiles Claimed',
          message: `Successfully claimed ${res.claimedCount} guest profile(s) to your account!`,
        });
        await fetchProfiles();
      } else {
        showToast({ type: 'error', title: 'Claim Profiles', message: res.error || 'Failed to claim profiles.' });
      }
    } finally {
      setIsClaimingGuest(false);
    }
  }, [claimGuestProfiles, showToast, fetchProfiles]);

  const handleToggleSelectAll = useCallback(
    (checked: boolean) => {
      setSelectedIds(checked ? filteredProfiles.map((p) => p.id) : []);
    },
    [filteredProfiles]
  );

  const handleToggleSelect = useCallback((id: string, checked: boolean) => {
    setSelectedIds((prev) => (checked ? [...prev, id] : prev.filter((item) => item !== id)));
  }, []);

  const handleRowContextMenu = useCallback((e: React.MouseEvent, profile: Profile) => {
    e.preventDefault();
    const x = Math.min(e.clientX, window.innerWidth - 224 - 16);
    const y = Math.min(e.clientY, window.innerHeight - 380 - 16);
    setContextMenu({ x, y, profile });
  }, []);

  const handleOpenMoreMenu = useCallback((e: React.MouseEvent<HTMLButtonElement>, profile: Profile) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(12, Math.min(rect.right - 224, window.innerWidth - 236));
    const y = Math.max(12, Math.min(rect.bottom + 6, window.innerHeight - 380));
    setContextMenu((prev) => (prev?.profile.id === profile.id ? null : { x, y, profile }));
  }, []);

  const handleOpenQuickSettings = useCallback(
    (id: string) => {
      setSelectedProfileId(id);
      openQuickDrawer(id);
    },
    [setSelectedProfileId, openQuickDrawer]
  );

  const handleOpenHistory = useCallback(
    (id: string) => {
      closeQuickDrawer();
      setSelectedProfileId(id);
      onNavigate('history');
    },
    [closeQuickDrawer, setSelectedProfileId, onNavigate]
  );

  const handleOpenFolderForProfile = useCallback((id: string) => {
    setActionTargetIds([id]);
    setIsBulkFolderModalOpen(true);
  }, []);

  const handleOpenShareForProfile = useCallback((id: string) => {
    setActionTargetIds([id]);
    setIsBulkShareModalOpen(true);
  }, []);

  const handleOpenAutomationForProfile = useCallback(
    (id: string) => {
      setActionTargetIds([id]);
      void fetchWorkflows();
      setIsBulkAutomationModalOpen(true);
    },
    [fetchWorkflows]
  );

  const handleCopyRunLink = useCallback(
    async (profile: Profile) => {
      const link = `mahibrowser://run/${profile.id}`;
      try {
        await navigator.clipboard.writeText(link);
        showToast({ type: 'success', title: 'Run Link Copied', message: `Copied ${link}` });
      } catch {
        showToast({ type: 'info', title: 'Run Link', message: link });
      }
    },
    [showToast]
  );

  const handleCopyProfileId = useCallback(
    async (profile: Profile) => {
      try {
        await navigator.clipboard.writeText(profile.id);
        showToast({ type: 'success', title: 'Profile ID Copied', message: profile.id });
      } catch {
        showToast({ type: 'info', title: 'Profile ID', message: profile.id });
      }
    },
    [showToast]
  );

  const handleTogglePin = useCallback(
    async (profile: Profile) => {
      const nextPinned = !profile.pinned;
      await updateProfile(profile.id, { pinned: nextPinned });
      showToast({
        type: 'success',
        title: nextPinned ? 'Profile Pinned' : 'Profile Unpinned',
        message: nextPinned ? `"${profile.name}" pinned to top of table.` : `"${profile.name}" unpinned.`,
      });
    },
    [updateProfile, showToast]
  );

  const handleRefreshProfiles = useCallback(() => {
    void fetchProfiles();
  }, [fetchProfiles]);

  const handleSelectFolderTab = useCallback(
    (folder: string) => {
      startTransition(() => {
        setActiveFolderTab(folder);
        setActiveProfileFolderTab(folder);
      });
    },
    [setActiveProfileFolderTab]
  );

  const handleToggleFolderOverflow = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setIsFolderOverflowOpen((prev) => !prev);
  }, []);

  const handleCloseFolderOverflow = useCallback(() => {
    setIsFolderOverflowOpen(false);
  }, []);

  const handleClearFilter = useCallback(() => {
    setFilter({ searchQuery: '' });
    startTransition(() => {
      setActiveFolderTab('ALL');
      setActiveProfileFolderTab('ALL');
    });
  }, [setFilter, setActiveProfileFolderTab]);

  const handlePrevPage = useCallback(() => {
    setCurrentPage((p) => Math.max(1, p - 1));
  }, []);

  const handleNextPage = useCallback(() => {
    setCurrentPage((p) => Math.min(totalPages, p + 1));
  }, [totalPages]);

  const handleOpenSettings = useCallback(
    (id: string) => {
      closeQuickDrawer();
      setSelectedProfileId(id);
      onNavigate('profile-settings');
    },
    [closeQuickDrawer, setSelectedProfileId, onNavigate]
  );

  const handleCloseContextMenu = useCallback(() => {
    setContextMenu(null);
  }, []);

  const handleExportCookies = useCallback(
    (id: string) => {
      closeQuickDrawer();
      setSelectedProfileId(id);
      onNavigate('cookies');
    },
    [closeQuickDrawer, setSelectedProfileId, onNavigate]
  );

  const handleCreateFolder = useCallback(
    async (name: string) => {
      const cleanName = name.trim();
      if (!cleanName) return;
      try {
        if (window.mahiAPI?.createFolder) {
          await window.mahiAPI.createFolder({ name: cleanName });
        }
        setSavedFolderNames((prev) => (prev.includes(cleanName) ? prev : [...prev, cleanName]));
        setActiveFolderTab(cleanName);
        setActiveProfileFolderTab(cleanName);
        showToast({ type: 'success', title: 'Folder Created', message: `Folder "${cleanName}" ready.` });
      } catch (err: unknown) {
        showToast({
          type: 'error',
          title: 'Folder Create Failed',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [showToast, setActiveProfileFolderTab]
  );

  const handleBulkDelete = useCallback(async () => {
    if (selectedIds.length === 0) return;
    setIsBulkDeleting(true);
    try {
      const count = selectedIds.length;
      for (const id of selectedIds) await deleteProfile(id);
      setSelectedIds([]);
      setIsBulkDeleteModalOpen(false);
      showToast({ type: 'info', title: 'Profiles Deleted', message: `Successfully moved ${count} profile(s) to Trash.` });
    } catch (err: unknown) {
      showToast({ type: 'error', title: 'Bulk Delete Error', message: err instanceof Error ? err.message : 'Failed to delete some profiles' });
    } finally {
      setIsBulkDeleting(false);
    }
  }, [selectedIds, deleteProfile, showToast]);

  const handleRunSelectedProfiles = useCallback(() => {
    if (selectedIds.length === 0) return;
    if (mobileModeEnabled && selectedIds.length > 1) {
      showToast({
        type: 'warning',
        title: 'Mobile Mode: 1 Profile Limit',
        message: 'Mobile Mode allows only 1 active profile at a time. Run profiles one-by-one or turn off Mobile Mode.',
      });
      return;
    }
    if (selectedIds.length === 1 && selectedProfiles[0]) {
      void handleLaunchWithMobileMode(selectedProfiles[0]);
      return;
    }
    setIsStaggerLaunchModalOpen(true);
  }, [selectedIds.length, selectedProfiles, mobileModeEnabled, showToast, handleLaunchWithMobileMode]);

  const handleRunWithSync = useCallback(async () => {
    if (!hasCapability('automation.synchronizer')) {
      showToast({
        type: 'warning',
        title: 'Synchronizer Plan Required',
        message: 'Upgrade to Growth or Ultimate to mirror actions across windows.',
      });
      return;
    }
    if (mobileModeEnabled) {
      showToast({
        type: 'warning',
        title: 'Mobile Mode Conflict',
        message: 'Turn off Mobile Mode to run multiple synced windows.',
      });
      return;
    }
    if (selectedProfiles.length < 2) {
      showToast({
        type: 'info',
        title: 'Select 2+ Profiles',
        message: 'Select at least 2 profiles to run with Multi-Window Synchronizer.',
      });
      return;
    }
    const orderedIds = await activateProfilesWithSync({
      selectedProfiles,
      selectedIds,
      bulkStartProfiles,
      fetchProfiles,
      showToast,
    });
    setSyncInitialProfileIds(orderedIds);
    setIsSynchronizerModalOpen(true);
  }, [hasCapability, mobileModeEnabled, selectedProfiles, selectedIds, bulkStartProfiles, fetchProfiles, showToast]);

  const handleBulkFolderSave = useCallback(
    async (folderName: string) => {
      if (effectiveTargetIds.length === 0 || !folderName.trim()) return;
      setIsBulkActionSaving(true);
      const cleanFolder = folderName.trim();
      try {
        if (!folders.includes(cleanFolder) && window.mahiAPI?.createFolder) {
          await window.mahiAPI.createFolder({ name: cleanFolder }).catch(() => undefined);
          setSavedFolderNames((prev) => (prev.includes(cleanFolder) ? prev : [...prev, cleanFolder]));
        }
        await bulkUpdateProfiles({ profileIds: effectiveTargetIds, folder: cleanFolder });
        setIsBulkFolderModalOpen(false);
        setActionTargetIds(null);
      } finally {
        setIsBulkActionSaving(false);
      }
    },
    [effectiveTargetIds, folders, bulkUpdateProfiles]
  );

  const handleBulkTagsSave = useCallback(
    async (data: { addTags: string; removeTags: string }) => {
      if (selectedIds.length === 0) return;
      setIsBulkActionSaving(true);
      try {
        const addTags = data.addTags.split(',').map((t) => t.trim()).filter(Boolean);
        const removeTags = data.removeTags.split(',').map((t) => t.trim()).filter(Boolean);
        await bulkUpdateProfiles({
          profileIds: selectedIds,
          addTags: addTags.length > 0 ? addTags : undefined,
          removeTags: removeTags.length > 0 ? removeTags : undefined,
        });
        setIsBulkTagsModalOpen(false);
      } finally {
        setIsBulkActionSaving(false);
      }
    },
    [selectedIds, bulkUpdateProfiles]
  );

  const handleBulkShareSave = useCallback(
    async (workspaceId: string, permissionLevel: 'VIEW' | 'RUN' | 'EDIT' | 'ADMIN') => {
      if (effectiveTargetProfiles.length === 0 || !window.mahiAPI?.teamWorkspaceShareProfile) return;
      let sharedCount = 0;
      for (const p of effectiveTargetProfiles) {
        let cloudId = p.id;
        if (window.mahiAPI.uploadProfileToCloud) {
          try {
            const uploadRes = await window.mahiAPI.uploadProfileToCloud(p.id);
            if (uploadRes?.cloudProfile?.id) cloudId = uploadRes.cloudProfile.id;
          } catch {
            /* continue with profile ID if local share or already uploaded */
          }
        }
        await window.mahiAPI.teamWorkspaceShareProfile(workspaceId, {
          cloudProfileId: cloudId,
          localProfileId: p.id,
          permissionLevel,
        });
        sharedCount++;
      }
      showToast({
        type: 'success',
        title: 'Profiles Shared',
        message: `Shared ${sharedCount} profile(s) to workspace.`,
      });
      setIsBulkShareModalOpen(false);
      setActionTargetIds(null);
    },
    [effectiveTargetProfiles, showToast]
  );

  const handleBulkInstallWebStore = useCallback(
    async (url: string) => {
      if (!window.mahiAPI?.installFromWebStoreUrl) return;
      let ok = 0;
      for (const id of selectedIds) {
        try {
          await window.mahiAPI.installFromWebStoreUrl(id, url);
          ok++;
        } catch (err: unknown) {
          showToast({
            type: 'error',
            title: 'Extension Install Error',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (ok > 0) {
        showToast({ type: 'success', title: 'Extensions Updated', message: `Installed extension on ${ok} profile(s).` });
      }
    },
    [selectedIds, showToast]
  );

  const handleBulkInstallLocalExt = useCallback(
    async (folderPath: string, customName?: string) => {
      if (!window.mahiAPI?.installExtension) return;
      let ok = 0;
      for (const id of selectedIds) {
        try {
          await window.mahiAPI.installExtension({ profileId: id, sourcePath: folderPath, name: customName });
          ok++;
        } catch (err: unknown) {
          showToast({
            type: 'error',
            title: 'Extension Install Error',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (ok > 0) {
        showToast({ type: 'success', title: 'Extensions Updated', message: `Installed local extension on ${ok} profile(s).` });
      }
    },
    [selectedIds, showToast]
  );

  const handleBulkRemoveExt = useCallback(
    async (extensionId: string) => {
      if (!window.mahiAPI?.removeExtension) return;
      let ok = 0;
      for (const id of selectedIds) {
        try {
          await window.mahiAPI.removeExtension(id, extensionId);
          ok++;
        } catch {
          /* skip profiles where extension isn't installed */
        }
      }
      if (ok > 0) {
        showToast({ type: 'info', title: 'Extension Removed', message: `Removed from ${ok} profile(s).` });
      }
    },
    [selectedIds, showToast]
  );

  const handleBulkBookmarksSave = useCallback(
    async (bookmarks: ProfileBookmark[]) => {
      if (selectedProfiles.length === 0) return;
      setIsBulkActionSaving(true);
      try {
        for (const p of selectedProfiles) {
          const base = p.settings || getDefaultProfileSettings();
          await updateProfile(p.id, {
            settings: {
              ...base,
              browser: { ...base.browser, bookmarks },
            },
          });
        }
        setIsBulkBookmarksModalOpen(false);
      } finally {
        setIsBulkActionSaving(false);
      }
    },
    [selectedProfiles, updateProfile]
  );

  const handleBulkRenameSingle = useCallback(
    async (profileId: string, newName: string) => {
      setIsBulkActionSaving(true);
      try {
        await updateProfile(profileId, { name: newName });
        setIsBulkRenameModalOpen(false);
      } finally {
        setIsBulkActionSaving(false);
      }
    },
    [updateProfile]
  );

  const handleBulkRenameBatch = useCallback(
    async (prefix: string, startIndex: number) => {
      setIsBulkActionSaving(true);
      try {
        for (let i = 0; i < selectedIds.length; i++) {
          await updateProfile(selectedIds[i], { name: `${prefix} ${startIndex + i}` });
        }
        setIsBulkRenameModalOpen(false);
      } finally {
        setIsBulkActionSaving(false);
      }
    },
    [selectedIds, updateProfile]
  );

  const handleBulkClone = useCallback(async () => {
    if (selectedProfiles.length === 0) return;
    let cloned = 0;
    for (const p of selectedProfiles) {
      const res = await cloneProfile({
        sourceProfileId: p.id,
        newName: `${p.name} (Copy)`,
        copyCookies: true,
        copyHistory: false,
        copyExtensions: true,
        copyBrowserSettings: true,
      });
      if (!res) break;
      cloned++;
    }
    if (cloned > 1) {
      showToast({ type: 'success', title: 'Profiles Cloned', message: `Cloned ${cloned} profiles.` });
    }
  }, [selectedProfiles, cloneProfile, showToast]);

  const handleBulkExportProfiles = useCallback(async () => {
    if (selectedProfiles.length === 0) return;
    if (!window.mahiAPI?.openSaveDialog) {
      onNavigate('export');
      return;
    }
    try {
      const isSingle = selectedProfiles.length === 1;
      const defaultPath = isSingle
        ? `${selectedProfiles[0].name.replace(/[^a-zA-Z0-9_-]/g, '_')}.mahi-profile`
        : `MAHI_Profiles_${selectedProfiles.length}_${new Date().toISOString().slice(0, 10)}.mahi-backup`;
      const savePath = await window.mahiAPI.openSaveDialog({
        title: isSingle ? `Export ${selectedProfiles[0].name}` : `Export ${selectedProfiles.length} Profiles`,
        defaultPath,
        filters: [
          {
            name: isSingle ? 'Mahi Profile Archive (*.mahi-profile)' : 'Mahi Workspace Backup (*.mahi-backup)',
            extensions: [isSingle ? 'mahi-profile' : 'mahi-backup'],
          },
        ],
      });
      if (!savePath) return;

      if (isSingle) {
        const res = await window.mahiAPI.exportProfile({
          profileId: selectedProfiles[0].id,
          targetFilePath: savePath,
          includeCookies: true,
          includeHistory: false,
          includeExtensions: true,
          includeBrowserSettings: true,
        });
        if (res.success) {
          showToast({ type: 'success', title: 'Export Complete', message: `Saved to ${res.filePath}` });
        }
      } else {
        const res = await window.mahiAPI.exportBulkProfiles({
          profileIds: selectedIds,
          targetFilePath: savePath,
          includeCookies: true,
          includeHistory: false,
          includeExtensions: true,
        });
        if (res.success) {
          showToast({ type: 'success', title: 'Bulk Export Complete', message: `Archived ${res.profileCount} profiles.` });
        }
      }
    } catch (err: unknown) {
      showToast({ type: 'error', title: 'Export Failed', message: err instanceof Error ? err.message : String(err) });
    }
  }, [selectedProfiles, selectedIds, onNavigate, showToast]);

  const handleBulkExportCookies = useCallback(async () => {
    if (selectedProfiles.length === 0 || !window.mahiAPI) return;
    try {
      if (selectedProfiles.length === 1) {
        const p = selectedProfiles[0];
        const savePath = await window.mahiAPI.openSaveDialog({
          title: `Export Cookies - ${p.name}`,
          defaultPath: `${p.name.replace(/[^a-zA-Z0-9_-]/g, '_')}_cookies.txt`,
          filters: [{ name: 'Netscape Cookie File (*.txt)', extensions: ['txt'] }],
        });
        if (!savePath) return;
        await window.mahiAPI.exportNetscapeCookies(p.id, savePath);
        showToast({ type: 'success', title: 'Cookies Exported', message: `Saved Netscape cookies to ${savePath}` });
        return;
      }

      const bundle: Array<{ profileId: string; profileName: string; cookies: unknown }> = [];
      for (const p of selectedProfiles) {
        const raw = await window.mahiAPI.exportCookies({
          profileId: p.id,
          format: 'json',
          includeSensitive: true,
        });
        let parsed: unknown = raw;
        try {
          parsed = JSON.parse(raw);
        } catch {
          parsed = raw;
        }
        bundle.push({ profileId: p.id, profileName: p.name, cookies: parsed });
      }
      const jsonStr = JSON.stringify(bundle, null, 2);
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `mahi_cookies_${selectedProfiles.length}_profiles.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast({
        type: 'success',
        title: 'Cookies Exported',
        message: `Exported cookies for ${selectedProfiles.length} profiles.`,
      });
    } catch (err: unknown) {
      showToast({ type: 'error', title: 'Cookie Export Failed', message: err instanceof Error ? err.message : String(err) });
    }
  }, [selectedProfiles, showToast]);

  const applyRefreshedFingerprint = useCallback(
    async (p: Profile) => {
      const currentUa = p.settings?.browser?.userAgent || '';
      const isAndroid = currentUa.includes('Android') || Boolean(p.settings?.mobile?.enable);
      const os: 'windows' | 'macos' | 'linux' | 'android' = isAndroid
        ? 'android'
        : currentUa.includes('Macintosh')
          ? 'macos'
          : currentUa.includes('Linux')
            ? 'linux'
            : 'windows';
      const freshSettings = window.mahiAPI?.generateStatisticalFingerprint
        ? await window.mahiAPI.generateStatisticalFingerprint({
            os,
            engine: p.settings?.browser?.engine || 'chrome',
            deviceCategory: isAndroid ? 'mobile' : 'desktop',
          })
        : generateConsistentEnvironmentSettings({
            os,
            engine: p.settings?.browser?.engine || 'chrome',
            deviceCategory: isAndroid ? 'mobile' : 'desktop',
          });

      await updateProfile(p.id, {
        settings: mergePreservedProfileSettings(p.settings, freshSettings),
      });
    },
    [updateProfile]
  );

  const handleRefreshProfileFingerprint = useCallback(
    async (p: Profile) => {
      await applyRefreshedFingerprint(p);
      showToast({
        type: 'success',
        title: 'Fingerprint Refreshed',
        message: `Generated a new coherent fingerprint for "${p.name}".`,
      });
    },
    [applyRefreshedFingerprint, showToast]
  );

  const handleAssignProxyToProfile = useCallback(
    async (profileId: string, proxyId: string | undefined) => {
      const target = profiles.find((item) => item.id === profileId);
      const currentNetwork = target?.settings?.network || getDefaultProfileSettings().network;
      if (proxyId) {
        markProxyUsed(proxyId);
      }
      await updateProfile(profileId, {
        settings: {
          network: {
            ...currentNetwork,
            directConnection: !proxyId,
            proxyId,
          },
        },
      });
      await fetchProfiles({ silent: true });
    },
    [profiles, updateProfile, fetchProfiles, markProxyUsed]
  );

  const handleSaveProfileNote = useCallback(
    async (profileId: string, notes: string) => {
      await updateProfile(profileId, { notes });
    },
    [updateProfile]
  );

  const handleOpenAddProxyForProfile = useCallback((profile: Profile) => {
    setProxyConfigTarget({ profile, initialProxy: undefined });
  }, []);

  const handleOpenEditProxyForProfile = useCallback((profile: Profile, proxy: ProxyItem) => {
    setProxyConfigTarget({ profile, initialProxy: proxy });
  }, []);

  const handleNavigateToProxies = useCallback(() => {
    closeQuickDrawer();
    onNavigate('proxies');
  }, [closeQuickDrawer, onNavigate]);

  const handleTestProxyItem = useCallback(
    async (proxy: ProxyItem) => {
      const res = await window.mahiAPI.testProxy({
        proxyId: proxy.id,
        host: proxy.host,
        port: proxy.port,
        protocol: proxy.protocol,
        username: proxy.username,
      });
      await fetchProxies();
      if (res.success) {
        showToast({
          type: 'success',
          title: 'Proxy Live',
          message: `${getFlagEmoji(res.countryCode)} ${res.country || proxy.countryName || proxy.host} • ${res.latencyMs}ms`,
        });
      } else {
        showToast({
          type: 'error',
          title: 'Proxy Test Failed',
          message: res.errorMessage || 'Could not reach proxy server.',
        });
      }
    },
    [fetchProxies, showToast]
  );

  const handleBulkUpdateFingerprint = useCallback(async () => {
    if (selectedProfiles.length === 0) return;
    let updatedCount = 0;
    for (const p of selectedProfiles) {
      await applyRefreshedFingerprint(p);
      updatedCount++;
    }
    showToast({
      type: 'success',
      title: 'Fingerprints Updated',
      message: `Generated fresh coherent fingerprints for ${updatedCount} profile(s).`,
    });
  }, [selectedProfiles, applyRefreshedFingerprint, showToast]);

  const handleOpenBulkAutomation = useCallback(() => {
    setActionTargetIds(null);
    void fetchWorkflows();
    setIsBulkAutomationModalOpen(true);
  }, [fetchWorkflows]);

  const handleRunBulkAutomation = useCallback(
    async (workflowId: string, delayMs: number) => {
      if (effectiveTargetIds.length === 0) return;
      if (effectiveTargetIds.length === 1) {
        await runWorkflow({ workflowId, profileId: effectiveTargetIds[0] });
      } else {
        await runWorkflowBatch({ workflowId, profileIds: effectiveTargetIds, delayMs });
      }
      setIsBulkAutomationModalOpen(false);
      setActionTargetIds(null);
    },
    [effectiveTargetIds, runWorkflow, runWorkflowBatch]
  );

  return (
    <div className="h-full flex flex-col bg-white dark:bg-slate-950 overflow-hidden font-sans">
      <ProfileToolbar
        hasSessionToken={Boolean(accountSession?.token)}
        unassignedGuestCount={unassignedGuestProfiles?.length || 0}
        isClaimingGuest={isClaimingGuest}
        onClaimGuestProfiles={handleClaimGuest}
        onDismissGuestBanner={dismissGuestProfilesBanner}
        folders={folders}
        activeFolderTab={activeFolderTab}
        onSelectFolderTab={handleSelectFolderTab}
        onCreateFolder={handleCreateFolder}
        isFolderOverflowOpen={isFolderOverflowOpen}
        onToggleFolderOverflow={handleToggleFolderOverflow}
        onCloseFolderOverflow={handleCloseFolderOverflow}
        onNavigate={onNavigate}
        mobileModeEnabled={mobileModeEnabled}
        isTogglingMobileMode={isTogglingMobileMode}
        onToggleMobileMode={handleToggleMobileMode}
        mobileRotatorSummary={mobileRotatorSummary}
        onRefreshMobileModeStatus={refreshMobileModeStatus}
        searchQuery={filter.searchQuery || ''}
        onSearchChange={(q) => setFilter({ searchQuery: q })}
        loading={loading}
        onRefreshProfiles={handleRefreshProfiles}
        onOpenUniversalImport={() => setIsUniversalImportOpen(true)}
        isSyncActive={isSyncActive}
        onOpenSynchronizer={() => {
          setSyncInitialProfileIds(undefined);
          setIsSynchronizerModalOpen(true);
        }}
        runningCount={runningCount}
        isOptimizingMemory={isOptimizingMemory}
        onOptimizeMemory={handleOptimizeMemory}
        visibleColumns={visibleColumns}
        onToggleColumn={toggleColumn}
        onResetColumns={resetColumns}
        selectedIdsCount={selectedIds.length}
        onClearSelection={() => setSelectedIds([])}
        onOpenStaggerLaunch={handleRunSelectedProfiles}
        onRunWithSync={handleRunWithSync}
        onBulkStop={handleBulkStop}
        onOpenBulkFolder={() => {
          setActionTargetIds(null);
          setIsBulkFolderModalOpen(true);
        }}
        onOpenBulkProxy={() => setIsBulkProxyModalOpen(true)}
        onOpenBulkShare={() => {
          setActionTargetIds(null);
          setIsBulkShareModalOpen(true);
        }}
        onOpenBulkTags={() => setIsBulkTagsModalOpen(true)}
        onOpenBulkExtensions={() => setIsBulkExtensionsModalOpen(true)}
        onOpenBulkBookmarks={() => setIsBulkBookmarksModalOpen(true)}
        onOpenBulkRename={() => setIsBulkRenameModalOpen(true)}
        onBulkClone={handleBulkClone}
        onBulkExportProfiles={handleBulkExportProfiles}
        onBulkExportCookies={handleBulkExportCookies}
        onBulkUpdateFingerprint={handleBulkUpdateFingerprint}
        onOpenBulkDelete={() => setIsBulkDeleteModalOpen(true)}
        onOpenBulkAutomation={handleOpenBulkAutomation}
      />

      {activeFolderTab === 'CLOUD_SYNC' ? (
        <div className="flex-1 overflow-auto bg-slate-50 dark:bg-slate-950">
          <Suspense fallback={<PageLoadingFallback label="Loading Cloud Sync..." />}>
            <CloudSyncSection onNavigate={onNavigate} onProfileRestored={handleRefreshProfiles} />
          </Suspense>
        </div>
      ) : activeFolderTab === 'STARTER_TEMPLATES' || profiles.length === 0 ? (
        <div className="flex-1 overflow-auto bg-slate-50 dark:bg-slate-950">
          <Suspense fallback={<PageLoadingFallback label="Loading Templates..." />}>
            <StarterProfilesSection
              onNavigate={onNavigate}
              onOpenUniversalImport={() => setIsUniversalImportOpen(true)}
              isStandaloneTab={profiles.length > 0 && activeFolderTab === 'STARTER_TEMPLATES'}
              onSwitchToAllProfiles={() => handleSelectFolderTab('ALL')}
            />
          </Suspense>
        </div>
      ) : (
        <ProfileTable
          profilesCount={profiles.length}
          loading={loading}
          filteredProfiles={filteredProfiles}
          paginatedProfiles={paginatedProfiles}
          proxies={proxies}
          proxyMap={proxyMap}
          visibleColumns={visibleColumns}
          selectedIdSet={selectedIdSet}
          mobileModeEnabled={mobileModeEnabled}
          launchingMobileId={launchingMobileId}
          syncStatuses={syncStatuses}
          syncProgressMap={syncProgressMap}
          fleetResources={fleetResources}
          pingingProxyIds={pingingProxyIds}
          searchQuery={filter.searchQuery || ''}
          activeFolderTab={activeFolderTab}
          onClearFilter={handleClearFilter}
          onToggleSelectAll={handleToggleSelectAll}
          onToggleSelect={handleToggleSelect}
          instantCreating={instantCreating}
          onInstantCreate={handleInstantCreate}
          currentPage={currentPage}
          pageSize={pageSize}
          totalPages={totalPages}
          onPrevPage={handlePrevPage}
          onNextPage={handleNextPage}
          onContextMenu={handleRowContextMenu}
          onOpenMoreMenu={handleOpenMoreMenu}
          onOpenQuickSettings={handleOpenQuickSettings}
          onRunOrStop={handleRunOrStop}
          onSaveNote={handleSaveProfileNote}
          onPingProxy={handlePingProxy}
          onAssignProxy={handleAssignProxyToProfile}
          onOpenAddProxy={handleOpenAddProxyForProfile}
          onOpenEditProxy={handleOpenEditProxyForProfile}
          onPasteFromClipboard={handlePasteFromClipboard}
          onNavigateToProxies={handleNavigateToProxies}
          onOpenSettings={handleOpenSettings}
          onOpenFolderForProfile={handleOpenFolderForProfile}
          onOpenShareForProfile={handleOpenShareForProfile}
          onClone={handleClone}
          onOpenCookies={handleExportCookies}
          onOpenHistory={handleOpenHistory}
          onCopyRunLink={handleCopyRunLink}
          onCopyProfileId={handleCopyProfileId}
          onTogglePin={handleTogglePin}
          onDelete={setDeleteTargetId}
          onOpenAutomationForProfile={handleOpenAutomationForProfile}
          contextMenu={contextMenu}
          onCloseContextMenu={handleCloseContextMenu}
        />
      )}

      <Suspense fallback={null}>
        {proxyConfigTarget && (
          <ProxyConfigModal
            profile={proxyConfigTarget.profile}
            initialProxy={proxyConfigTarget.initialProxy}
            isOpen={true}
            onClose={() => setProxyConfigTarget(null)}
          />
        )}
        {isUniversalImportOpen && (
          <UniversalBulkImportModal isOpen={true} onClose={() => setIsUniversalImportOpen(false)} />
        )}
        {isSynchronizerModalOpen && (
          <SynchronizerModal
            isOpen={true}
            initialProfileIds={syncInitialProfileIds}
            onClose={() => {
              setIsSynchronizerModalOpen(false);
              setSyncInitialProfileIds(undefined);
            }}
          />
        )}
      </Suspense>

      {isQuickCreateOpen && (
        <QuickCreateModal
          defaultName={`Profile ${profiles.length + 1}`}
          proxies={proxies}
          isCreating={quickCreating}
          onClose={() => setIsQuickCreateOpen(false)}
          onOpenAdvanced={() => onNavigate('create-profile')}
          onSubmit={handleQuickCreateSubmit}
        />
      )}

      {isBulkModalOpen && (
        <BulkCreateModal
          proxies={proxies}
          isBulking={isBulking}
          onClose={() => setIsBulkModalOpen(false)}
          onSubmit={handleBulkCreateSubmit}
        />
      )}

      {universalProxyModalProfile && (
        <UniversalProxyModal
          profile={universalProxyModalProfile}
          onClose={() => setUniversalProxyModalProfile(null)}
          onFetchProxies={fetchProxies}
          onApplyProxy={handleApplyRawProxyToProfile}
        />
      )}

      {isStaggerLaunchModalOpen && (
        <StaggerLaunchModal
          selectedCount={selectedIds.length}
          isLaunching={isStaggerLaunching}
          progress={staggerProgress}
          onClose={() => setIsStaggerLaunchModalOpen(false)}
          onLaunch={handleExecuteStaggeredLaunch}
        />
      )}

      {isBulkProxyModalOpen && (
        <BulkProxyModal
          selectedCount={selectedIds.length}
          proxies={proxies}
          isSaving={isBulkProxySaving}
          onClose={() => setIsBulkProxyModalOpen(false)}
          onApply={handleExecuteBulkProxyAssign}
        />
      )}

      {isBulkFolderModalOpen && (
        <BulkFolderModal
          selectedCount={effectiveTargetIds.length}
          existingFolders={folders}
          isSaving={isBulkActionSaving}
          onClose={() => {
            setIsBulkFolderModalOpen(false);
            setActionTargetIds(null);
          }}
          onApply={handleBulkFolderSave}
        />
      )}

      {isBulkTagsModalOpen && (
        <BulkTagsModal
          selectedProfiles={selectedProfiles}
          isSaving={isBulkActionSaving}
          onClose={() => setIsBulkTagsModalOpen(false)}
          onSave={handleBulkTagsSave}
        />
      )}

      {isBulkExtensionsModalOpen && (
        <BulkExtensionsModal
          selectedProfiles={selectedProfiles}
          onClose={() => setIsBulkExtensionsModalOpen(false)}
          onInstallWebStore={handleBulkInstallWebStore}
          onInstallLocal={handleBulkInstallLocalExt}
          onRemoveExtension={handleBulkRemoveExt}
        />
      )}

      {isBulkBookmarksModalOpen && (
        <BulkBookmarksModal
          selectedProfiles={selectedProfiles}
          isSaving={isBulkActionSaving}
          onClose={() => setIsBulkBookmarksModalOpen(false)}
          onSave={handleBulkBookmarksSave}
        />
      )}

      {isBulkRenameModalOpen && (
        <BulkRenameModal
          selectedProfiles={selectedProfiles}
          isSaving={isBulkActionSaving}
          onClose={() => setIsBulkRenameModalOpen(false)}
          onSaveSingle={handleBulkRenameSingle}
          onSaveBatch={handleBulkRenameBatch}
        />
      )}

      {isBulkShareModalOpen && (
        <BulkShareModal
          selectedProfiles={effectiveTargetProfiles}
          onClose={() => {
            setIsBulkShareModalOpen(false);
            setActionTargetIds(null);
          }}
          onNavigate={onNavigate}
          onShare={handleBulkShareSave}
        />
      )}

      {isBulkAutomationModalOpen && (
        <BulkAutomationModal
          selectedProfiles={effectiveTargetProfiles}
          workflows={workflows}
          onClose={() => {
            setIsBulkAutomationModalOpen(false);
            setActionTargetIds(null);
          }}
          onNavigate={onNavigate}
          onRunWorkflow={handleRunBulkAutomation}
        />
      )}

      <ConfirmModal
        isOpen={deleteTargetId !== null}
        title="Delete Profile"
        message="Are you sure you want to delete this profile? All cookies, cache, and history files will be removed permanently."
        confirmLabel="Delete"
        isDestructive
        onConfirm={async () => {
          if (deleteTargetId) {
            await deleteProfile(deleteTargetId);
            setDeleteTargetId(null);
          }
        }}
        onCancel={() => setDeleteTargetId(null)}
      />

      <ConfirmModal
        isOpen={isBulkDeleteModalOpen}
        title={`Delete ${selectedIds.length} Profiles`}
        message={`Are you sure you want to delete all ${selectedIds.length} selected profiles? All associated browser cookies, local caches, and session data will be permanently removed.`}
        confirmLabel={isBulkDeleting ? 'Deleting...' : `Delete All (${selectedIds.length})`}
        isDestructive
        onConfirm={handleBulkDelete}
        onCancel={() => setIsBulkDeleteModalOpen(false)}
      />

      <ConfirmModal
        isOpen={Boolean(mobileConflictTarget)}
        title="Mobile Mode: Stop Running Profile First?"
        message={
          mobileConflictTarget
            ? `Mobile Mode allows only 1 running profile at a time so IP rotation never interrupts another session. "${mobileConflictTarget.runningProfileName}" is currently running. Stop it, rotate to a fresh IP, and launch "${mobileConflictTarget.targetProfile.name}"?`
            : ''
        }
        confirmLabel={isSwitchingMobileProfile ? 'Stopping & Switching...' : 'Stop & Run Profile'}
        cancelLabel="Cancel"
        onConfirm={handleConfirmMobileStopAndSwitch}
        onCancel={() => {
          if (!isSwitchingMobileProfile) setMobileConflictTarget(null);
        }}
      />

      {quickDrawerProfile && (
        <QuickProfileDrawer
          profile={quickDrawerProfile}
          proxies={proxies}
          proxy={
            quickDrawerProfile.settings?.network?.proxyId
              ? proxyMap.get(quickDrawerProfile.settings.network.proxyId)
              : undefined
          }
          folders={folders}
          onClose={closeQuickDrawer}
          onUpdateProfile={updateProfile}
          onCreateFolder={handleCreateFolder}
          onRunOrStop={handleRunOrStop}
          onRefreshFingerprint={handleRefreshProfileFingerprint}
          onOpenProxySelector={setUniversalProxyModalProfile}
          onPasteProxyFromClipboard={handlePasteFromClipboard}
          onAssignProxy={handleAssignProxyToProfile}
          onTestProxy={handleTestProxyItem}
          onOpenCookies={handleExportCookies}
          onOpenHistory={handleOpenHistory}
          onOpenFullSettings={handleOpenSettings}
          onClone={handleClone}
          onDelete={setDeleteTargetId}
          onShowToast={showToast}
        />
      )}
    </div>
  );
};
