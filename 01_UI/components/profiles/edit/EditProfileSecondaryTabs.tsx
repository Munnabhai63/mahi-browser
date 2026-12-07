import type React from 'react';
import { useState } from 'react';
import { Bookmark, FolderOpen, Plus, Trash2, AlertTriangle } from 'lucide-react';
import type {
  ProfileBookmark,
  ProfileSettings,
  ProxyQuicMode,
  StoragePreferencesConfig,
  WebRTCMode,
} from '../../../../10_CONFIG/shared/types/profile.js';
import { DEFAULT_USER_AGENTS, SCREEN_RESOLUTIONS } from '../../../../10_CONFIG/shared/constants/defaults.js';
import { validateLaunchArguments } from '../../../../10_CONFIG/shared/utils/launch-arguments.js';
import { LabeledSelect, ToggleSwitchRow } from './ToggleSwitchRow.js';

export const BookmarksTab: React.FC<{
  settings: ProfileSettings;
  onUpdateBrowser: (patch: Partial<ProfileSettings['browser']>) => void;
  onUpdateStorage: (patch: Partial<StoragePreferencesConfig>) => void;
}> = ({ settings, onUpdateBrowser, onUpdateStorage }) => {
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const bookmarks: ProfileBookmark[] = settings.browser.bookmarks || [];

  const handleAddBookmark = () => {
    const cleanUrl = url.trim();
    if (!cleanUrl) return;
    const normalizedUrl = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleanUrl) ? cleanUrl : `https://${cleanUrl}`;
    const entry: ProfileBookmark = {
      title: title.trim() || normalizedUrl,
      url: normalizedUrl,
    };
    onUpdateBrowser({ bookmarks: [...bookmarks, entry] });
    setTitle('');
    setUrl('');
  };

  return (
    <div className="space-y-5">
      <div className="pb-3 border-b border-slate-100 dark:border-slate-800">
        <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">Bookmarks</h4>
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          Pre-populate Chromium Bookmarks Bar on launch and control bookmark persistence.
        </p>
      </div>

      <ToggleSwitchRow
        id="edit-bookmarks-save-toggle"
        label="Save & Sync Bookmarks"
        description="Write configured bookmarks into Default/Bookmarks when starting the profile."
        checked={settings.storage?.bookmarks !== false}
        onChange={(checked) => onUpdateStorage({ bookmarks: checked })}
      />

      <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 p-4 rounded-xl bg-slate-50/70 dark:bg-slate-950/40 border border-slate-200/80 dark:border-slate-800">
        <div className="sm:col-span-4">
          <label htmlFor="edit-bookmark-title" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
            Title
          </label>
          <input
            id="edit-bookmark-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Dashboard"
            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
          />
        </div>
        <div className="sm:col-span-6">
          <label htmlFor="edit-bookmark-url" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
            URL
          </label>
          <input
            id="edit-bookmark-url"
            type="text"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://example.com"
            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
          />
        </div>
        <div className="sm:col-span-2 flex items-end">
          <button
            type="button"
            disabled={!url.trim()}
            onClick={handleAddBookmark}
            className="w-full py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-40 flex items-center justify-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add</span>
          </button>
        </div>
      </div>

      {bookmarks.length === 0 ? (
        <div className="p-6 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-center text-xs text-slate-400 flex flex-col items-center gap-2">
          <Bookmark className="w-5 h-5 text-slate-300 dark:text-slate-600" />
          <span>No custom bookmarks configured for this profile yet.</span>
        </div>
      ) : (
        <div className="space-y-1.5">
          {bookmarks.map((bm) => (
            <div
              key={`${bm.url}::${bm.title}`}
              className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800"
            >
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">{bm.title}</p>
                <p className="text-[11px] text-slate-400 truncate">{bm.url}</p>
              </div>
              <button
                type="button"
                aria-label={`Remove bookmark ${bm.title}`}
                onClick={() =>
                  onUpdateBrowser({
                    bookmarks: bookmarks.filter((item) => item.url !== bm.url || item.title !== bm.title),
                  })
                }
                className="p-1.5 text-slate-400 hover:text-rose-500"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const GeolocationTab: React.FC<{
  settings: ProfileSettings;
  onUpdatePermissions: (patch: Partial<ProfileSettings['permissions']>) => void;
}> = ({ settings, onUpdatePermissions }) => {
  const geoData = settings.permissions?.geolocationData || {};
  const fillBasedOnIp = geoData.customize ? false : geoData.fillBasedOnIp !== false;

  return (
    <div className="space-y-5">
      <div className="pb-3 border-b border-slate-100 dark:border-slate-800">
        <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">Geolocation</h4>
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          Control browser location permission prompts and GPS coordinate spoofing.
        </p>
      </div>

      <LabeledSelect
        id="edit-geo-permission"
        label="Website Geolocation Permission"
        value={settings.permissions?.geolocation || 'prompt'}
        onChange={(v) => onUpdatePermissions({ geolocation: v as 'prompt' | 'allow' | 'block' })}
        options={[
          { value: 'prompt', label: 'Prompt (Ask permission per site)' },
          { value: 'allow', label: 'Allow automatically' },
          { value: 'block', label: 'Block always' },
        ]}
      />

      <ToggleSwitchRow
        id="edit-geo-fill-ip"
        label="Fill geolocation based on IP"
        description="Match latitude & longitude coordinates automatically to your active proxy IP geolocation."
        checked={fillBasedOnIp}
        onChange={(checked) =>
          onUpdatePermissions({
            geolocationData: {
              ...geoData,
              fillBasedOnIp: checked,
              customize: !checked,
            },
          })
        }
      />

      {!fillBasedOnIp && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-4 rounded-xl bg-slate-50/70 dark:bg-slate-950/40 border border-slate-200/80 dark:border-slate-800">
          <div>
            <label htmlFor="edit-geo-lat" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Latitude
            </label>
            <input
              id="edit-geo-lat"
              type="number"
              step="0.0001"
              value={geoData.latitude ?? 40.7128}
              onChange={(e) =>
                onUpdatePermissions({
                  geolocationData: { ...geoData, customize: true, fillBasedOnIp: false, latitude: Number(e.target.value) },
                })
              }
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="edit-geo-lon" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Longitude
            </label>
            <input
              id="edit-geo-lon"
              type="number"
              step="0.0001"
              value={geoData.longitude ?? -74.006}
              onChange={(e) =>
                onUpdatePermissions({
                  geolocationData: { ...geoData, customize: true, fillBasedOnIp: false, longitude: Number(e.target.value) },
                })
              }
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="edit-geo-acc" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
              Accuracy (m)
            </label>
            <input
              id="edit-geo-acc"
              type="number"
              min={1}
              value={geoData.accuracy ?? 100}
              onChange={(e) =>
                onUpdatePermissions({
                  geolocationData: { ...geoData, customize: true, fillBasedOnIp: false, accuracy: Number(e.target.value) || 100 },
                })
              }
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>
        </div>
      )}
    </div>
  );
};

export const AdvancedTab: React.FC<{
  settings: ProfileSettings;
  onUpdateBrowser: (patch: Partial<ProfileSettings['browser']>) => void;
  onUpdateDisplay: (patch: Partial<ProfileSettings['display']>) => void;
  onUpdateNetwork: (patch: Partial<ProfileSettings['network']>) => void;
  onUpdateFingerprint: (patch: Partial<NonNullable<ProfileSettings['fingerprint']>>) => void;
  onUpdateStorage: (patch: Partial<StoragePreferencesConfig>) => void;
}> = ({ settings, onUpdateBrowser, onUpdateDisplay, onUpdateNetwork, onUpdateFingerprint, onUpdateStorage }) => {
  const fp = settings.fingerprint || {};
  const media = fp.mediaDevices || {};
  const [argsDraft, setArgsDraft] = useState((settings.browser.additionalArgs || []).join('\n'));
  const argsCheck = validateLaunchArguments(argsDraft);

  const currentResValue = `${settings.display.screenWidth}x${settings.display.screenHeight}`;
  const resOptions = [
    ...SCREEN_RESOLUTIONS.map((r) => ({ value: `${r.width}x${r.height}`, label: r.label })),
    ...(SCREEN_RESOLUTIONS.some((r) => `${r.width}x${r.height}` === currentResValue)
      ? []
      : [{ value: currentResValue, label: `${currentResValue} (Custom)` }]),
  ];

  return (
    <div className="space-y-6">
      <div className="pb-3 border-b border-slate-100 dark:border-slate-800">
        <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">Advanced Fingerprint & Engine</h4>
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          Hardware specs, WebRTC/DNS network hardening, media devices, storage switches, and validated CLI flags.
        </p>
      </div>

      {/* Navigator & Hardware */}
      <div className="space-y-3">
        <h5 className="text-xs font-bold uppercase tracking-wider text-slate-500">Navigator & Hardware</h5>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <LabeledSelect
            id="edit-adv-ua-preset"
            label="User-Agent Preset"
            value={
              DEFAULT_USER_AGENTS.some((u) => u.value === settings.browser.userAgent)
                ? settings.browser.userAgent
                : 'custom'
            }
            onChange={(v) => {
              if (v !== 'custom') onUpdateBrowser({ userAgent: v });
            }}
            options={[
              ...DEFAULT_USER_AGENTS.map((u) => ({ value: u.value, label: u.label })),
              { value: 'custom', label: 'Custom User-Agent' },
            ]}
          />
          <LabeledSelect
            id="edit-adv-res-preset"
            label="Screen Resolution"
            value={currentResValue}
            onChange={(v) => {
              const found = SCREEN_RESOLUTIONS.find((r) => `${r.width}x${r.height}` === v);
              if (found) {
                onUpdateDisplay({
                  screenWidth: found.width,
                  screenHeight: found.height,
                  deviceScaleFactor: found.scale,
                });
              }
            }}
            options={resOptions}
          />
        </div>

        <div>
          <label htmlFor="edit-adv-ua-string" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
            User-Agent String
          </label>
          <input
            id="edit-adv-ua-string"
            type="text"
            value={settings.browser.userAgent}
            onChange={(e) => onUpdateBrowser({ userAgent: e.target.value })}
            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 font-mono"
          />
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <LabeledSelect
            id="edit-adv-cpu"
            label="CPU Threads"
            value={String(fp.hardwareConcurrency || 8)}
            onChange={(v) => onUpdateFingerprint({ hardwareConcurrency: Number(v) })}
            options={[2, 4, 6, 8, 10, 12, 16, 20, 24, 32, 64].map((c) => ({ value: String(c), label: `${c} Cores` }))}
          />
          <LabeledSelect
            id="edit-adv-ram"
            label="Device Memory"
            value={String(fp.deviceMemory || 8)}
            onChange={(v) => onUpdateFingerprint({ deviceMemory: Number(v) })}
            options={[1, 2, 4, 6, 8, 16, 32].map((m) => ({ value: String(m), label: `${m} GB` }))}
          />
          <div>
            <label htmlFor="edit-adv-audio-in" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
              Audio Inputs
            </label>
            <input
              id="edit-adv-audio-in"
              type="number"
              min={0}
              max={8}
              value={media.audioInputs ?? 1}
              onChange={(e) =>
                onUpdateFingerprint({
                  mediaDevices: { ...media, enableMasking: true, audioInputs: Number(e.target.value) || 0 },
                })
              }
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="edit-adv-video-in" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
              Video Inputs
            </label>
            <input
              id="edit-adv-video-in"
              type="number"
              min={0}
              max={8}
              value={media.videoInputs ?? 1}
              onChange={(e) =>
                onUpdateFingerprint({
                  mediaDevices: { ...media, enableMasking: true, videoInputs: Number(e.target.value) || 0 },
                })
              }
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>
        </div>
      </div>

      {/* Fingerprint Vector Modes */}
      <div className="space-y-3 pt-3 border-t border-slate-100 dark:border-slate-800">
        <h5 className="text-xs font-bold uppercase tracking-wider text-slate-500">Hardware Masking Vectors</h5>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <LabeledSelect
            id="edit-adv-canvas"
            label="Canvas"
            value={fp.canvas || 'noise'}
            onChange={(v) => onUpdateFingerprint({ canvas: v, canvasNoise: v === 'noise' })}
            options={[
              { value: 'noise', label: 'Noise' },
              { value: 'real', label: 'Real' },
              { value: 'off', label: 'Off' },
            ]}
          />
          <LabeledSelect
            id="edit-adv-webgl"
            label="WebGL Image"
            value={fp.webgl || 'noise'}
            onChange={(v) => onUpdateFingerprint({ webgl: v })}
            options={[
              { value: 'noise', label: 'Noise' },
              { value: 'real', label: 'Real' },
              { value: 'off', label: 'Off' },
            ]}
          />
          <LabeledSelect
            id="edit-adv-audio"
            label="AudioContext"
            value={fp.audio || 'noise'}
            onChange={(v) => onUpdateFingerprint({ audio: v, audioContextNoise: v === 'noise' })}
            options={[
              { value: 'noise', label: 'Noise' },
              { value: 'real', label: 'Real' },
              { value: 'off', label: 'Off' },
            ]}
          />
          <LabeledSelect
            id="edit-adv-rects"
            label="ClientRects"
            value={fp.clientRects || 'noise'}
            onChange={(v) => onUpdateFingerprint({ clientRects: v })}
            options={[
              { value: 'noise', label: 'Noise' },
              { value: 'real', label: 'Real' },
              { value: 'off', label: 'Off' },
            ]}
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label htmlFor="edit-adv-gpu-vendor" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
              WebGL Vendor
            </label>
            <input
              id="edit-adv-gpu-vendor"
              type="text"
              value={fp.webglVendor || ''}
              onChange={(e) => onUpdateFingerprint({ webglVendor: e.target.value })}
              placeholder="Google Inc. (NVIDIA)"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>
          <div>
            <label htmlFor="edit-adv-gpu-renderer" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
              WebGL Renderer
            </label>
            <input
              id="edit-adv-gpu-renderer"
              type="text"
              value={fp.webglRenderer || ''}
              onChange={(e) => onUpdateFingerprint({ webglRenderer: e.target.value })}
              placeholder="ANGLE (NVIDIA, NVIDIA GeForce RTX 3060...)"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>
        </div>
      </div>

      {/* WebRTC & DNS */}
      <div className="space-y-3 pt-3 border-t border-slate-100 dark:border-slate-800">
        <h5 className="text-xs font-bold uppercase tracking-wider text-slate-500">WebRTC & Custom DNS</h5>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <LabeledSelect
            id="edit-adv-webrtc"
            label="WebRTC Policy"
            value={settings.network?.webrtc || 'disable_non_proxied_udp'}
            onChange={(v) => onUpdateNetwork({ webrtc: v as WebRTCMode })}
            options={[
              { value: 'based_on_ip', label: 'Based on IP (Altered Public IP)' },
              { value: 'public_interface_only', label: 'Default Public Interface Only' },
              { value: 'disable_non_proxied_udp', label: 'Disable Non-Proxied UDP' },
              { value: 'disabled', label: 'Off (WebRTC Disabled)' },
              { value: 'allow_all', label: 'Real / Allow All' },
            ]}
          />
          <div>
            <label htmlFor="edit-adv-dns" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
              Custom DNS / DoH Server
            </label>
            <input
              id="edit-adv-dns"
              type="text"
              value={settings.network?.dnsServer || ''}
              onChange={(e) => onUpdateNetwork({ dnsServer: e.target.value })}
              placeholder="1.1.1.1 or https://cloudflare-dns.com/dns-query"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <LabeledSelect
            id="edit-adv-quic"
            label="QUIC / HTTP3 (UDP)"
            value={settings.network?.quic || 'auto'}
            onChange={(v) => onUpdateNetwork({ quic: v as ProxyQuicMode })}
            options={[
              { value: 'auto', label: 'Auto (Enable only if Proxy passes UDP)' },
              { value: 'disabled', label: 'Force Disabled (--disable-quic)' },
              { value: 'enabled', label: 'Force Enabled (--enable-quic)' },
            ]}
          />
        </div>
      </div>

      {/* Browser Controls */}
      <div className="space-y-2 pt-3 border-t border-slate-100 dark:border-slate-800">
        <h5 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">Browser Behavior & Google Services</h5>
        <ToggleSwitchRow
          id="edit-adv-disable-images"
          label="Disable image loading"
          description="Sets --blink-settings=imagesEnabled=false and Chromium images content block for faster automation."
          checked={settings.browser.imagesEnabled === false}
          onChange={(checked) => onUpdateBrowser({ imagesEnabled: !checked })}
        />
        <ToggleSwitchRow
          id="edit-adv-disable-autoplay"
          label="Disable video autoplay"
          description="Passes --autoplay-policy=document-user-activation-required to prevent background media playback."
          checked={settings.browser.mediaAutoplayEnabled === false}
          onChange={(checked) => onUpdateBrowser({ mediaAutoplayEnabled: !checked })}
        />
        <ToggleSwitchRow
          id="edit-adv-google-services"
          label="Enable Google services"
          description="Allows Chrome profile Sign-In, Sync & Google services (built-in Translate stays active unless turned off)."
          checked={settings.browser.googleServicesEnabled === true}
          onChange={(checked) => onUpdateBrowser({ googleServicesEnabled: checked })}
        />
        <ToggleSwitchRow
          id="edit-adv-hw-accel"
          label="Hardware acceleration"
          description="Enable GPU compositing and WebGL acceleration (recommended for WebGL fidelity)."
          checked={settings.browser.hardwareAcceleration !== false}
          onChange={(checked) => onUpdateBrowser({ hardwareAcceleration: checked })}
        />
        <ToggleSwitchRow
          id="edit-adv-disable-encryption"
          label="Disable SQLite cookie encryption (--disable-encryption)"
          description="Off by default for native Windows DPAPI cookie persistence. Enable only for portable cross-OS cookie transfer."
          checked={settings.browser.disableEncryption === true}
          onChange={(checked) => onUpdateBrowser({ disableEncryption: checked })}
        />
      </div>

      {/* Storage Options */}
      <div className="space-y-2 pt-3 border-t border-slate-100 dark:border-slate-800">
        <h5 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">Storage Saving Controls</h5>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <ToggleSwitchRow
            id="edit-storage-session"
            label="Save session"
            checked={settings.storage?.session !== false}
            onChange={(checked) => onUpdateStorage({ session: checked })}
          />
          <ToggleSwitchRow
            id="edit-storage-history"
            label="Save history"
            checked={settings.storage?.history !== false}
            onChange={(checked) => onUpdateStorage({ history: checked })}
          />
          <ToggleSwitchRow
            id="edit-storage-passwords"
            label="Save passwords"
            checked={settings.storage?.passwords !== false}
            onChange={(checked) => onUpdateStorage({ passwords: checked })}
          />
          <ToggleSwitchRow
            id="edit-storage-bookmarks"
            label="Save bookmarks"
            checked={settings.storage?.bookmarks !== false}
            onChange={(checked) => onUpdateStorage({ bookmarks: checked })}
          />
          <ToggleSwitchRow
            id="edit-storage-localstorage"
            label="Save localStorage"
            checked={settings.storage?.localStorage !== false}
            onChange={(checked) => onUpdateStorage({ localStorage: checked })}
          />
          <ToggleSwitchRow
            id="edit-storage-indexeddb"
            label="Save indexedDb"
            checked={settings.storage?.indexedDb !== false}
            onChange={(checked) => onUpdateStorage({ indexedDb: checked })}
          />
        </div>
      </div>

      {/* Custom Browser Binary (Real Chrome / DRM Fallback) */}
      <div className="space-y-2 pt-3 border-t border-slate-100 dark:border-slate-800">
        <label
          htmlFor="edit-adv-custom-exe"
          className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300"
        >
          Custom Browser Executable (Optional — e.g. Real Google Chrome for Widevine / H.264)
        </label>
        <div className="flex gap-2">
          <input
            id="edit-adv-custom-exe"
            type="text"
            value={settings.browser.customExecutablePath || ''}
            onChange={(e) => onUpdateBrowser({ customExecutablePath: e.target.value.trim() || undefined })}
            placeholder="Leave empty for bundled MAHI Chromium engine"
            className="flex-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 font-mono"
          />
          <button
            type="button"
            onClick={async () => {
              const files = await window.mahiAPI?.openFileDialog?.({
                title: 'Select Browser Executable (chrome.exe)',
                properties: ['openFile'],
              });
              if (files?.[0]) {
                onUpdateBrowser({ customExecutablePath: files[0] });
              }
            }}
            className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>Browse</span>
          </button>
        </div>
      </div>

      {/* Validated Custom Launch Arguments */}
      <div className="space-y-2 pt-3 border-t border-slate-100 dark:border-slate-800">
        <label htmlFor="edit-adv-launch-args" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
          Launch Arguments (one Chromium flag per line, security-validated)
        </label>
        <textarea
          id="edit-adv-launch-args"
          rows={3}
          value={argsDraft}
          onChange={(e) => {
            const nextText = e.target.value;
            setArgsDraft(nextText);
            const validated = validateLaunchArguments(nextText);
            onUpdateBrowser({ additionalArgs: validated.valid });
          }}
          placeholder="--mute-audio"
          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 font-mono"
        />
        {argsCheck.invalid.length > 0 && (
          <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 flex items-start gap-2 text-[11px] text-amber-700 dark:text-amber-300">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Blocked forbidden or malformed launch flags:</p>
              <p className="font-mono mt-0.5">{argsCheck.invalid.join(', ')}</p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
