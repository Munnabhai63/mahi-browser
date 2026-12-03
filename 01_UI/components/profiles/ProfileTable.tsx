import type React from 'react';
import { memo } from 'react';
import {
  Plus,
  Settings as SettingsIcon,
  Folder,
  Share2,
  Copy,
  Cookie,
  Clock,
  Link2,
  Hash,
  Pin,
  Trash2,
  PlaySquare,
  Globe2,
} from 'lucide-react';
import type { Profile } from '../../../10_CONFIG/shared/types/profile.js';
import type { ProxyItem } from '../../../10_CONFIG/shared/types/proxy.js';
import { DEFAULT_VISIBLE_COLUMNS, type ProfileColumnVisibility } from '../../stores/useUiStore.js';
import { ProfileRow } from './ProfileRow.js';

export interface ProfileTableProps {
  profilesCount: number;
  loading: boolean;
  filteredProfiles: Profile[];
  paginatedProfiles: Profile[];
  proxies: ProxyItem[];
  proxyMap: Map<string, ProxyItem>;
  visibleColumns?: ProfileColumnVisibility;
  selectedIdSet: Set<string>;
  mobileModeEnabled: boolean;
  launchingMobileId: string | null;
  syncStatuses: Record<string, string>;
  syncProgressMap: Record<string, { percent: number; stage: string }>;
  fleetResources: Record<string, { pid?: number; memoryMB: number; cpuPercent: number }>;
  pingingProxyIds: Record<string, boolean>;
  searchQuery: string;
  activeFolderTab: string;
  onClearFilter: () => void;
  onToggleSelectAll: (checked: boolean) => void;
  onToggleSelect: (id: string, checked: boolean) => void;
  instantCreating: boolean;
  onInstantCreate: () => void;
  currentPage: number;
  pageSize: number;
  totalPages: number;
  onPrevPage: () => void;
  onNextPage: () => void;
  onContextMenu: (e: React.MouseEvent, profile: Profile) => void;
  onOpenMoreMenu: (e: React.MouseEvent<HTMLButtonElement>, profile: Profile) => void;
  onOpenQuickSettings: (profileId: string) => void;
  onRunOrStop: (profile: Profile) => void;
  onSaveNote: (profileId: string, notes: string) => Promise<void>;
  onPingProxy: (proxyId: string, e?: React.MouseEvent) => void;
  onAssignProxy: (profileId: string, proxyId: string | undefined) => Promise<void>;
  onOpenAddProxy: (profile: Profile) => void;
  onOpenEditProxy: (profile: Profile, proxy: ProxyItem) => void;
  onPasteFromClipboard: (profileId: string) => void;
  onNavigateToProxies: () => void;
  onOpenSettings: (profileId: string) => void;
  onOpenFolderForProfile: (profileId: string) => void;
  onOpenShareForProfile: (profileId: string) => void;
  onClone: (profile: Profile) => void;
  onOpenCookies: (profileId: string) => void;
  onOpenHistory: (profileId: string) => void;
  onCopyRunLink: (profile: Profile) => void;
  onCopyProfileId: (profile: Profile) => void;
  onTogglePin: (profile: Profile) => void;
  onDelete: (profileId: string) => void;
  onOpenAutomationForProfile: (profileId: string) => void;
  contextMenu: { x: number; y: number; profile: Profile } | null;
  onCloseContextMenu: () => void;
  emptyState?: React.ReactNode;
}

const MENU_ITEM_CLASS =
  'w-full flex items-center gap-2.5 px-3 py-1.5 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors text-left font-normal';

export const ProfileTable: React.FC<ProfileTableProps> = memo(({
  profilesCount,
  loading,
  filteredProfiles,
  paginatedProfiles,
  proxies,
  proxyMap,
  visibleColumns = DEFAULT_VISIBLE_COLUMNS,
  selectedIdSet,
  mobileModeEnabled,
  launchingMobileId,
  syncStatuses,
  syncProgressMap,
  fleetResources,
  pingingProxyIds,
  searchQuery,
  activeFolderTab,
  onClearFilter,
  onToggleSelectAll,
  onToggleSelect,
  instantCreating,
  onInstantCreate,
  currentPage,
  pageSize,
  totalPages,
  onPrevPage,
  onNextPage,
  onContextMenu,
  onOpenMoreMenu,
  onOpenQuickSettings,
  onRunOrStop,
  onSaveNote,
  onPingProxy,
  onAssignProxy,
  onOpenAddProxy,
  onOpenEditProxy,
  onPasteFromClipboard,
  onNavigateToProxies,
  onOpenSettings,
  onOpenFolderForProfile,
  onOpenShareForProfile,
  onClone,
  onOpenCookies,
  onOpenHistory,
  onCopyRunLink,
  onCopyProfileId,
  onTogglePin,
  onDelete,
  onOpenAutomationForProfile,
  contextMenu,
  onCloseContextMenu,
  emptyState,
}) => (
  <div className="flex-1 overflow-auto bg-white dark:bg-slate-950">
    {filteredProfiles.length === 0 ? (
      emptyState && !searchQuery.trim() && activeFolderTab === 'ALL' ? (
        emptyState
      ) : (
        <div className="h-full flex flex-col items-center justify-center p-12 text-center">
          <div className="w-14 h-14 rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center mb-4">
            <Globe2 className="w-7 h-7" />
          </div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">No Profiles Match Filter</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mt-1 mb-5">
            No profiles found matching &quot;{searchQuery || activeFolderTab}&quot;. Try clearing your search query or switching folders.
          </p>
          <button
            type="button"
            onClick={onClearFilter}
            className="px-4 py-2 bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white font-medium text-xs rounded-xl transition-colors"
          >
            Clear Filter
          </button>
        </div>
      )
    ) : (
      <table className="w-full text-left border-collapse text-xs">
        <thead>
          <tr className="border-b border-slate-200/80 dark:border-slate-800 text-[0.722rem] font-medium text-slate-400 dark:text-slate-500 bg-white dark:bg-slate-950 sticky top-0 z-10 select-none">
            <th className="py-3 px-4 w-10 text-center">
              <input
                type="checkbox"
                checked={selectedIdSet.size === filteredProfiles.length && filteredProfiles.length > 0}
                onChange={(e) => onToggleSelectAll(e.target.checked)}
                aria-label="Select all profiles"
                className="rounded border-slate-300 dark:border-slate-700 text-emerald-600 focus:ring-emerald-500 accent-emerald-600"
              />
            </th>
            <th className="py-3 px-4 font-medium">
              <div className="flex items-center space-x-1.5">
                <span>Name</span>
                <button
                  type="button"
                  onClick={onInstantCreate}
                  disabled={instantCreating}
                  className="p-0.5 hover:bg-slate-100 dark:hover:bg-slate-800 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 disabled:opacity-40 transition"
                  title="Instantly add a new profile"
                >
                  <Plus className={`w-3.5 h-3.5 ${instantCreating ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </th>
            <th aria-label="Run and quick actions" className="py-3 px-3 w-[176px]" />
            {visibleColumns.state && <th className="py-3 px-4 min-w-[140px] font-medium">State</th>}
            {visibleColumns.notes && <th className="py-3 px-4 font-medium">Notes</th>}
            {visibleColumns.proxyType && <th className="py-3 px-4 w-28 font-medium">Proxy Type</th>}
            {visibleColumns.proxyLocation && <th className="py-3 px-4 font-medium">Proxy &amp; Location</th>}
            {visibleColumns.tags && <th className="py-3 px-4 font-medium">Tags</th>}
            {visibleColumns.lastEdited && <th className="py-3 px-4 w-40 font-medium">Last Edited</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
          {loading && profilesCount === 0
            ? ['skel-1', 'skel-2', 'skel-3', 'skel-4', 'skel-5'].map((skelId) => (
                <tr key={skelId} className="animate-pulse">
                  <td className="py-3.5 px-4 text-center">
                    <div className="w-4 h-4 bg-slate-200 dark:bg-slate-800 rounded mx-auto" />
                  </td>
                  <td className="py-3.5 px-4">
                    <div className="w-36 h-4 bg-slate-200 dark:bg-slate-800 rounded" />
                  </td>
                  <td className="py-3.5 px-3">
                    <div className="w-14 h-6 bg-slate-200 dark:bg-slate-800 rounded" />
                  </td>
                  {visibleColumns.state && (
                    <td className="py-3.5 px-4">
                      <div className="w-16 h-4 bg-slate-100 dark:bg-slate-800 rounded" />
                    </td>
                  )}
                  {visibleColumns.notes && (
                    <td className="py-3.5 px-4">
                      <div className="w-24 h-4 bg-slate-100 dark:bg-slate-800 rounded" />
                    </td>
                  )}
                  {visibleColumns.proxyType && (
                    <td className="py-3.5 px-4">
                      <div className="w-16 h-4 bg-slate-100 dark:bg-slate-800 rounded" />
                    </td>
                  )}
                  {visibleColumns.proxyLocation && (
                    <td className="py-3.5 px-4">
                      <div className="w-24 h-5 bg-slate-100 dark:bg-slate-800 rounded" />
                    </td>
                  )}
                  {visibleColumns.tags && (
                    <td className="py-3.5 px-4">
                      <div className="w-16 h-4 bg-slate-100 dark:bg-slate-800 rounded-full" />
                    </td>
                  )}
                  {visibleColumns.lastEdited && (
                    <td className="py-3.5 px-4">
                      <div className="w-24 h-4 bg-slate-100 dark:bg-slate-800 rounded" />
                    </td>
                  )}
                </tr>
              ))
            : paginatedProfiles.map((p) => {
                const proxyId = p.settings?.network?.proxyId;
                const proxy = proxyId ? proxyMap.get(proxyId) : undefined;
                return (
                  <ProfileRow
                    key={p.id}
                    profile={p}
                    proxy={proxy}
                    proxies={proxies}
                    visibleColumns={visibleColumns}
                    isSelected={selectedIdSet.has(p.id)}
                    hasAnySelection={selectedIdSet.size > 0}
                    isMenuOpen={contextMenu?.profile.id === p.id}
                    mobileModeEnabled={mobileModeEnabled}
                    isLaunchingMobile={launchingMobileId === p.id}
                    syncStatus={syncStatuses[p.id]}
                    syncProgress={syncProgressMap[p.id]}
                    fleetResource={fleetResources[p.id]}
                    isPingingProxy={proxy ? Boolean(pingingProxyIds[proxy.id]) : false}
                    onToggleSelect={onToggleSelect}
                    onContextMenu={onContextMenu}
                    onOpenMoreMenu={onOpenMoreMenu}
                    onOpenQuickSettings={onOpenQuickSettings}
                    onRunOrStop={onRunOrStop}
                    onSaveNote={onSaveNote}
                    onPingProxy={onPingProxy}
                    onAssignProxy={onAssignProxy}
                    onOpenAddProxy={onOpenAddProxy}
                    onOpenEditProxy={onOpenEditProxy}
                    onPasteFromClipboard={onPasteFromClipboard}
                    onNavigateToProxies={onNavigateToProxies}
                  />
                );
              })}
        </tbody>
      </table>
    )}

    {filteredProfiles.length > pageSize && (
      <div className="px-6 py-3 border-t border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-950 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 select-none">
        <span>
          Showing {(currentPage - 1) * pageSize + 1}–{Math.min(currentPage * pageSize, filteredProfiles.length)} of{' '}
          {filteredProfiles.length} profiles
        </span>
        <div className="flex items-center space-x-2">
          <button
            type="button"
            disabled={currentPage <= 1}
            onClick={onPrevPage}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-40 font-medium transition"
          >
            Previous
          </button>
          <span className="font-mono text-slate-700 dark:text-slate-200 px-2 font-semibold">
            Page {currentPage} of {totalPages}
          </span>
          <button
            type="button"
            disabled={currentPage >= totalPages}
            onClick={onNextPage}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 disabled:opacity-40 font-medium transition"
          >
            Next
          </button>
        </div>
      </div>
    )}

    {/* Clean Floating White Context / "..." Dropdown Menu */}
    {contextMenu && (
      // biome-ignore lint/a11y/noStaticElementInteractions: stop propagation keeps menu open while interacting
      // biome-ignore lint/a11y/useKeyWithClickEvents: inner menu items are semantic buttons
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ top: `${contextMenu.y}px`, left: `${contextMenu.x}px` }}
        className="fixed z-50 w-56 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl p-1.5 text-xs select-none animate-in fade-in zoom-in-95 duration-100"
      >
        {/* Group 1: Settings, Folders, Share, Clone */}
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => {
              const id = contextMenu.profile.id;
              onCloseContextMenu();
              onOpenSettings(id);
            }}
            className={MENU_ITEM_CLASS}
          >
            <SettingsIcon className="w-3.5 h-3.5 text-slate-400" />
            <span>Settings</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const id = contextMenu.profile.id;
              onCloseContextMenu();
              onOpenFolderForProfile(id);
            }}
            className={MENU_ITEM_CLASS}
          >
            <Folder className="w-3.5 h-3.5 text-slate-400" />
            <span>Folders</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const id = contextMenu.profile.id;
              onCloseContextMenu();
              onOpenShareForProfile(id);
            }}
            className={MENU_ITEM_CLASS}
          >
            <Share2 className="w-3.5 h-3.5 text-slate-400" />
            <span>Share</span>
          </button>

          <button
            type="button"
            onClick={async () => {
              const target = contextMenu.profile;
              onCloseContextMenu();
              await onClone(target);
            }}
            className={MENU_ITEM_CLASS}
          >
            <Copy className="w-3.5 h-3.5 text-slate-400" />
            <span>Clone</span>
          </button>
        </div>

        <div className="h-px bg-slate-100 dark:bg-slate-800 my-1" />

        {/* Group 2: Cookies, History */}
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => {
              const id = contextMenu.profile.id;
              onCloseContextMenu();
              onOpenCookies(id);
            }}
            className={MENU_ITEM_CLASS}
          >
            <Cookie className="w-3.5 h-3.5 text-slate-400" />
            <span>Cookies</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const id = contextMenu.profile.id;
              onCloseContextMenu();
              onOpenHistory(id);
            }}
            className={MENU_ITEM_CLASS}
          >
            <Clock className="w-3.5 h-3.5 text-slate-400" />
            <span>History</span>
          </button>
        </div>

        <div className="h-px bg-slate-100 dark:bg-slate-800 my-1" />

        {/* Group 3: Copy "Run" link, Copy ID, Pin */}
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => {
              const target = contextMenu.profile;
              onCloseContextMenu();
              onCopyRunLink(target);
            }}
            className={MENU_ITEM_CLASS}
          >
            <Link2 className="w-3.5 h-3.5 text-slate-400" />
            <span>Copy &quot;Run&quot; link</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const target = contextMenu.profile;
              onCloseContextMenu();
              onCopyProfileId(target);
            }}
            className={MENU_ITEM_CLASS}
          >
            <Hash className="w-3.5 h-3.5 text-slate-400" />
            <span>Copy ID</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const target = contextMenu.profile;
              onCloseContextMenu();
              onTogglePin(target);
            }}
            className={MENU_ITEM_CLASS}
          >
            <Pin className={`w-3.5 h-3.5 ${contextMenu.profile.pinned ? 'text-emerald-600 fill-current' : 'text-slate-400'}`} />
            <span>{contextMenu.profile.pinned ? 'Unpin' : 'Pin'}</span>
          </button>
        </div>

        <div className="h-px bg-slate-100 dark:bg-slate-800 my-1" />

        {/* Group 4: Delete, Automation */}
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => {
              const id = contextMenu.profile.id;
              onCloseContextMenu();
              onDelete(id);
            }}
            className="w-full flex items-center gap-2.5 px-3 py-1.5 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10 rounded-lg transition-colors text-left font-normal"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Delete</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const id = contextMenu.profile.id;
              onCloseContextMenu();
              onOpenAutomationForProfile(id);
            }}
            className={MENU_ITEM_CLASS}
          >
            <PlaySquare className="w-3.5 h-3.5 text-slate-400" />
            <span>Automation</span>
          </button>
        </div>
      </div>
    )}
  </div>
));
