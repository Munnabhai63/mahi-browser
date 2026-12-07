export {
  fnv1a32,
  createMulberry32,
  deriveProfileStealthSeed,
  resolveEffectiveWebrtcPolicy,
  type TimezoneMismatchWarning,
  type LaunchedProcessInfo,
} from './launcher/launcher-shared.js';

export {
  cleanupStaleLocks,
  hasExistingSession,
  prepareCleanProfilePreferences,
  prepareSessionPersistence,
  writeChromeProxyPreferences,
  resolveDnsOverHttpsTemplate,
  sanitizeProxyServerForChrome,
  resolveProxyRelayPlan,
  resolveProxyUdpLaunchDecision,
  applyQuicLaunchArg,
  buildProxyLaunchArgs,
  buildProxyHostResolverRule,
  markCleanExit,
  type ProxyProtocolNormalized,
  type ProxyRelayPlan,
  type ProxyUdpLaunchDecision,
  type PrepareCleanProfileOptions,
  type SanitizedLaunchArgsOptions,
  buildSanitizedLaunchArgs,
} from './launcher/chromium-args-builder.js';

export {
  getProfileDebugPort,
  allocateEphemeralDebugPort,
  getActiveCdpBridge,
  closeBrowserViaCdp,
  type ActiveCdpBridge,
  type CdpTargetSummary,
} from './launcher/cdp-attach-helper.js';

export {
  ensureProfileStealthExtension,
  ensureProfileTitleExtension,
  resolveStealthScriptPayload,
} from './launcher/extension-loader.js';

export {
  STARTER_BOOKMARKS_BAR,
  STARTER_NTP_CUSTOM_LINKS,
  buildStarterBookmarksDocument,
  buildCustomBookmarksDocument,
  hasExistingBookmarksFileWithEntries,
} from './launcher/starter-profile-presets.js';

export { launchCamoufoxProfile } from './launcher/camoufox-launcher.js';

export { launchBrowser } from './launcher/launch-orchestrator.js';
