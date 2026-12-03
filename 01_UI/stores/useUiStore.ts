import { create } from 'zustand';

export type ProfileTableColumnKey =
  | 'state'
  | 'notes'
  | 'proxyType'
  | 'proxyLocation'
  | 'tags'
  | 'lastEdited';

export type ProfileColumnVisibility = Record<ProfileTableColumnKey, boolean>;

export type RequestedProfileModal = 'quick-create' | 'bulk-create' | 'universal-import' | null;
export type ProxySortMode = 'recent-added' | 'recent-used';
export type PreferredWizardOs = 'android' | null;

const SIDEBAR_STORAGE_KEY = 'mahi_sidebar_collapsed';
const LEGACY_COLUMNS_STORAGE_KEY = 'mahi_profile_visible_columns';
const COLUMNS_STORAGE_KEY = 'mahi_profile_visible_columns_v2';
const HIDE_MY_PROXY_KEY = 'mahi_hide_my_proxy';
const PROXY_SORT_MODE_KEY = 'mahi_proxy_sort_mode';
const RECENT_PROXY_USED_KEY = 'mahi_recent_proxy_used_at';

export const DEFAULT_VISIBLE_COLUMNS: ProfileColumnVisibility = {
  state: true,
  notes: true,
  proxyType: true,
  proxyLocation: true,
  tags: false,
  lastEdited: false,
};

function readInitialSidebarCollapsed(): boolean {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';
    }
  } catch {
    return false;
  }
  return false;
}

function readInitialVisibleColumns(): ProfileColumnVisibility {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      if (window.localStorage.getItem(LEGACY_COLUMNS_STORAGE_KEY) !== null) {
        window.localStorage.removeItem(LEGACY_COLUMNS_STORAGE_KEY);
      }
      const raw = window.localStorage.getItem(COLUMNS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<ProfileColumnVisibility>;
        return {
          state: parsed.state ?? DEFAULT_VISIBLE_COLUMNS.state,
          notes: parsed.notes ?? DEFAULT_VISIBLE_COLUMNS.notes,
          proxyType: parsed.proxyType ?? DEFAULT_VISIBLE_COLUMNS.proxyType,
          proxyLocation: parsed.proxyLocation ?? DEFAULT_VISIBLE_COLUMNS.proxyLocation,
          tags: parsed.tags ?? DEFAULT_VISIBLE_COLUMNS.tags,
          lastEdited: parsed.lastEdited ?? DEFAULT_VISIBLE_COLUMNS.lastEdited,
        };
      }
    }
  } catch {
    return { ...DEFAULT_VISIBLE_COLUMNS };
  }
  return { ...DEFAULT_VISIBLE_COLUMNS };
}

function readInitialHideMyProxy(): boolean {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(HIDE_MY_PROXY_KEY) === 'true';
    }
  } catch {
    return false;
  }
  return false;
}

function readInitialProxySortMode(): ProxySortMode {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const val = window.localStorage.getItem(PROXY_SORT_MODE_KEY);
      if (val === 'recent-used' || val === 'recent-added') return val;
    }
  } catch {
    return 'recent-added';
  }
  return 'recent-added';
}

function readInitialRecentProxyUsed(): Record<string, number> {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(RECENT_PROXY_USED_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, number>;
        if (parsed && typeof parsed === 'object') return parsed;
      }
    }
  } catch {
    return {};
  }
  return {};
}

interface UiState {
  sidebarCollapsed: boolean;
  visibleColumns: ProfileColumnVisibility;
  requestedProfileModal: RequestedProfileModal;
  quickDrawerProfileId: string | null;
  activeProfileFolderTab: string;
  isTrialBannerDismissed: boolean;
  requestedWorkspacesInvite: boolean;
  hideMyProxy: boolean;
  proxySortMode: ProxySortMode;
  recentProxyUsedAt: Record<string, number>;
  preferredWizardOs: PreferredWizardOs;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebarCollapsed: () => void;
  toggleColumn: (key: ProfileTableColumnKey) => void;
  resetColumns: () => void;
  requestProfileModal: (modal: RequestedProfileModal) => void;
  clearRequestedProfileModal: () => void;
  openQuickDrawer: (profileId: string) => void;
  closeQuickDrawer: () => void;
  setActiveProfileFolderTab: (folder: string) => void;
  dismissTrialBanner: () => void;
  resetTrialBanner: () => void;
  requestWorkspacesInvite: () => void;
  clearWorkspacesInvite: () => void;
  toggleHideMyProxy: () => void;
  setProxySortMode: (mode: ProxySortMode) => void;
  markProxyUsed: (proxyId: string) => void;
  setPreferredWizardOs: (os: PreferredWizardOs) => void;
}

export const useUiStore = create<UiState>((set, get) => ({
  sidebarCollapsed: readInitialSidebarCollapsed(),
  visibleColumns: readInitialVisibleColumns(),
  requestedProfileModal: null,
  quickDrawerProfileId: null,
  activeProfileFolderTab: 'ALL',
  isTrialBannerDismissed: false,
  requestedWorkspacesInvite: false,
  hideMyProxy: readInitialHideMyProxy(),
  proxySortMode: readInitialProxySortMode(),
  recentProxyUsedAt: readInitialRecentProxyUsed(),
  preferredWizardOs: null,

  setSidebarCollapsed: (collapsed) => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(collapsed));
      }
    } catch {
      /* ignore storage errors in restricted environments */
    }
    set({ sidebarCollapsed: collapsed });
  },

  toggleSidebarCollapsed: () => {
    get().setSidebarCollapsed(!get().sidebarCollapsed);
  },

  toggleColumn: (key) => {
    const next: ProfileColumnVisibility = {
      ...get().visibleColumns,
      [key]: !get().visibleColumns[key],
    };
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(COLUMNS_STORAGE_KEY, JSON.stringify(next));
      }
    } catch {
      /* ignore storage errors in restricted environments */
    }
    set({ visibleColumns: next });
  },

  resetColumns: () => {
    const next = { ...DEFAULT_VISIBLE_COLUMNS };
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(COLUMNS_STORAGE_KEY, JSON.stringify(next));
      }
    } catch {
      /* ignore storage errors in restricted environments */
    }
    set({ visibleColumns: next });
  },

  requestProfileModal: (modal) => set({ requestedProfileModal: modal }),
  clearRequestedProfileModal: () => set({ requestedProfileModal: null }),
  openQuickDrawer: (profileId) => set({ quickDrawerProfileId: profileId }),
  closeQuickDrawer: () => set({ quickDrawerProfileId: null }),
  setActiveProfileFolderTab: (folder) => set({ activeProfileFolderTab: folder || 'ALL' }),
  dismissTrialBanner: () => set({ isTrialBannerDismissed: true }),
  resetTrialBanner: () => set({ isTrialBannerDismissed: false }),
  requestWorkspacesInvite: () => set({ requestedWorkspacesInvite: true }),
  clearWorkspacesInvite: () => set({ requestedWorkspacesInvite: false }),
  toggleHideMyProxy: () => {
    const next = !get().hideMyProxy;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(HIDE_MY_PROXY_KEY, String(next));
      }
    } catch {
      /* ignore storage errors in restricted environments */
    }
    set({ hideMyProxy: next });
  },
  setProxySortMode: (mode) => {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(PROXY_SORT_MODE_KEY, mode);
      }
    } catch {
      /* ignore storage errors in restricted environments */
    }
    set({ proxySortMode: mode });
  },
  markProxyUsed: (proxyId) => {
    if (!proxyId) return;
    const next = { ...get().recentProxyUsedAt, [proxyId]: Date.now() };
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(RECENT_PROXY_USED_KEY, JSON.stringify(next));
      }
    } catch {
      /* ignore storage errors in restricted environments */
    }
    set({ recentProxyUsedAt: next });
  },
  setPreferredWizardOs: (os) => set({ preferredWizardOs: os }),
}));
