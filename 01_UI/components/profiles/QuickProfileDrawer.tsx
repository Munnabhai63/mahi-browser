import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Clipboard,
  Clock,
  Cookie,
  Copy,
  Cpu,
  ExternalLink,
  Folder,
  Globe,
  HardDrive,
  History,
  Loader2,
  MapPin,
  Monitor,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Settings2,
  Square,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import type {
  BrowserEngine,
  Profile,
  UpdateProfileDTO,
  WebRTCMode,
} from '../../../10_CONFIG/shared/types/profile.js';
import type { ProxyItem } from '../../../10_CONFIG/shared/types/proxy.js';
import {
  DEFAULT_USER_AGENTS,
  LANGUAGES,
  SCREEN_RESOLUTIONS,
  TIMEZONES,
  getDefaultProfileSettings,
} from '../../../10_CONFIG/shared/constants/defaults.js';
import { CountryFlag } from '../CountryFlag.js';
import { getLatencyBadgeState } from '../../utils/phase1-ui-helpers.js';

export interface QuickProfileDrawerProps {
  profile: Profile;
  proxies: ProxyItem[];
  proxy?: ProxyItem;
  folders: string[];
  onClose: () => void;
  onUpdateProfile: (id: string, dto: UpdateProfileDTO) => Promise<Profile | null>;
  onCreateFolder: (name: string) => Promise<void>;
  onRunOrStop: (profile: Profile) => void;
  onRefreshFingerprint: (profile: Profile) => Promise<void>;
  onOpenProxySelector: (profile: Profile) => void;
  onPasteProxyFromClipboard: (profileId: string) => Promise<void>;
  onAssignProxy: (profileId: string, proxyId: string | undefined) => Promise<void>;
  onTestProxy: (proxy: ProxyItem) => Promise<void>;
  onOpenCookies: (profileId: string) => void;
  onOpenHistory: (profileId: string) => void;
  onOpenFullSettings: (profileId: string) => void;
  onClone: (profile: Profile) => void;
  onDelete: (profileId: string) => void;
  onShowToast: (toast: {
    type: 'success' | 'error' | 'info' | 'warning';
    title: string;
    message: string;
  }) => void;
}

type AccordionSectionKey = 'overview' | 'proxy' | 'browser' | 'storage' | 'hardware';

const CompactToggle: React.FC<{
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel: string;
}> = ({ checked, onChange, ariaLabel }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={ariaLabel}
    onClick={() => onChange(!checked)}
    className={`relative inline-flex h-4 w-7 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
      checked ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
    }`}
  >
    <span
      className={`inline-block h-3 w-3 transform rounded-full bg-white shadow transition-transform ${
        checked ? 'translate-x-3.5' : 'translate-x-0.5'
      }`}
    />
  </button>
);

const EssentialRow: React.FC<{
  label: string;
  children: React.ReactNode;
}> = ({ label, children }) => (
  <div className="grid grid-cols-[120px_1fr] items-center gap-3 py-2 border-b border-slate-100 dark:border-slate-800/80 last:border-b-0">
    <span className="text-xs font-medium text-slate-500 dark:text-slate-400 truncate">{label}</span>
    <div className="min-w-0 flex items-center justify-between gap-2">{children}</div>
  </div>
);

export const QuickProfileDrawer: React.FC<QuickProfileDrawerProps> = ({
  profile,
  proxies,
  proxy,
  folders,
  onClose,
  onUpdateProfile,
  onCreateFolder,
  onRunOrStop,
  onRefreshFingerprint,
  onOpenProxySelector,
  onPasteProxyFromClipboard,
  onAssignProxy,
  onTestProxy,
  onOpenCookies,
  onOpenHistory,
  onOpenFullSettings,
  onClone,
  onDelete,
  onShowToast,
}) => {
  const settings = useMemo(
    () => profile.settings || getDefaultProfileSettings(),
    [profile.settings]
  );

  const [isSaving, setIsSaving] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState(profile.name);
  const [editingNote, setEditingNote] = useState(false);
  const [draftNote, setDraftNote] = useState(profile.notes || '');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [draftTags, setDraftTags] = useState((profile.tags || []).join(', '));
  const [draftStartupUrl, setDraftStartupUrl] = useState(settings.browser.startupUrl || '');
  const [draftHomepage, setDraftHomepage] = useState(settings.browser.homepage || '');
  const [draftUserAgent, setDraftUserAgent] = useState(settings.browser.userAgent || '');
  const [draftDnsServer, setDraftDnsServer] = useState(settings.network.dnsServer || '');

  const [cookieCount, setCookieCount] = useState<number | null>(null);
  const [isCookiePasteOpen, setIsCookiePasteOpen] = useState(false);
  const [cookiePasteText, setCookiePasteText] = useState('');
  const [isImportingCookies, setIsImportingCookies] = useState(false);
  const [isRefreshingFingerprint, setIsRefreshingFingerprint] = useState(false);
  const [isTestingProxy, setIsTestingProxy] = useState(false);
  const [isProxyPickerOpen, setIsProxyPickerOpen] = useState(false);

  const [openAccordions, setOpenAccordions] = useState<Record<AccordionSectionKey, boolean>>({
    overview: false,
    proxy: false,
    browser: false,
    storage: false,
    hardware: false,
  });

  const nameInputRef = useRef<HTMLInputElement>(null);
  const noteInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraftName(profile.name);
    setDraftNote(profile.notes || '');
    setDraftTags((profile.tags || []).join(', '));
    setDraftStartupUrl(settings.browser.startupUrl || '');
    setDraftHomepage(settings.browser.homepage || '');
    setDraftUserAgent(settings.browser.userAgent || '');
    setDraftDnsServer(settings.network.dnsServer || '');
  }, [
    profile.name,
    profile.notes,
    profile.tags,
    settings.browser.startupUrl,
    settings.browser.homepage,
    settings.browser.userAgent,
    settings.network.dnsServer,
  ]);

  useEffect(() => {
    let active = true;
    setEditingName(false);
    setEditingNote(false);
    setCreatingFolder(false);
    setIsCookiePasteOpen(false);
    setIsProxyPickerOpen(false);
    setCookieCount(null);
    if (window.mahiAPI?.getCookies) {
      window.mahiAPI
        .getCookies({ profileId: profile.id })
        .then((items) => {
          if (active) setCookieCount(Array.isArray(items) ? items.length : 0);
        })
        .catch(() => {
          if (active) setCookieCount(0);
        });
    }
    return () => {
      active = false;
    };
  }, [profile.id]);

  useEffect(() => {
    if (editingName) nameInputRef.current?.focus();
  }, [editingName]);

  useEffect(() => {
    if (editingNote) noteInputRef.current?.focus();
  }, [editingNote]);

  useEffect(() => {
    if (creatingFolder) folderInputRef.current?.focus();
  }, [creatingFolder]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !editingName && !editingNote && !creatingFolder) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, editingName, editingNote, creatingFolder]);

  const runUpdate = async (dto: UpdateProfileDTO) => {
    setIsSaving(true);
    try {
      await onUpdateProfile(profile.id, dto);
    } finally {
      setIsSaving(false);
    }
  };

  const commitName = async () => {
    const trimmed = draftName.trim();
    setEditingName(false);
    if (!trimmed || trimmed === profile.name) {
      setDraftName(profile.name);
      return;
    }
    await runUpdate({ name: trimmed });
  };

  const commitNote = async () => {
    const trimmed = draftNote.trim();
    setEditingNote(false);
    if (trimmed === (profile.notes || '').trim()) {
      setDraftNote(profile.notes || '');
      return;
    }
    await runUpdate({ notes: trimmed });
  };

  const commitCreateFolder = async () => {
    const trimmed = newFolderName.trim();
    setCreatingFolder(false);
    setNewFolderName('');
    if (!trimmed) return;
    setIsSaving(true);
    try {
      await onCreateFolder(trimmed);
      await onUpdateProfile(profile.id, { folder: trimmed });
    } finally {
      setIsSaving(false);
    }
  };

  const handleImportCookiesSubmit = async () => {
    const raw = cookiePasteText.trim();
    if (!raw || !window.mahiAPI?.importCookies) return;
    setIsImportingCookies(true);
    try {
      const res = await window.mahiAPI.importCookies(profile.id, raw);
      const refreshed = await window.mahiAPI.getCookies({ profileId: profile.id }).catch(() => []);
      setCookieCount(Array.isArray(refreshed) ? refreshed.length : (res?.importedCount ?? 0));
      setCookiePasteText('');
      setIsCookiePasteOpen(false);
      onShowToast({
        type: 'success',
        title: 'Cookies Imported',
        message: `Imported ${res?.importedCount ?? 0} cookie(s) into "${profile.name}".`,
      });
    } catch (err: unknown) {
      onShowToast({
        type: 'error',
        title: 'Cookie Import Failed',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setIsImportingCookies(false);
    }
  };

  const handleRefreshFpClick = async () => {
    setIsRefreshingFingerprint(true);
    try {
      await onRefreshFingerprint(profile);
    } finally {
      setIsRefreshingFingerprint(false);
    }
  };

  const handleTestProxyClick = async () => {
    if (!proxy) return;
    setIsTestingProxy(true);
    try {
      await onTestProxy(proxy);
    } finally {
      setIsTestingProxy(false);
    }
  };

  const toggleAccordion = (key: AccordionSectionKey) => {
    setOpenAccordions((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const isRunning = profile.status === 'RUNNING';
  const isStarting = profile.status === 'STARTING';
  const currentResKey = `${settings.display.screenWidth}x${settings.display.screenHeight}`;
  const isCustomRes = !SCREEN_RESOLUTIONS.some(
    (r) => `${r.width}x${r.height}` === currentResKey
  );
  const nonAutoTimezones = TIMEZONES.filter((tz) => tz.value !== 'auto');
  const autoLocaleEnabled = Boolean(settings.locale.autoSyncFromIp);
  const autoTimezoneEnabled =
    settings.locale.timezone === 'auto' || Boolean(settings.locale.autoSyncFromIp);
  const protectionMode =
    settings.fingerprint?.canvas === 'real' &&
    settings.fingerprint?.webgl === 'real' &&
    settings.fingerprint?.audio === 'real' &&
    settings.fingerprint?.clientRects === 'real'
      ? 'real'
      : 'noise';

  const availableFolders = useMemo(
    () =>
      Array.from(
        new Set(
          ['General', ...folders, profile.folder || 'General'].filter(
            (f) => f && f !== 'ALL' && f !== 'ANDROID_MOBILE'
          )
        )
      ),
    [folders, profile.folder]
  );

  const proxyStatus = proxy
    ? getLatencyBadgeState(proxy.status, proxy.latencyMs)
    : null;

  return (
    <aside
      aria-label={`Quick profile settings for ${profile.name}`}
      className="fixed top-9 bottom-0 right-0 z-30 w-[460px] max-w-[95vw] bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col animate-in slide-in-from-right duration-200"
    >
      {/* Top Header */}
      <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 bg-white dark:bg-slate-900 shrink-0">
        <div className="min-w-0 flex items-center gap-2.5">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              isRunning
                ? 'bg-emerald-500'
                : isStarting
                  ? 'bg-amber-400 animate-pulse'
                  : 'bg-slate-300 dark:bg-slate-600'
            }`}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                {profile.name}
              </h2>
              {isSaving && (
                <span className="inline-flex items-center gap-1 text-[0.625rem] font-medium text-emerald-600 dark:text-emerald-400">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span>Saving</span>
                </span>
              )}
            </div>
            <p className="text-[0.6875rem] text-slate-400 dark:text-slate-500 font-mono truncate">
              {profile.id}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onRunOrStop(profile)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border transition-colors ${
              isRunning || isStarting
                ? 'border-rose-300 dark:border-rose-500/40 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-500/10'
                : 'border-emerald-500/70 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-500/10'
            }`}
          >
            {isRunning || isStarting ? (
              <>
                <Square className="w-3 h-3 fill-current" />
                <span>Stop</span>
              </>
            ) : (
              <>
                <Play className="w-3 h-3 fill-current" />
                <span>Run</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => onOpenFullSettings(profile.id)}
            title="Open Full Profile Settings"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span>Full</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close quick profile settings"
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
        {/* TOP SECTION: Profile essentials */}
        <section>
          <div className="flex items-center justify-between mb-2">
            <h3 className="text-[0.6875rem] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
              Profile essentials
            </h3>
            <span className="text-[0.6875rem] text-slate-400">Auto-saves changes</span>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 px-3.5 py-1">
            {/* Name */}
            <EssentialRow label="Name">
              {editingName ? (
                <input
                  ref={nameInputRef}
                  type="text"
                  value={draftName}
                  onChange={(e) => setDraftName(e.target.value)}
                  onBlur={() => void commitName()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void commitName();
                    if (e.key === 'Escape') {
                      setDraftName(profile.name);
                      setEditingName(false);
                    }
                  }}
                  aria-label="Profile name"
                  className="w-full px-2 py-1 text-xs rounded-md border border-emerald-500 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setEditingName(true)}
                  className="w-full flex items-center justify-between gap-2 text-left text-xs font-medium text-slate-800 dark:text-slate-200 hover:text-emerald-600 dark:hover:text-emerald-400 py-1 group"
                >
                  <span className="truncate">{profile.name}</span>
                  <Pencil className="w-3 h-3 text-slate-300 group-hover:text-emerald-500 shrink-0" />
                </button>
              )}
            </EssentialRow>

            {/* Note */}
            <EssentialRow label="Note">
              {editingNote ? (
                <input
                  ref={noteInputRef}
                  type="text"
                  value={draftNote}
                  placeholder="Write a quick note..."
                  onChange={(e) => setDraftNote(e.target.value)}
                  onBlur={() => void commitNote()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void commitNote();
                    if (e.key === 'Escape') {
                      setDraftNote(profile.notes || '');
                      setEditingNote(false);
                    }
                  }}
                  aria-label="Profile note"
                  className="w-full px-2 py-1 text-xs rounded-md border border-emerald-500 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setEditingNote(true)}
                  className="w-full flex items-center justify-between gap-2 text-left text-xs py-1 group"
                >
                  {profile.notes?.trim() ? (
                    <>
                      <span className="text-slate-700 dark:text-slate-300 truncate">{profile.notes}</span>
                      <Pencil className="w-3 h-3 text-slate-300 group-hover:text-emerald-500 shrink-0" />
                    </>
                  ) : (
                    <span className="text-emerald-600 dark:text-emerald-400 hover:underline font-medium">
                      + Add note
                    </span>
                  )}
                </button>
              )}
            </EssentialRow>

            {/* Folders */}
            <EssentialRow label="Folders">
              {creatingFolder ? (
                <div className="w-full flex items-center gap-1.5">
                  <input
                    ref={folderInputRef}
                    type="text"
                    value={newFolderName}
                    placeholder="New folder name..."
                    onChange={(e) => setNewFolderName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void commitCreateFolder();
                      if (e.key === 'Escape') {
                        setCreatingFolder(false);
                        setNewFolderName('');
                      }
                    }}
                    aria-label="New folder name"
                    className="flex-1 min-w-0 px-2 py-1 text-xs rounded-md border border-emerald-500 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void commitCreateFolder()}
                    className="px-2 py-1 rounded-md bg-emerald-600 text-white text-[11px] font-medium hover:bg-emerald-500"
                  >
                    Add
                  </button>
                </div>
              ) : (
                <div className="w-full flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0 flex-1">
                    <Folder className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <select
                      aria-label="Profile folder"
                      value={profile.folder || 'General'}
                      onChange={(e) => {
                        if (e.target.value === '__NEW__') {
                          setCreatingFolder(true);
                          return;
                        }
                        void runUpdate({ folder: e.target.value });
                      }}
                      className="w-full bg-transparent text-xs font-medium text-slate-800 dark:text-slate-200 focus:outline-none cursor-pointer py-1"
                    >
                      {availableFolders.map((f) => (
                        <option key={f} value={f}>
                          {f === 'General' ? '+ Add folder (General)' : f}
                        </option>
                      ))}
                      <option value="__NEW__">+ Create new folder...</option>
                    </select>
                  </div>
                </div>
              )}
            </EssentialRow>

            {/* Proxy */}
            <EssentialRow label="Proxy">
              <div className="w-full space-y-1.5">
                <div className="flex items-center justify-between gap-1.5">
                  {proxy ? (
                    <button
                      type="button"
                      onClick={() => setIsProxyPickerOpen((v) => !v)}
                      className="min-w-0 flex items-center gap-1.5 text-left text-xs text-slate-800 dark:text-slate-200 hover:text-emerald-600 dark:hover:text-emerald-400 py-1 truncate"
                    >
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          proxyStatus?.color === 'rose'
                            ? 'bg-rose-500'
                            : proxyStatus?.color === 'emerald'
                              ? 'bg-emerald-500'
                              : proxyStatus?.color === 'amber'
                                ? 'bg-amber-400'
                                : 'bg-slate-400'
                        }`}
                      />
                      <CountryFlag countryCode={proxy.countryRegion} className="w-4 h-3 shrink-0" />
                      <span className="font-medium truncate">
                        {proxy.name || proxy.countryName || `${proxy.host}:${proxy.port}`}
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setIsProxyPickerOpen((v) => !v)}
                      className="text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline py-1 truncate"
                    >
                      + Choose location or proxy
                    </button>
                  )}

                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => onOpenProxySelector(profile)}
                      title="Open proxy catalog & editor"
                      aria-label="Add or configure proxy"
                      className="p-1 rounded-md text-slate-500 hover:text-emerald-600 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void onPasteProxyFromClipboard(profile.id)}
                      title="Paste proxy from clipboard (host:port:user:pass)"
                      aria-label="Paste proxy from clipboard"
                      className="p-1 rounded-md text-slate-500 hover:text-emerald-600 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                    >
                      <Clipboard className="w-3.5 h-3.5" />
                    </button>
                    {proxy && (
                      <button
                        type="button"
                        onClick={() => void onAssignProxy(profile.id, undefined)}
                        title="Unassign proxy (Direct connection)"
                        aria-label="Unassign proxy"
                        className="p-1 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {isProxyPickerOpen && (
                  <div className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 space-y-1">
                    <select
                      aria-label="Select saved proxy"
                      value={settings.network.proxyId || ''}
                      onChange={(e) => {
                        const val = e.target.value || undefined;
                        setIsProxyPickerOpen(false);
                        void onAssignProxy(profile.id, val);
                      }}
                      className="w-full px-2 py-1 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100"
                    >
                      <option value="">Direct Connection (No Proxy)</option>
                      {proxies.map((px) => (
                        <option key={px.id} value={px.id}>
                          {px.countryName || px.countryRegion || 'Proxy'} — {px.name || `${px.host}:${px.port}`}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            </EssentialRow>

            {/* Languages */}
            <EssentialRow label="Languages">
              <div className="min-w-0 flex-1">
                {autoLocaleEnabled ? (
                  <span className="text-xs text-slate-700 dark:text-slate-300 truncate block">
                    Based on IP ({settings.locale.language || 'en-US'})
                  </span>
                ) : (
                  <select
                    aria-label="Profile language"
                    value={settings.locale.language}
                    onChange={(e) => {
                      const picked = LANGUAGES.find((l) => l.value === e.target.value);
                      void runUpdate({
                        settings: {
                          locale: {
                            ...settings.locale,
                            language: e.target.value,
                            languagesList: picked?.list || [e.target.value, 'en'],
                          },
                        },
                      });
                    }}
                    className="w-full bg-transparent text-xs font-medium text-slate-800 dark:text-slate-200 focus:outline-none cursor-pointer py-1"
                  >
                    {LANGUAGES.map((lang) => (
                      <option key={lang.value} value={lang.value}>
                        {lang.label}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-[11px] text-slate-400">Based on IP</span>
                <CompactToggle
                  ariaLabel="Toggle languages based on IP"
                  checked={autoLocaleEnabled}
                  onChange={(checked) =>
                    void runUpdate({
                      settings: {
                        locale: { ...settings.locale, autoSyncFromIp: checked },
                      },
                    })
                  }
                />
              </div>
            </EssentialRow>

            {/* Timezone */}
            <EssentialRow label="Timezone">
              <div className="min-w-0 flex-1">
                {autoTimezoneEnabled ? (
                  <span className="text-xs text-slate-700 dark:text-slate-300 truncate block">
                    Auto (Match IP Timezone)
                  </span>
                ) : (
                  <select
                    aria-label="Profile timezone"
                    value={
                      settings.locale.timezone && settings.locale.timezone !== 'auto'
                        ? settings.locale.timezone
                        : 'America/New_York'
                    }
                    onChange={(e) =>
                      void runUpdate({
                        settings: {
                          locale: {
                            ...settings.locale,
                            timezone: e.target.value,
                            autoSyncFromIp: false,
                          },
                        },
                      })
                    }
                    className="w-full bg-transparent text-xs font-medium text-slate-800 dark:text-slate-200 focus:outline-none cursor-pointer py-1"
                  >
                    {nonAutoTimezones.map((tz) => (
                      <option key={tz.value} value={tz.value}>
                        {tz.label}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-[11px] text-slate-400">Based on IP</span>
                <CompactToggle
                  ariaLabel="Toggle timezone based on IP"
                  checked={autoTimezoneEnabled}
                  onChange={(checked) =>
                    void runUpdate({
                      settings: {
                        locale: {
                          ...settings.locale,
                          timezone: checked
                            ? 'auto'
                            : settings.locale.timezone && settings.locale.timezone !== 'auto'
                              ? settings.locale.timezone
                              : 'America/New_York',
                          autoSyncFromIp: checked,
                        },
                      },
                    })
                  }
                />
              </div>
            </EssentialRow>

            {/* Geolocation */}
            <EssentialRow label="Geolocation">
              <div className="min-w-0 flex-1">
                <select
                  aria-label="Geolocation permission"
                  value={settings.permissions.geolocation}
                  onChange={(e) =>
                    void runUpdate({
                      settings: {
                        permissions: {
                          ...settings.permissions,
                          geolocation: e.target.value as 'prompt' | 'allow' | 'block',
                        },
                      },
                    })
                  }
                  className="w-full bg-transparent text-xs font-medium text-slate-800 dark:text-slate-200 focus:outline-none cursor-pointer py-1"
                >
                  <option value="prompt">Prompt (Based on IP)</option>
                  <option value="allow">Allow</option>
                  <option value="block">Block</option>
                </select>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="text-[11px] text-slate-400">Based on IP</span>
                <CompactToggle
                  ariaLabel="Toggle geolocation based on IP"
                  checked={settings.permissions.geolocation !== 'block' && autoLocaleEnabled}
                  onChange={(checked) =>
                    void runUpdate({
                      settings: {
                        permissions: {
                          ...settings.permissions,
                          geolocation: checked ? 'prompt' : 'block',
                        },
                        locale: { ...settings.locale, autoSyncFromIp: checked },
                      },
                    })
                  }
                />
              </div>
            </EssentialRow>

            {/* Resolution */}
            <EssentialRow label="Resolution">
              <div className="w-full flex items-center gap-1.5">
                <Monitor className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                <select
                  aria-label="Screen resolution"
                  value={currentResKey}
                  onChange={(e) => {
                    const [wStr, hStr] = e.target.value.split('x');
                    const preset = SCREEN_RESOLUTIONS.find(
                      (r) => r.width === Number(wStr) && r.height === Number(hStr)
                    );
                    if (!preset) return;
                    void runUpdate({
                      settings: {
                        display: {
                          ...settings.display,
                          screenWidth: preset.width,
                          screenHeight: preset.height,
                          deviceScaleFactor: preset.scale,
                        },
                      },
                    });
                  }}
                  className="w-full bg-transparent text-xs font-medium text-slate-800 dark:text-slate-200 focus:outline-none cursor-pointer py-1"
                >
                  {isCustomRes && (
                    <option value={currentResKey}>
                      {settings.display.screenWidth} x {settings.display.screenHeight} (Custom)
                    </option>
                  )}
                  {SCREEN_RESOLUTIONS.map((res) => (
                    <option key={`${res.width}x${res.height}`} value={`${res.width}x${res.height}`}>
                      {res.label}
                    </option>
                  ))}
                </select>
              </div>
            </EssentialRow>

            {/* Cookies */}
            <EssentialRow label="Cookies">
              <div className="w-full space-y-2 py-0.5">
                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setIsCookiePasteOpen((prev) => !prev)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline"
                  >
                    <Cookie className="w-3.5 h-3.5" />
                    <span>+ Add cookies</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenCookies(profile.id)}
                    className="text-[11px] text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 inline-flex items-center gap-1"
                  >
                    <span>
                      {cookieCount === null ? 'Loading...' : `${cookieCount} stored`}
                    </span>
                    <ExternalLink className="w-3 h-3" />
                  </button>
                </div>

                {isCookiePasteOpen && (
                  <div className="space-y-1.5 p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950">
                    <textarea
                      rows={3}
                      value={cookiePasteText}
                      onChange={(e) => setCookiePasteText(e.target.value)}
                      placeholder="Paste JSON array or Netscape cookies..."
                      className="w-full px-2 py-1.5 text-[11px] font-mono rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setIsCookiePasteOpen(false)}
                        className="px-2 py-1 text-[11px] text-slate-500 hover:text-slate-700"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={isImportingCookies || !cookiePasteText.trim()}
                        onClick={() => void handleImportCookiesSubmit()}
                        className="px-2.5 py-1 rounded bg-emerald-600 text-white text-[11px] font-medium hover:bg-emerald-500 disabled:opacity-50"
                      >
                        {isImportingCookies ? 'Importing...' : 'Import'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </EssentialRow>

            {/* New fingerprint */}
            <EssentialRow label="New fingerprint">
              <button
                type="button"
                disabled={isRefreshingFingerprint}
                onClick={() => void handleRefreshFpClick()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-medium text-slate-700 dark:text-slate-200 hover:border-emerald-400 hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors disabled:opacity-60"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isRefreshingFingerprint ? 'animate-spin' : ''}`}
                />
                <span>
                  {isRefreshingFingerprint ? 'Refreshing...' : '↻ Refresh fingerprint'}
                </span>
              </button>
            </EssentialRow>
          </div>
        </section>

        {/* BOTTOM SECTION: Expandable Accordion Details */}
        <section className="space-y-2">
          {/* 1. Profile Overview */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900/60">
            <button
              type="button"
              onClick={() => toggleAccordion('overview')}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
            >
              <span className="flex items-center gap-2">
                <Globe className="w-3.5 h-3.5 text-slate-400" />
                <span>Profile Overview</span>
              </span>
              {openAccordions.overview ? (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-400" />
              )}
            </button>
            {openAccordions.overview && (
              <div className="px-3.5 pb-3.5 pt-1 space-y-3 border-t border-slate-100 dark:border-slate-800 text-xs">
                <div className="grid grid-cols-2 gap-2 text-[11px]">
                  <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-950">
                    <span className="text-slate-400 block">Sessions</span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {profile.stats?.totalSessions ?? 0}
                    </span>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-950">
                    <span className="text-slate-400 block">Last Used</span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {profile.lastUsedAt
                        ? new Date(profile.lastUsedAt).toLocaleDateString()
                        : 'Never'}
                    </span>
                  </div>
                </div>
                <div>
                  <label
                    htmlFor={`drawer-tags-${profile.id}`}
                    className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                  >
                    Tags (comma separated)
                  </label>
                  <input
                    id={`drawer-tags-${profile.id}`}
                    type="text"
                    value={draftTags}
                    onChange={(e) => setDraftTags(e.target.value)}
                    onBlur={() => {
                      const tags = draftTags
                        .split(',')
                        .map((t) => t.trim())
                        .filter(Boolean);
                      void runUpdate({ tags });
                    }}
                    placeholder="e.g. Facebook, Agency, Tier1"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => onClone(profile)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    <span>Clone</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onDelete(profile.id);
                    }}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-rose-200 dark:border-rose-500/30 text-xs font-medium text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 2. Proxy & Location */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900/60">
            <button
              type="button"
              onClick={() => toggleAccordion('proxy')}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
            >
              <span className="flex items-center gap-2">
                <Wifi className="w-3.5 h-3.5 text-slate-400" />
                <span>Proxy &amp; Location</span>
              </span>
              {openAccordions.proxy ? (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-400" />
              )}
            </button>
            {openAccordions.proxy && (
              <div className="px-3.5 pb-3.5 pt-2 space-y-3 border-t border-slate-100 dark:border-slate-800 text-xs">
                {proxy ? (
                  <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-medium text-slate-800 dark:text-slate-200">
                        <CountryFlag countryCode={proxy.countryRegion} className="w-4 h-3 shrink-0" />
                        <span className="truncate">{proxy.name}</span>
                      </div>
                      <div className="text-[11px] text-slate-400 font-mono truncate mt-0.5">
                        {proxy.protocol.toUpperCase()} • {proxy.host}:{proxy.port}
                        {proxy.ip ? ` • IP ${proxy.ip}` : ''}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isTestingProxy}
                      onClick={() => void handleTestProxyClick()}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:border-emerald-400 shrink-0"
                    >
                      <Activity
                        className={`w-3 h-3 ${isTestingProxy ? 'animate-spin text-emerald-500' : ''}`}
                      />
                      <span>{isTestingProxy ? 'Testing' : 'Test IP'}</span>
                    </button>
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Using direct network connection (no proxy assigned).
                  </p>
                )}

                <div>
                  <label
                    htmlFor={`drawer-webrtc-${profile.id}`}
                    className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                  >
                    WebRTC Mode
                  </label>
                  <select
                    id={`drawer-webrtc-${profile.id}`}
                    value={settings.network.webrtc || 'proxy_only'}
                    onChange={(e) =>
                      void runUpdate({
                        settings: {
                          network: {
                            ...settings.network,
                            webrtc: e.target.value as WebRTCMode,
                          },
                        },
                      })
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-100"
                  >
                    <option value="proxy_only">Proxy Only (Recommended)</option>
                    <option value="public_interface_only">Public Interface Only</option>
                    <option value="disable_non_proxied_udp">Disable Non-Proxied UDP</option>
                    <option value="disabled">Disabled</option>
                    <option value="default">Browser Default</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor={`drawer-dns-${profile.id}`}
                    className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                  >
                    Custom DNS Server
                  </label>
                  <input
                    id={`drawer-dns-${profile.id}`}
                    type="text"
                    value={draftDnsServer}
                    onChange={(e) => setDraftDnsServer(e.target.value)}
                    onBlur={() =>
                      void runUpdate({
                        settings: {
                          network: {
                            ...settings.network,
                            dnsServer: draftDnsServer.trim() || undefined,
                          },
                        },
                      })
                    }
                    placeholder="e.g. 1.1.1.1 (Optional)"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-100"
                  />
                </div>
              </div>
            )}
          </div>

          {/* 3. Browser */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900/60">
            <button
              type="button"
              onClick={() => toggleAccordion('browser')}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
            >
              <span className="flex items-center gap-2">
                <MapPin className="w-3.5 h-3.5 text-slate-400" />
                <span>Browser</span>
              </span>
              {openAccordions.browser ? (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-400" />
              )}
            </button>
            {openAccordions.browser && (
              <div className="px-3.5 pb-3.5 pt-2 space-y-3 border-t border-slate-100 dark:border-slate-800 text-xs">
                <div>
                  <label
                    htmlFor={`drawer-engine-${profile.id}`}
                    className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                  >
                    Browser Engine
                  </label>
                  <select
                    id={`drawer-engine-${profile.id}`}
                    value={settings.browser.engine}
                    onChange={(e) =>
                      void runUpdate({
                        settings: {
                          browser: {
                            ...settings.browser,
                            engine: e.target.value as BrowserEngine,
                          },
                        },
                      })
                    }
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-100"
                  >
                    <option value="chrome">Chrome / Chromium Anti-Detect</option>
                    <option value="chromium">Chromium Core</option>
                    <option value="edge">Microsoft Edge Engine</option>
                    <option value="camoufox">Camoufox (Firefox Stealth)</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor={`drawer-ua-preset-${profile.id}`}
                    className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                  >
                    User-Agent Preset
                  </label>
                  <select
                    id={`drawer-ua-preset-${profile.id}`}
                    value=""
                    onChange={(e) => {
                      if (!e.target.value) return;
                      setDraftUserAgent(e.target.value);
                      void runUpdate({
                        settings: {
                          browser: { ...settings.browser, userAgent: e.target.value },
                        },
                      });
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs text-slate-800 dark:text-slate-100 mb-1.5"
                  >
                    <option value="">Pick a coherent User-Agent preset...</option>
                    {DEFAULT_USER_AGENTS.map((ua) => (
                      <option key={ua.label} value={ua.value}>
                        {ua.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    aria-label="Custom User-Agent string"
                    value={draftUserAgent}
                    onChange={(e) => setDraftUserAgent(e.target.value)}
                    onBlur={() => {
                      const next = draftUserAgent.trim();
                      if (next && next !== settings.browser.userAgent) {
                        void runUpdate({
                          settings: {
                            browser: { ...settings.browser, userAgent: next },
                          },
                        });
                      }
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-[11px] font-mono text-slate-700 dark:text-slate-200"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label
                      htmlFor={`drawer-startup-${profile.id}`}
                      className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                    >
                      Startup URL
                    </label>
                    <input
                      id={`drawer-startup-${profile.id}`}
                      type="text"
                      value={draftStartupUrl}
                      onChange={(e) => setDraftStartupUrl(e.target.value)}
                      onBlur={() =>
                        void runUpdate({
                          settings: {
                            browser: {
                              ...settings.browser,
                              startupUrl: draftStartupUrl.trim(),
                            },
                          },
                        })
                      }
                      className="w-full px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`drawer-home-${profile.id}`}
                      className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                    >
                      Homepage
                    </label>
                    <input
                      id={`drawer-home-${profile.id}`}
                      type="text"
                      value={draftHomepage}
                      onChange={(e) => setDraftHomepage(e.target.value)}
                      onBlur={() =>
                        void runUpdate({
                          settings: {
                            browser: {
                              ...settings.browser,
                              homepage: draftHomepage.trim(),
                            },
                          },
                        })
                      }
                      className="w-full px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-300">
                    Restore open tabs on startup
                  </span>
                  <CompactToggle
                    ariaLabel="Restore open tabs on startup"
                    checked={settings.browser.restoreSessionOnStartup !== false}
                    onChange={(checked) =>
                      void runUpdate({
                        settings: {
                          browser: {
                            ...settings.browser,
                            restoreSessionOnStartup: checked,
                          },
                        },
                      })
                    }
                  />
                </div>

                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-300">
                    Google Sign-In &amp; Sync services
                  </span>
                  <CompactToggle
                    ariaLabel="Enable Google services"
                    checked={settings.browser.googleServicesEnabled === true}
                    onChange={(checked) =>
                      void runUpdate({
                        settings: {
                          browser: {
                            ...settings.browser,
                            googleServicesEnabled: checked,
                          },
                        },
                      })
                    }
                  />
                </div>

                <div className="flex items-center justify-between pt-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-300">
                    Legacy toolbar extension bridge
                  </span>
                  <CompactToggle
                    ariaLabel="Legacy toolbar extension bridge"
                    checked={settings.browser.enableSystemExtensions === true}
                    onChange={(checked) =>
                      void runUpdate({
                        settings: {
                          browser: {
                            ...settings.browser,
                            enableSystemExtensions: checked,
                          },
                        },
                      })
                    }
                  />
                </div>
              </div>
            )}
          </div>

          {/* 4. Storage */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900/60">
            <button
              type="button"
              onClick={() => toggleAccordion('storage')}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
            >
              <span className="flex items-center gap-2">
                <HardDrive className="w-3.5 h-3.5 text-slate-400" />
                <span>Storage</span>
              </span>
              {openAccordions.storage ? (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-400" />
              )}
            </button>
            {openAccordions.storage && (
              <div className="px-3.5 pb-3.5 pt-2 space-y-2.5 border-t border-slate-100 dark:border-slate-800 text-xs">
                <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-950">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-[11px] text-slate-400">Local Profile Directory</span>
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(profile.storagePath || '');
                        onShowToast({
                          type: 'success',
                          title: 'Path Copied',
                          message: profile.storagePath || 'Profile directory copied.',
                        });
                      }}
                      className="text-[11px] text-emerald-600 dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
                    >
                      <Copy className="w-3 h-3" />
                      <span>Copy path</span>
                    </button>
                  </div>
                  <p className="text-[11px] font-mono text-slate-600 dark:text-slate-300 break-all">
                    {profile.storagePath}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenCookies(profile.id)}
                    className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <Cookie className="w-3.5 h-3.5 text-amber-500" />
                    <span>Cookies ({cookieCount ?? '—'})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenHistory(profile.id)}
                    className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <History className="w-3.5 h-3.5 text-slate-500" />
                    <span>Browse History</span>
                  </button>
                </div>

                <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 pt-1">
                  <span>Bookmarks synced on launch</span>
                  <span className="font-semibold text-slate-700 dark:text-slate-200">
                    {settings.browser.bookmarks?.length ?? 0}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* 5. Hardware */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900/60">
            <button
              type="button"
              onClick={() => toggleAccordion('hardware')}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-xs font-semibold text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
            >
              <span className="flex items-center gap-2">
                <Cpu className="w-3.5 h-3.5 text-slate-400" />
                <span>Hardware</span>
              </span>
              {openAccordions.hardware ? (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronRight className="w-4 h-4 text-slate-400" />
              )}
            </button>
            {openAccordions.hardware && (
              <div className="px-3.5 pb-3.5 pt-2 space-y-3 border-t border-slate-100 dark:border-slate-800 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label
                      htmlFor={`drawer-cpu-${profile.id}`}
                      className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                    >
                      CPU Threads
                    </label>
                    <select
                      id={`drawer-cpu-${profile.id}`}
                      value={settings.fingerprint?.hardwareConcurrency ?? 8}
                      onChange={(e) =>
                        void runUpdate({
                          settings: {
                            fingerprint: {
                              ...settings.fingerprint,
                              hardwareConcurrency: Number(e.target.value),
                            },
                          },
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                    >
                      {[2, 4, 6, 8, 12, 16].map((cores) => (
                        <option key={cores} value={cores}>
                          {cores} Cores
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label
                      htmlFor={`drawer-ram-${profile.id}`}
                      className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                    >
                      Device RAM
                    </label>
                    <select
                      id={`drawer-ram-${profile.id}`}
                      value={settings.fingerprint?.deviceMemory ?? 8}
                      onChange={(e) =>
                        void runUpdate({
                          settings: {
                            fingerprint: {
                              ...settings.fingerprint,
                              deviceMemory: Number(e.target.value),
                            },
                          },
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                    >
                      {[2, 4, 8, 16, 32].map((gb) => (
                        <option key={gb} value={gb}>
                          {gb} GB
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label
                    htmlFor={`drawer-fp-mode-${profile.id}`}
                    className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1"
                  >
                    Fingerprint Masking Mode
                  </label>
                  <select
                    id={`drawer-fp-mode-${profile.id}`}
                    value={protectionMode}
                    onChange={(e) => {
                      const mode = e.target.value === 'real' ? 'real' : 'noise';
                      const useNoise = mode === 'noise';
                      void runUpdate({
                        settings: {
                          fingerprint: {
                            ...settings.fingerprint,
                            canvas: mode,
                            webgl: mode,
                            audio: mode,
                            clientRects: mode,
                            canvasNoise: useNoise,
                            audioContextNoise: useNoise,
                          },
                        },
                      });
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  >
                    <option value="noise">Balanced Stealth Noise (Canvas &amp; Audio)</option>
                    <option value="real">Native Hardware (Zero JS Masking)</option>
                  </select>
                </div>

                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-slate-600 dark:text-slate-300">
                    Hardware Acceleration (GPU)
                  </span>
                  <CompactToggle
                    ariaLabel="Toggle hardware acceleration"
                    checked={settings.browser.hardwareAcceleration !== false}
                    onChange={(checked) =>
                      void runUpdate({
                        settings: {
                          browser: {
                            ...settings.browser,
                            hardwareAcceleration: checked,
                          },
                        },
                      })
                    }
                  />
                </div>

                {(settings.fingerprint?.webglVendor || settings.fingerprint?.webglRenderer) && (
                  <div className="p-2 rounded-lg bg-slate-50 dark:bg-slate-950 text-[11px] text-slate-500 dark:text-slate-400 space-y-0.5">
                    <div className="truncate">
                      <span className="font-medium text-slate-700 dark:text-slate-300">WebGL Vendor:</span>{' '}
                      {settings.fingerprint?.webglVendor || 'Auto'}
                    </div>
                    <div className="truncate">
                      <span className="font-medium text-slate-700 dark:text-slate-300">WebGL Renderer:</span>{' '}
                      {settings.fingerprint?.webglRenderer || 'Auto'}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Footer Quick Links */}
      <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/80 flex items-center justify-between text-xs shrink-0">
        <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-400">
          <Clock className="w-3.5 h-3.5" />
          <span>Updated {new Date(profile.updatedAt).toLocaleDateString()}</span>
        </span>
        <button
          type="button"
          onClick={() => onOpenFullSettings(profile.id)}
          className="inline-flex items-center gap-1.5 font-medium text-emerald-600 dark:text-emerald-400 hover:underline"
        >
          <span>Open Full Settings</span>
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </aside>
  );
};
