import type React from 'react';
import { memo, useEffect, useRef, useState } from 'react';
import {
  Square,
  RefreshCw,
  Loader2,
  Smartphone,
  Lock,
  ChevronRight,
  MoreHorizontal,
  Pin,
  Cloud,
} from 'lucide-react';
import type { Profile } from '../../../10_CONFIG/shared/types/profile.js';
import type { ProxyItem } from '../../../10_CONFIG/shared/types/proxy.js';
import { resolveProfileStatusPill } from '../../utils/phase1-ui-helpers.js';
import { DEFAULT_VISIBLE_COLUMNS, type ProfileColumnVisibility } from '../../stores/useUiStore.js';
import { InlineProxyPopover } from './InlineProxyPopover.js';

export interface ProfileRowProps {
  profile: Profile;
  proxy?: ProxyItem;
  proxies: ProxyItem[];
  visibleColumns?: ProfileColumnVisibility;
  isSelected: boolean;
  hasAnySelection?: boolean;
  isMenuOpen?: boolean;
  mobileModeEnabled: boolean;
  isLaunchingMobile: boolean;
  syncStatus?: string;
  syncProgress?: { percent: number; stage: string };
  fleetResource?: { pid?: number; memoryMB: number; cpuPercent: number };
  isPingingProxy: boolean;
  onToggleSelect: (id: string, checked: boolean) => void;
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
}

type ProfileWithLockFields = Profile & {
  lockStatus?: { isLocked?: boolean; lockedByDevice?: string; deviceName?: string };
  lock?: { isLocked?: boolean; lockedByDevice?: string; deviceName?: string };
  isLocked?: boolean;
  lockedByDeviceName?: string;
  lockedBy?: string;
};

const MinimalProfileState: React.FC<{
  profile: Profile;
  isStarting: boolean;
  isRunning: boolean;
  syncStatus?: string;
  syncProgress?: { percent: number; stage: string };
}> = ({ profile, isStarting, isRunning, syncStatus, syncProgress }) => {
  const lockedProfile = profile as ProfileWithLockFields;
  const lockInfo = lockedProfile.lockStatus || lockedProfile.lock;
  const isLocked = Boolean(lockedProfile.isLocked || lockInfo?.isLocked || syncStatus === 'LOCKED');
  const deviceName =
    lockedProfile.lockedByDeviceName ||
    lockedProfile.lockedBy ||
    lockInfo?.lockedByDevice ||
    lockInfo?.deviceName ||
    'Another Device';

  const isSyncing = Boolean(syncProgress || syncStatus === 'SYNCING');

  const pill = resolveProfileStatusPill({
    isLocked,
    lockedBy: deviceName,
    isSyncing,
    syncProgress: syncProgress?.percent,
    isStarting,
    isRunning,
    runtimeStatus: profile.status,
  });

  if (pill.state === 'LOCKED') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-600 dark:text-rose-400" title={pill.tooltip}>
        <Lock className="w-3 h-3 shrink-0" />
        <span className="truncate max-w-[120px]">{pill.label}</span>
      </span>
    );
  }

  if (pill.state === 'SYNCING') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-600 dark:text-sky-400" title={pill.tooltip}>
        <RefreshCw className="w-3 h-3 animate-spin shrink-0" />
        <span>{pill.label}</span>
      </span>
    );
  }

  if (pill.state === 'STARTING') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-600 dark:text-amber-400">
        <Loader2 className="w-3 h-3 animate-spin shrink-0" />
        <span>starting</span>
      </span>
    );
  }

  if (pill.state === 'RUNNING') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
        <span className="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
        <span>running</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-normal text-slate-500 dark:text-slate-400">
      <span className="w-2 h-2 rounded-full border border-slate-400 dark:border-slate-500 shrink-0" />
      <span>ready</span>
    </span>
  );
};

export const ProfileRow: React.FC<ProfileRowProps> = memo(({
  profile: p,
  proxy,
  proxies,
  visibleColumns = DEFAULT_VISIBLE_COLUMNS,
  isSelected,
  hasAnySelection = false,
  isMenuOpen = false,
  mobileModeEnabled,
  isLaunchingMobile,
  syncStatus,
  syncProgress,
  fleetResource,
  isPingingProxy,
  onToggleSelect,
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
}) => {
  const isRunning = p.status === 'RUNNING';
  const isMobileRotating = isLaunchingMobile && mobileModeEnabled && !proxy && !p.settings?.network?.directConnection;
  const isStarting = p.status === 'STARTING' || isLaunchingMobile;
  const cleanNotes = (p.notes || '').replace(/\[Auto-Warmed on[^\]]*\][^\n]*/g, '').trim();
  const isAndroid = Boolean(
    p.settings?.browser?.userAgent?.includes('Android') ||
      p.settings?.mobile?.enable ||
      p.tags?.includes('Android')
  );
  const customTags = (p.tags || []).filter((t) => t && t !== 'Workspace' && t !== 'General' && t !== 'Android');

  const [isEditingNote, setIsEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState(cleanNotes);
  const [isSavingNote, setIsSavingNote] = useState(false);
  const noteInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isEditingNote) {
      setNoteDraft(cleanNotes);
    }
  }, [cleanNotes, isEditingNote]);

  useEffect(() => {
    if (isEditingNote) {
      noteInputRef.current?.focus();
      noteInputRef.current?.select();
    }
  }, [isEditingNote]);

  const commitNote = async () => {
    if (!isEditingNote) return;
    const trimmed = noteDraft.trim();
    setIsEditingNote(false);
    if (trimmed === cleanNotes) return;
    setIsSavingNote(true);
    try {
      await onSaveNote(p.id, trimmed);
    } finally {
      setIsSavingNote(false);
    }
  };

  const renderHoverActions = () => (
    <div
      className={`flex items-center gap-0.5 transition-opacity duration-75 ${
        isMenuOpen
          ? 'opacity-100'
          : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
      }`}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onOpenQuickSettings(p.id);
        }}
        title="Open quick profile settings"
        className="inline-flex items-center gap-0.5 px-1.5 py-1 rounded text-xs font-medium text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
      >
        <span>Settings</span>
        <ChevronRight className="w-3.5 h-3.5 text-slate-600 dark:text-slate-300" />
      </button>

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onOpenMoreMenu(e, p);
        }}
        title="More profile actions"
        aria-label={`More actions for ${p.name}`}
        className={`p-1.5 rounded transition-colors ${
          isMenuOpen
            ? 'bg-slate-200 dark:bg-slate-700 text-slate-900 dark:text-white'
            : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800'
        }`}
      >
        <MoreHorizontal className="w-4 h-4" />
      </button>
    </div>
  );

  return (
    <tr
      onContextMenu={(e) => onContextMenu(e, p)}
      className={`hover:bg-slate-50/90 dark:hover:bg-slate-800/40 transition-colors group ${
        isSelected ? 'bg-emerald-50/40 dark:bg-emerald-950/20' : ''
      }`}
    >
      <td className="py-3 px-4 text-center">
        <input
          type="checkbox"
          checked={isSelected}
          onChange={(e) => onToggleSelect(p.id, e.target.checked)}
          aria-label={`Select ${p.name}`}
          className={`rounded border-slate-300 dark:border-slate-700 text-emerald-600 focus:ring-emerald-500 accent-emerald-600 transition-opacity duration-75 ${
            isSelected || hasAnySelection
              ? 'opacity-100'
              : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
          }`}
        />
      </td>

      <td className="py-3 px-4">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenQuickSettings(p.id);
            }}
            title="Open quick profile settings"
            className="font-medium text-slate-900 dark:text-slate-100 hover:text-emerald-600 dark:hover:text-emerald-400 text-[0.778rem] truncate text-left transition-colors"
          >
            {p.name}
          </button>
          <span
            className={`w-2 h-2 rounded-full shrink-0 ${
              isRunning
                ? 'bg-emerald-500'
                : isStarting
                  ? 'bg-amber-400 animate-pulse'
                  : 'border-[1.5px] border-emerald-500'
            }`}
          />
          {p.pinned && (
            <span title="Pinned to top" className="text-emerald-600 dark:text-emerald-400 shrink-0">
              <Pin className="w-3 h-3 fill-current" />
            </span>
          )}
          {customTags.slice(0, 2).map((tag) => (
            <span
              key={tag}
              className="px-1.5 py-0.5 rounded-full text-[0.625rem] font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
            >
              {tag}
            </span>
          ))}
          {isAndroid && (
            <span className="inline-flex items-center gap-0.5 text-[0.625rem] font-medium text-emerald-600 dark:text-emerald-400">
              <Smartphone className="w-3 h-3" />
              <span>Android</span>
            </span>
          )}
        </div>
      </td>

      <td className="py-2.5 px-3 whitespace-nowrap">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onRunOrStop(p)}
            disabled={isStarting}
            className={`px-3.5 py-1 rounded font-medium text-xs inline-flex items-center gap-1.5 transition-colors active:scale-[0.98] shrink-0 ${
              isRunning
                ? 'border border-rose-400/80 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10'
                : isStarting
                  ? 'border border-amber-400/80 text-amber-600 dark:text-amber-400 bg-amber-50/60 dark:bg-amber-500/10 cursor-wait'
                  : 'border border-emerald-500/70 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-500/10'
            }`}
          >
            {isStarting ? (
              <>
                <Loader2 className="w-3 h-3 animate-spin" />
                <span>{isMobileRotating ? 'Rotating IP...' : 'Starting'}</span>
              </>
            ) : isRunning ? (
              <>
                <Square className="w-2.5 h-2.5 fill-current" />
                <span>Stop</span>
              </>
            ) : (
              <span>Run</span>
            )}
          </button>
          {renderHoverActions()}
        </div>
      </td>

      {visibleColumns.state && (
        <td className="py-3 px-4">
          <div className="flex items-center gap-2 whitespace-nowrap">
            <MinimalProfileState
              profile={p}
              isStarting={isStarting}
              isRunning={isRunning}
              syncStatus={syncStatus}
              syncProgress={syncProgress}
            />

            {syncStatus === 'SYNCED' && !syncProgress && (
              <span className="inline-flex items-center gap-1 text-xs text-slate-400" title="Synced to Cloud">
                <Cloud className="w-3 h-3 text-emerald-500" />
                <span>Synced</span>
              </span>
            )}
            {syncStatus === 'PENDING' && !syncProgress && (
              <span className="text-xs text-amber-600 dark:text-amber-400" title="Pending Cloud Sync">
                Pending sync
              </span>
            )}
            {syncStatus === 'CONFLICT' && !syncProgress && (
              <span className="text-xs text-rose-600 dark:text-rose-400" title="Sync Conflict Detected">
                Sync conflict
              </span>
            )}
            {(syncStatus === 'ERROR' || syncStatus === 'FAILED') && !syncProgress && (
              <span className="text-xs text-rose-600 dark:text-rose-400" title="Cloud Sync Error">
                Sync error
              </span>
            )}
            {isRunning && fleetResource && (
              <span
                className="text-[0.625rem] font-mono text-slate-400"
                title={`PID: ${fleetResource.pid} | CPU: ${fleetResource.cpuPercent}%`}
              >
                {fleetResource.memoryMB}MB
              </span>
            )}
          </div>
        </td>
      )}

      {visibleColumns.notes && (
        <td className="py-3 px-4 text-slate-600 dark:text-slate-300 font-sans text-xs group/note max-w-[220px]">
          {isEditingNote ? (
            <input
              ref={noteInputRef}
              type="text"
              value={noteDraft}
              placeholder="Write a note..."
              aria-label={`Edit note for ${p.name}`}
              onChange={(e) => setNoteDraft(e.target.value)}
              onBlur={() => void commitNote()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void commitNote();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setNoteDraft(cleanNotes);
                  setIsEditingNote(false);
                }
              }}
              className="w-full px-2 py-1 text-xs rounded-md border border-emerald-500 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none"
            />
          ) : cleanNotes ? (
            <button
              type="button"
              disabled={isSavingNote}
              onClick={() => setIsEditingNote(true)}
              title="Click to edit note"
              className="w-full text-left truncate text-slate-700 dark:text-slate-300 hover:text-emerald-600 dark:hover:text-emerald-400 py-0.5 transition-colors"
            >
              {isSavingNote ? 'Saving...' : cleanNotes}
            </button>
          ) : (
            <button
              type="button"
              disabled={isSavingNote}
              onClick={() => setIsEditingNote(true)}
              className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 hover:text-emerald-700 dark:text-emerald-400 opacity-0 group-hover/note:opacity-100 group-focus-within/note:opacity-100 focus:opacity-100 transition-opacity duration-75 hover:underline py-0.5 whitespace-nowrap"
            >
              + Add note
            </button>
          )}
        </td>
      )}

      {visibleColumns.proxyType && (
        <td className="py-3 px-4 text-slate-600 dark:text-slate-300 font-sans text-xs">
          {proxy ? (
            <button
              type="button"
              className="cursor-pointer hover:text-emerald-600 transition-colors font-medium text-left"
              onClick={() => onOpenEditProxy(p, proxy)}
              title="Click to edit proxy"
            >
              {proxy.protocol.toUpperCase()} {proxy.countryRegion ? `· ${proxy.countryRegion}` : ''}
            </button>
          ) : (
            <button
              type="button"
              className="text-slate-300 dark:text-slate-600 font-normal cursor-pointer hover:text-emerald-600"
              onClick={() => onOpenAddProxy(p)}
              title="Click to add proxy"
            >
              —
            </button>
          )}
        </td>
      )}

      {visibleColumns.proxyLocation && (
        <td className="py-3 px-4 text-slate-600 dark:text-slate-300">
          <InlineProxyPopover
            profile={p}
            proxy={proxy}
            proxies={proxies}
            isPingingProxy={isPingingProxy}
            onPingProxy={onPingProxy}
            onAssignProxy={onAssignProxy}
            onOpenAddProxy={onOpenAddProxy}
            onOpenEditProxy={onOpenEditProxy}
            onPasteFromClipboard={onPasteFromClipboard}
            onNavigateToProxies={onNavigateToProxies}
          />
        </td>
      )}

      {visibleColumns.tags && (
        <td className="py-3 px-4">
          {p.tags && p.tags.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {p.tags.slice(0, 3).map((tag) => (
                <span
                  key={tag}
                  className="px-2 py-0.5 rounded-full text-[0.625rem] font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200/80 dark:border-slate-700"
                >
                  {tag}
                </span>
              ))}
              {p.tags.length > 3 && (
                <span className="text-[0.625rem] text-slate-400">+{p.tags.length - 3}</span>
              )}
            </div>
          ) : (
            <span className="text-slate-300 dark:text-slate-600">—</span>
          )}
        </td>
      )}

      {visibleColumns.lastEdited && (
        <td className="py-3 px-4 text-slate-500 dark:text-slate-400 text-xs whitespace-nowrap">
          {p.updatedAt ? new Date(p.updatedAt).toLocaleString() : '—'}
        </td>
      )}
    </tr>
  );
});
