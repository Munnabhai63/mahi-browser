import type React from 'react';
import { useState, useEffect, memo } from 'react';
import {
  Folder,
  Tag,
  Puzzle,
  Bookmark,
  Pencil,
  Share2,
  PlaySquare,
  Plus,
  Trash2,
  FolderOpen,
  Globe2,
  Play,
  Loader2,
  X,
} from 'lucide-react';
import type { Profile, ProfileBookmark } from '../../../10_CONFIG/shared/types/profile.js';
import type { ExtensionItem } from '../../../10_CONFIG/shared/types/extension.js';
import type { TeamWorkspace } from '../../../10_CONFIG/shared/types/workspace.js';
import type { AutomationWorkflow } from '../../../10_CONFIG/shared/types/automation.js';
import type { NavigationPage } from '../Sidebar.js';

interface ModalShellProps {
  title: string;
  subtitle: string;
  icon: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
}

const ModalShell: React.FC<ModalShellProps> = ({ title, subtitle, icon, onClose, children }) => (
  <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs animate-in fade-in duration-150">
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-md shadow-2xl overflow-hidden text-xs">
      <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-slate-50/70 dark:bg-slate-950/40">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0">
            {icon}
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">{title}</h3>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">{subtitle}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close modal"
          className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
      <div className="p-5">{children}</div>
    </div>
  </div>
);

export const BulkFolderModal: React.FC<{
  selectedCount: number;
  existingFolders: string[];
  isSaving: boolean;
  onClose: () => void;
  onApply: (folderName: string) => Promise<void>;
}> = memo(({ selectedCount, existingFolders, isSaving, onClose, onApply }) => {
  const cleanFolders = existingFolders.filter((f) => f !== 'ALL');
  const [folderName, setFolderName] = useState(cleanFolders[0] || 'General');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderName.trim()) return;
    await onApply(folderName.trim());
  };

  return (
    <ModalShell
      title="Add to Folder"
      subtitle={`Move ${selectedCount} selected profile${selectedCount === 1 ? '' : 's'} into a folder`}
      icon={<Folder className="w-4 h-4 text-emerald-600" />}
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {cleanFolders.length > 0 && (
          <div>
            <span className="block text-[11px] font-semibold text-slate-500 mb-1.5">Existing Folders</span>
            <div className="flex flex-wrap gap-1.5">
              {cleanFolders.map((f) => (
                <button
                  type="button"
                  key={f}
                  onClick={() => setFolderName(f)}
                  className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors border ${
                    folderName === f
                      ? 'bg-emerald-50 border-emerald-400 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                      : 'bg-slate-100 border-slate-200 text-slate-600 hover:bg-slate-200/70 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>
        )}

        <div>
          <label htmlFor="bulk-folder-input" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
            Folder Name (existing or new)
          </label>
          <input
            id="bulk-folder-input"
            type="text"
            value={folderName}
            onChange={(e) => setFolderName(e.target.value)}
            placeholder="e.g. Facebook Ads, Crypto, Clients"
            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
          />
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 font-medium"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSaving || !folderName.trim()}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-40"
          >
            {isSaving ? 'Moving...' : 'Move Profiles'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
});

export const BulkTagsModal: React.FC<{
  selectedProfiles: Profile[];
  isSaving: boolean;
  onClose: () => void;
  onSave: (data: { addTags: string; removeTags: string }) => Promise<void>;
}> = memo(({ selectedProfiles, isSaving, onClose, onSave }) => {
  const [addTags, setAddTags] = useState('');
  const [removeTags, setRemoveTags] = useState('');

  const existingTags = Array.from(new Set(selectedProfiles.flatMap((p) => p.tags || []))).filter(Boolean);

  const toggleRemoveTag = (tag: string) => {
    const current = removeTags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    if (current.includes(tag)) {
      setRemoveTags(current.filter((t) => t !== tag).join(', '));
    } else {
      setRemoveTags([...current, tag].join(', '));
    }
  };

  return (
    <ModalShell
      title="Edit Tags"
      subtitle={`Add or remove tags for ${selectedProfiles.length} selected profile${selectedProfiles.length === 1 ? '' : 's'}`}
      icon={<Tag className="w-4 h-4 text-slate-600" />}
      onClose={onClose}
    >
      <div className="space-y-4">
        {existingTags.length > 0 && (
          <div>
            <span className="block text-[11px] font-semibold text-slate-500 mb-1.5">
              Current Tags (click to mark for removal)
            </span>
            <div className="flex flex-wrap gap-1.5">
              {existingTags.map((tag) => {
                const marked = removeTags
                  .split(',')
                  .map((t) => t.trim())
                  .includes(tag);
                return (
                  <button
                    type="button"
                    key={tag}
                    onClick={() => toggleRemoveTag(tag)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors ${
                      marked
                        ? 'bg-rose-50 border-rose-300 text-rose-600 line-through dark:bg-rose-500/15 dark:border-rose-700 dark:text-rose-300'
                        : 'bg-slate-100 border-slate-200 text-slate-700 hover:bg-slate-200/70 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {tag}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div>
          <label htmlFor="bulk-tags-add" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
            Add Tags (comma separated)
          </label>
          <input
            id="bulk-tags-add"
            type="text"
            value={addTags}
            onChange={(e) => setAddTags(e.target.value)}
            placeholder="e.g. Warmed, VIP, Ready"
            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
          />
        </div>

        <div>
          <label htmlFor="bulk-tags-remove" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
            Remove Tags (comma separated)
          </label>
          <input
            id="bulk-tags-remove"
            type="text"
            value={removeTags}
            onChange={(e) => setRemoveTags(e.target.value)}
            placeholder="e.g. Fresh, Unused"
            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-rose-500"
          />
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 font-medium"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isSaving}
            onClick={() => onSave({ addTags, removeTags })}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-40"
          >
            {isSaving ? 'Saving...' : 'Save Tags'}
          </button>
        </div>
      </div>
    </ModalShell>
  );
});

export const BulkExtensionsModal: React.FC<{
  selectedProfiles: Profile[];
  onClose: () => void;
  onInstallWebStore: (url: string) => Promise<void>;
  onInstallLocal: (folderPath: string, customName?: string) => Promise<void>;
  onRemoveExtension: (extensionId: string) => Promise<void>;
}> = memo(({ selectedProfiles, onClose, onInstallWebStore, onInstallLocal, onRemoveExtension }) => {
  const [webStoreUrl, setWebStoreUrl] = useState('');
  const [localFolderPath, setLocalFolderPath] = useState('');
  const [customName, setCustomName] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [installedList, setInstalledList] = useState<ExtensionItem[]>([]);

  const firstProfileId = selectedProfiles[0]?.id;

  useEffect(() => {
    if (!firstProfileId || !window.mahiAPI?.getExtensions) return;
    window.mahiAPI
      .getExtensions(firstProfileId)
      .then((res) => setInstalledList(Array.isArray(res) ? res : []))
      .catch(() => setInstalledList([]));
  }, [firstProfileId]);

  const handlePickLocal = async () => {
    if (!window.mahiAPI?.openFileDialog) return;
    const paths = await window.mahiAPI.openFileDialog({
      title: 'Select Unpacked Extension Folder',
      properties: ['openDirectory'],
    });
    if (paths && paths.length > 0) {
      setLocalFolderPath(paths[0]);
    }
  };

  const handleWebStoreSubmit = async () => {
    if (!webStoreUrl.trim()) return;
    setIsBusy(true);
    try {
      await onInstallWebStore(webStoreUrl.trim());
      setWebStoreUrl('');
      if (firstProfileId && window.mahiAPI?.getExtensions) {
        setInstalledList(await window.mahiAPI.getExtensions(firstProfileId));
      }
    } finally {
      setIsBusy(false);
    }
  };

  const handleLocalSubmit = async () => {
    if (!localFolderPath.trim()) return;
    setIsBusy(true);
    try {
      await onInstallLocal(localFolderPath.trim(), customName.trim() || undefined);
      setLocalFolderPath('');
      setCustomName('');
      if (firstProfileId && window.mahiAPI?.getExtensions) {
        setInstalledList(await window.mahiAPI.getExtensions(firstProfileId));
      }
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <ModalShell
      title="Edit Extensions"
      subtitle={`Install or remove extensions across ${selectedProfiles.length} selected profile${selectedProfiles.length === 1 ? '' : 's'}`}
      icon={<Puzzle className="w-4 h-4 text-emerald-600" />}
      onClose={onClose}
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <label htmlFor="bulk-ext-webstore" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            Chrome Web Store URL or Extension ID
          </label>
          <div className="flex gap-2">
            <input
              id="bulk-ext-webstore"
              type="text"
              value={webStoreUrl}
              onChange={(e) => setWebStoreUrl(e.target.value)}
              placeholder="https://chromewebstore.google.com/detail/..."
              className="flex-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
            />
            <button
              type="button"
              disabled={isBusy || !webStoreUrl.trim()}
              onClick={handleWebStoreSubmit}
              className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-40 flex items-center gap-1"
            >
              <Globe2 className="w-3.5 h-3.5" />
              <span>Install</span>
            </button>
          </div>
        </div>

        <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <label htmlFor="bulk-ext-local" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
            Unpacked Local Extension Folder
          </label>
          <div className="flex gap-2">
            <input
              id="bulk-ext-local"
              type="text"
              value={localFolderPath}
              onChange={(e) => setLocalFolderPath(e.target.value)}
              placeholder="C:\path\to\extension"
              className="flex-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
            />
            <button
              type="button"
              onClick={handlePickLocal}
              className="px-2.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-medium flex items-center gap-1"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>Browse</span>
            </button>
          </div>
          {localFolderPath && (
            <div className="flex gap-2">
              <input
                type="text"
                value={customName}
                onChange={(e) => setCustomName(e.target.value)}
                placeholder="Optional custom name"
                className="flex-1 px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
              <button
                type="button"
                disabled={isBusy}
                onClick={handleLocalSubmit}
                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-40"
              >
                Apply Folder
              </button>
            </div>
          )}
        </div>

        {installedList.length > 0 && (
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1.5 max-h-40 overflow-y-auto custom-scrollbar">
            <span className="block text-[11px] font-semibold text-slate-500">
              Installed on "{selectedProfiles[0]?.name}" ({installedList.length})
            </span>
            {installedList.map((ext) => (
              <div
                key={ext.id}
                className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800/70 border border-slate-200/70 dark:border-slate-700"
              >
                <span className="font-medium text-slate-700 dark:text-slate-200 truncate">
                  {ext.name} <span className="text-[10px] text-slate-400">v{ext.version}</span>
                </span>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={async () => {
                    setIsBusy(true);
                    try {
                      await onRemoveExtension(ext.id);
                      setInstalledList((prev) => prev.filter((item) => item.id !== ext.id));
                    } finally {
                      setIsBusy(false);
                    }
                  }}
                  title="Remove from selected profiles"
                  className="p-1 text-slate-400 hover:text-rose-500 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="flex justify-end pt-2 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-200 font-semibold"
          >
            Done
          </button>
        </div>
      </div>
    </ModalShell>
  );
});

export const BulkBookmarksModal: React.FC<{
  selectedProfiles: Profile[];
  isSaving: boolean;
  onClose: () => void;
  onSave: (bookmarks: ProfileBookmark[]) => Promise<void>;
}> = memo(({ selectedProfiles, isSaving, onClose, onSave }) => {
  const initialBookmarks = selectedProfiles[0]?.settings?.browser?.bookmarks || [];
  const [bookmarks, setBookmarks] = useState<ProfileBookmark[]>(
    initialBookmarks.map((b) => ({ title: b.title, url: b.url }))
  );
  const [titleInput, setTitleInput] = useState('');
  const [urlInput, setUrlInput] = useState('');

  const handleAdd = () => {
    const cleanUrl = urlInput.trim();
    if (!cleanUrl) return;
    const normalizedUrl = /^https?:\/\//i.test(cleanUrl) ? cleanUrl : `https://${cleanUrl}`;
    const cleanTitle = titleInput.trim() || normalizedUrl.replace(/^https?:\/\//i, '').split('/')[0];
    setBookmarks((prev) => [...prev, { title: cleanTitle, url: normalizedUrl }]);
    setTitleInput('');
    setUrlInput('');
  };

  return (
    <ModalShell
      title="Edit Bookmarks"
      subtitle={`Sync browser bookmarks bar for ${selectedProfiles.length} selected profile${selectedProfiles.length === 1 ? '' : 's'}`}
      icon={<Bookmark className="w-4 h-4 text-emerald-600" />}
      onClose={onClose}
    >
      <div className="space-y-4">
        <div className="grid grid-cols-5 gap-2">
          <input
            type="text"
            aria-label="Bookmark title"
            value={titleInput}
            onChange={(e) => setTitleInput(e.target.value)}
            placeholder="Title (e.g. Ads)"
            className="col-span-2 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
          />
          <input
            type="text"
            aria-label="Bookmark URL"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                handleAdd();
              }
            }}
            placeholder="https://example.com"
            className="col-span-2 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
          />
          <button
            type="button"
            onClick={handleAdd}
            className="px-2.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 font-semibold flex items-center justify-center"
          >
            <Plus className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-1.5 max-h-44 overflow-y-auto custom-scrollbar">
          {bookmarks.length === 0 ? (
            <p className="text-[11px] text-slate-400 py-3 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
              No bookmarks configured yet. Add links above to inject them into Chromium&apos;s bookmarks bar on launch.
            </p>
          ) : (
            bookmarks.map((bm) => (
              <div
                key={`${bm.title}-${bm.url}`}
                className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-slate-800 dark:text-slate-100 truncate">{bm.title}</div>
                  <div className="text-[10px] text-slate-400 font-mono truncate">{bm.url}</div>
                </div>
                <button
                  type="button"
                  onClick={() => setBookmarks((prev) => prev.filter((item) => item !== bm))}
                  className="p-1 text-slate-400 hover:text-rose-500 shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))
          )}
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 font-medium"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isSaving}
            onClick={() => onSave(bookmarks)}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-40"
          >
            {isSaving ? 'Saving...' : 'Save Bookmarks'}
          </button>
        </div>
      </div>
    </ModalShell>
  );
});

export const BulkRenameModal: React.FC<{
  selectedProfiles: Profile[];
  isSaving: boolean;
  onClose: () => void;
  onSaveSingle: (profileId: string, newName: string) => Promise<void>;
  onSaveBatch: (prefix: string, startIndex: number) => Promise<void>;
}> = memo(({ selectedProfiles, isSaving, onClose, onSaveSingle, onSaveBatch }) => {
  const isSingle = selectedProfiles.length === 1;
  const [singleName, setSingleName] = useState(selectedProfiles[0]?.name || '');
  const [prefix, setPrefix] = useState('Profile');
  const [startIndex, setStartIndex] = useState(1);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSingle && selectedProfiles[0]) {
      if (!singleName.trim()) return;
      await onSaveSingle(selectedProfiles[0].id, singleName.trim());
    } else {
      if (!prefix.trim()) return;
      await onSaveBatch(prefix.trim(), startIndex);
    }
  };

  return (
    <ModalShell
      title={isSingle ? 'Rename Profile' : `Rename ${selectedProfiles.length} Profiles`}
      subtitle={isSingle ? 'Update profile display name' : 'Apply numbered naming pattern across selection'}
      icon={<Pencil className="w-4 h-4 text-slate-600" />}
      onClose={onClose}
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {isSingle ? (
          <div>
            <label htmlFor="rename-single-input" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Profile Name
            </label>
            <input
              id="rename-single-input"
              type="text"
              value={singleName}
              onChange={(e) => setSingleName(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
            />
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label htmlFor="rename-prefix-input" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Name Prefix
              </label>
              <input
                id="rename-prefix-input"
                type="text"
                value={prefix}
                onChange={(e) => setPrefix(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label htmlFor="rename-start-input" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Start #
              </label>
              <input
                id="rename-start-input"
                type="number"
                min={1}
                value={startIndex}
                onChange={(e) => setStartIndex(Math.max(1, Number(e.target.value) || 1))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
              />
            </div>
            <p className="col-span-3 text-[11px] text-slate-400">
              Preview: {prefix} {startIndex}, {prefix} {startIndex + 1}...
            </p>
          </div>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-xl text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 font-medium"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSaving}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-40"
          >
            {isSaving ? 'Renaming...' : 'Rename'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
});

export const BulkShareModal: React.FC<{
  selectedProfiles: Profile[];
  onClose: () => void;
  onNavigate: (page: NavigationPage) => void;
  onShare: (workspaceId: string, permissionLevel: 'VIEW' | 'RUN' | 'EDIT' | 'ADMIN') => Promise<void>;
}> = memo(({ selectedProfiles, onClose, onNavigate, onShare }) => {
  const [workspaces, setWorkspaces] = useState<TeamWorkspace[]>([]);
  const [selectedWsId, setSelectedWsId] = useState('');
  const [permissionLevel, setPermissionLevel] = useState<'VIEW' | 'RUN' | 'EDIT' | 'ADMIN'>('RUN');
  const [loadingWs, setLoadingWs] = useState(true);
  const [isSharing, setIsSharing] = useState(false);

  useEffect(() => {
    if (!window.mahiAPI?.teamWorkspaceList) {
      setLoadingWs(false);
      return;
    }
    window.mahiAPI
      .teamWorkspaceList()
      .then((list) => {
        const items = Array.isArray(list) ? list : [];
        setWorkspaces(items);
        if (items[0]) setSelectedWsId(items[0].id);
      })
      .catch(() => setWorkspaces([]))
      .finally(() => setLoadingWs(false));
  }, []);

  const handleSubmit = async () => {
    if (!selectedWsId) return;
    setIsSharing(true);
    try {
      await onShare(selectedWsId, permissionLevel);
    } finally {
      setIsSharing(false);
    }
  };

  return (
    <ModalShell
      title="Share Profile"
      subtitle={`Share ${selectedProfiles.length} selected profile${selectedProfiles.length === 1 ? '' : 's'} with a team workspace`}
      icon={<Share2 className="w-4 h-4 text-emerald-600" />}
      onClose={onClose}
    >
      {loadingWs ? (
        <div className="py-6 flex items-center justify-center gap-2 text-slate-500">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading team workspaces...</span>
        </div>
      ) : workspaces.length === 0 ? (
        <div className="space-y-4">
          <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
            No active team workspaces found. Create or join a team workspace under Workspaces &amp; Team to share encrypted cloud profiles with teammates.
          </p>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-xl text-slate-500 font-medium">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onNavigate('workspaces');
              }}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold"
            >
              Open Workspaces
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div>
            <label htmlFor="share-ws-select" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Target Team Workspace
            </label>
            <select
              id="share-ws-select"
              value={selectedWsId}
              onChange={(e) => setSelectedWsId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
            >
              {workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name} ({ws.memberCount} members)
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="share-perm-select" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Member Permission Level
            </label>
            <select
              id="share-perm-select"
              value={permissionLevel}
              onChange={(e) => setPermissionLevel(e.target.value as 'VIEW' | 'RUN' | 'EDIT' | 'ADMIN')}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
            >
              <option value="RUN">Launch &amp; Run Only (Recommended)</option>
              <option value="VIEW">View Metadata Only</option>
              <option value="EDIT">Edit &amp; Launch</option>
              <option value="ADMIN">Full Admin Access</option>
            </select>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-xl text-slate-500 font-medium">
              Cancel
            </button>
            <button
              type="button"
              disabled={isSharing || !selectedWsId}
              onClick={handleSubmit}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-40"
            >
              {isSharing ? 'Sharing...' : 'Share Profiles'}
            </button>
          </div>
        </div>
      )}
    </ModalShell>
  );
});

export const BulkAutomationModal: React.FC<{
  selectedProfiles: Profile[];
  workflows: AutomationWorkflow[];
  onClose: () => void;
  onNavigate: (page: NavigationPage) => void;
  onRunWorkflow: (workflowId: string, delayMs: number) => Promise<void>;
}> = memo(({ selectedProfiles, workflows, onClose, onNavigate, onRunWorkflow }) => {
  const [selectedWorkflowId, setSelectedWorkflowId] = useState(workflows[0]?.id || '');
  const [delayMs, setDelayMs] = useState(1500);
  const [isRunning, setIsRunning] = useState(false);

  useEffect(() => {
    if (!selectedWorkflowId && workflows[0]?.id) {
      setSelectedWorkflowId(workflows[0].id);
    }
  }, [workflows, selectedWorkflowId]);

  const handleRun = async () => {
    if (!selectedWorkflowId) return;
    setIsRunning(true);
    try {
      await onRunWorkflow(selectedWorkflowId, delayMs);
    } finally {
      setIsRunning(false);
    }
  };

  return (
    <ModalShell
      title="Run Automation"
      subtitle={`Execute RPA workflow across ${selectedProfiles.length} selected profile${selectedProfiles.length === 1 ? '' : 's'}`}
      icon={<PlaySquare className="w-4 h-4 text-emerald-600" />}
      onClose={onClose}
    >
      {workflows.length === 0 ? (
        <div className="space-y-4">
          <p className="text-slate-600 dark:text-slate-300">
            No saved RPA workflows found yet. Create one in Automation &amp; API to execute tasks across selected profiles.
          </p>
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-xl text-slate-500 font-medium">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                onClose();
                onNavigate('automation');
              }}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold"
            >
              Open Automation
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div>
            <label htmlFor="bulk-auto-wf" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Select Workflow
            </label>
            <select
              id="bulk-auto-wf"
              value={selectedWorkflowId}
              onChange={(e) => setSelectedWorkflowId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
            >
              {workflows.map((wf) => (
                <option key={wf.id} value={wf.id}>
                  {wf.name} ({wf.steps?.length || 0} steps)
                </option>
              ))}
            </select>
          </div>

          {selectedProfiles.length > 1 && (
            <div>
              <label htmlFor="bulk-auto-delay" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                Stagger Delay (ms)
              </label>
              <input
                id="bulk-auto-delay"
                type="number"
                min={0}
                step={250}
                value={delayMs}
                onChange={(e) => setDelayMs(Math.max(0, Number(e.target.value) || 0))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
              />
            </div>
          )}

          <div className="flex justify-between items-center pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => {
                onClose();
                onNavigate('automation');
              }}
              className="text-emerald-600 dark:text-emerald-400 hover:underline font-medium"
            >
              Manage Workflows →
            </button>
            <div className="flex gap-2">
              <button type="button" onClick={onClose} className="px-3.5 py-2 rounded-xl text-slate-500 font-medium">
                Cancel
              </button>
              <button
                type="button"
                disabled={isRunning || !selectedWorkflowId}
                onClick={handleRun}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold disabled:opacity-40 flex items-center gap-1.5"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>{isRunning ? 'Starting...' : 'Run Workflow'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </ModalShell>
  );
});
