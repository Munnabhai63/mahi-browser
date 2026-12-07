import type React from 'react';
import { Play, Save, Square, ShieldCheck, Globe2, Cpu, MapPin } from 'lucide-react';
import type { Profile, ProfileSettings } from '../../../../10_CONFIG/shared/types/profile.js';
import type { ProxyItem } from '../../../../10_CONFIG/shared/types/proxy.js';

interface ProfileSummaryCardProps {
  profile: Profile;
  name: string;
  folder: string;
  settings: ProfileSettings;
  proxies: ProxyItem[];
  extensionCount: number;
  isDirty: boolean;
  isSaving: boolean;
  onSave: () => Promise<void>;
  onCancel?: () => void;
  onLaunchOrStop: () => Promise<void>;
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5 border-b border-slate-100 dark:border-slate-800/80 last:border-b-0">
      <span className="text-[11px] text-slate-500 dark:text-slate-400 shrink-0">{label}</span>
      <span className="text-[11px] font-medium text-slate-800 dark:text-slate-200 text-right truncate max-w-[190px]">
        {value}
      </span>
    </div>
  );
}

function formatWebrtcSummary(mode?: string): string {
  switch (mode) {
    case 'disabled':
      return 'Off';
    case 'based_on_ip':
    case 'public_interface_only':
    case 'default_public_interface_only':
      return 'Based on IP';
    case 'disable_non_proxied_udp':
      return 'Disable non-proxied UDP';
    case 'proxy_only':
      return 'Proxy Only';
    case 'allow_all':
      return 'Allow All';
    default:
      return mode || 'Default';
  }
}

export const ProfileSummaryCard: React.FC<ProfileSummaryCardProps> = ({
  profile,
  name,
  folder,
  settings,
  proxies,
  extensionCount,
  isDirty,
  isSaving,
  onSave,
  onCancel,
  onLaunchOrStop,
}) => {
  const assignedProxy =
    !settings.network?.directConnection && settings.network?.proxyId
      ? proxies.find((p) => p.id === settings.network.proxyId)
      : undefined;

  const isRunning = profile.status === 'RUNNING' || profile.status === 'STARTING';
  const fp = settings.fingerprint || {};
  const startUrlSummary =
    settings.browser.restoreSessionOnStartup === false
      ? settings.browser.startupUrls?.[0] || settings.browser.startupUrl || 'New Tab Page'
      : 'Previously opened tabs';

  const timezoneSummary =
    settings.locale?.autoSyncFromIp || settings.locale?.timezone === 'auto'
      ? 'Based on IP'
      : settings.locale?.timezone || 'UTC';

  const geoData = settings.permissions?.geolocationData;
  const geoSummary = geoData?.customize
    ? `${geoData.latitude ?? 0}, ${geoData.longitude ?? 0}`
    : `${settings.permissions?.geolocation || 'prompt'} (${geoData?.fillBasedOnIp === false ? 'Manual' : 'Based on IP'})`;

  const media = fp.mediaDevices;
  const mediaSummary = `${media?.audioInputs ?? 1} / ${media?.audioOutputs ?? 1} / ${media?.videoInputs ?? 1}`;
  const osLabel = fp.os || (fp.platform?.toLowerCase().includes('mac') ? 'macOS' : fp.platform?.toLowerCase().includes('linux') ? 'Linux' : 'Windows');

  return (
    <aside
      aria-label="Profile Summary"
      className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xs p-5 space-y-4 lg:sticky lg:top-4"
    >
      <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
            Profile Summary
          </p>
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate mt-0.5">
            {name || profile.name}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
            {folder || 'General'} · {settings.browser.engine.toUpperCase()} · {osLabel}
          </p>
        </div>
        <span
          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0 ${
            isRunning
              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
          }`}
        >
          {profile.status}
        </span>
      </div>

      <div className="space-y-3">
        <div>
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 mb-1">
            <Globe2 className="w-3.5 h-3.5 text-emerald-500" />
            <span>Session & Network</span>
          </div>
          <div className="rounded-xl bg-slate-50/70 dark:bg-slate-950/40 px-3 py-1.5">
            <SummaryRow label="Start URL" value={startUrlSummary} />
            <SummaryRow
              label="Proxy"
              value={assignedProxy ? `${assignedProxy.protocol.toUpperCase()} · ${assignedProxy.host}:${assignedProxy.port}` : 'Without proxy'}
            />
            <SummaryRow label="Custom DNS" value={settings.network?.dnsServer || 'System / Proxy'} />
            <SummaryRow label="WebRTC" value={formatWebrtcSummary(settings.network?.webrtc)} />
            <SummaryRow
              label="QUIC / HTTP3"
              value={
                settings.network?.quic === 'disabled'
                  ? 'Force Disabled'
                  : settings.network?.quic === 'enabled'
                    ? 'Force Enabled'
                    : 'Auto (UDP Probe)'
              }
            />
          </div>
        </div>

        <div>
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 mb-1">
            <MapPin className="w-3.5 h-3.5 text-emerald-500" />
            <span>Locale & Geolocation</span>
          </div>
          <div className="rounded-xl bg-slate-50/70 dark:bg-slate-950/40 px-3 py-1.5">
            <SummaryRow label="Timezone" value={timezoneSummary} />
            <SummaryRow label="Languages" value={(settings.locale?.languagesList || [settings.locale?.language || 'en-US']).join(', ')} />
            <SummaryRow label="Geolocation" value={geoSummary} />
          </div>
        </div>

        <div>
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 mb-1">
            <Cpu className="w-3.5 h-3.5 text-emerald-500" />
            <span>Hardware & Fingerprint</span>
          </div>
          <div className="rounded-xl bg-slate-50/70 dark:bg-slate-950/40 px-3 py-1.5">
            <SummaryRow label="Screen" value={`${settings.display.screenWidth}x${settings.display.screenHeight} @ ${settings.display.deviceScaleFactor}x`} />
            <SummaryRow label="Hardware" value={`${fp.hardwareConcurrency || 8} cores · ${fp.deviceMemory || 8} GB`} />
            <SummaryRow label="Canvas / WebGL" value={`${fp.canvas || 'noise'} / ${fp.webgl || 'noise'}`} />
            <SummaryRow label="Audio / Rects" value={`${fp.audio || 'noise'} / ${fp.clientRects || 'noise'}`} />
            <SummaryRow label="Media Devices" value={mediaSummary} />
            <SummaryRow label="Extensions" value={settings.browser.enableExtensions === false ? 'Disabled' : `${extensionCount} installed`} />
            <SummaryRow label="Bookmarks" value={`${settings.browser.bookmarks?.length || 0} saved`} />
          </div>
        </div>

        <div className="rounded-xl bg-slate-50/70 dark:bg-slate-950/40 px-3 py-2 flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span className="truncate">
            Images: {settings.browser.imagesEnabled === false ? 'Blocked' : 'On'} · Autoplay:{' '}
            {settings.browser.mediaAutoplayEnabled === false ? 'Off' : 'On'} · Google:{' '}
            {settings.browser.googleServicesEnabled ? 'On' : 'Off'}
          </span>
        </div>
      </div>

      <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void onSave()}
            disabled={isSaving}
            className={`flex-1 py-2.5 px-4 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-colors ${
              isDirty
                ? 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-sm'
                : 'bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200'
            } disabled:opacity-50`}
          >
            <Save className="w-3.5 h-3.5" />
            <span>{isSaving ? 'Saving...' : isDirty ? 'Save Profile Changes' : 'Saved'}</span>
          </button>

          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              disabled={isSaving}
              className="py-2.5 px-3.5 rounded-xl text-xs font-semibold border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors disabled:opacity-50 shrink-0"
            >
              {isDirty ? 'Discard' : 'Cancel'}
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => void onLaunchOrStop()}
          className={`w-full py-2 px-4 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-colors border ${
            isRunning
              ? 'bg-rose-50 dark:bg-rose-500/10 border-rose-200 dark:border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-100'
              : 'bg-slate-900 dark:bg-white text-white dark:text-slate-900 border-transparent hover:opacity-90'
          }`}
        >
          {isRunning ? <Square className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
          <span>{isRunning ? 'Stop Browser' : 'Run Profile'}</span>
        </button>
      </div>
    </aside>
  );
};
