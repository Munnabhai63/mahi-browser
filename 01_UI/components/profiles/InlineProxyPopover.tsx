import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clipboard,
  EyeOff,
  FolderOpen,
  Globe,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  X,
} from 'lucide-react';
import type { Profile } from '../../../10_CONFIG/shared/types/profile.js';
import type { ProxyItem } from '../../../10_CONFIG/shared/types/proxy.js';
import { CountryFlag, getCountryNameFromCode } from '../CountryFlag.js';
import { getLatencyBadgeState } from '../../utils/phase1-ui-helpers.js';
import { useUiStore } from '../../stores/useUiStore.js';

export interface InlineProxyPopoverProps {
  profile: Profile;
  proxy?: ProxyItem;
  proxies: ProxyItem[];
  isPingingProxy: boolean;
  onPingProxy: (proxyId: string, e?: React.MouseEvent) => void;
  onAssignProxy: (profileId: string, proxyId: string | undefined) => Promise<void>;
  onOpenAddProxy: (profile: Profile) => void;
  onOpenEditProxy: (profile: Profile, proxy: ProxyItem) => void;
  onPasteFromClipboard: (profileId: string) => void;
  onNavigateToProxies: () => void;
}

function getProxyDotClass(proxy?: ProxyItem): string {
  if (!proxy) return 'bg-slate-300 dark:bg-slate-600';
  const badge = getLatencyBadgeState(proxy.status, proxy.latencyMs);
  if (badge.kind === 'timeout') return 'bg-rose-500';
  if (badge.kind === 'fast' || badge.kind === 'moderate') return 'bg-emerald-500';
  if (proxy.status === 'CONNECTED' || proxy.status === 'LIVE' || proxy.status === 'READY') {
    return 'bg-emerald-500';
  }
  return 'bg-emerald-500';
}

function maskEndpoint(proxy: ProxyItem, hideIp: boolean): string {
  if (hideIp) return `${proxy.protocol.toUpperCase()} • •••:••••`;
  return `${proxy.protocol.toUpperCase()} • ${proxy.host}:${proxy.port}`;
}

export const InlineProxyPopover: React.FC<InlineProxyPopoverProps> = ({
  profile,
  proxy,
  proxies,
  isPingingProxy,
  onPingProxy,
  onAssignProxy,
  onOpenAddProxy,
  onOpenEditProxy,
  onPasteFromClipboard,
  onNavigateToProxies,
}) => {
  const {
    hideMyProxy,
    proxySortMode,
    recentProxyUsedAt,
    toggleHideMyProxy,
    setProxySortMode,
    markProxyUsed,
  } = useUiStore();

  const [isOpen, setIsOpen] = useState(false);
  const [isOptionsOpen, setIsOptionsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [assigningId, setAssigningId] = useState<string | null>(null);
  const [position, setPosition] = useState<{ top: number; left: number; openAbove: boolean }>({
    top: 0,
    left: 0,
    openAbove: false,
  });

  const anchorRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const updatePopoverPosition = useCallback(() => {
    const el = anchorRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const popoverWidth = 320;
    const popoverHeight = 360;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openAbove = spaceBelow < popoverHeight && rect.top > spaceBelow;
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - popoverWidth - 12));
    const top = openAbove ? Math.max(12, rect.top - popoverHeight - 6) : rect.bottom + 6;
    setPosition({ top, left, openAbove });
  }, []);

  const openPopover = () => {
    updatePopoverPosition();
    setSearch('');
    setIsOptionsOpen(false);
    setIsOpen(true);
  };

  useEffect(() => {
    if (!isOpen) return;
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 10);

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !popoverRef.current?.contains(target) &&
        !anchorRef.current?.contains(target)
      ) {
        setIsOpen(false);
        setIsOptionsOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
        setIsOptionsOpen(false);
      }
    };

    const handleScrollOrResize = () => {
      updatePopoverPosition();
    };

    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleScrollOrResize);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [isOpen, updatePopoverPosition]);

  const sortedAndFiltered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = proxies.filter((px) => {
      if (!q) return true;
      const country = (px.countryName || getCountryNameFromCode(px.countryRegion) || '').toLowerCase();
      return (
        px.name.toLowerCase().includes(q) ||
        px.host.toLowerCase().includes(q) ||
        px.protocol.toLowerCase().includes(q) ||
        (px.countryRegion || '').toLowerCase().includes(q) ||
        country.includes(q) ||
        (px.city || '').toLowerCase().includes(q)
      );
    });

    return [...filtered].sort((a, b) => {
      if (proxySortMode === 'recent-used') {
        const aUsed =
          recentProxyUsedAt[a.id] ??
          (a.lastTestedAt ? Date.parse(a.lastTestedAt) : 0) ??
          0;
        const bUsed =
          recentProxyUsedAt[b.id] ??
          (b.lastTestedAt ? Date.parse(b.lastTestedAt) : 0) ??
          0;
        if (bUsed !== aUsed) return bUsed - aUsed;
        return (b.assignedProfileCount ?? 0) - (a.assignedProfileCount ?? 0);
      }
      const aAdded = Date.parse(a.createdAt || a.updatedAt || '0') || 0;
      const bAdded = Date.parse(b.createdAt || b.updatedAt || '0') || 0;
      return bAdded - aAdded;
    });
  }, [proxies, search, proxySortMode, recentProxyUsedAt]);

  const groupedByCountry = useMemo(() => {
    const groups = new Map<
      string,
      { key: string; countryCode: string; label: string; items: ProxyItem[] }
    >();
    for (const px of sortedAndFiltered) {
      const code = (px.countryRegion || '').trim().toUpperCase();
      const label =
        px.countryName ||
        (code ? getCountryNameFromCode(code) : '') ||
        'Custom Proxies';
      const key = `${code || 'OTHER'}:${label}`;
      const existing = groups.get(key);
      if (existing) {
        existing.items.push(px);
      } else {
        groups.set(key, {
          key,
          countryCode: code,
          label,
          items: [px],
        });
      }
    }
    return Array.from(groups.values());
  }, [sortedAndFiltered]);

  const handleSelectProxy = async (proxyId: string | undefined) => {
    setAssigningId(proxyId ?? '__DIRECT__');
    try {
      if (proxyId) markProxyUsed(proxyId);
      await onAssignProxy(profile.id, proxyId);
      setIsOpen(false);
      setIsOptionsOpen(false);
    } finally {
      setAssigningId(null);
    }
  };

  const badge = proxy ? getLatencyBadgeState(proxy.status, proxy.latencyMs) : null;

  return (
    <div ref={anchorRef} className="relative group/proxy w-full">
      {proxy ? (
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={openPopover}
            title={`Click to change or manage proxy (${maskEndpoint(proxy, hideMyProxy)})`}
            className="min-w-0 inline-flex items-center gap-1.5 px-2 py-1 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors text-left"
          >
            <span className={`w-2 h-2 rounded-full shrink-0 ${getProxyDotClass(proxy)}`} />
            <CountryFlag countryCode={proxy.countryRegion || 'US'} className="w-4 h-3 shrink-0" />
            <span className="truncate max-w-[140px]">
              {proxy.name || proxy.countryName || (hideMyProxy ? 'Protected Proxy' : `${proxy.host}:${proxy.port}`)}
            </span>
          </button>

          {isPingingProxy ? (
            <Loader2 className="w-3 h-3 text-slate-400 animate-spin shrink-0" />
          ) : (
            badge &&
            badge.kind !== 'untested' && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onPingProxy(proxy.id, e);
                }}
                title={badge.title}
                className={`text-[0.6875rem] font-mono shrink-0 hover:underline ${
                  badge.kind === 'timeout'
                    ? 'text-rose-500'
                    : badge.kind === 'fast'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                {badge.text}
              </button>
            )
          )}
        </div>
      ) : (
        <div
          className={`flex items-center gap-1.5 min-w-0 transition-opacity duration-75 ${
            isOpen
              ? 'opacity-100'
              : 'opacity-0 group-hover/proxy:opacity-100 group-hover:opacity-100 group-focus-within/proxy:opacity-100 focus-within:opacity-100'
          }`}
        >
          <button
            type="button"
            onClick={openPopover}
            className="text-xs font-medium text-emerald-600 hover:text-emerald-700 dark:text-emerald-400 dark:hover:text-emerald-300 hover:underline truncate text-left"
          >
            Choose location or proxy
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenAddProxy(profile);
            }}
            title="Add new proxy"
            aria-label={`Add new proxy for ${profile.name}`}
            className="p-1 rounded hover:bg-emerald-50 dark:hover:bg-slate-800 text-slate-500 hover:text-emerald-600 dark:text-slate-400 dark:hover:text-emerald-400 transition-colors shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onPasteFromClipboard(profile.id);
            }}
            title="Paste proxy from clipboard (host:port:user:pass)"
            aria-label={`Paste proxy from clipboard for ${profile.name}`}
            className="p-1 rounded hover:bg-emerald-50 dark:hover:bg-emerald-950/60 text-slate-500 hover:text-emerald-600 dark:text-slate-400 dark:hover:text-emerald-400 transition-colors shrink-0"
          >
            <Clipboard className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {isOpen && (
        <div
          ref={popoverRef}
          style={{ top: position.top, left: position.left }}
          className="fixed z-50 w-80 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-2xl overflow-visible flex flex-col max-h-[360px] animate-in fade-in zoom-in-95 duration-100"
        >
          {/* Search Header + ... Options */}
          <div className="p-2.5 border-b border-slate-100 dark:border-slate-800 rounded-t-xl flex items-center gap-1.5 relative bg-white dark:bg-slate-900">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search for location..."
                aria-label="Search for location or proxy"
                className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:border-emerald-500"
              />
            </div>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsOptionsOpen((v) => !v);
              }}
              aria-label="Proxy list options"
              title="Proxy options & sorting"
              className={`p-1.5 rounded-lg transition-colors shrink-0 ${
                isOptionsOpen
                  ? 'bg-slate-200 dark:bg-slate-700 text-slate-900 dark:text-white'
                  : 'text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {isOptionsOpen && (
              <div className="absolute right-2.5 top-11 z-50 w-52 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-xl p-1 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setIsOptionsOpen(false);
                    setIsOpen(false);
                    onOpenAddProxy(profile);
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-left"
                >
                  <Plus className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Add new proxy</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsOptionsOpen(false);
                    setIsOpen(false);
                    onPasteFromClipboard(profile.id);
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-left"
                >
                  <Clipboard className="w-3.5 h-3.5 text-slate-500" />
                  <span>Paste proxy</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsOptionsOpen(false);
                    setIsOpen(false);
                    onNavigateToProxies();
                  }}
                  className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-left"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-slate-500" />
                  <span>Select proxies</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    toggleHideMyProxy();
                    setIsOptionsOpen(false);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-left"
                >
                  <span className="inline-flex items-center gap-2">
                    <EyeOff className="w-3.5 h-3.5 text-slate-500" />
                    <span>Hide My proxy</span>
                  </span>
                  {hideMyProxy && <Check className="w-3.5 h-3.5 text-emerald-600" />}
                </button>

                <div className="my-1 border-t border-slate-100 dark:border-slate-800" />

                <button
                  type="button"
                  onClick={() => {
                    setProxySortMode('recent-added');
                    setIsOptionsOpen(false);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-left"
                >
                  <span>Sort by Recently added</span>
                  {proxySortMode === 'recent-added' && (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProxySortMode('recent-used');
                    setIsOptionsOpen(false);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-left"
                >
                  <span>Sort by Recently used</span>
                  {proxySortMode === 'recent-used' && (
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                  )}
                </button>
              </div>
            )}
          </div>

          {/* Assigned Proxy Quick Bar */}
          {proxy && (
            <div className="px-3 py-2 bg-emerald-50/70 dark:bg-emerald-950/30 border-b border-emerald-100 dark:border-emerald-900/50 flex items-center justify-between gap-2">
              <div className="min-w-0 flex items-center gap-2">
                <span className={`w-2 h-2 rounded-full shrink-0 ${getProxyDotClass(proxy)}`} />
                <CountryFlag countryCode={proxy.countryRegion || 'US'} className="w-4 h-3 shrink-0" />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-slate-800 dark:text-slate-100 truncate">
                    {proxy.name || proxy.countryName || proxy.host}
                  </div>
                  <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400 truncate">
                    {maskEndpoint(proxy, hideMyProxy)}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setIsOpen(false);
                    onOpenEditProxy(profile, proxy);
                  }}
                  title="Edit proxy"
                  aria-label="Edit assigned proxy"
                  className="p-1 rounded-md text-slate-500 hover:text-slate-800 dark:hover:text-white hover:bg-white/80 dark:hover:bg-slate-800 transition-colors"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={assigningId === '__DIRECT__'}
                  onClick={() => void handleSelectProxy(undefined)}
                  title="Unassign proxy"
                  aria-label="Unassign proxy"
                  className="p-1 rounded-md text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* List Body: All locations & proxies */}
          <div className="flex-1 overflow-y-auto p-1.5 space-y-2">
            <div className="px-2 pt-1 flex items-center justify-between">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                All locations &amp; proxies
              </span>
              <span className="text-[10px] text-slate-400">{sortedAndFiltered.length}</span>
            </div>

            {!hideMyProxy &&
              (!search.trim() ||
                'direct no proxy my ip'.includes(search.trim().toLowerCase())) && (
                <button
                  type="button"
                  onClick={() => void handleSelectProxy(undefined)}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg text-xs text-left transition-colors ${
                    !proxy
                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-medium'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Globe className="w-3.5 h-3.5 text-slate-400" />
                    <span>Direct Connection (My IP)</span>
                  </span>
                  {!proxy && <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
                </button>
              )}

            {groupedByCountry.length === 0 ? (
              <div className="px-3 py-6 text-center space-y-2">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {proxies.length === 0
                    ? 'No saved proxies yet.'
                    : 'No locations or proxies match your search.'}
                </p>
                <div className="flex items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setIsOpen(false);
                      onOpenAddProxy(profile);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-medium hover:bg-emerald-500"
                  >
                    + Add new proxy
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsOpen(false);
                      onPasteFromClipboard(profile.id);
                    }}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Paste proxy
                  </button>
                </div>
              </div>
            ) : (
              groupedByCountry.map((group) => (
                <div key={group.key} className="space-y-0.5">
                  <div className="px-2 py-1 flex items-center gap-1.5 text-[0.6875rem] font-medium text-slate-500 dark:text-slate-400">
                    {group.countryCode ? (
                      <CountryFlag countryCode={group.countryCode} className="w-3.5 h-2.5 shrink-0" />
                    ) : (
                      <Globe className="w-3 h-3 text-slate-400 shrink-0" />
                    )}
                    <span className="truncate">{group.label}</span>
                    <span className="text-[0.625rem] text-slate-400">({group.items.length})</span>
                  </div>

                  {group.items.map((px) => {
                    const isActive = proxy?.id === px.id;
                    const isBusy = assigningId === px.id;
                    return (
                      <div
                        key={px.id}
                        className={`flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-lg text-xs group/item ${
                          isActive
                            ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 font-medium'
                            : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                        }`}
                      >
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => void handleSelectProxy(px.id)}
                          className="min-w-0 flex-1 flex items-center gap-2 text-left"
                        >
                          <span className={`w-2 h-2 rounded-full shrink-0 ${getProxyDotClass(px)}`} />
                          <CountryFlag
                            countryCode={px.countryRegion || 'US'}
                            className="w-4 h-3 shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate">{px.name || px.countryName || px.host}</div>
                            <div className="text-[0.625rem] font-mono text-slate-400 truncate">
                              {maskEndpoint(px, hideMyProxy)}
                              {px.latencyMs ? ` • ${px.latencyMs}ms` : ''}
                            </div>
                          </div>
                        </button>

                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setIsOpen(false);
                              onOpenEditProxy(profile, px);
                            }}
                            title="Edit proxy"
                            aria-label={`Edit ${px.name}`}
                            className="p-1 rounded text-slate-400 hover:text-slate-800 dark:hover:text-white opacity-0 group-hover/item:opacity-100 focus:opacity-100 transition-opacity"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                          {isActive && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleSelectProxy(undefined);
                              }}
                              title="Unassign proxy"
                              aria-label={`Unassign ${px.name}`}
                              className="p-1 rounded text-slate-400 hover:text-rose-600 transition-colors"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};
