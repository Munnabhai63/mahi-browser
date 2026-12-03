import type React from 'react';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Globe2,
  Play,
  PlaySquare,
  Plus,
  Search,
  Smartphone,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import {
  generateConsistentEnvironmentSettings,
  getDefaultProfileSettings,
} from '../../10_CONFIG/shared/constants/defaults.js';
import type { Profile } from '../../10_CONFIG/shared/types/profile.js';
import type { ProxyItem } from '../../10_CONFIG/shared/types/proxy.js';
import { ConfirmModal } from '../components/ConfirmModal.js';
import { getFlagEmoji } from '../components/CountryFlag.js';
import { PageLoadingFallback } from '../components/PageFallback.js';
import type { NavigationPage } from '../components/Sidebar.js';
import { BulkProxyModal, StaggerLaunchModal } from '../components/profiles/ProfileBulkModals.js';
import {
  BulkAutomationModal,
  BulkFolderModal,
  BulkShareModal,
} from '../components/profiles/ProfileExtendedBulkModals.js';
import { ProfileTable } from '../components/profiles/ProfileTable.js';
import { BULK_PILL_CLASS, ColumnCustomizerButton } from '../components/profiles/ProfileToolbar.js';
import { UniversalProxyModal } from '../components/profiles/ProfileToolsModals.js';
import { QuickProfileDrawer } from '../components/profiles/QuickProfileDrawer.js';
import { parseProxyString } from '../components/profiles/profile-proxy-utils.js';
import { useAccountStore } from '../stores/useAccountStore.js';
import { useAutomationStore } from '../stores/useAutomationStore.js';
import { useProfileStore } from '../stores/useProfileStore.js';
import { useProxyStore } from '../stores/useProxyStore.js';
import { useToastStore } from '../stores/useToastStore.js';
import { useUiStore } from '../stores/useUiStore.js';
import {
  ANDROID_DEVICE_PRESETS,
  type AndroidPresetKey,
  buildAndroidPresetCreateDto,
  isAndroidProfile,
} from '../utils/android-presets.js';
import {
  activateProfilesWithSync,
  mergePreservedProfileSettings,
} from '../utils/profile-sync-helpers.js';

const ProxyConfigModal = lazy(() =>
  import('../components/ProxyConfigModal.js').then((m) => ({ default: m.ProxyConfigModal }))
);
const SynchronizerModal = lazy(() =>
  import('../components/SynchronizerModal.js').then((m) => ({ default: m.SynchronizerModal }))
);

interface CloudPhoneManagerProps {
  onNavigate: (page: NavigationPage) => void;
}

const ANDROID_PAGE_SIZE = 25;

export const CloudPhoneManager: React.FC<CloudPhoneManagerProps> = ({ onNavigate }) => {
  const {
    profiles,
    loading,
    fetchProfiles,
    createProfile,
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
  const { hasCapability } = useAccountStore();
  const { workflows, fetchWorkflows, runWorkflow, runWorkflowBatch } = useAutomationStore();
  const {
    visibleColumns,
    toggleColumn,
    resetColumns,
    quickDrawerProfileId,
    openQuickDrawer,
    closeQuickDrawer,
    markProxyUsed,
    setPreferredWizardOs,
  } = useUiStore();

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [actionTargetIds, setActionTargetIds] = useState<string[] | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [isDeployingPreset, setIsDeployingPreset] = useState(false);
  const [isQuickDeployOpen, setIsQuickDeployOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; profile: Profile } | null>(null);
  const [pingingProxyIds, setPingingProxyIds] = useState<Record<string, boolean>>({});
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const [isBulkDeleteOpen, setIsBulkDeleteOpen] = useState(false);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);
  const [isBulkProxyOpen, setIsBulkProxyOpen] = useState(false);
  const [isBulkProxySaving, setIsBulkProxySaving] = useState(false);
  const [isBulkFolderOpen, setIsBulkFolderOpen] = useState(false);
  const [isBulkShareOpen, setIsBulkShareOpen] = useState(false);
  const [isBulkAutomationOpen, setIsBulkAutomationOpen] = useState(false);
  const [isBulkActionSaving, setIsBulkActionSaving] = useState(false);
  const [isStaggerLaunchOpen, setIsStaggerLaunchOpen] = useState(false);
  const [isStaggerLaunching, setIsStaggerLaunching] = useState(false);
  const [staggerProgress, setStaggerProgress] = useState<{
    completed: number;
    total: number;
    profileId: string;
    pid?: number;
    error?: string;
  } | null>(null);
  const [isSynchronizerOpen, setIsSynchronizerOpen] = useState(false);
  const [syncInitialProfileIds, setSyncInitialProfileIds] = useState<string[] | undefined>(undefined);
  const [universalProxyModalProfile, setUniversalProxyModalProfile] = useState<Profile | null>(null);
  const [proxyConfigTarget, setProxyConfigTarget] = useState<{
    profile: Profile;
    initialProxy?: ProxyItem;
  } | null>(null);
  const quickDeployRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void fetchProfiles({ silent: true });
    void fetchProxies();
  }, [fetchProfiles, fetchProxies]);

  useEffect(() => {
    const closeGlobal = (e: MouseEvent) => {
      if (contextMenu) setContextMenu(null);
      if (quickDeployRef.current && !quickDeployRef.current.contains(e.target as Node)) {
        setIsQuickDeployOpen(false);
      }
    };
    window.addEventListener('click', closeGlobal);
    return () => window.removeEventListener('click', closeGlobal);
  }, [contextMenu]);

  const proxyMap = useMemo(() => {
    const map = new Map<string, ProxyItem>();
    for (const px of proxies) map.set(px.id, px);
    return map;
  }, [proxies]);

  const androidProfiles = useMemo(
    () =>
      profiles
        .filter((p) => !p.deletedAt && isAndroidProfile(p))
        .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))),
    [profiles]
  );

  const filteredProfiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return androidProfiles;
    return androidProfiles.filter((p) => {
      const px = p.settings?.network?.proxyId ? proxyMap.get(p.settings.network.proxyId) : undefined;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.notes || '').toLowerCase().includes(q) ||
        (p.tags || []).some((t) => t.toLowerCase().includes(q)) ||
        (px?.host || '').toLowerCase().includes(q) ||
        (px?.countryName || '').toLowerCase().includes(q)
      );
    });
  }, [androidProfiles, searchQuery, proxyMap]);

  const totalPages = Math.max(1, Math.ceil(filteredProfiles.length / ANDROID_PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedProfiles = useMemo(() => {
    const start = (safePage - 1) * ANDROID_PAGE_SIZE;
    return filteredProfiles.slice(start, start + ANDROID_PAGE_SIZE);
  }, [filteredProfiles, safePage]);

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedProfiles = useMemo(
    () => androidProfiles.filter((p) => selectedIdSet.has(p.id)),
    [androidProfiles, selectedIdSet]
  );
  const effectiveTargetIds = actionTargetIds && actionTargetIds.length > 0 ? actionTargetIds : selectedIds;
  const effectiveTargetProfiles = useMemo(() => {
    const set = new Set(effectiveTargetIds);
    return androidProfiles.filter((p) => set.has(p.id));
  }, [androidProfiles, effectiveTargetIds]);

  const folders = useMemo(
    () =>
      Array.from(
        new Set(['Android Devices', 'General', ...androidProfiles.map((p) => p.folder || 'General').filter(Boolean)])
      ),
    [androidProfiles]
  );

  const quickDrawerProfile = useMemo(
    () => (quickDrawerProfileId ? androidProfiles.find((p) => p.id === quickDrawerProfileId) || null : null),
    [quickDrawerProfileId, androidProfiles]
  );

  const handleOpenCustomAndroid = useCallback(() => {
    setIsQuickDeployOpen(false);
    setPreferredWizardOs('android');
    onNavigate('create-profile');
  }, [setPreferredWizardOs, onNavigate]);

  const handleQuickDeployPreset = useCallback(
    async (deviceModel: AndroidPresetKey) => {
      setIsDeployingPreset(true);
      setIsQuickDeployOpen(false);
      try {
        const dto = buildAndroidPresetCreateDto(deviceModel);
        const created = await createProfile(dto);
        if (created) {
          showToast({
            type: 'success',
            title: 'Android Device Created',
            message: `Created "${created.name}".`,
          });
          await fetchProfiles({ silent: true });
        }
      } catch (err: unknown) {
        showToast({
          type: 'error',
          title: 'Creation Failed',
          message: err instanceof Error ? err.message : 'Could not deploy Android preset',
        });
      } finally {
        setIsDeployingPreset(false);
      }
    },
    [createProfile, fetchProfiles, showToast]
  );

  const handleRunOrStop = useCallback(
    async (p: Profile) => {
      if (p.status === 'RUNNING' || p.status === 'STARTING') {
        await stopProfile(p.id);
        return;
      }
      const res = await startProfileDetailed(p.id);
      if (!res.success && !res.error?.includes('Cancelled')) {
        showToast({
          type: 'error',
          title: 'Launch Failed',
          message: res.error || `Could not launch "${p.name}".`,
        });
      }
    },
    [stopProfile, startProfileDetailed, showToast]
  );

  const handleAssignProxy = useCallback(
    async (profileId: string, proxyId: string | undefined) => {
      const target = profiles.find((item) => item.id === profileId);
      const currentNetwork = target?.settings?.network || getDefaultProfileSettings().network;
      if (proxyId) markProxyUsed(proxyId);
      await updateProfile(profileId, {
        settings: { network: { ...currentNetwork, directConnection: !proxyId, proxyId } },
      });
      await fetchProfiles({ silent: true });
    },
    [profiles, markProxyUsed, updateProfile, fetchProfiles]
  );

  const handlePasteProxy = useCallback(
    async (profileId: string) => {
      try {
        const text = await navigator.clipboard.readText();
        const parsed = parseProxyString(text || '');
        if (!parsed) {
          showToast({ type: 'error', title: 'Invalid Proxy', message: 'Clipboard did not contain a valid proxy.' });
          return;
        }
        const created = await parseAndCreateProxy(text.trim(), `${parsed.host}:${parsed.port}`);
        if (created?.proxy) {
          await handleAssignProxy(profileId, created.proxy.id);
          showToast({ type: 'success', title: 'Proxy Assigned', message: `Linked ${created.proxy.host}:${created.proxy.port}.` });
        }
      } catch {
        showToast({ type: 'error', title: 'Clipboard Access', message: 'Please open the proxy menu to paste manually.' });
      }
    },
    [parseAndCreateProxy, handleAssignProxy, showToast]
  );

  const handlePingProxy = useCallback(
    async (proxyId: string, e?: React.MouseEvent) => {
      e?.stopPropagation();
      const target = proxies.find((item) => item.id === proxyId);
      if (!target || !window.mahiAPI?.testProxy) return;
      setPingingProxyIds((prev) => ({ ...prev, [proxyId]: true }));
      try {
        const res = await window.mahiAPI.testProxy({
          proxyId: target.id,
          host: target.host,
          port: target.port,
          protocol: target.protocol,
          username: target.username,
        });
        await fetchProxies();
        if (res.success) {
          showToast({
            type: 'success',
            title: 'Proxy Live',
            message: `${getFlagEmoji(res.countryCode)} ${res.country || target.countryName || target.host} · ${res.latencyMs}ms`,
          });
        } else {
          showToast({ type: 'error', title: 'Proxy Offline', message: res.errorMessage || 'Could not reach proxy.' });
        }
      } finally {
        setPingingProxyIds((prev) => ({ ...prev, [proxyId]: false }));
      }
    },
    [proxies, fetchProxies, showToast]
  );

  const handleTestProxyItem = useCallback(
    async (proxy: ProxyItem) => {
      await handlePingProxy(proxy.id);
    },
    [handlePingProxy]
  );

  const handleApplyRawProxy = useCallback(
    async (profile: Profile, rawInput: string) => {
      const result = await parseAndCreateProxy(rawInput.trim(), `${profile.name} Proxy`);
      if (result?.proxy) {
        await handleAssignProxy(profile.id, result.proxy.id);
        setUniversalProxyModalProfile(null);
      }
    },
    [parseAndCreateProxy, handleAssignProxy]
  );

  const handleRunSelected = useCallback(() => {
    if (selectedIds.length === 0) return;
    if (selectedIds.length === 1 && selectedProfiles[0]) {
      void handleRunOrStop(selectedProfiles[0]);
      return;
    }
    setIsStaggerLaunchOpen(true);
  }, [selectedIds.length, selectedProfiles, handleRunOrStop]);

  const handleExecuteStaggerLaunch = useCallback(
    async (delayMs: number) => {
      if (selectedIds.length === 0) return;
      setIsStaggerLaunching(true);
      setStaggerProgress({ completed: 0, total: selectedIds.length, profileId: '' });
      const unsub = window.mahiAPI?.onBatchProgress ? window.mahiAPI.onBatchProgress((p) => setStaggerProgress(p)) : () => {};
      try {
        await bulkStartProfiles(selectedIds, delayMs);
        setIsStaggerLaunchOpen(false);
      } finally {
        unsub();
        setIsStaggerLaunching(false);
        setStaggerProgress(null);
      }
    },
    [selectedIds, bulkStartProfiles]
  );

  const handleRunWithSync = useCallback(async () => {
    if (!hasCapability('automation.synchronizer')) {
      showToast({ type: 'warning', title: 'Synchronizer Plan Required', message: 'Upgrade to Growth or Ultimate to mirror actions across windows.' });
      return;
    }
    if (selectedProfiles.length < 2) {
      showToast({ type: 'info', title: 'Select 2+ Profiles', message: 'Select at least 2 Android profiles to run with Synchronizer.' });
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
    setIsSynchronizerOpen(true);
  }, [hasCapability, selectedProfiles, selectedIds, bulkStartProfiles, fetchProfiles, showToast]);

  const handleBulkProxyAssign = useCallback(
    async (data: { mode: 'single' | 'round-robin' | 'clear'; selectedProxyIds: string[]; rawInput: string }) => {
      if (selectedIds.length === 0) return;
      setIsBulkProxySaving(true);
      try {
        const finalIds = [...data.selectedProxyIds];
        if (data.rawInput.trim()) {
          const lines = data.rawInput.split('\n').map((l) => l.trim()).filter(Boolean);
          for (let i = 0; i < lines.length; i++) {
            const parsed = await parseAndCreateProxy(lines[i], `Android Proxy ${i + 1}`).catch(() => null);
            if (parsed?.proxy) finalIds.push(parsed.proxy.id);
          }
        }
        await bulkAssignProxies({ profileIds: selectedIds, proxyIds: finalIds, distributionMode: data.mode });
        setIsBulkProxyOpen(false);
      } finally {
        setIsBulkProxySaving(false);
      }
    },
    [selectedIds, parseAndCreateProxy, bulkAssignProxies]
  );

  const handleBulkDelete = useCallback(async () => {
    if (selectedIds.length === 0) return;
    setIsBulkDeleting(true);
    try {
      const count = selectedIds.length;
      for (const id of selectedIds) await deleteProfile(id);
      setSelectedIds([]);
      setIsBulkDeleteOpen(false);
      showToast({ type: 'info', title: 'Profiles Deleted', message: `Moved ${count} Android profile(s) to Trash.` });
    } finally {
      setIsBulkDeleting(false);
    }
  }, [selectedIds, deleteProfile, showToast]);

  const emptyStateNode = (
    <div className="h-full flex flex-col items-center justify-center p-12 text-center bg-white dark:bg-slate-950">
      <div className="w-12 h-12 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mb-3">
        <Smartphone className="w-6 h-6" />
      </div>
      <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">No Android profiles yet</h3>
      <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mt-1 mb-5">
        Add a custom Android mobile profile or deploy a pre-configured device preset in one click.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2 mb-5">
        {ANDROID_DEVICE_PRESETS.map((preset) => (
          <button
            key={preset.key}
            type="button"
            disabled={isDeployingPreset}
            onClick={() => void handleQuickDeployPreset(preset.key)}
            className="px-3 py-1.5 rounded-full text-xs font-medium border border-slate-200 dark:border-slate-700 bg-slate-50 hover:bg-slate-100 dark:bg-slate-900 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 transition-colors disabled:opacity-50"
          >
            {preset.pillLabel}
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={handleOpenCustomAndroid}
        className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-sm shadow-emerald-600/15 transition-colors"
      >
        <Plus className="w-3.5 h-3.5" />
        <span>Add Android Profile</span>
      </button>
    </div>
  );

  return (
    <div className="h-full flex flex-col bg-white dark:bg-slate-950 overflow-hidden font-sans">
      {/* Minimal Top Toolbar Strip */}
      <div className="bg-white dark:bg-slate-900 border-b border-slate-200/80 dark:border-slate-800 px-5 py-2.5 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <div className="relative w-60 shrink-0">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setCurrentPage(1);
              }}
              placeholder="Search profiles..."
              className="w-full pl-8 pr-7 py-1.5 bg-slate-100/80 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700/60 rounded-lg text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:border-emerald-500 transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-0.5"
                title="Clear search"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="h-4 w-px bg-slate-200 dark:bg-slate-800 shrink-0" />

          <button
            type="button"
            onClick={() => setSearchQuery('')}
            className="px-2.5 py-1.5 rounded-lg text-xs bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-semibold whitespace-nowrap"
          >
            All profiles
          </button>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="relative" ref={quickDeployRef}>
            <button
              type="button"
              disabled={isDeployingPreset}
              onClick={() => setIsQuickDeployOpen((prev) => !prev)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200/80 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <span>Quick Deploy</span>
              <ChevronDown className={`w-3.5 h-3.5 text-slate-400 transition-transform ${isQuickDeployOpen ? 'rotate-180' : ''}`} />
            </button>

            {isQuickDeployOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-64 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl z-40 p-1.5 text-xs animate-in fade-in zoom-in-95 duration-100">
                {ANDROID_DEVICE_PRESETS.map((preset) => (
                  <button
                    key={preset.key}
                    type="button"
                    disabled={isDeployingPreset}
                    onClick={() => void handleQuickDeployPreset(preset.key)}
                    className="w-full px-2.5 py-2 rounded-lg text-left hover:bg-slate-100 dark:hover:bg-slate-800 flex items-start gap-2.5 transition-colors"
                  >
                    <Smartphone className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="font-medium text-slate-800 dark:text-slate-100">{preset.label}</div>
                      <div className="text-[0.625rem] text-slate-400 truncate">{preset.osSummary}</div>
                    </div>
                  </button>
                ))}
                <div className="h-px bg-slate-100 dark:bg-slate-800 my-1" />
                <button
                  type="button"
                  onClick={handleOpenCustomAndroid}
                  className="w-full px-2.5 py-1.5 rounded-lg text-left text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 font-medium flex items-center gap-2"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Custom Android Profile</span>
                </button>
              </div>
            )}
          </div>

          <ColumnCustomizerButton
            visibleColumns={visibleColumns}
            onToggleColumn={toggleColumn}
            onResetColumns={resetColumns}
          />
        </div>
      </div>

      {/* Neutral Light-Gray Bulk Action Pills */}
      {selectedIds.length > 0 && (
        <div className="bg-white dark:bg-slate-900 border-b border-slate-200/80 dark:border-slate-800 px-5 py-2.5 flex flex-wrap items-center gap-1.5 animate-in fade-in duration-150">
          <button
            type="button"
            onClick={() => setSelectedIds([])}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-200 hover:bg-slate-300/80 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-900 dark:text-slate-100 transition-colors"
            title="Clear selection"
          >
            <span>Selected {selectedIds.length}</span>
            <X className="w-3.5 h-3.5" />
          </button>

          <button type="button" onClick={handleRunSelected} className={BULK_PILL_CLASS}>
            <Play className="w-3 h-3" />
            <span>Run profile</span>
          </button>

          <button type="button" onClick={() => void handleRunWithSync()} className={BULK_PILL_CLASS}>
            <Sparkles className="w-3 h-3" />
            <span>Run with Sync</span>
          </button>

          <button type="button" onClick={() => void bulkStopProfiles(selectedIds)} className={BULK_PILL_CLASS}>
            <Square className="w-3 h-3" />
            <span>Stop profile</span>
          </button>

          <button type="button" onClick={() => setIsBulkProxyOpen(true)} className={BULK_PILL_CLASS}>
            <Globe2 className="w-3 h-3" />
            <span>Proxy</span>
          </button>

          <button type="button" onClick={() => setIsBulkDeleteOpen(true)} className={BULK_PILL_CLASS}>
            <Trash2 className="w-3 h-3" />
            <span>Delete</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActionTargetIds(null);
              void fetchWorkflows();
              setIsBulkAutomationOpen(true);
            }}
            className={BULK_PILL_CLASS}
          >
            <PlaySquare className="w-3 h-3" />
            <span>Automation</span>
          </button>
        </div>
      )}

      <ProfileTable
        profilesCount={androidProfiles.length}
        loading={loading}
        filteredProfiles={filteredProfiles}
        paginatedProfiles={paginatedProfiles}
        proxies={proxies}
        proxyMap={proxyMap}
        visibleColumns={visibleColumns}
        selectedIdSet={selectedIdSet}
        mobileModeEnabled={false}
        launchingMobileId={null}
        syncStatuses={{}}
        syncProgressMap={{}}
        fleetResources={{}}
        pingingProxyIds={pingingProxyIds}
        searchQuery={searchQuery}
        activeFolderTab="ALL"
        onClearFilter={() => setSearchQuery('')}
        onToggleSelectAll={(checked) => setSelectedIds(checked ? filteredProfiles.map((p) => p.id) : [])}
        onToggleSelect={(id, checked) =>
          setSelectedIds((prev) => (checked ? [...prev, id] : prev.filter((item) => item !== id)))
        }
        instantCreating={isDeployingPreset}
        onInstantCreate={() => void handleQuickDeployPreset('pixel8')}
        currentPage={safePage}
        pageSize={ANDROID_PAGE_SIZE}
        totalPages={totalPages}
        onPrevPage={() => setCurrentPage((p) => Math.max(1, p - 1))}
        onNextPage={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
        onContextMenu={(e, p) => {
          e.preventDefault();
          setContextMenu({
            x: Math.min(e.clientX, window.innerWidth - 240),
            y: Math.min(e.clientY, window.innerHeight - 396),
            profile: p,
          });
        }}
        onOpenMoreMenu={(e, p) => {
          e.stopPropagation();
          const rect = e.currentTarget.getBoundingClientRect();
          setContextMenu((prev) =>
            prev?.profile.id === p.id
              ? null
              : {
                  x: Math.max(12, Math.min(rect.right - 224, window.innerWidth - 236)),
                  y: Math.max(12, Math.min(rect.bottom + 6, window.innerHeight - 380)),
                  profile: p,
                }
          );
        }}
        onOpenQuickSettings={(id) => {
          setSelectedProfileId(id);
          openQuickDrawer(id);
        }}
        onRunOrStop={handleRunOrStop}
        onSaveNote={async (profileId, notes) => {
          await updateProfile(profileId, { notes });
        }}
        onPingProxy={handlePingProxy}
        onAssignProxy={handleAssignProxy}
        onOpenAddProxy={(p) => setProxyConfigTarget({ profile: p })}
        onOpenEditProxy={(p, px) => setProxyConfigTarget({ profile: p, initialProxy: px })}
        onPasteFromClipboard={handlePasteProxy}
        onNavigateToProxies={() => {
          closeQuickDrawer();
          onNavigate('proxies');
        }}
        onOpenSettings={(id) => {
          closeQuickDrawer();
          setSelectedProfileId(id);
          onNavigate('profile-settings');
        }}
        onOpenFolderForProfile={(id) => {
          setActionTargetIds([id]);
          setIsBulkFolderOpen(true);
        }}
        onOpenShareForProfile={(id) => {
          setActionTargetIds([id]);
          setIsBulkShareOpen(true);
        }}
        onClone={async (p) => {
          await cloneProfile({
            sourceProfileId: p.id,
            newName: `${p.name} (Copy)`,
            copyCookies: true,
            copyHistory: false,
            copyExtensions: true,
            copyBrowserSettings: true,
          });
        }}
        onOpenCookies={(id) => {
          closeQuickDrawer();
          setSelectedProfileId(id);
          onNavigate('cookies');
        }}
        onOpenHistory={(id) => {
          closeQuickDrawer();
          setSelectedProfileId(id);
          onNavigate('history');
        }}
        onCopyRunLink={async (p) => {
          const link = `mahibrowser://run/${p.id}`;
          await navigator.clipboard.writeText(link).catch(() => undefined);
          showToast({ type: 'success', title: 'Run Link Copied', message: link });
        }}
        onCopyProfileId={async (p) => {
          await navigator.clipboard.writeText(p.id).catch(() => undefined);
          showToast({ type: 'success', title: 'Profile ID Copied', message: p.id });
        }}
        onTogglePin={async (p) => {
          await updateProfile(p.id, { pinned: !p.pinned });
        }}
        onDelete={setDeleteTargetId}
        onOpenAutomationForProfile={(id) => {
          setActionTargetIds([id]);
          void fetchWorkflows();
          setIsBulkAutomationOpen(true);
        }}
        contextMenu={contextMenu}
        onCloseContextMenu={() => setContextMenu(null)}
        emptyState={emptyStateNode}
      />

      {proxyConfigTarget && (
        <Suspense fallback={<PageLoadingFallback label="Loading Proxy Editor..." />}>
          <ProxyConfigModal
            profile={proxyConfigTarget.profile}
            initialProxy={proxyConfigTarget.initialProxy}
            isOpen
            onClose={() => setProxyConfigTarget(null)}
          />
        </Suspense>
      )}

      {universalProxyModalProfile && (
        <UniversalProxyModal
          profile={universalProxyModalProfile}
          onClose={() => setUniversalProxyModalProfile(null)}
          onFetchProxies={fetchProxies}
          onApplyProxy={handleApplyRawProxy}
        />
      )}

      {isSynchronizerOpen && (
        <Suspense fallback={<PageLoadingFallback label="Loading Synchronizer..." />}>
          <SynchronizerModal
            isOpen
            initialProfileIds={syncInitialProfileIds}
            onClose={() => {
              setIsSynchronizerOpen(false);
              setSyncInitialProfileIds(undefined);
            }}
          />
        </Suspense>
      )}

      {isStaggerLaunchOpen && (
        <StaggerLaunchModal
          selectedCount={selectedIds.length}
          isLaunching={isStaggerLaunching}
          progress={staggerProgress}
          onClose={() => setIsStaggerLaunchOpen(false)}
          onLaunch={handleExecuteStaggerLaunch}
        />
      )}

      {isBulkProxyOpen && (
        <BulkProxyModal
          selectedCount={selectedIds.length}
          proxies={proxies}
          isSaving={isBulkProxySaving}
          onClose={() => setIsBulkProxyOpen(false)}
          onApply={handleBulkProxyAssign}
        />
      )}

      {isBulkFolderOpen && (
        <BulkFolderModal
          selectedCount={effectiveTargetIds.length}
          existingFolders={folders}
          isSaving={isBulkActionSaving}
          onClose={() => {
            setIsBulkFolderOpen(false);
            setActionTargetIds(null);
          }}
          onApply={async (folderName) => {
            if (effectiveTargetIds.length === 0 || !folderName.trim()) return;
            setIsBulkActionSaving(true);
            try {
              await bulkUpdateProfiles({ profileIds: effectiveTargetIds, folder: folderName.trim() });
              setIsBulkFolderOpen(false);
              setActionTargetIds(null);
            } finally {
              setIsBulkActionSaving(false);
            }
          }}
        />
      )}

      {isBulkShareOpen && (
        <BulkShareModal
          selectedProfiles={effectiveTargetProfiles}
          onClose={() => {
            setIsBulkShareOpen(false);
            setActionTargetIds(null);
          }}
          onNavigate={onNavigate}
          onShare={async (workspaceId, permissionLevel) => {
            if (effectiveTargetProfiles.length === 0 || !window.mahiAPI?.teamWorkspaceShareProfile) return;
            let sharedCount = 0;
            for (const target of effectiveTargetProfiles) {
              let cloudId = target.id;
              if (window.mahiAPI.uploadProfileToCloud) {
                try {
                  const uploadRes = await window.mahiAPI.uploadProfileToCloud(target.id);
                  if (uploadRes?.cloudProfile?.id) cloudId = uploadRes.cloudProfile.id;
                } catch {
                  /* continue with profile ID if local share or already uploaded */
                }
              }
              await window.mahiAPI.teamWorkspaceShareProfile(workspaceId, {
                cloudProfileId: cloudId,
                localProfileId: target.id,
                permissionLevel,
              });
              sharedCount++;
            }
            showToast({
              type: 'success',
              title: 'Profiles Shared',
              message: `Shared ${sharedCount} profile(s) to workspace.`,
            });
            setIsBulkShareOpen(false);
            setActionTargetIds(null);
          }}
        />
      )}

      {isBulkAutomationOpen && (
        <BulkAutomationModal
          selectedProfiles={effectiveTargetProfiles}
          workflows={workflows}
          onClose={() => {
            setIsBulkAutomationOpen(false);
            setActionTargetIds(null);
          }}
          onNavigate={onNavigate}
          onRunWorkflow={async (workflowId, delayMs) => {
            if (effectiveTargetIds.length === 0) return;
            if (effectiveTargetIds.length === 1) {
              await runWorkflow({ workflowId, profileId: effectiveTargetIds[0] });
            } else {
              await runWorkflowBatch({ workflowId, profileIds: effectiveTargetIds, delayMs });
            }
            setIsBulkAutomationOpen(false);
            setActionTargetIds(null);
          }}
        />
      )}

      <ConfirmModal
        isOpen={deleteTargetId !== null}
        title="Delete Android Profile"
        message="Are you sure you want to delete this Android profile? Cookies and session storage will be moved to Trash."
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
        isOpen={isBulkDeleteOpen}
        title={`Delete ${selectedIds.length} Profiles`}
        message={`Move ${selectedIds.length} selected Android profile(s) to Trash?`}
        confirmLabel={isBulkDeleting ? 'Deleting...' : `Delete All (${selectedIds.length})`}
        isDestructive
        onConfirm={handleBulkDelete}
        onCancel={() => setIsBulkDeleteOpen(false)}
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
          onCreateFolder={async (name) => {
            await window.mahiAPI?.createFolder?.({ name });
          }}
          onRunOrStop={handleRunOrStop}
          onRefreshFingerprint={async (p) => {
            const fresh = window.mahiAPI?.generateStatisticalFingerprint
              ? await window.mahiAPI.generateStatisticalFingerprint({
                  os: 'android',
                  engine: p.settings?.browser?.engine || 'chrome',
                  deviceCategory: 'mobile',
                })
              : generateConsistentEnvironmentSettings({
                  os: 'android',
                  engine: p.settings?.browser?.engine || 'chrome',
                  deviceCategory: 'mobile',
                });
            await updateProfile(p.id, {
              settings: mergePreservedProfileSettings(p.settings, fresh),
            });
            showToast({ type: 'success', title: 'Fingerprint Refreshed', message: `Updated "${p.name}".` });
          }}
          onOpenProxySelector={setUniversalProxyModalProfile}
          onPasteProxyFromClipboard={handlePasteProxy}
          onAssignProxy={handleAssignProxy}
          onTestProxy={handleTestProxyItem}
          onOpenCookies={(id) => {
            closeQuickDrawer();
            setSelectedProfileId(id);
            onNavigate('cookies');
          }}
          onOpenHistory={(id) => {
            closeQuickDrawer();
            setSelectedProfileId(id);
            onNavigate('history');
          }}
          onOpenFullSettings={(id) => {
            closeQuickDrawer();
            setSelectedProfileId(id);
            onNavigate('profile-settings');
          }}
          onClone={async (p) => {
            await cloneProfile({
              sourceProfileId: p.id,
              newName: `${p.name} (Copy)`,
              copyCookies: true,
              copyHistory: false,
              copyExtensions: true,
              copyBrowserSettings: true,
            });
          }}
          onDelete={setDeleteTargetId}
          onShowToast={showToast}
        />
      )}
    </div>
  );
};
