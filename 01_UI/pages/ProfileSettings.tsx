import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  Clock,
  Globe,
  MapPin,
  Puzzle,
  Sliders,
  Sparkles,
} from 'lucide-react';
import type {
  BrowserEngine,
  Profile,
  ProfileSettings as ProfileSettingsType,
  StoragePreferencesConfig,
} from '../../10_CONFIG/shared/types/profile.js';
import type { ExtensionItem } from '../../10_CONFIG/shared/types/extension.js';
import type { ProxyProtocol } from '../../10_CONFIG/shared/types/proxy.js';
import {
  generateConsistentEnvironmentSettings,
  parseStoredProfileSettings,
} from '../../10_CONFIG/shared/constants/defaults.js';
import { useProfileStore } from '../stores/useProfileStore.js';
import { useProxyStore } from '../stores/useProxyStore.js';
import { useToastStore } from '../stores/useToastStore.js';
import type { NavigationPage } from '../components/Sidebar.js';
import { ProfileSummaryCard } from '../components/profiles/edit/ProfileSummaryCard.js';
import {
  ExtensionsTab,
  OverviewTab,
  ProxyTab,
  TimezoneTab,
} from '../components/profiles/edit/EditProfilePrimaryTabs.js';
import {
  AdvancedTab,
  BookmarksTab,
  GeolocationTab,
} from '../components/profiles/edit/EditProfileSecondaryTabs.js';

export type EditProfileTabId =
  | 'overview'
  | 'proxy'
  | 'timezone'
  | 'extensions'
  | 'bookmarks'
  | 'geolocation'
  | 'advanced';

const EDIT_PROFILE_TABS: Array<{ id: EditProfileTabId; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', icon: Sparkles },
  { id: 'proxy', label: 'Proxy', icon: Globe },
  { id: 'timezone', label: 'Timezone', icon: Clock },
  { id: 'extensions', label: 'Extensions', icon: Puzzle },
  { id: 'bookmarks', label: 'Bookmarks', icon: Bookmark },
  { id: 'geolocation', label: 'Geolocation', icon: MapPin },
  { id: 'advanced', label: 'Advanced', icon: Sliders },
];

interface ProfileSettingsProps {
  onNavigate: (page: NavigationPage) => void;
}

function cloneInitialSettings(profile?: Profile): ProfileSettingsType | null {
  if (!profile) return null;
  return parseStoredProfileSettings(JSON.parse(JSON.stringify(profile.settings || {})));
}

export const ProfileSettingsPage: React.FC<ProfileSettingsProps> = ({ onNavigate }) => {
  const { profiles, selectedProfileId, updateProfile, startProfileDetailed, stopProfile } = useProfileStore();
  const { proxies, fetchProxies, createProxy, parseAndCreateProxy, testProxy } = useProxyStore();
  const { showToast } = useToastStore();

  const profile = profiles.find((p) => p.id === selectedProfileId) || profiles[0];

  const [activeTab, setActiveTab] = useState<EditProfileTabId>('overview');
  const [name, setName] = useState(profile?.name || '');
  const [description, setDescription] = useState(profile?.description || '');
  const [folder, setFolder] = useState(profile?.folder || 'General');
  const [notes, setNotes] = useState(profile?.notes || '');
  const [tags, setTags] = useState<string[]>(profile?.tags ? [...profile.tags] : []);
  const [settings, setSettings] = useState<ProfileSettingsType | null>(() => cloneInitialSettings(profile));
  const [extensions, setExtensions] = useState<ExtensionItem[]>([]);
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const loadedProfileIdRef = useRef<string | null>(profile?.id || null);
  const isDirtyRef = useRef(false);
  isDirtyRef.current = isDirty;

  const loadExtensions = useCallback(async (profileId: string) => {
    if (typeof window === 'undefined' || !window.mahiAPI?.getExtensions) {
      setExtensions([]);
      return;
    }
    try {
      const list = await window.mahiAPI.getExtensions(profileId);
      setExtensions(Array.isArray(list) ? list : []);
    } catch {
      setExtensions([]);
    }
  }, []);

  useEffect(() => {
    void fetchProxies({ silent: true });
  }, [fetchProxies]);

  useEffect(() => {
    if (!profile) return;
    const isProfileSwitch = loadedProfileIdRef.current !== profile.id;
    if (isProfileSwitch) {
      loadedProfileIdRef.current = profile.id;
      void loadExtensions(profile.id);
    }
    if (isProfileSwitch || !isDirtyRef.current) {
      setName(profile.name);
      setDescription(profile.description);
      setFolder(profile.folder);
      setNotes(profile.notes);
      setTags([...(profile.tags || [])]);
      setSettings(cloneInitialSettings(profile));
      setIsDirty(false);
    }
  }, [profile, loadExtensions]);

  if (!profile || !settings) {
    return (
      <div className="p-8 text-center">
        <p className="text-slate-500 dark:text-slate-400 text-sm">No browser profile selected to edit.</p>
        <button
          type="button"
          onClick={() => onNavigate('profiles')}
          className="mt-4 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-semibold"
        >
          Back to Profiles
        </button>
      </div>
    );
  }

  const updateSettings = (updater: (prev: ProfileSettingsType) => ProfileSettingsType) => {
    setSettings((prev) => (prev ? updater(prev) : prev));
    setIsDirty(true);
  };

  const handleSave = async () => {
    if (!profile || !settings) return;
    setIsSaving(true);
    try {
      const saved = await updateProfile(profile.id, {
        name: name.trim() || profile.name,
        description,
        folder: folder.trim() || 'General',
        notes,
        tags,
        settings,
      });
      if (saved) {
        setIsDirty(false);
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleCancel = () => {
    if (profile) {
      setName(profile.name);
      setDescription(profile.description);
      setFolder(profile.folder);
      setNotes(profile.notes);
      setTags([...(profile.tags || [])]);
      setSettings(cloneInitialSettings(profile));
    }
    setIsDirty(false);
    onNavigate('profiles');
  };

  const handleLaunchOrStop = async () => {
    const isRunning = profile.status === 'RUNNING' || profile.status === 'STARTING';
    if (isRunning) {
      await stopProfile(profile.id);
      return;
    }
    if (isDirty) {
      await handleSave();
    }
    await startProfileDetailed(profile.id);
  };

  const handleGenerateNewFingerprint = (
    os: 'windows' | 'macos' | 'linux' | 'android',
    engine: BrowserEngine
  ) => {
    const generated = generateConsistentEnvironmentSettings({ os, engine });
    updateSettings((prev) => ({
      ...prev,
      browser: {
        ...generated.browser,
        startupUrl: prev.browser.startupUrl,
        startupUrls: prev.browser.startupUrls,
        homepage: prev.browser.homepage,
        additionalArgs: prev.browser.additionalArgs,
        customExecutablePath: prev.browser.customExecutablePath,
        enableExtensions: prev.browser.enableExtensions,
        enableSystemExtensions: prev.browser.enableSystemExtensions,
        hardwareAcceleration: prev.browser.hardwareAcceleration,
        restoreSessionOnStartup: prev.browser.restoreSessionOnStartup,
        imagesEnabled: prev.browser.imagesEnabled,
        mediaAutoplayEnabled: prev.browser.mediaAutoplayEnabled,
        googleServicesEnabled: prev.browser.googleServicesEnabled,
        disableEncryption: prev.browser.disableEncryption,
        bookmarks: prev.browser.bookmarks,
      },
      display: generated.display,
      fingerprint: {
        ...generated.fingerprint,
        os,
      },
    }));
    showToast({
      type: 'success',
      title: 'Fingerprint Refreshed',
      message: `Generated coherent ${os.toUpperCase()} / ${engine.toUpperCase()} hardware profile.`,
    });
  };

  const handleCreateAndAssignProxy = async (dto: {
    name: string;
    protocol: ProxyProtocol;
    host: string;
    port: number;
    username?: string;
    password?: string;
  }) => {
    const created = await createProxy(dto);
    if (created) {
      updateSettings((prev) => ({
        ...prev,
        network: {
          ...prev.network,
          directConnection: false,
          proxyId: created.id,
        },
      }));
    }
  };

  const handlePasteProxy = async (rawString: string) => {
    const res = await parseAndCreateProxy(rawString);
    if (res?.proxy) {
      updateSettings((prev) => ({
        ...prev,
        network: {
          ...prev.network,
          directConnection: false,
          proxyId: res.proxy.id,
        },
      }));
    }
  };

  const handleTestProxyId = async (proxyId: string) => {
    const target = proxies.find((p) => p.id === proxyId);
    if (!target) return;
    await testProxy({
      proxyId: target.id,
      protocol: target.protocol,
      host: target.host,
      port: target.port,
      username: target.username,
    });
  };

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto h-full overflow-y-auto custom-scrollbar space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => onNavigate('profiles')}
            aria-label="Back to browser profiles"
            className="p-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 truncate">
                Edit Browser Profile
              </h2>
              {isDirty && (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20 shrink-0">
                  Unsaved Changes
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              {name || profile.name} · ID: {profile.id}
            </p>
          </div>
        </div>
      </div>

      {/* 7-Tab Navigation Bar */}
      <div
        role="tablist"
        aria-label="Edit Browser Profile Sections"
        className="flex flex-wrap items-center gap-1.5 p-1.5 rounded-2xl bg-slate-100/90 dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800"
      >
        {EDIT_PROFILE_TABS.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => setActiveTab(tab.id)}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition-all ${
                isActive
                  ? 'bg-white dark:bg-slate-800 text-emerald-600 dark:text-emerald-400 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Main Content + Sticky Profile Summary Card */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 shadow-xs">
          {activeTab === 'overview' && (
            <OverviewTab
              name={name}
              folder={folder}
              description={description}
              notes={notes}
              tags={tags}
              settings={settings}
              onNameChange={(v) => {
                setName(v);
                setIsDirty(true);
              }}
              onFolderChange={(v) => {
                setFolder(v);
                setIsDirty(true);
              }}
              onDescriptionChange={(v) => {
                setDescription(v);
                setIsDirty(true);
              }}
              onNotesChange={(v) => {
                setNotes(v);
                setIsDirty(true);
              }}
              onTagsChange={(nextTags) => {
                setTags(nextTags);
                setIsDirty(true);
              }}
              onUpdateBrowser={(patch) =>
                updateSettings((prev) => ({
                  ...prev,
                  browser: { ...prev.browser, ...patch },
                }))
              }
              onGenerateNewFingerprint={handleGenerateNewFingerprint}
            />
          )}

          {activeTab === 'proxy' && (
            <ProxyTab
              settings={settings}
              proxies={proxies}
              onUpdateNetwork={(patch) =>
                updateSettings((prev) => ({
                  ...prev,
                  network: { ...prev.network, ...patch },
                }))
              }
              onCreateAndAssignProxy={handleCreateAndAssignProxy}
              onPasteProxy={handlePasteProxy}
              onTestProxyId={handleTestProxyId}
            />
          )}

          {activeTab === 'timezone' && (
            <TimezoneTab
              settings={settings}
              onUpdateLocale={(patch) =>
                updateSettings((prev) => ({
                  ...prev,
                  locale: { ...prev.locale, ...patch },
                }))
              }
            />
          )}

          {activeTab === 'extensions' && (
            <ExtensionsTab
              profileId={profile.id}
              settings={settings}
              extensions={extensions}
              onUpdateBrowser={(patch) =>
                updateSettings((prev) => ({
                  ...prev,
                  browser: { ...prev.browser, ...patch },
                }))
              }
              onRefreshExtensions={() => loadExtensions(profile.id)}
            />
          )}

          {activeTab === 'bookmarks' && (
            <BookmarksTab
              settings={settings}
              onUpdateBrowser={(patch) =>
                updateSettings((prev) => ({
                  ...prev,
                  browser: { ...prev.browser, ...patch },
                }))
              }
              onUpdateStorage={(patch: Partial<StoragePreferencesConfig>) =>
                updateSettings((prev) => ({
                  ...prev,
                  storage: { ...prev.storage, ...patch },
                }))
              }
            />
          )}

          {activeTab === 'geolocation' && (
            <GeolocationTab
              settings={settings}
              onUpdatePermissions={(patch) =>
                updateSettings((prev) => ({
                  ...prev,
                  permissions: { ...prev.permissions, ...patch },
                }))
              }
            />
          )}

          {activeTab === 'advanced' && (
            <AdvancedTab
              settings={settings}
              onUpdateBrowser={(patch) =>
                updateSettings((prev) => ({
                  ...prev,
                  browser: { ...prev.browser, ...patch },
                }))
              }
              onUpdateDisplay={(patch) =>
                updateSettings((prev) => ({
                  ...prev,
                  display: { ...prev.display, ...patch },
                }))
              }
              onUpdateNetwork={(patch) =>
                updateSettings((prev) => ({
                  ...prev,
                  network: { ...prev.network, ...patch },
                }))
              }
              onUpdateFingerprint={(patch) =>
                updateSettings((prev) => ({
                  ...prev,
                  fingerprint: { ...prev.fingerprint, ...patch },
                }))
              }
              onUpdateStorage={(patch: Partial<StoragePreferencesConfig>) =>
                updateSettings((prev) => ({
                  ...prev,
                  storage: { ...prev.storage, ...patch },
                }))
              }
            />
          )}
        </div>

        <div className="lg:col-span-4">
          <ProfileSummaryCard
            profile={profile}
            name={name}
            folder={folder}
            settings={settings}
            proxies={proxies}
            extensionCount={extensions.length}
            isDirty={isDirty}
            isSaving={isSaving}
            onSave={handleSave}
            onCancel={handleCancel}
            onLaunchOrStop={handleLaunchOrStop}
          />
        </div>
      </div>
    </div>
  );
};
