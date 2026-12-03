import type React from 'react';
import { memo, useState, useRef, useEffect } from 'react';
import {
  Play,
  Square,
  Search,
  Trash2,
  Globe2,
  Tag,
  RefreshCw,
  Sparkles,
  Upload,
  Download,
  Zap,
  Cloud,
  Loader2,
  X,
  Check,
  Smartphone,
  Radio,
  AlertTriangle,
  Columns3,
  FolderPlus,
  Share2,
  Puzzle,
  Bookmark,
  Pencil,
  Copy,
  Cookie,
  Fingerprint,
  PlaySquare,
  Gift,
  MoreHorizontal,
  Folder,
  Plus,
} from 'lucide-react';
import type { NavigationPage } from '../Sidebar.js';
import type { ProfileColumnVisibility, ProfileTableColumnKey } from '../../stores/useUiStore.js';
import { useReviewRewardStore, selectShowHeaderReviewBadge } from '../../stores/useReviewRewardStore.js';

export interface MobileRotatorSummary {
  installed: boolean;
  authorizedCount: number;
  method: 'adb' | 'webhook';
  webhookConfigured: boolean;
}

const COLUMN_OPTIONS: ReadonlyArray<{ key: ProfileTableColumnKey; label: string }> = [
  { key: 'state', label: 'State' },
  { key: 'notes', label: 'Notes' },
  { key: 'proxyType', label: 'Proxy Type' },
  { key: 'proxyLocation', label: 'Proxy & Location' },
  { key: 'tags', label: 'Tags' },
  { key: 'lastEdited', label: 'Last Edited' },
];

export interface ProfileToolbarProps {
  hasSessionToken: boolean;
  unassignedGuestCount: number;
  isClaimingGuest: boolean;
  onClaimGuestProfiles: () => void;
  onDismissGuestBanner: () => void;
  folders: string[];
  activeFolderTab: string;
  onSelectFolderTab: (folder: string) => void;
  onCreateFolder: (name: string) => Promise<void>;
  isFolderOverflowOpen: boolean;
  onToggleFolderOverflow: (e: React.MouseEvent) => void;
  onCloseFolderOverflow: () => void;
  onNavigate: (page: NavigationPage) => void;
  mobileModeEnabled: boolean;
  isTogglingMobileMode: boolean;
  onToggleMobileMode: () => void;
  mobileRotatorSummary: MobileRotatorSummary | null;
  onRefreshMobileModeStatus: () => void;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  loading: boolean;
  onRefreshProfiles: () => void;
  onOpenUniversalImport: () => void;
  isSyncActive: boolean;
  onOpenSynchronizer: () => void;
  runningCount: number;
  isOptimizingMemory: boolean;
  onOptimizeMemory: () => void;
  visibleColumns: ProfileColumnVisibility;
  onToggleColumn: (key: ProfileTableColumnKey) => void;
  onResetColumns: () => void;
  selectedIdsCount: number;
  onClearSelection: () => void;
  onOpenStaggerLaunch: () => void;
  onRunWithSync: () => void;
  onBulkStop: () => void;
  onOpenBulkFolder: () => void;
  onOpenBulkProxy: () => void;
  onOpenBulkShare: () => void;
  onOpenBulkTags: () => void;
  onOpenBulkExtensions: () => void;
  onOpenBulkBookmarks: () => void;
  onOpenBulkRename: () => void;
  onBulkClone: () => void;
  onBulkExportProfiles: () => void;
  onBulkExportCookies: () => void;
  onBulkUpdateFingerprint: () => void;
  onOpenBulkDelete: () => void;
  onOpenBulkAutomation: () => void;
}

export const BULK_PILL_CLASS =
  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium bg-slate-100 hover:bg-slate-200/80 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200/80 dark:border-slate-700 transition-colors active:scale-[0.98] whitespace-nowrap';

const PILL_CLASS = BULK_PILL_CLASS;

export interface ColumnCustomizerButtonProps {
  visibleColumns: ProfileColumnVisibility;
  onToggleColumn: (key: ProfileTableColumnKey) => void;
  onResetColumns: () => void;
}

export const ColumnCustomizerButton: React.FC<ColumnCustomizerButtonProps> = memo(({
  visibleColumns,
  onToggleColumn,
  onResetColumns,
}) => {
  const [isColumnMenuOpen, setIsColumnMenuOpen] = useState(false);
  const columnMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (columnMenuRef.current && !columnMenuRef.current.contains(e.target as Node)) {
        setIsColumnMenuOpen(false);
      }
    };
    if (isColumnMenuOpen) {
      document.addEventListener('mousedown', handleOutside);
    }
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [isColumnMenuOpen]);

  return (
    <div className="relative" ref={columnMenuRef}>
      <button
        type="button"
        onClick={() => setIsColumnMenuOpen((prev) => !prev)}
        title="Customize table columns"
        aria-label="Customize table columns"
        className={`p-1.5 rounded-lg border transition-colors flex items-center gap-1.5 text-xs font-medium ${
          isColumnMenuOpen
            ? 'bg-slate-100 dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100'
            : 'border-slate-200/80 dark:border-slate-800 text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
        }`}
      >
        <Columns3 className="w-4 h-4" />
      </button>

      {isColumnMenuOpen && (
        <div className="absolute right-0 top-full mt-1.5 w-52 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl z-40 p-2 text-xs animate-in fade-in zoom-in-95 duration-100">
          <div className="flex items-center justify-between px-2 py-1 mb-1">
            <span className="text-[0.6875rem] font-semibold text-slate-500 uppercase tracking-wider">Columns</span>
            <button
              type="button"
              onClick={onResetColumns}
              className="text-[0.6875rem] text-emerald-600 dark:text-emerald-400 hover:underline font-medium"
            >
              Reset
            </button>
          </div>
          <div className="space-y-0.5">
            {COLUMN_OPTIONS.map((col) => (
              <label
                key={col.key}
                htmlFor={`col-toggle-${col.key}`}
                className="flex items-center justify-between px-2 py-1.5 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer text-slate-700 dark:text-slate-200"
              >
                <span>{col.label}</span>
                <input
                  id={`col-toggle-${col.key}`}
                  type="checkbox"
                  checked={visibleColumns[col.key]}
                  onChange={() => onToggleColumn(col.key)}
                  className="rounded border-slate-300 dark:border-slate-600 text-emerald-600 focus:ring-emerald-500 accent-emerald-600"
                />
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
});

export const ProfileToolbar: React.FC<ProfileToolbarProps> = memo(({
  hasSessionToken,
  unassignedGuestCount,
  isClaimingGuest,
  onClaimGuestProfiles,
  onDismissGuestBanner,
  folders,
  activeFolderTab,
  onSelectFolderTab,
  onCreateFolder,
  isFolderOverflowOpen,
  onToggleFolderOverflow,
  onCloseFolderOverflow,
  onNavigate,
  mobileModeEnabled,
  isTogglingMobileMode,
  onToggleMobileMode,
  mobileRotatorSummary,
  onRefreshMobileModeStatus,
  searchQuery,
  onSearchChange,
  loading,
  onRefreshProfiles,
  onOpenUniversalImport,
  isSyncActive,
  onOpenSynchronizer,
  runningCount,
  isOptimizingMemory,
  onOptimizeMemory,
  visibleColumns,
  onToggleColumn,
  onResetColumns,
  selectedIdsCount,
  onClearSelection,
  onOpenStaggerLaunch,
  onRunWithSync,
  onBulkStop,
  onOpenBulkFolder,
  onOpenBulkProxy,
  onOpenBulkShare,
  onOpenBulkTags,
  onOpenBulkExtensions,
  onOpenBulkBookmarks,
  onOpenBulkRename,
  onBulkClone,
  onBulkExportProfiles,
  onBulkExportCookies,
  onBulkUpdateFingerprint,
  onOpenBulkDelete,
  onOpenBulkAutomation,
}) => {
  const [newFolderName, setNewFolderName] = useState('');
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);

  const showReviewBadge = useReviewRewardStore(selectShowHeaderReviewBadge);
  const reviewClaimStatus = useReviewRewardStore((s) => s.claimStatus);
  const openReviewCard = useReviewRewardStore((s) => s.openCard);

  const primaryFolders = folders.slice(0, 4);
  const extraFolders = folders.slice(4);

  const handleCreateFolderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim() || isCreatingFolder) return;
    setIsCreatingFolder(true);
    try {
      await onCreateFolder(newFolderName.trim());
      setNewFolderName('');
    } finally {
      setIsCreatingFolder(false);
    }
  };

  return (
    <>
      {hasSessionToken && unassignedGuestCount > 0 && (
        <div className="bg-emerald-50/90 dark:bg-emerald-950/30 border-b border-emerald-200 dark:border-emerald-800/60 px-5 py-2 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-xs">
            <Sparkles className="w-4 h-4 text-emerald-600 shrink-0" />
            <span className="text-slate-700 dark:text-slate-200">
              <strong className="text-emerald-700 dark:text-emerald-400">{unassignedGuestCount}</strong> guest profile(s) on this device can be claimed into your account.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isClaimingGuest}
              onClick={onClaimGuestProfiles}
              className="px-3 py-1 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white flex items-center gap-1.5 disabled:opacity-50"
            >
              {isClaimingGuest ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              <span>Claim to My Account</span>
            </button>
            <button
              type="button"
              onClick={onDismissGuestBanner}
              className="px-2 py-1 rounded-lg text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Single Minimal GoLogin-Grade Top Strip */}
      <div className="bg-white dark:bg-slate-900 border-b border-slate-200/80 dark:border-slate-800 px-5 py-2.5 flex items-center justify-between gap-3">
        {/* Left: Search + Folder Tabs + Quick Folder Switcher */}
        <div className="flex items-center gap-2 min-w-0 flex-1 overflow-visible">
          <div className="relative w-60 shrink-0">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Search profiles..."
              className="w-full pl-8 pr-7 py-1.5 bg-slate-100/80 dark:bg-slate-800/80 border border-slate-200/80 dark:border-slate-700/60 rounded-lg text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:bg-white dark:focus:bg-slate-900 focus:border-emerald-500 transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchChange('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-0.5"
                title="Clear search"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="h-4 w-px bg-slate-200 dark:bg-slate-800 shrink-0" />

          <div className="flex items-center gap-1 overflow-visible">
            {primaryFolders.map((folder) => {
              const isActive = activeFolderTab === folder;
              return (
                <button
                  type="button"
                  key={folder}
                  onClick={() => {
                    onSelectFolderTab(folder);
                    onCloseFolderOverflow();
                  }}
                  className={`px-2.5 py-1.5 rounded-lg text-xs transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100 font-semibold'
                      : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50 font-medium'
                  }`}
                >
                  {folder === 'ALL' ? 'All profiles' : folder}
                </button>
              );
            })}

            {activeFolderTab !== 'ALL' && !primaryFolders.includes(activeFolderTab) && (
              <span className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
                {activeFolderTab === 'ANDROID_MOBILE'
                  ? 'Android'
                  : activeFolderTab === 'CLOUD_SYNC'
                    ? 'Cloud Sync'
                    : activeFolderTab === 'STARTER_TEMPLATES'
                      ? 'Starter Templates'
                      : activeFolderTab}
              </span>
            )}

            {/* Quick Folder Switcher & More Views (...) */}
            <div className="relative">
              <button
                type="button"
                onClick={onToggleFolderOverflow}
                aria-label="Folders and views"
                title="Switch folders, views & tools"
                className={`px-2 py-1.5 rounded-lg text-xs font-medium transition-colors flex items-center gap-1 ${
                  isFolderOverflowOpen
                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-slate-100/70 dark:hover:bg-slate-800/60'
                }`}
              >
                <MoreHorizontal className="w-4 h-4" />
              </button>

              {isFolderOverflowOpen && (
                // biome-ignore lint/a11y/noStaticElementInteractions: stop propagation keeps popover open while interacting
                // biome-ignore lint/a11y/useKeyWithClickEvents: inner controls are semantic buttons and inputs
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="absolute left-0 top-full mt-1.5 w-64 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl z-40 p-1.5 text-xs animate-in fade-in zoom-in-95 duration-100"
                >
                  {extraFolders.length > 0 && (
                    <div className="pb-1.5 mb-1.5 border-b border-slate-100 dark:border-slate-800">
                      <div className="px-2.5 py-1 text-[0.625rem] font-semibold text-slate-400 uppercase tracking-wider">
                        More Folders
                      </div>
                      <div className="max-h-36 overflow-y-auto custom-scrollbar space-y-0.5">
                        {extraFolders.map((folder) => (
                          <button
                            type="button"
                            key={folder}
                            onClick={() => {
                              onSelectFolderTab(folder);
                              onCloseFolderOverflow();
                            }}
                            className={`w-full px-2.5 py-1.5 rounded-lg text-left flex items-center justify-between transition-colors ${
                              activeFolderTab === folder
                                ? 'bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold'
                                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                            }`}
                          >
                            <span className="flex items-center gap-2 truncate">
                              <Folder className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <span className="truncate">{folder}</span>
                            </span>
                            {activeFolderTab === folder && <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <form onSubmit={handleCreateFolderSubmit} className="px-1.5 pb-1.5 mb-1.5 border-b border-slate-100 dark:border-slate-800 flex gap-1.5">
                    <input
                      type="text"
                      value={newFolderName}
                      onChange={(e) => setNewFolderName(e.target.value)}
                      placeholder="New folder..."
                      className="flex-1 px-2 py-1 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                    />
                    <button
                      type="submit"
                      disabled={isCreatingFolder || !newFolderName.trim()}
                      title="Create folder"
                      className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-40"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </form>

                  <div className="space-y-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        onSelectFolderTab('ANDROID_MOBILE');
                        onCloseFolderOverflow();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg text-left text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-between"
                    >
                      <span className="flex items-center gap-2">
                        <Smartphone className="w-3.5 h-3.5 text-emerald-600" />
                        <span>Android Profiles</span>
                      </span>
                      {activeFolderTab === 'ANDROID_MOBILE' && <Check className="w-3.5 h-3.5 text-emerald-600" />}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onSelectFolderTab('CLOUD_SYNC');
                        onCloseFolderOverflow();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg text-left text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-between"
                    >
                      <span className="flex items-center gap-2">
                        <Cloud className="w-3.5 h-3.5 text-teal-600" />
                        <span>Cloud Sync</span>
                      </span>
                      {activeFolderTab === 'CLOUD_SYNC' && <Check className="w-3.5 h-3.5 text-emerald-600" />}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onSelectFolderTab('STARTER_TEMPLATES');
                        onCloseFolderOverflow();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg text-left text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-between"
                    >
                      <span className="flex items-center gap-2">
                        <Sparkles className="w-3.5 h-3.5 text-teal-600" />
                        <span>Starter Templates</span>
                      </span>
                      {activeFolderTab === 'STARTER_TEMPLATES' && <Check className="w-3.5 h-3.5 text-emerald-600" />}
                    </button>
                  </div>

                  <div className="h-px bg-slate-100 dark:bg-slate-800 my-1" />

                  <div className="space-y-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        onToggleMobileMode();
                        onCloseFolderOverflow();
                      }}
                      disabled={isTogglingMobileMode}
                      className="w-full px-2.5 py-1.5 rounded-lg text-left text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-between"
                    >
                      <span className="flex items-center gap-2">
                        <Radio className={`w-3.5 h-3.5 ${mobileModeEnabled ? 'text-emerald-600' : 'text-slate-400'}`} />
                        <span>Mobile IP Mode</span>
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[0.625rem] font-semibold ${
                          mobileModeEnabled
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
                            : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                        }`}
                      >
                        {mobileModeEnabled ? 'ON' : 'OFF'}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onOpenSynchronizer();
                        onCloseFolderOverflow();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg text-left text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-between"
                    >
                      <span className="flex items-center gap-2">
                        <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                        <span>Synchronizer</span>
                      </span>
                      {isSyncActive && <span className="text-[0.625rem] font-semibold text-rose-600">LIVE</span>}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onOpenUniversalImport();
                        onCloseFolderOverflow();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg text-left text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2"
                    >
                      <Upload className="w-3.5 h-3.5 text-slate-400" />
                      <span>Bulk Import Accounts</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        onNavigate('export');
                        onCloseFolderOverflow();
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg text-left text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2"
                    >
                      <Download className="w-3.5 h-3.5 text-slate-400" />
                      <span>Export Profiles</span>
                    </button>

                    {runningCount > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          onOptimizeMemory();
                          onCloseFolderOverflow();
                        }}
                        disabled={isOptimizingMemory}
                        className="w-full px-2.5 py-1.5 rounded-lg text-left text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-2"
                      >
                        <Zap className="w-3.5 h-3.5 text-teal-600" />
                        <span>{isOptimizingMemory ? 'Optimizing RAM...' : 'Optimize RAM'}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right: Subtle utility controls + Column Customizer */}
        <div className="flex items-center gap-2 shrink-0">
          {showReviewBadge && (
            <button
              type="button"
              onClick={() => openReviewCard()}
              title="Share feedback & claim reward"
              className="px-2.5 py-1 text-xs font-medium rounded-lg bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-500/30 transition-colors flex items-center gap-1.5"
            >
              <Gift className="w-3.5 h-3.5" />
              <span>
                {reviewClaimStatus === 'PENDING'
                  ? 'Reward Pending'
                  : reviewClaimStatus === 'REJECTED'
                    ? 'Update Claim'
                    : 'Free Reward'}
              </span>
            </button>
          )}

          {isSyncActive && (
            <button
              type="button"
              onClick={onOpenSynchronizer}
              className="px-2.5 py-1 rounded-full text-[0.6875rem] font-semibold bg-rose-50 text-rose-600 border border-rose-200 flex items-center gap-1.5"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse" />
              <span>Sync ON</span>
            </button>
          )}

          <button
            type="button"
            onClick={onRefreshProfiles}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            title="Refresh profiles"
            aria-label="Refresh profiles"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>

          {/* Column Customizer Button */}
          <ColumnCustomizerButton
            visibleColumns={visibleColumns}
            onToggleColumn={onToggleColumn}
            onResetColumns={onResetColumns}
          />
        </div>
      </div>

      {/* Slim Mobile Mode Notice (only when enabled) */}
      {mobileModeEnabled && (
        <div className="bg-emerald-50/80 dark:bg-emerald-950/30 border-b border-emerald-200/80 dark:border-emerald-800/60 px-5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2 text-emerald-900 dark:text-emerald-200">
            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse shrink-0" />
            <span className="font-semibold">Mobile Mode Active</span>
            <span className="text-emerald-700 dark:text-emerald-300">
              1 profile max · Direct profiles auto-rotate SIM IP
            </span>
          </div>
          <div className="flex items-center gap-2">
            {mobileRotatorSummary && mobileRotatorSummary.method === 'adb' && mobileRotatorSummary.authorizedCount === 0 && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-medium text-[0.6875rem]">
                <AlertTriangle className="w-3 h-3" />
                {mobileRotatorSummary.installed ? 'No ADB Phone' : 'ADB Missing'}
              </span>
            )}
            <button
              type="button"
              onClick={onRefreshMobileModeStatus}
              className="px-2 py-0.5 rounded bg-white/80 dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 font-medium text-[0.6875rem]"
            >
              Refresh
            </button>
            <button
              type="button"
              onClick={() => onNavigate('mobile-rotator')}
              className="px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white font-medium text-[0.6875rem]"
            >
              Rotator
            </button>
          </div>
        </div>
      )}

      {/* Unified Neutral Light-Gray Bulk Action Pills */}
      {selectedIdsCount > 0 && (
        <div className="bg-white dark:bg-slate-900 border-b border-slate-200/80 dark:border-slate-800 px-5 py-2.5 flex flex-wrap items-center gap-1.5 animate-in fade-in duration-150">
          <button
            type="button"
            onClick={onClearSelection}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold bg-slate-200 hover:bg-slate-300/80 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-900 dark:text-slate-100 transition-colors"
            title="Clear selection"
          >
            <span>Selected {selectedIdsCount}</span>
            <X className="w-3.5 h-3.5" />
          </button>

          <button type="button" onClick={onOpenStaggerLaunch} className={PILL_CLASS}>
            <Play className="w-3 h-3" />
            <span>Run profile</span>
          </button>

          <button type="button" onClick={onRunWithSync} className={PILL_CLASS}>
            <Sparkles className="w-3 h-3" />
            <span>Run with Sync</span>
          </button>

          <button type="button" onClick={onBulkStop} className={PILL_CLASS}>
            <Square className="w-3 h-3" />
            <span>Stop profile</span>
          </button>

          <button type="button" onClick={onOpenBulkFolder} className={PILL_CLASS}>
            <FolderPlus className="w-3 h-3" />
            <span>Add to Folder</span>
          </button>

          <button type="button" onClick={onOpenBulkProxy} className={PILL_CLASS}>
            <Globe2 className="w-3 h-3" />
            <span>Proxy</span>
          </button>

          <button type="button" onClick={onOpenBulkShare} className={PILL_CLASS}>
            <Share2 className="w-3 h-3" />
            <span>Share Profile</span>
          </button>

          <button type="button" onClick={onOpenBulkTags} className={PILL_CLASS}>
            <Tag className="w-3 h-3" />
            <span>Edit tags</span>
          </button>

          <button type="button" onClick={onOpenBulkExtensions} className={PILL_CLASS}>
            <Puzzle className="w-3 h-3" />
            <span>Edit extensions</span>
          </button>

          <button type="button" onClick={onOpenBulkBookmarks} className={PILL_CLASS}>
            <Bookmark className="w-3 h-3" />
            <span>Edit bookmarks</span>
          </button>

          <button type="button" onClick={onOpenBulkRename} className={PILL_CLASS}>
            <Pencil className="w-3 h-3" />
            <span>Rename profile</span>
          </button>

          <button type="button" onClick={onBulkClone} className={PILL_CLASS}>
            <Copy className="w-3 h-3" />
            <span>Clone</span>
          </button>

          <button type="button" onClick={onBulkExportProfiles} className={PILL_CLASS}>
            <Download className="w-3 h-3" />
            <span>Export profiles</span>
          </button>

          <button type="button" onClick={onBulkExportCookies} className={PILL_CLASS}>
            <Cookie className="w-3 h-3" />
            <span>Export all cookies</span>
          </button>

          <button type="button" onClick={onBulkUpdateFingerprint} className={PILL_CLASS}>
            <Fingerprint className="w-3 h-3" />
            <span>Update fingerprint</span>
          </button>

          <button type="button" onClick={onOpenBulkDelete} className={PILL_CLASS}>
            <Trash2 className="w-3 h-3" />
            <span>Delete</span>
          </button>

          <button type="button" onClick={onOpenBulkAutomation} className={PILL_CLASS}>
            <PlaySquare className="w-3 h-3" />
            <span>Automation</span>
          </button>
        </div>
      )}
    </>
  );
});
