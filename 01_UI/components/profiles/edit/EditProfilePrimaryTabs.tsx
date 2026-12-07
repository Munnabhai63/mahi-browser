import type React from 'react';
import { useState } from 'react';
import { FolderOpen, Globe2, Plus, RefreshCw, Trash2, Wifi } from 'lucide-react';
import type { BrowserEngine, ProfileSettings } from '../../../../10_CONFIG/shared/types/profile.js';
import type { ExtensionItem } from '../../../../10_CONFIG/shared/types/extension.js';
import type { ProxyItem, ProxyProtocol } from '../../../../10_CONFIG/shared/types/proxy.js';
import { parseUniversalProxyString } from '../../../../10_CONFIG/shared/utils/proxy-parser.js';
import { LANGUAGES, TIMEZONES } from '../../../../10_CONFIG/shared/constants/defaults.js';
import { ToggleSwitchRow, LabeledSelect } from './ToggleSwitchRow.js';

export const OverviewTab: React.FC<{
  name: string;
  folder: string;
  description: string;
  notes: string;
  tags: string[];
  settings: ProfileSettings;
  onNameChange: (v: string) => void;
  onFolderChange: (v: string) => void;
  onDescriptionChange: (v: string) => void;
  onNotesChange: (v: string) => void;
  onTagsChange: (tags: string[]) => void;
  onUpdateBrowser: (patch: Partial<ProfileSettings['browser']>, targetOs?: string) => void;
  onGenerateNewFingerprint: (os: 'windows' | 'macos' | 'linux' | 'android', engine: BrowserEngine) => void;
}> = ({
  name,
  folder,
  description,
  notes,
  tags,
  settings,
  onNameChange,
  onFolderChange,
  onDescriptionChange,
  onNotesChange,
  onTagsChange,
  onUpdateBrowser,
  onGenerateNewFingerprint,
}) => {
  const [tagDraft, setTagDraft] = useState('');
  const rawOs = String(settings.fingerprint?.os || 'windows').toLowerCase();
  const currentOs: 'windows' | 'macos' | 'linux' | 'android' =
    rawOs === 'mac' || rawOs === 'macos'
      ? 'macos'
      : rawOs === 'linux'
        ? 'linux'
        : rawOs === 'android'
          ? 'android'
          : 'windows';
  const useCustomStartup = settings.browser.restoreSessionOnStartup === false;
  const startupUrlsValue =
    settings.browser.startupUrls && settings.browser.startupUrls.length > 0
      ? settings.browser.startupUrls.join('\n')
      : settings.browser.startupUrl || '';

  const addTag = () => {
    const cleaned = tagDraft.trim();
    if (cleaned && !tags.includes(cleaned)) {
      onTagsChange([...tags, cleaned]);
      setTagDraft('');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
        <div>
          <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">Overview</h4>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Identity, operating system, browser engine, and startup URL behavior.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onGenerateNewFingerprint(currentOs, settings.browser.engine)}
          className="px-3 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-500/10 border border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-xs font-semibold flex items-center gap-1.5 hover:bg-emerald-100 dark:hover:bg-emerald-500/20"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>New Fingerprint</span>
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label htmlFor="edit-profile-name" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
            Profile Name
          </label>
          <input
            id="edit-profile-name"
            type="text"
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
          />
        </div>
        <div>
          <label htmlFor="edit-profile-folder" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
            Folder
          </label>
          <input
            id="edit-profile-folder"
            type="text"
            value={folder}
            onChange={(e) => onFolderChange(e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <LabeledSelect
          id="edit-profile-os"
          label="Operating System"
          value={currentOs}
          onChange={(v) => onGenerateNewFingerprint(v as 'windows' | 'macos' | 'linux' | 'android', settings.browser.engine)}
          options={[
            { value: 'windows', label: 'Windows 11 (x64)' },
            { value: 'macos', label: 'macOS (Apple Silicon / Intel)' },
            { value: 'linux', label: 'Linux (x86_64)' },
            { value: 'android', label: 'Android (Mobile)' },
          ]}
        />
        <LabeledSelect
          id="edit-profile-engine"
          label="Browser Core"
          value={settings.browser.engine}
          onChange={(v) => onUpdateBrowser({ engine: v as BrowserEngine })}
          options={[
            { value: 'chrome', label: 'Chrome / MAHI Native' },
            { value: 'chromium', label: 'Chromium Clean Core' },
            { value: 'edge', label: 'Microsoft Edge' },
            { value: 'camoufox', label: 'Camoufox (Firefox Stealth)' },
          ]}
        />
      </div>

      <div className="p-4 rounded-xl bg-slate-50/80 dark:bg-slate-800/30 border border-slate-200/70 dark:border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">Start URL Behavior</span>
          <div className="inline-flex rounded-lg bg-slate-200/70 dark:bg-slate-800 p-0.5">
            <button
              type="button"
              onClick={() => onUpdateBrowser({ restoreSessionOnStartup: true })}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                !useCustomStartup
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Previously opened tabs
            </button>
            <button
              type="button"
              onClick={() => onUpdateBrowser({ restoreSessionOnStartup: false })}
              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                useCustomStartup
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Custom Start URL
            </button>
          </div>
        </div>

        {useCustomStartup && (
          <div>
            <label htmlFor="edit-startup-urls" className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
              Startup URL(s) — one per line (opens cleanly on every launch)
            </label>
            <textarea
              id="edit-startup-urls"
              rows={2}
              value={startupUrlsValue}
              onChange={(e) => {
                const lines = e.target.value
                  .split(/\r?\n/)
                  .map((u) => u.trim())
                  .filter(Boolean);
                onUpdateBrowser({
                  startupUrl: lines[0] || '',
                  startupUrls: lines,
                });
              }}
              placeholder="https://example.com"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
            />
          </div>
        )}
      </div>

      <div>
        <label htmlFor="edit-profile-description" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
          Description
        </label>
        <input
          id="edit-profile-description"
          type="text"
          value={description}
          onChange={(e) => onDescriptionChange(e.target.value)}
          placeholder="Optional short account summary"
          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
        />
      </div>

      <div>
        <label htmlFor="edit-profile-tag-input" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
          Tags
        </label>
        <div className="flex gap-2">
          <input
            id="edit-profile-tag-input"
            type="text"
            value={tagDraft}
            onChange={(e) => setTagDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                addTag();
              }
            }}
            placeholder="Add tag and press Enter"
            className="flex-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
          />
          <button
            type="button"
            onClick={addTag}
            className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-xs font-semibold text-slate-700 dark:text-slate-200"
          >
            Add
          </button>
        </div>
        {tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mt-2">
            {tags.map((tag) => (
              <span
                key={tag}
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-300 text-[11px] font-medium"
              >
                <span>{tag}</span>
                <button
                  type="button"
                  onClick={() => onTagsChange(tags.filter((t) => t !== tag))}
                  aria-label={`Remove tag ${tag}`}
                  className="hover:text-rose-500 font-bold"
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      <div>
        <label htmlFor="edit-profile-notes" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
          Notes
        </label>
        <textarea
          id="edit-profile-notes"
          rows={3}
          value={notes}
          onChange={(e) => onNotesChange(e.target.value)}
          placeholder="Workspace notes, credentials reminder, workflow instructions..."
          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
        />
      </div>
    </div>
  );
};

export const ProxyTab: React.FC<{
  settings: ProfileSettings;
  proxies: ProxyItem[];
  onUpdateNetwork: (patch: Partial<ProfileSettings['network']>) => void;
  onCreateAndAssignProxy: (dto: {
    name: string;
    protocol: ProxyProtocol;
    host: string;
    port: number;
    username?: string;
    password?: string;
  }) => Promise<void>;
  onPasteProxy: (rawString: string) => Promise<void>;
  onTestProxyId: (proxyId: string) => Promise<void>;
}> = ({ settings, proxies, onUpdateNetwork, onCreateAndAssignProxy, onPasteProxy, onTestProxyId }) => {
  const [rawPaste, setRawPaste] = useState('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState('8080');
  const [protocol, setProtocol] = useState<ProxyProtocol>('http');
  const [protocolExplicit, setProtocolExplicit] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [customTestBanner, setCustomTestBanner] = useState<{ success: boolean; message: string } | null>(null);

  const selectedProxy = proxies.find((p) => p.id === settings.network?.proxyId);

  const applySmartProxyText = (text: string) => {
    const parsed = parseUniversalProxyString(text);
    if (!parsed) return false;
    setProtocol(parsed.protocol);
    setProtocolExplicit(parsed.protocolExplicit);
    setHost(parsed.host);
    setPort(String(parsed.port));
    setUsername(parsed.username ?? '');
    setPassword(parsed.password ?? '');
    setCustomTestBanner(null);
    return true;
  };

  return (
    <div className="space-y-5">
      <div className="pb-3 border-b border-slate-100 dark:border-slate-800">
        <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">Proxy</h4>
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          Traffic routes through MAHI built-in HTTP/SOCKS5 local relay with DNS leak prevention.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <button
          type="button"
          onClick={() => onUpdateNetwork({ directConnection: true, proxyId: undefined })}
          className={`p-3.5 rounded-xl border text-left transition-colors ${
            settings.network?.directConnection
              ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-500/10'
              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950'
          }`}
        >
          <p className="text-xs font-bold text-slate-900 dark:text-slate-100">Without proxy</p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Direct internet connection</p>
        </button>

        <button
          type="button"
          onClick={() => onUpdateNetwork({ directConnection: false, proxyId: settings.network?.proxyId || proxies[0]?.id })}
          className={`p-3.5 rounded-xl border text-left transition-colors ${
            !settings.network?.directConnection
              ? 'border-emerald-500 bg-emerald-50/70 dark:bg-emerald-500/10'
              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950'
          }`}
        >
          <p className="text-xs font-bold text-slate-900 dark:text-slate-100">Use saved / custom proxy</p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">HTTP, HTTPS, SOCKS4, or SOCKS5</p>
        </button>
      </div>

      {!settings.network?.directConnection && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-2">
            <div className="flex-1 min-w-[220px]">
              <LabeledSelect
                id="edit-proxy-select"
                label="Select Saved Proxy"
                value={settings.network?.proxyId || ''}
                onChange={(v) => onUpdateNetwork({ directConnection: false, proxyId: v || undefined })}
                options={[
                  { value: '', label: '-- Choose a proxy --' },
                  ...proxies.map((p) => ({
                    value: p.id,
                    label: `${p.name} (${p.protocol.toUpperCase()} ${p.host}:${p.port}${p.countryRegion ? ` · ${p.countryRegion}` : ''})`,
                  })),
                ]}
              />
            </div>
            {selectedProxy && (
              <button
                type="button"
                disabled={isBusy}
                onClick={async () => {
                  setIsBusy(true);
                  try {
                    await onTestProxyId(selectedProxy.id);
                  } finally {
                    setIsBusy(false);
                  }
                }}
                className="px-3.5 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-xs font-semibold text-slate-800 dark:text-slate-100 flex items-center gap-1.5"
              >
                <Wifi className="w-3.5 h-3.5 text-emerald-500" />
                <span>Check Proxy</span>
              </button>
            )}
          </div>

          <div className="p-4 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-3">
            <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">Quick Import / Add New Proxy</p>
            <div className="flex gap-2">
              <label htmlFor="edit-proxy-paste" className="sr-only">
                Paste proxy string
              </label>
              <input
                id="edit-proxy-paste"
                type="text"
                value={rawPaste}
                onChange={(e) => {
                  const val = e.target.value;
                  setRawPaste(val);
                  applySmartProxyText(val);
                }}
                placeholder="Paste host:port:user:pass, user:pass@host:port, or socks5://..."
                className="flex-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:border-emerald-500"
              />
              <button
                type="button"
                disabled={isBusy || !rawPaste.trim()}
                onClick={async () => {
                  setIsBusy(true);
                  try {
                    await onPasteProxy(rawPaste.trim());
                    setRawPaste('');
                  } finally {
                    setIsBusy(false);
                  }
                }}
                className="px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-40"
              >
                Paste &amp; Bind
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-200/60 dark:border-slate-800">
              <LabeledSelect
                id="edit-proxy-proto"
                label="Protocol"
                value={protocol}
                onChange={(v) => {
                  setProtocol(v as ProxyProtocol);
                  setProtocolExplicit(true);
                  setCustomTestBanner(null);
                }}
                options={[
                  { value: 'http', label: 'HTTP' },
                  { value: 'https', label: 'HTTPS' },
                  { value: 'socks4', label: 'SOCKS4' },
                  { value: 'socks5', label: 'SOCKS5' },
                ]}
              />
              <div>
                <label htmlFor="edit-proxy-host" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
                  Host
                </label>
                <input
                  id="edit-proxy-host"
                  type="text"
                  value={host}
                  onChange={(e) => {
                    setHost(e.target.value);
                    setCustomTestBanner(null);
                  }}
                  onPaste={(e) => {
                    const pasted = e.clipboardData?.getData('text') || '';
                    if (applySmartProxyText(pasted)) {
                      e.preventDefault();
                    }
                  }}
                  placeholder="127.0.0.1 or paste proxy"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="edit-proxy-port" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
                  Port
                </label>
                <input
                  id="edit-proxy-port"
                  type="number"
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="flex items-end gap-1.5">
                <button
                  type="button"
                  disabled={isBusy || !host.trim()}
                  onClick={async () => {
                    const numPort = Number.parseInt(port, 10) || 8080;
                    const api = typeof window !== 'undefined' ? window.mahiAPI : undefined;
                    if (!api?.testProxy) return;
                    setIsBusy(true);
                    setCustomTestBanner(null);
                    try {
                      const res = await api.testProxy({
                        protocol,
                        host: host.trim(),
                        port: numPort,
                        username: username.trim() || undefined,
                        password: password || undefined,
                        autoDetectProtocol: !protocolExplicit,
                      });
                      const resolvedProto = res.success && res.detectedProtocol ? res.detectedProtocol : protocol;
                      if (res.success && res.detectedProtocol && res.detectedProtocol !== protocol) {
                        setProtocol(res.detectedProtocol);
                        setProtocolExplicit(true);
                      }
                      setCustomTestBanner({
                        success: res.success,
                        message: res.success
                          ? `Live (${resolvedProto.toUpperCase()}) · ${res.ip || host.trim()} · ${res.latencyMs}ms${
                              res.udpReach
                                ? res.udpReach.supported
                                  ? ` · UDP/QUIC OK`
                                  : ' · TCP-Only'
                                : ''
                            }`
                          : res.errorMessage || 'Proxy check failed',
                      });
                    } finally {
                      setIsBusy(false);
                    }
                  }}
                  className="py-2 px-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-800 dark:text-slate-100 text-xs font-semibold disabled:opacity-40 shrink-0"
                >
                  Check
                </button>
                <button
                  type="button"
                  disabled={isBusy || !host.trim()}
                  onClick={async () => {
                    const numPort = Number.parseInt(port, 10) || 8080;
                    setIsBusy(true);
                    try {
                      let finalProto: ProxyProtocol = protocol;
                      const api = typeof window !== 'undefined' ? window.mahiAPI : undefined;
                      if (!protocolExplicit && api?.testProxy) {
                        const probe = await api.testProxy({
                          protocol,
                          host: host.trim(),
                          port: numPort,
                          username: username.trim() || undefined,
                          password: password || undefined,
                          autoDetectProtocol: true,
                        });
                        if (probe.success && probe.detectedProtocol) {
                          finalProto = probe.detectedProtocol;
                          setProtocol(probe.detectedProtocol);
                          setProtocolExplicit(true);
                        }
                      }
                      await onCreateAndAssignProxy({
                        name: `${finalProto.toUpperCase()} ${host.trim()}:${numPort}`,
                        protocol: finalProto,
                        host: host.trim(),
                        port: numPort,
                        ...(username.trim() ? { username: username.trim() } : {}),
                        ...(password ? { password } : {}),
                      });
                      setHost('');
                      setUsername('');
                      setPassword('');
                      setProtocolExplicit(false);
                      setCustomTestBanner(null);
                    } finally {
                      setIsBusy(false);
                    }
                  }}
                  className="flex-1 py-2 px-3 rounded-xl bg-slate-900 dark:bg-slate-700 hover:opacity-90 text-white text-xs font-semibold disabled:opacity-40"
                >
                  Save Proxy
                </button>
              </div>
            </div>

            {customTestBanner && (
              <div
                className={`px-3 py-2 rounded-lg text-[11px] font-medium border ${
                  customTestBanner.success
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                    : 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300'
                }`}
              >
                {customTestBanner.message}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label htmlFor="edit-proxy-user" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Username (optional)
                </label>
                <input
                  id="edit-proxy-user"
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
                />
              </div>
              <div>
                <label htmlFor="edit-proxy-pass" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1">
                  Password (optional)
                </label>
                <input
                  id="edit-proxy-pass"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const TimezoneTab: React.FC<{
  settings: ProfileSettings;
  onUpdateLocale: (patch: Partial<ProfileSettings['locale']>) => void;
}> = ({ settings, onUpdateLocale }) => {
  const autoFillTimezone = settings.locale?.autoSyncFromIp === true || settings.locale?.timezone === 'auto';

  return (
    <div className="space-y-5">
      <div className="pb-3 border-b border-slate-100 dark:border-slate-800">
        <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">Timezone & Language</h4>
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          Match timezone and Accept-Language headers to your active proxy exit node.
        </p>
      </div>

      <ToggleSwitchRow
        id="edit-tz-autofill"
        label="Fill timezone based on IP"
        description="Automatically synchronize browser timezone & locale headers to external IP lookup at launch."
        checked={autoFillTimezone}
        onChange={(checked) =>
          onUpdateLocale({
            autoSyncFromIp: checked,
            ...(checked ? { timezone: 'auto' } : { timezone: settings.locale?.timezone === 'auto' ? 'America/New_York' : settings.locale?.timezone }),
          })
        }
      />

      {!autoFillTimezone && (
        <LabeledSelect
          id="edit-tz-select"
          label="Manual Timezone"
          value={settings.locale?.timezone || 'America/New_York'}
          onChange={(v) => onUpdateLocale({ timezone: v, autoSyncFromIp: v === 'auto' })}
          options={TIMEZONES.map((t) => ({ value: t.value, label: t.label }))}
        />
      )}

      <LabeledSelect
        id="edit-locale-lang"
        label="Browser Language Preset"
        value={settings.locale?.language || 'en-US'}
        onChange={(v) => {
          const found = LANGUAGES.find((l) => l.value === v);
          onUpdateLocale({
            language: v,
            languagesList: found ? [...found.list] : [v],
          });
        }}
        options={LANGUAGES.map((l) => ({ value: l.value, label: l.label }))}
      />

      <div>
        <label htmlFor="edit-locale-accept-list" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
          Accept-Language Priority List (comma separated)
        </label>
        <input
          id="edit-locale-accept-list"
          type="text"
          value={(settings.locale?.languagesList || ['en-US', 'en']).join(', ')}
          onChange={(e) =>
            onUpdateLocale({
              languagesList: e.target.value
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
            })
          }
          className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
        />
      </div>
    </div>
  );
};

export const ExtensionsTab: React.FC<{
  profileId: string;
  settings: ProfileSettings;
  extensions: ExtensionItem[];
  onUpdateBrowser: (patch: Partial<ProfileSettings['browser']>) => void;
  onRefreshExtensions: () => Promise<void>;
}> = ({ profileId, settings, extensions, onUpdateBrowser, onRefreshExtensions }) => {
  const [webStoreUrl, setWebStoreUrl] = useState('');
  const [localPath, setLocalPath] = useState('');
  const [isBusy, setIsBusy] = useState(false);

  const handleInstallWebStore = async () => {
    if (!webStoreUrl.trim() || !window.mahiAPI?.installFromWebStoreUrl) return;
    setIsBusy(true);
    try {
      await window.mahiAPI.installFromWebStoreUrl(profileId, webStoreUrl.trim());
      setWebStoreUrl('');
      await onRefreshExtensions();
    } finally {
      setIsBusy(false);
    }
  };

  const handlePickLocal = async () => {
    if (!window.mahiAPI?.openFileDialog) return;
    const dirs = await window.mahiAPI.openFileDialog({
      title: 'Select Unpacked Extension Folder',
      properties: ['openDirectory'],
    });
    if (dirs?.[0]) setLocalPath(dirs[0]);
  };

  const handleInstallLocal = async () => {
    if (!localPath.trim() || !window.mahiAPI?.installExtension) return;
    setIsBusy(true);
    try {
      await window.mahiAPI.installExtension({ profileId, sourcePath: localPath.trim() });
      setLocalPath('');
      await onRefreshExtensions();
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="pb-3 border-b border-slate-100 dark:border-slate-800">
        <h4 className="text-sm font-bold text-slate-900 dark:text-slate-100">Extensions</h4>
        <p className="text-[11px] text-slate-500 dark:text-slate-400">
          Manage Chrome Web Store or unpacked profile extensions and system helper loading.
        </p>
      </div>

      <div className="space-y-2">
        <ToggleSwitchRow
          id="edit-ext-user-enabled"
          label="Enable Profile Extensions"
          description="Load user-installed extensions attached to this browser profile."
          checked={settings.browser.enableExtensions !== false}
          onChange={(checked) => onUpdateBrowser({ enableExtensions: checked })}
        />
        <ToggleSwitchRow
          id="edit-ext-system-enabled"
          label="Legacy Toolbar Extension Bridge"
          description="Off by default for a clean Chrome toolbar (stealth runs extensionlessly over CDP). Enable only for legacy toolbar badge."
          checked={settings.browser.enableSystemExtensions === true}
          onChange={(checked) => onUpdateBrowser({ enableSystemExtensions: checked })}
        />
      </div>

      <div className="space-y-3 p-4 rounded-xl bg-slate-50/70 dark:bg-slate-950/40 border border-slate-200/80 dark:border-slate-800">
        <div>
          <label htmlFor="edit-ext-webstore" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
            Install Chrome Web Store URL or Extension ID
          </label>
          <div className="flex gap-2">
            <input
              id="edit-ext-webstore"
              type="text"
              value={webStoreUrl}
              onChange={(e) => setWebStoreUrl(e.target.value)}
              placeholder="https://chromewebstore.google.com/detail/..."
              className="flex-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            />
            <button
              type="button"
              disabled={isBusy || !webStoreUrl.trim()}
              onClick={() => void handleInstallWebStore()}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold disabled:opacity-40 flex items-center gap-1.5"
            >
              <Globe2 className="w-3.5 h-3.5" />
              <span>Install</span>
            </button>
          </div>
        </div>

        <div>
          <label htmlFor="edit-ext-local" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
            Load Unpacked Extension Folder
          </label>
          <div className="flex gap-2">
            <input
              id="edit-ext-local"
              type="text"
              value={localPath}
              onChange={(e) => setLocalPath(e.target.value)}
              placeholder="C:\path\to\extension"
              className="flex-1 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            />
            <button
              type="button"
              onClick={() => void handlePickLocal()}
              className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>Browse</span>
            </button>
            <button
              type="button"
              disabled={isBusy || !localPath.trim()}
              onClick={() => void handleInstallLocal()}
              className="px-3 py-2 rounded-xl bg-slate-900 dark:bg-slate-700 text-white text-xs font-semibold disabled:opacity-40 flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add</span>
            </button>
          </div>
        </div>
      </div>

      <div className="space-y-2">
        <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
          Installed on Profile ({extensions.length})
        </p>
        {extensions.length === 0 ? (
          <div className="p-4 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-center text-xs text-slate-400">
            No custom extensions installed on this profile yet.
          </div>
        ) : (
          <div className="space-y-1.5">
            {extensions.map((ext) => (
              <div
                key={ext.id}
                className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/70 dark:border-slate-800"
              >
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-100 truncate">
                    {ext.name} <span className="text-[10px] font-normal text-slate-400">v{ext.version}</span>
                  </p>
                  <p className="text-[10px] text-slate-400 truncate">{ext.sourcePath}</p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={async () => {
                      if (!window.mahiAPI?.toggleExtension) return;
                      setIsBusy(true);
                      try {
                        await window.mahiAPI.toggleExtension(profileId, ext.id, !ext.enabled);
                        await onRefreshExtensions();
                      } finally {
                        setIsBusy(false);
                      }
                    }}
                    className={`px-2 py-0.5 rounded-md text-[10px] font-semibold ${
                      ext.enabled
                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                        : 'bg-slate-200 dark:bg-slate-700 text-slate-500'
                    }`}
                  >
                    {ext.enabled ? 'Enabled' : 'Disabled'}
                  </button>
                  <button
                    type="button"
                    disabled={isBusy}
                    aria-label={`Remove ${ext.name}`}
                    onClick={async () => {
                      if (!window.mahiAPI?.removeExtension) return;
                      setIsBusy(true);
                      try {
                        await window.mahiAPI.removeExtension(profileId, ext.id);
                        await onRefreshExtensions();
                      } finally {
                        setIsBusy(false);
                      }
                    }}
                    className="p-1 text-slate-400 hover:text-rose-500"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
