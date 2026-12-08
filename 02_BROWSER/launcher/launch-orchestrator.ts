import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, screen as electronScreen } from '../../08_SECURITY/electron-bridge.js';
import type { Profile } from '../../10_CONFIG/shared/types/profile.js';
import type { ProxyUdpReachability } from '../../10_CONFIG/shared/types/proxy.js';
import { deriveLocaleFromGeo } from '../../10_CONFIG/shared/constants/defaults.js';
import { normalizeCustomStartupUrls } from '../../10_CONFIG/shared/utils/launch-arguments.js';
import {
  clampDesktopScreenToHostDisplay,
  type HostDisplayBounds,
} from '../../10_CONFIG/shared/utils/fingerprint-coherence.js';
import { logActivity } from '../../07_BACKEND/services/audit-service.js';
import {
  isManagedEngineInstalled,
  getManagedEngineExecutablePath,
  isProductionChromiumInstalled,
  getProductionChromiumExecutablePath,
  getBundledEngineExecutablePath,
  hasNativeStealthEngine,
  resolveChromiumBinaryVersion,
} from '../managed-engine.js';
import { CURRENT_ENGINE_DISTRIBUTION } from '../../10_CONFIG/engine-config.js';
import { getProxyById, getDecryptedProxyCredentials, testAndSaveProxyStatus } from '../services/proxy-service.js';
import { resolveDirectPublicGeoLocation } from '../services/proxy-test-service.js';
import { getExtensions } from '../services/extension-service.js';
import { createProxyTunnel, createSocks5Relay, type ProxyTunnelHandle } from '../proxy-tunnel.js';
import { injectNativeStealthPreferences } from '../stealth-native-preferences.js';
import { resolveMultiCoreExecutablePath } from '../services/multi-core-resolver.js';
import { buildVideoCaptureFlags } from '../services/video-capture-service.js';
import {
  log,
  debugLog,
  isRealHardwareFingerprintMode,
  applyStrictWebrtcArgs,
  synchronizeBrowserSettingsToBinaryVersion,
  type TimezoneMismatchWarning,
  type LaunchedProcessInfo,
} from './launcher-shared.js';
import {
  cleanupStaleLocks,
  hasExistingSession,
  prepareSessionPersistence,
  writeChromeProxyPreferences,
  resolveProxyRelayPlan,
  resolveProxyUdpLaunchDecision,
  applyQuicLaunchArg,
  buildProxyLaunchArgs,
  buildSanitizedLaunchArgs,
} from './chromium-args-builder.js';
import {
  allocateEphemeralDebugPort,
  readAllowCdpDebugPortSettingSafe,
  attachCdpEmulationController,
} from './cdp-attach-helper.js';
import {
  ensureProfileStealthExtension,
  resolveCdpUserAgentOverride,
  resolveStealthScriptPayload,
} from './extension-loader.js';
import { launchCamoufoxProfile } from './camoufox-launcher.js';
import { stageWidevineCdmIfMissing } from '../widevine-stager.js';

/**
 * Safely reads primary host display dimensions inside Electron, returning `null`
 * in standalone Node / headless environments so desktop clamping skips cleanly.
 */
export function resolveHostPrimaryDisplayBounds(): HostDisplayBounds | null {
  try {
    const primary = electronScreen?.getPrimaryDisplay?.();
    const width = Number(primary?.size?.width || 0);
    const height = Number(primary?.size?.height || 0);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return null;
    }
    const workAreaWidth = Number(primary?.workAreaSize?.width || 0) || width;
    const workAreaHeight = Number(primary?.workAreaSize?.height || 0) || height;
    const scaleFactor = Number(primary?.scaleFactor || 1) || 1;
    return {
      width,
      height,
      workAreaWidth,
      workAreaHeight,
      scaleFactor,
    };
  } catch {
    return null;
  }
}

/**
 * Launches an isolated browser instance with full error handling and step-by-step logging.
 */
export async function launchBrowser(
  profile: Profile,
  launchOptions?: { mode?: 'normal' | 'automation'; allowCdpDebugPort?: boolean; enableSyncExtension?: boolean }
): Promise<LaunchedProcessInfo> {
  debugLog(`=======================================================`);
  debugLog(`[Launcher] Starting launch sequence for profile: "${profile.name}" (ID: ${profile.id})`);

  let proxyTunnel: ProxyTunnelHandle | undefined;

  // Dedicated isolated Camoufox launch branch
  if (profile.settings?.browser?.engine === 'camoufox') {
    return await launchCamoufoxProfile(profile, launchOptions);
  }

  try {
    // -------------------------------------------------------------
    // Step 1: Resolve Browser Executable Path (Multi-Core Resolution & Managed Engine)
    // -------------------------------------------------------------
    const multiCore = resolveMultiCoreExecutablePath(
      profile.settings?.browser?.userAgent,
      profile.customExecutablePath || profile.settings?.browser?.customExecutablePath,
      profile.settings?.browser?.engine
    );
    let executablePath: string = multiCore.executablePath;

    // Safeguard: Never spawn 3rd-party proprietary GoLogin Orbita binary which aborts with exit code 403
    if (executablePath?.toLowerCase().includes('.gologin')) {
      debugLog(
        `[Launcher Step 1/7 WARNING] Blocked proprietary GoLogin binary "${executablePath}". Switching to authoritative MAHI engine.`
      );
      executablePath = getBundledEngineExecutablePath() || getProductionChromiumExecutablePath();
    }

    debugLog(
      `[Launcher Step 1/7] Engine resolved via multi-core matcher (${multiCore.coreType}, matched=${multiCore.isExactVersionMatch}): "${executablePath}"`
    );

    if (!fs.existsSync(executablePath)) {
      if (CURRENT_ENGINE_DISTRIBUTION === 'CHROMIUM_PRODUCTION' && isProductionChromiumInstalled()) {
        executablePath = getProductionChromiumExecutablePath();
      } else if (isManagedEngineInstalled()) {
        executablePath = getManagedEngineExecutablePath();
      } else {
        const candidatePath = getProductionChromiumExecutablePath();
        if (fs.existsSync(candidatePath)) {
          executablePath = candidatePath;
        } else {
          const bundledCandidate = getBundledEngineExecutablePath();
          if (bundledCandidate && fs.existsSync(bundledCandidate)) {
            executablePath = bundledCandidate;
          }
        }
      }
    }

    // -------------------------------------------------------------
    // Step 2: Validate Executable Existence & Access
    // -------------------------------------------------------------
    debugLog(`[Launcher Step 2/7] Verifying browser executable existence...`);
    if (!executablePath || !fs.existsSync(executablePath)) {
      const errMsg = `Browser executable not found at: "${executablePath || 'undefined'}". Please run Engine Repair in Settings or reinstall MAHI Browser.`;
      debugLog(`[Launcher Step 2/7 ERROR] ${errMsg}`);
      throw new Error(errMsg);
    }
    debugLog(`[Launcher Step 2/7] Executable verified successfully.`);
    const resolvedBinaryVersion = resolveChromiumBinaryVersion(executablePath);
    debugLog(`[Launcher Step 2/7] Resolved Chromium binary version: ${resolvedBinaryVersion}`);

    // -------------------------------------------------------------
    // Step 3: Prepare Storage Directory & Session Persistence
    // -------------------------------------------------------------
    const storageDir = path.resolve(profile.storagePath);
    debugLog(`[Launcher Step 3/7] Preparing profile storage directory: "${storageDir}"...`);
    if (!fs.existsSync(storageDir)) {
      fs.mkdirSync(storageDir, { recursive: true });
      debugLog(`[Launcher Step 3/7] Created new storage directory.`);
    } else {
      debugLog(`[Launcher Step 3/7] Storage directory exists. Cleaning stale locks from previous sessions...`);
      cleanupStaleLocks(storageDir);
    }

    const widevineStage = await stageWidevineCdmIfMissing({
      executablePath,
      storageDir,
      chromeVersion: resolvedBinaryVersion,
      allowRemoteDownload: process.env.NODE_ENV !== 'test' && !process.env.VITEST,
    });
    if (widevineStage.status === 'staged') {
      debugLog(
        `[Launcher Step 3/7] Widevine CDM v${widevineStage.version} staged (${widevineStage.targetScope}) -> "${widevineStage.targetPath}".`
      );
    } else if (widevineStage.status === 'already_staged') {
      debugLog(`[Launcher Step 3/7] Widevine CDM v${widevineStage.version} ready (${widevineStage.targetScope}).`);
    }

    prepareSessionPersistence(
      storageDir,
      profile.name,
      profile.settings?.browser?.startupUrl,
      profile.settings?.browser?.bookmarks,
      {
        restoreSessionOnStartup: profile.settings?.browser?.restoreSessionOnStartup,
        startupUrls: profile.settings?.browser?.startupUrls,
        imagesEnabled: profile.settings?.browser?.imagesEnabled,
        googleServicesEnabled: profile.settings?.browser?.googleServicesEnabled,
        storage: profile.settings?.storage,
        dnsServer: profile.settings?.network?.dnsServer,
      }
    );
    const isExistingSession = hasExistingSession(storageDir);
    debugLog(`[Launcher Step 3/7] Session Persistence: Existing session detected = ${isExistingSession}`);

    // -------------------------------------------------------------
    // Step 4: Resolve Runtime Geo-Synced Locale (No Stored Mutation) & Build Args
    // -------------------------------------------------------------
    const effectiveSettings = JSON.parse(JSON.stringify(profile.settings || {}));
    if (synchronizeBrowserSettingsToBinaryVersion(effectiveSettings, resolvedBinaryVersion)) {
      debugLog(
        `[Launcher Step 4/7] Synchronized runtime UA/ClientHints to binary Chromium ${resolvedBinaryVersion}.`
      );
    }

    const rawConfiguredTz =
      typeof effectiveSettings?.locale?.timezone === 'string'
        ? effectiveSettings.locale.timezone.trim()
        : '';
    const wantsAutoSync =
      effectiveSettings?.locale?.autoSyncFromIp === true ||
      rawConfiguredTz.toLowerCase() === 'auto' ||
      (rawConfiguredTz.length === 0 && effectiveSettings?.locale?.autoSyncFromIp !== false);

    const cachedProxy =
      !effectiveSettings?.network?.directConnection && effectiveSettings?.network?.proxyId
        ? getProxyById(effectiveSettings.network.proxyId)
        : null;
    const cachedCredentials = cachedProxy ? getDecryptedProxyCredentials(cachedProxy.id) : null;
    let cachedHealthResult: {
      success: boolean;
      ip?: string;
      countryCode?: string;
      timezone?: string;
      latencyMs?: number;
      udpReach?: ProxyUdpReachability;
      errorMessage?: string;
    } | null = null;
    let timezoneMismatchWarning: TimezoneMismatchWarning | undefined;

    if (cachedProxy) {
      try {
        debugLog(`[Launcher Step 4/7] Running proxy geo lookup for ${cachedProxy.host}:${cachedProxy.port}...`);
        cachedHealthResult = await testAndSaveProxyStatus(cachedProxy.id);
      } catch (geoErr: unknown) {
        debugLog(
          `[Launcher Step 4/7 WARNING] Proxy geo lookup failed: ${geoErr instanceof Error ? geoErr.message : String(geoErr)}`
        );
      }

      const geoCountry = cachedHealthResult?.countryCode || cachedProxy.countryRegion;
      const geoTimezone = cachedHealthResult?.timezone || cachedProxy.timezone;
      const derivedLocale = deriveLocaleFromGeo({ countryCode: geoCountry, timezone: geoTimezone });

      if (wantsAutoSync && derivedLocale) {
        effectiveSettings.locale = effectiveSettings.locale || {};
        effectiveSettings.locale.timezone = derivedLocale.timezone;
        effectiveSettings.locale.language = derivedLocale.language;
        effectiveSettings.locale.languagesList = derivedLocale.languagesList;
        debugLog(
          `[Launcher Step 4/7] Geo Locale Auto-Sync applied runtime timezone=${derivedLocale.timezone}, language=${derivedLocale.language} (stored JSON untouched).`
        );
        try {
          logActivity(
            'PROFILE',
            'INFO',
            'Geo Locale Auto-Sync',
            `Runtime locale synced to ${derivedLocale.timezone} (${derivedLocale.language}) for "${profile.name}".`,
            profile.id
          );
        } catch (auditErr) {
          log.debug('Skipped Geo Locale Auto-Sync audit write', {
            profileId: profile.id,
            err: auditErr instanceof Error ? auditErr.message : String(auditErr),
          });
        }
      } else if (rawConfiguredTz.toLowerCase() === 'auto' || !rawConfiguredTz) {
        effectiveSettings.locale = effectiveSettings.locale || {};
        effectiveSettings.locale.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      } else if (
        derivedLocale?.timezone &&
        effectiveSettings?.locale?.timezone &&
        derivedLocale.timezone !== effectiveSettings.locale.timezone
      ) {
        timezoneMismatchWarning = {
          profileId: profile.id,
          profileName: profile.name,
          profileTimezone: effectiveSettings.locale.timezone,
          proxyTimezone: derivedLocale.timezone,
          suggestedLanguage: derivedLocale.language,
          suggestedLanguagesList: derivedLocale.languagesList,
        };
        debugLog(
          `[Launcher Step 4/7 WARNING] Timezone mismatch for "${profile.name}": profile=${effectiveSettings.locale.timezone}, proxy=${derivedLocale.timezone}`
        );
        try {
          const wins = BrowserWindow?.getAllWindows?.() || [];
          for (const win of wins) {
            if (!win.isDestroyed()) {
              win.webContents.send('profile:timezoneMismatch', timezoneMismatchWarning);
            }
          }
        } catch (ipcErr) {
          log.debug('Skipped timezoneMismatch IPC notification', {
            profileId: profile.id,
            err: ipcErr instanceof Error ? ipcErr.message : String(ipcErr),
          });
        }
      }
    } else if (wantsAutoSync) {
      try {
        const directGeo = await resolveDirectPublicGeoLocation();
        const derivedDirectLocale = deriveLocaleFromGeo({
          countryCode: directGeo?.countryCode,
          timezone: directGeo?.timezone,
        });
        effectiveSettings.locale = effectiveSettings.locale || {};
        if (derivedDirectLocale) {
          effectiveSettings.locale.timezone = derivedDirectLocale.timezone;
          effectiveSettings.locale.language = derivedDirectLocale.language;
          effectiveSettings.locale.languagesList = derivedDirectLocale.languagesList;
          debugLog(
            `[Launcher Step 4/7] Direct IP Geo Locale Auto-Sync applied runtime timezone=${derivedDirectLocale.timezone}, language=${derivedDirectLocale.language} (stored JSON untouched).`
          );
        } else if (!rawConfiguredTz || rawConfiguredTz.toLowerCase() === 'auto') {
          effectiveSettings.locale.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
          debugLog(
            `[Launcher Step 4/7] Direct GeoIP unavailable; resolved local OS timezone=${effectiveSettings.locale.timezone}.`
          );
        }
      } catch (directGeoErr: unknown) {
        effectiveSettings.locale = effectiveSettings.locale || {};
        if (!rawConfiguredTz || rawConfiguredTz.toLowerCase() === 'auto') {
          effectiveSettings.locale.timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
        }
        debugLog(
          `[Launcher Step 4/7 WARNING] Direct GeoIP sync skipped: ${directGeoErr instanceof Error ? directGeoErr.message : String(directGeoErr)}`
        );
      }
    }

    const settings = effectiveSettings;
    const hostDisplay = resolveHostPrimaryDisplayBounds();
    const screenClamp = clampDesktopScreenToHostDisplay(settings, hostDisplay);
    if (screenClamp.clamped) {
      debugLog(
        `[Launcher Step 4/7] Host-monitor clamped desktop screen ${screenClamp.originalWidth}x${screenClamp.originalHeight} -> ${screenClamp.clampedWidth}x${screenClamp.clampedHeight}.`
      );
    }

    // 100% Native C++ Stealth: Inject verified Orbita schema into Default/Preferences (Zero extension footprint)
    injectNativeStealthPreferences(storageDir, profile, settings, cachedHealthResult?.ip, {
      dnsServer: settings?.network?.dnsServer,
    });

    const exposeCdpPort =
      launchOptions?.mode === 'automation' ||
      Boolean(launchOptions?.allowCdpDebugPort ?? readAllowCdpDebugPortSettingSafe());
    const debugPort = exposeCdpPort ? await allocateEphemeralDebugPort() : 0;

    const targetTz =
      typeof settings?.locale?.timezone === 'string' &&
      settings.locale.timezone.trim().length > 0 &&
      settings.locale.timezone.trim().toLowerCase() !== 'auto'
        ? settings.locale.timezone.trim()
        : '';
    const targetLocale =
      (Array.isArray(settings?.locale?.languagesList) && settings.locale.languagesList.length > 0
        ? settings.locale.languagesList[0]
        : settings?.locale?.language) || '';
    const cdpUaOverride = resolveCdpUserAgentOverride(profile.id, profile.name, settings, resolvedBinaryVersion);

    // Extensionless Clean Chrome Mode by default:
    // Load mahi_title_extension ONLY when explicitly requested (enableSystemExtensions === true,
    // showProfileBadge === true), or required by legacy SSE Synchronizer / warmer queue.
    // Otherwise inject stealth cleanly over CDP Page.addScriptToEvaluateOnNewDocument with zero toolbar popup.
    const isNativeStealth = hasNativeStealthEngine(executablePath);
    const hasWarmerQueue = fs.existsSync(path.join(storageDir, 'mahi_warmer_queue.json'));
    const showBadge = Boolean((settings?.browser as { showProfileBadge?: boolean } | undefined)?.showProfileBadge);
    const wantsLegacySystemExt =
      settings?.browser?.enableSystemExtensions !== false &&
      (settings?.browser?.enableSystemExtensions === true ||
        showBadge ||
        Boolean(launchOptions?.enableSyncExtension) ||
        hasWarmerQueue);
    const titleExtDir = wantsLegacySystemExt
      ? ensureProfileStealthExtension(storageDir, profile.id, profile.name, settings, {
          nativeStealthActive: isNativeStealth,
          binaryVersion: resolvedBinaryVersion,
          omitAction: !showBadge,
          ...(debugPort > 0 ? { debugPort } : {}),
        })
      : null;

    const cdpStealthScript =
      !titleExtDir && !isNativeStealth
        ? resolveStealthScriptPayload(
            profile.id,
            profile.name,
            settings,
            debugPort > 0 ? debugPort : undefined,
            resolvedBinaryVersion
          )
        : '';
    const useRemotePipe = !exposeCdpPort && settings?.browser?.engine !== 'camoufox';

    // Gather user-enabled extensions (unless browser.enableExtensions === false)
    let profileExtensionPaths: string[] = [];
    if (settings?.browser?.enableExtensions !== false) {
      try {
        const exts = getExtensions(profile.id);
        profileExtensionPaths = exts
          .filter((e) => e.enabled && e.sourcePath && fs.existsSync(e.sourcePath))
          .map((e) => e.sourcePath);
        debugLog(
          `[Launcher Step 4/7] Found ${profileExtensionPaths.length} enabled extensions for profile "${profile.name}".`
        );
      } catch (extErr: unknown) {
        debugLog(
          `[Launcher Step 4/7 WARNING] Failed to load profile extensions: ${extErr instanceof Error ? extErr.message : String(extErr)}`
        );
      }
    } else {
      debugLog(`[Launcher Step 4/7] User extensions disabled by profile setting (enableExtensions=false).`);
    }

    const allExtensionPaths = [titleExtDir, ...profileExtensionPaths];
    const validExtensionPaths = Array.from(
      new Set(
        allExtensionPaths
          .filter((p): p is string => Boolean(p && typeof p === 'string'))
          .map((p) => path.resolve(p.trim()).replace(/[/\\]+$/, ''))
          .filter((p) => fs.existsSync(p))
      )
    );
    const loadExtensionsArg = validExtensionPaths.join(',');

    const args = buildSanitizedLaunchArgs({
      storageDir,
      debugPort: debugPort > 0 ? debugPort : undefined,
      useRemoteDebuggingPipe: useRemotePipe,
      loadExtensionsArg,
      settings,
      mode: launchOptions?.mode || 'normal',
      isNativeStealth,
      allowCdpDebugPort: exposeCdpPort,
      hostDisplay,
    });

    // Virtual Video Capture Injection (KYC Facial Verification Bypass)
    const videoCapture = buildVideoCaptureFlags(settings?.fakeVideoCapture);
    if (videoCapture.isValid && videoCapture.flags.length > 0) {
      args.push(...videoCapture.flags);
      debugLog(`[Launcher Step 4/7] Injected virtual camera stream from: ${videoCapture.resolvedPath}`);
    }

    // Native Font Masking Flags (GoLogin Parity — skipped in Native Hardware 'real' mode)
    if (
      !isRealHardwareFingerprintMode(settings) &&
      settings?.fingerprint?.fonts &&
      Array.isArray(settings.fingerprint.fonts) &&
      settings.fingerprint.fonts.length > 0
    ) {
      args.push('--font-masking-mode=1');
      args.push(`--font-masking-list=${settings.fingerprint.fonts.join(';')}`);
      debugLog(`[Launcher Step 4/7] Configured font masking list (${settings.fingerprint.fonts.length} fonts).`);
    }

    // Native C++ CDP Execution Isolation (rebrowser-patches parity - strictly for native stealth cores)
    if (isNativeStealth) {
      if (!args.includes('--mahi-cdp-isolated')) {
        args.push('--mahi-cdp-isolated');
      }
      debugLog(`[Launcher Step 4/7] Configured native CDP execution isolation (--mahi-cdp-isolated).`);
    }

    debugLog(`[Launcher Step 4/7] Built ${args.length} sanitized production launch arguments.`);

    // -------------------------------------------------------------
    // Step 5: Network & Proxy Configuration (Step 15 Direct Network Contract)
    // -------------------------------------------------------------
    debugLog(`[Launcher Step 5/7] Configuring network and proxy settings...`);
    if (!settings?.network?.directConnection && settings?.network?.proxyId) {
      const proxy = cachedProxy || getProxyById(settings.network.proxyId);
      if (proxy) {
        const credentials = cachedCredentials ?? getDecryptedProxyCredentials(proxy.id);
        const relayPlan = resolveProxyRelayPlan({
          protocol: proxy.protocol,
          host: proxy.host,
          port: proxy.port,
          username: credentials?.username,
          password: credentials?.password,
        });

        let effectiveProxyServer: string | undefined;
        if (relayPlan && relayPlan.relayKind !== 'direct') {
          if (cachedHealthResult?.success) {
            debugLog(
              `[Launcher Step 5/7] Proxy healthy (cached check). Actual IP: ${cachedHealthResult.ip || 'unknown'} | Country: ${cachedHealthResult.countryCode || 'unknown'} | Latency: ${cachedHealthResult.latencyMs}ms`
            );
          } else if (cachedHealthResult && !cachedHealthResult.success) {
            debugLog(
              `[Launcher Step 5/7 WARNING] Proxy health check failed: ${cachedHealthResult.errorMessage || 'Unknown error'}. Attempting tunnel anyway...`
            );
          }

          if (relayPlan.relayKind === 'socks5-relay') {
            proxyTunnel = await createSocks5Relay({
              upstreamHost: relayPlan.host,
              upstreamPort: relayPlan.port,
              upstreamProtocol: relayPlan.protocol,
              username: credentials?.username,
              password: credentials?.password,
              profileId: profile.id,
            });
            effectiveProxyServer = `socks5://127.0.0.1:${proxyTunnel.port}`;
            debugLog(
              `[Launcher Step 5/7] Local SOCKS5 Relay ready: ${effectiveProxyServer} -> ${relayPlan.protocol}://${relayPlan.host}:${relayPlan.port}`
            );
          } else {
            proxyTunnel = await createProxyTunnel({
              upstreamHost: relayPlan.host,
              upstreamPort: relayPlan.port,
              upstreamProtocol: relayPlan.protocol,
              username: credentials?.username,
              password: credentials?.password,
              profileId: profile.id,
            });
            effectiveProxyServer = `http://127.0.0.1:${proxyTunnel.port}`;
            debugLog(
              `[Launcher Step 5/7] Local HTTP Proxy Tunnel ready: ${effectiveProxyServer} -> ${relayPlan.protocol}://${relayPlan.host}:${relayPlan.port}`
            );
          }
        } else if (relayPlan) {
          const formattedHost =
            relayPlan.host.includes(':') && !relayPlan.host.startsWith('[') ? `[${relayPlan.host}]` : relayPlan.host;
          effectiveProxyServer = `${relayPlan.protocol}://${formattedHost}:${relayPlan.port}`;
          debugLog(`[Launcher Step 5/7] Direct Proxy Server: ${effectiveProxyServer}`);
        } else {
          debugLog(
            `[Launcher Step 5/7 WARNING] Proxy ${proxy.id} has invalid host/port configuration, enforcing direct connection.`
          );
        }

        if (effectiveProxyServer) {
          writeChromeProxyPreferences(storageDir, {
            mode: 'fixed_servers',
            server: effectiveProxyServer,
            bypassList: '<-loopback>',
          });
          args.push(...buildProxyLaunchArgs(effectiveProxyServer, '<-loopback>'));
        } else {
          writeChromeProxyPreferences(storageDir, { mode: 'direct' });
          args.push('--no-proxy-server');
        }

        const hasExplicitQuicCustomFlag =
          Array.isArray(effectiveSettings?.browser?.additionalArgs) &&
          effectiveSettings.browser.additionalArgs.some(
            (flag: string) => flag === '--enable-quic' || flag === '--disable-quic'
          );
        const udpDecision = resolveProxyUdpLaunchDecision({
          settings: effectiveSettings,
          hasProxy: Boolean(effectiveProxyServer),
          relayKind: relayPlan?.relayKind ?? 'direct',
          udpReach: cachedHealthResult?.udpReach,
        });
        if (!hasExplicitQuicCustomFlag && udpDecision.quicArg) {
          applyQuicLaunchArg(args, udpDecision.quicArg);
        }
        if (udpDecision.webrtcPolicy !== 'allow_all') {
          applyStrictWebrtcArgs(args, udpDecision.webrtcPolicy);
        }
        debugLog(
          `[Launcher Step 5/7] UDP/QUIC Policy: quic=${udpDecision.quicArg || 'default'}, webrtc=${udpDecision.webrtcPolicy} (${udpDecision.reason})`
        );
      } else {
        debugLog(
          `[Launcher Step 5/7] Proxy ID ${settings.network.proxyId} not found in database, enforcing direct connection.`
        );
        writeChromeProxyPreferences(storageDir, { mode: 'direct' });
        args.push('--no-proxy-server');
      }
    } else {
      // Step 15 Direct Network Contract: Profile with NO proxy must strictly enforce direct connection without WPAD
      writeChromeProxyPreferences(storageDir, { mode: 'direct' });
      args.push('--no-proxy-server');
      debugLog(`[Launcher Step 5/7] Direct connection contract enforced (--no-proxy-server).`);
    }

    // Startup URL(s) or Warmer Queue URLs
    const qFile = path.join(storageDir, 'mahi_warmer_queue.json');
    if (fs.existsSync(qFile)) {
      try {
        const qData = JSON.parse(fs.readFileSync(qFile, 'utf8'));
        if (Array.isArray(qData.sites) && qData.sites.length > 0) {
          for (const sUrl of qData.sites) {
            args.push(sUrl);
          }
          debugLog(`[Launcher Step 5/7] Warming sequence active — opening ${qData.sites.length} authoritative tabs`);
        }
      } catch (qErr) {
        log.warn('Failed parsing mahi_warmer_queue.json', {
          qFile,
          err: qErr instanceof Error ? qErr.message : String(qErr),
        });
      }
    } else {
      const configuredStartupUrls = normalizeCustomStartupUrls(
        settings?.browser?.startupUrl,
        settings?.browser?.startupUrls
      );
      if (configuredStartupUrls.length > 0) {
        for (const sUrl of configuredStartupUrls) {
          args.push(sUrl);
        }
        debugLog(`[Launcher Step 5/7] Opening ${configuredStartupUrls.length} configured startup URL(s)`);
      } else {
        debugLog('[Launcher Step 5/7] Opening native New Tab Page / restored session (zero about:blank args)');
      }
    }

    // -------------------------------------------------------------
    // Step 6: Spawn Browser Process
    // -------------------------------------------------------------
    debugLog(`[Launcher Step 6/7] Spawning browser executable: ${executablePath}`);
    debugLog(`[Launcher Step 6/7] Target: ${executablePath} | Args count: ${args.length}`);

    // Clean execution environment: Suppress Chromium API keys missing banner, propagate CDP isolation, and set POSIX/V8 TZ
    const browserEnv: Record<string, string | undefined> = {
      ...process.env,
      GOOGLE_API_KEY: 'no',
      GOOGLE_DEFAULT_CLIENT_ID: 'no',
      GOOGLE_DEFAULT_CLIENT_SECRET: 'no',
      ...(targetTz ? { TZ: targetTz } : {}),
      ...(isNativeStealth || args.includes('--mahi-cdp-isolated') ? { MAHI_CDP_ISOLATED: '1' } : {}),
    };

    const child = spawn(executablePath, args, {
      detached: true,
      windowsHide: false,
      stdio: useRemotePipe ? ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] : 'ignore',
      env: browserEnv,
    });

    if (!child.pid) {
      if (proxyTunnel) proxyTunnel.close();
      throw new Error(`Failed to spawn browser process — no PID returned from OS.`);
    }

    debugLog(`[Launcher Step 6/7] Process spawned successfully with PID: ${child.pid}`);

    if (process.env.MAHI_TZ_DEBUG === '1') {
      debugLog(`[TZ DEBUG] env TZ = ${browserEnv.TZ}`);
      debugLog(`[TZ DEBUG] --tz arg present = ${args.some((a) => a.startsWith('--tz='))}`);
      debugLog(
        `[TZ DEBUG] args = ${args.filter((a) => a.startsWith('--tz=') || a.startsWith('--lang=') || a.startsWith('--user-agent=')).join(' | ')}`
      );
    }

    if ((exposeCdpPort && debugPort > 0) || useRemotePipe) {
      const isMobileProfile = Boolean(
        cdpUaOverride?.userAgentMetadata?.mobile ||
          settings?.mobile?.enable ||
          (typeof settings?.browser?.userAgent === 'string' &&
            (settings.browser.userAgent.includes('Android') || settings.browser.userAgent.includes('Mobile')))
      );
      const maxTouchPoints =
        typeof settings?.fingerprint?.maxTouchPoints === 'number' && settings.fingerprint.maxTouchPoints > 0
          ? settings.fingerprint.maxTouchPoints
          : 5;
      const ok = await attachCdpEmulationController({
        profileId: profile.id,
        child,
        ...(exposeCdpPort && debugPort > 0 ? { debugPort } : {}),
        tz: targetTz,
        locale: targetLocale || 'en-US',
        ...(cdpUaOverride ? { userAgentOverride: cdpUaOverride } : {}),
        ...(isMobileProfile ? { touchEmulation: { enabled: true, maxTouchPoints } } : {}),
        ...(cdpStealthScript ? { stealthScript: cdpStealthScript } : {}),
      }).catch(() => false);
      if (!ok) {
        debugLog('[Launcher] Persistent CDP emulation attach skipped — native prefs/JS fallback remains active');
      }
    }

    // -------------------------------------------------------------
    // Step 7: Unref & Return Process Information
    // -------------------------------------------------------------
    try {
      child.unref();
    } catch (unrefErr) {
      debugLog(`[Launcher Step 7/7] Note: child.unref() threw: ${unrefErr}`);
    }

    debugLog(`[Launcher] Launch sequence completed successfully for "${profile.name}" (PID: ${child.pid}).`);
    debugLog(`=======================================================`);

    return {
      process: child,
      pid: child.pid,
      profileId: profile.id,
      startedAt: new Date().toISOString(),
      executablePath,
      storageDir,
      proxyTunnel,
      ...(exposeCdpPort && debugPort > 0 ? { debugPort } : {}),
      ...(timezoneMismatchWarning ? { timezoneMismatch: timezoneMismatchWarning } : {}),
    };
  } catch (err: unknown) {
    if (proxyTunnel) {
      try {
        proxyTunnel.close();
      } catch (tunnelErr) {
        log.debug('Error closing proxy tunnel during launch failure cleanup', {
          profileId: profile.id,
          err: tunnelErr instanceof Error ? tunnelErr.message : String(tunnelErr),
        });
      }
    }
    const errorMsg = err instanceof Error ? err.message : String(err);
    debugLog(`[Launcher CRITICAL ERROR] Failed to launch profile "${profile.name}": ${errorMsg}`);
    debugLog(`=======================================================`);
    throw err instanceof Error ? err : new Error(errorMsg);
  }
}
