import type { PartialProfileSettings, ProfileSettings } from '../types/profile.js';

/**
 * Pure, 100% browser-safe statistical fingerprint coherence validation & normalization.
 * ZERO Node.js imports (no node:fs, node:path, node:crypto, etc.) so this module can safely
 * run in both Node.js (main/backend) and browser environments (Electron renderer with nodeIntegration: false).
 */

/**
 * Generates a stable, deterministic numeric hash from a profile string seed.
 * Ensures that the mathematical noise injected into Canvas, WebGL, and AudioContext
 * is PERSISTENT across sessions (solving the statistical variance detection flaw).
 */
export function getDeterministicSeed(seedStr: string): number {
  let hash = 0;
  for (let i = 0; i < seedStr.length; i++) {
    hash = (hash << 5) - hash + seedStr.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash) || 12345;
}

export interface GreaseBrandTriplet {
  greaseBrand: string;
  greaseVersion: string;
}

const GREASE_CANDIDATES: ReadonlyArray<GreaseBrandTriplet> = [
  { greaseBrand: 'Not/A)Brand', greaseVersion: '8' },
  { greaseBrand: 'Not/A)Brand', greaseVersion: '24' },
  { greaseBrand: 'Not A;Brand', greaseVersion: '99' },
  { greaseBrand: 'Not A;Brand', greaseVersion: '24' },
  { greaseBrand: 'Not.A/Brand', greaseVersion: '8' },
  { greaseBrand: 'Not.A/Brand', greaseVersion: '99' },
  { greaseBrand: 'Not)A;Brand', greaseVersion: '99' },
];

/**
 * Deterministically selects a realistic Chrome GREASE brand/version from profile seed.
 */
export function getDeterministicGreaseTriplet(seedInput: string | number): GreaseBrandTriplet {
  const seed = typeof seedInput === 'number' ? Math.abs(seedInput) : getDeterministicSeed(String(seedInput || 'default'));
  const idx = seed % GREASE_CANDIDATES.length;
  return GREASE_CANDIDATES[idx];
}

export interface WebglDeterministicLimits {
  maxTextureSize: number;
  maxRenderbufferSize: number;
  maxVertexUniformVectors: number;
  maxVaryingVectors: number;
  maxVertexAttribs: number;
}

/**
 * Deterministically picks realistic WebGL parameter limits per profile seed and device tier.
 */
export function getDeterministicWebglLimits(
  seedInput: string | number,
  isMobile: boolean
): WebglDeterministicLimits {
  const seed = typeof seedInput === 'number' ? Math.abs(seedInput) : getDeterministicSeed(String(seedInput || 'default'));
  if (!isMobile) {
    // Desktop ANGLE Direct3D11 hardware capabilities must match vs_5_0 shader limits (maxVertexUniformVectors <= 4096)
    return {
      maxTextureSize: 16384,
      maxRenderbufferSize: 16384,
      maxVertexUniformVectors: 4096,
      maxVaryingVectors: 30,
      maxVertexAttribs: 16,
    };
  }
  const maxTextureSize = (seed & 1) === 0 ? 16384 : 8192;
  const maxRenderbufferSize = maxTextureSize;
  const maxVertexUniformVectors = ((seed >>> 2) & 1) === 0 ? 4096 : 1024;
  const maxVaryingVectors = ((seed >>> 3) & 1) === 0 ? 30 : 16;
  return {
    maxTextureSize,
    maxRenderbufferSize,
    maxVertexUniformVectors,
    maxVaryingVectors,
    maxVertexAttribs: 16,
  };
}

/**
 * Converts a numeric seed into a micro-jitter noise floating point value (e.g. 0.0000124)
 */
export function getNoiseValueFromSeed(seed: number, divisor = 1000000): number {
  return parseFloat(((seed % 999 + 1) / divisor).toFixed(7));
}

export interface WebGpuAdapterConfig {
  architecture?: string;
  vendor?: string;
  device?: string;
  description?: string;
}

export interface FingerprintCoherenceReport<T = ProfileSettings> {
  valid: boolean;
  normalizedSettings: T;
  warnings: string[];
}

interface CoherentMutableSettings {
  browser: {
    engine?: string;
    userAgent?: string;
    [key: string]: unknown;
  };
  fingerprint: {
    platform?: string;
    isM1?: boolean;
    architecture?: string;
    os?: string;
    webglVendor?: string;
    webglRenderer?: string;
    maxTouchPoints?: number;
    hardwareConcurrency?: number;
    deviceMemory?: number;
    fonts?: string[];
    clientHints?: {
      mobile?: boolean;
      platform?: string;
      platformVersion?: string;
      architecture?: string;
      model?: string;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  display: {
    screenWidth?: number;
    screenHeight?: number;
    deviceScaleFactor?: number;
    [key: string]: unknown;
  };
  locale: Record<string, unknown>;
  mobile?: {
    enable?: boolean;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

const MAC_ONLY_FONTS = new Set([
  'Apple Color Emoji', 'Apple SD Gothic Neo', 'Avenir', 'Avenir Next', 'Baskerville',
  'Chalkboard', 'Didot', 'Futura', 'Geneva', 'Gill Sans', 'Helvetica Neue',
  'Lucida Grande', 'Menlo', 'Monaco', 'Optima', 'SF Pro', 'PingFang SC',
]);

const WIN_ONLY_FONTS = new Set([
  'Segoe UI', 'Calibri', 'Cambria', 'Consolas', 'MS Gothic', 'MS PGothic',
  'MS Sans Serif', 'MS Serif', 'Palatino Linotype', 'Tahoma',
]);

/**
 * browserforge-style Statistical Cross-Signal Coherence Validator and Normalizer.
 * Detects and corrects contradictory fingerprint tuples across OS platform, GPU renderer,
 * WebGPU Dawn descriptors, touch points, screen resolution, and hardware capacity.
 */
export function validateAndNormalizeFingerprintCoherence<
  T extends PartialProfileSettings | ProfileSettings | null | undefined = ProfileSettings
>(settings: T): FingerprintCoherenceReport<T> {
  const warnings: string[] = [];
  const normalized = JSON.parse(JSON.stringify(settings || {})) as CoherentMutableSettings;

  normalized.browser = normalized.browser || {};
  normalized.fingerprint = normalized.fingerprint || {};
  normalized.display = normalized.display || {};
  normalized.locale = normalized.locale || {};

  let ua = String(normalized.browser.userAgent || '');
  const engine = normalized.browser.engine || 'chrome';

  // 0. Engine vs User-Agent Coherence
  if (engine === 'camoufox') {
    if (!ua.includes('Firefox') && !ua.includes('Gecko/')) {
      warnings.push(`Engine "camoufox" requires Firefox/Gecko User-Agent. Normalized from "${ua}".`);
      if (ua.includes('Android') || ua.includes('Mobile') || normalized.mobile?.enable) {
        normalized.browser.userAgent = 'Mozilla/5.0 (Android 14; Mobile; rv:135.0) Gecko/135.0 Firefox/135.0';
      } else if (ua.includes('Macintosh')) {
        normalized.browser.userAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:135.0) Gecko/20100101 Firefox/135.0';
      } else if (ua.includes('Linux') || ua.includes('X11')) {
        normalized.browser.userAgent = 'Mozilla/5.0 (X11; Linux x86_64; rv:135.0) Gecko/20100101 Firefox/135.0';
      } else {
        normalized.browser.userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:135.0) Gecko/20100101 Firefox/135.0';
      }
      ua = normalized.browser.userAgent;
    }
  } else if (ua.includes('Firefox') && !ua.includes('Chrome') && !ua.includes('AppleWebKit')) {
    warnings.push(`Chromium engine "${engine}" contradicts Firefox User-Agent. Normalized to Chromium User-Agent.`);
    if (ua.includes('Android') || ua.includes('Mobile') || normalized.mobile?.enable) {
      normalized.browser.userAgent = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36';
    } else if (ua.includes('Macintosh')) {
      normalized.browser.userAgent = engine === 'edge'
        ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36 Edg/138.0.0.0'
        : 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';
    } else if (ua.includes('Linux') || ua.includes('X11')) {
      normalized.browser.userAgent = engine === 'edge'
        ? 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36 Edg/138.0.0.0'
        : 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';
    } else if (engine === 'edge') {
      normalized.browser.userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36 Edg/138.0.0.0';
    } else {
      normalized.browser.userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';
    }
    ua = normalized.browser.userAgent;
  }

  const fp = normalized.fingerprint;
  const isMobile = Boolean(
    ua.includes('Android') ||
    ua.includes('Mobile') ||
    normalized.mobile?.enable
  );
  const isMac = !isMobile && ua.includes('Macintosh');
  const isLinux = !isMobile && !isMac && (ua.includes('Linux') || ua.includes('X11'));
  const isWindows = !isMobile && !isMac && !isLinux; // default desktop Windows

  // 1. OS & Platform Coherence
  if (isWindows) {
    if (fp.platform && fp.platform !== 'Win32') {
      warnings.push(`Platform "${fp.platform}" contradicts Windows User-Agent. Normalized to "Win32".`);
      fp.platform = 'Win32';
    }
    if (fp.isM1 || fp.architecture === 'arm64') {
      warnings.push('Apple Silicon / ARM64 flag contradicts Windows x86_64 User-Agent. Cleared isM1.');
      fp.isM1 = false;
      fp.architecture = 'x86_64';
    }
    if (fp.clientHints?.platformVersion) {
      const settledWin = settleClientHintPlatformVersion('windows', fp.clientHints.platformVersion);
      if (settledWin !== fp.clientHints.platformVersion) {
        warnings.push(`ClientHints platformVersion "${fp.clientHints.platformVersion}" is not a valid Windows Chrome API value. Settled to "${settledWin}".`);
        fp.clientHints.platformVersion = settledWin;
      }
    }
    if (fp.webglRenderer && (fp.webglRenderer.includes('Apple') || fp.webglRenderer.includes('Mali') || fp.webglRenderer.includes('Adreno'))) {
      warnings.push(`WebGL renderer "${fp.webglRenderer}" contradicts Windows platform. Normalized to Direct3D11 NVIDIA.`);
      fp.webglVendor = 'Google Inc. (NVIDIA)';
      fp.webglRenderer = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)';
    }
  } else if (isMac) {
    if (fp.platform && fp.platform !== 'MacIntel') {
      warnings.push(`Platform "${fp.platform}" contradicts macOS User-Agent. Normalized to "MacIntel".`);
      fp.platform = 'MacIntel';
    }
    if (fp.clientHints?.platformVersion) {
      const settledMac = settleClientHintPlatformVersion('macos', fp.clientHints.platformVersion, { webglRenderer: fp.webglRenderer });
      if (settledMac !== fp.clientHints.platformVersion) {
        warnings.push(`ClientHints platformVersion "${fp.clientHints.platformVersion}" adjusted for macOS Chrome / Apple Silicon coherence to "${settledMac}".`);
        fp.clientHints.platformVersion = settledMac;
      }
    }
    if (fp.webglRenderer && (fp.webglRenderer.includes('Direct3D') || fp.webglRenderer.includes('Mali') || fp.webglRenderer.includes('Adreno'))) {
      warnings.push(`WebGL renderer "${fp.webglRenderer}" contradicts macOS. Normalized to Apple Metal.`);
      fp.webglVendor = 'Google Inc. (Apple)';
      fp.webglRenderer = 'ANGLE (Apple, Apple M1, Metal)';
    }
  } else if (isLinux) {
    if (fp.platform && fp.platform !== 'Linux x86_64') {
      warnings.push(`Platform "${fp.platform}" contradicts Linux User-Agent. Normalized to "Linux x86_64".`);
      fp.platform = 'Linux x86_64';
    }
    if (fp.clientHints?.platformVersion && fp.clientHints.platformVersion === '6.5.0') {
      fp.clientHints.platformVersion = '';
    }
    if (fp.isM1 || fp.architecture === 'arm64') {
      warnings.push('Apple Silicon / ARM64 flag contradicts Linux x86_64 User-Agent. Cleared isM1.');
      fp.isM1 = false;
      fp.architecture = 'x86_64';
    }
    if (fp.webglRenderer && (fp.webglRenderer.includes('Direct3D') || fp.webglRenderer.includes('Apple') || fp.webglRenderer.includes('Mali') || fp.webglRenderer.includes('Adreno'))) {
      warnings.push(`WebGL renderer "${fp.webglRenderer}" contradicts Linux platform. Normalized to Mesa.`);
      fp.webglVendor = 'Google Inc. (Mesa)';
      fp.webglRenderer = 'ANGLE (Mesa, Mesa Intel(R) UHD Graphics 630 (CFL GT2), OpenGL 4.6)';
    }
  } else if (isMobile) {
    if (fp.platform && !fp.platform.includes('Linux') && !fp.platform.includes('Android') && !fp.platform.includes('arm')) {
      warnings.push(`Platform "${fp.platform}" contradicts Android/Mobile User-Agent. Normalized to "Linux armv8l".`);
      fp.platform = 'Linux armv8l';
    }
    if (fp.maxTouchPoints === 0 || fp.maxTouchPoints === undefined) {
      warnings.push('maxTouchPoints: 0 contradicts Mobile/Android User-Agent. Normalized to 5.');
      fp.maxTouchPoints = 5;
    }
    if (fp.webglRenderer && (fp.webglRenderer.includes('Direct3D') || fp.webglRenderer.includes('NVIDIA'))) {
      warnings.push(`Desktop WebGL renderer "${fp.webglRenderer}" contradicts Mobile User-Agent. Normalized to ARM Mali.`);
      fp.webglVendor = 'ARM';
      fp.webglRenderer = 'Mali-G710 MC10';
    }
    if (!normalized.mobile?.enable) {
      normalized.mobile = normalized.mobile || {};
      normalized.mobile.enable = true;
    }
    if (fp.os && fp.os !== 'android') {
      warnings.push(`Fingerprint OS "${fp.os}" contradicts Android/Mobile User-Agent. Normalized to "android".`);
      fp.os = 'android';
    }
    if (fp.clientHints && typeof fp.clientHints === 'object') {
      const ch = fp.clientHints;
      const androidMatch = ua.match(/Android\s+([0-9]+)(?:\.[0-9]+)?(?:;\s*([^;)]+))?/i);
      const expectedAndroidVer = `${androidMatch?.[1] || '14'}.0.0`;
      const rawModel = androidMatch?.[2]?.trim() || '';
      const expectedModel =
        rawModel && rawModel !== 'K' && rawModel.toLowerCase() !== 'mobile' ? rawModel : 'Pixel 8';

      if (ch.platform && ch.platform !== 'Android') {
        warnings.push(`ClientHints platform "${ch.platform}" contradicts Android User-Agent. Normalized to "Android".`);
        ch.platform = 'Android';
      }
      if (ch.mobile !== true) {
        warnings.push('ClientHints mobile flag must be true on Android/Mobile profiles.');
        ch.mobile = true;
      }
      if (ch.architecture && ch.architecture !== 'arm') {
        ch.architecture = 'arm';
      }
      if (ch.platformVersion === '6.5.0' || ch.platformVersion === '15.0.0' || ch.platformVersion === '14.5.0') {
        warnings.push(
          `ClientHints platformVersion "${ch.platformVersion}" contradicts Android OS. Normalized to "${expectedAndroidVer}".`
        );
        ch.platformVersion = expectedAndroidVer;
      }
      if (!ch.model) {
        ch.model = expectedModel;
      }
    }
  }

  // 2. Hardware Capacity Bounds (Prevent unrealistic synthetic values)
  const validConcurrency = [2, 4, 6, 8, 12, 16, 24, 32];
  if (fp.hardwareConcurrency && !validConcurrency.includes(fp.hardwareConcurrency)) {
    const currentConcurrency = fp.hardwareConcurrency;
    const closest = validConcurrency.reduce((prev: number, curr: number) =>
      Math.abs(curr - currentConcurrency) < Math.abs(prev - currentConcurrency) ? curr : prev
    );
    warnings.push(`hardwareConcurrency ${currentConcurrency} is an unnatural anomaly. Clamped to ${closest}.`);
    fp.hardwareConcurrency = closest;
  }

  const validDeviceMemory = [1, 2, 4, 8, 16, 32];
  if (fp.deviceMemory && !validDeviceMemory.includes(fp.deviceMemory)) {
    const currentMemory = fp.deviceMemory;
    const anomalyClamp = [1, 2, 4, 8, 16];
    const closest = anomalyClamp.reduce((prev: number, curr: number) =>
      Math.abs(curr - currentMemory) < Math.abs(prev - currentMemory) ? curr : prev
    );
    warnings.push(`deviceMemory ${currentMemory} is an unnatural anomaly. Clamped to ${closest}.`);
    fp.deviceMemory = closest;
  }

  // 3. Screen Dimensions vs Desktop/Mobile Coherence
  if (isMobile) {
    if (normalized.display.screenWidth && normalized.display.screenWidth >= 1200) {
      warnings.push(`Screen width ${normalized.display.screenWidth} contradicts Mobile device. Normalized to 412x915.`);
      normalized.display.screenWidth = 412;
      normalized.display.screenHeight = 915;
      normalized.display.deviceScaleFactor = 2.625;
    }
  } else {
    if (normalized.display.screenWidth && normalized.display.screenWidth < 800) {
      warnings.push(`Screen width ${normalized.display.screenWidth} is too small for desktop profile. Normalized to 1920x1080.`);
      normalized.display.screenWidth = 1920;
      normalized.display.screenHeight = 1080;
      normalized.display.deviceScaleFactor = 1;
    }
  }

  // 4. Font-List OS Coherence
  if (Array.isArray(fp.fonts) && fp.fonts.length > 0) {
    if (isWindows) {
      const filtered = fp.fonts.filter((f: string) => !MAC_ONLY_FONTS.has(f));
      if (filtered.length !== fp.fonts.length) {
        warnings.push(`macOS fonts detected on Windows profile. Removed contradictory fonts.`);
        fp.fonts = filtered.length > 0 ? filtered : ['Arial', 'Calibri', 'Segoe UI', 'Tahoma', 'Times New Roman'];
      }
    } else if (isMac) {
      const filtered = fp.fonts.filter((f: string) => !WIN_ONLY_FONTS.has(f));
      if (filtered.length !== fp.fonts.length) {
        warnings.push(`Windows fonts detected on macOS profile. Removed contradictory fonts.`);
        fp.fonts = filtered.length > 0 ? filtered : ['Arial', 'Helvetica', 'Helvetica Neue', 'Menlo', 'SF Pro'];
      }
    } else if (isLinux) {
      const filtered = fp.fonts.filter((f: string) => !WIN_ONLY_FONTS.has(f) && !MAC_ONLY_FONTS.has(f));
      if (filtered.length !== fp.fonts.length) {
        warnings.push(`Windows/macOS proprietary fonts detected on Linux profile. Removed contradictory fonts.`);
        fp.fonts = filtered.length > 0 ? filtered : ['DejaVu Sans', 'Liberation Sans', 'Ubuntu', 'FreeSans'];
      }
    }
  }

  return {
    valid: warnings.length === 0,
    normalizedSettings: normalized as unknown as T,
    warnings,
  };
}

export interface HostDisplayBounds {
  /** Primary monitor screen width in logical CSS px (`electron.screen.getPrimaryDisplay().size.width`). */
  width: number;
  /** Primary monitor screen height in logical CSS px (`electron.screen.getPrimaryDisplay().size.height`). */
  height: number;
  /** Optional usable taskbar-free width (`workAreaSize.width`). */
  workAreaWidth?: number;
  /** Optional usable taskbar-free height (`workAreaSize.height`). */
  workAreaHeight?: number;
  /** Display scale factor / DPR (`scaleFactor`). */
  scaleFactor?: number;
}

export interface ScreenClampResult {
  clamped: boolean;
  originalWidth: number;
  originalHeight: number;
  clampedWidth: number;
  clampedHeight: number;
  reason: string;
}

/**
 * Returns true when profile settings represent an Android / Mobile handset configuration.
 */
export function isMobileProfileSettings(
  settings: PartialProfileSettings | ProfileSettings | CoherentMutableSettings | null | undefined
): boolean {
  if (!settings || typeof settings !== 'object') return false;
  const mutable = settings as Partial<CoherentMutableSettings>;
  const ua = String(mutable.browser?.userAgent || '');
  return Boolean(ua.includes('Android') || ua.includes('Mobile') || mutable.mobile?.enable);
}

/**
 * Clamps an oversized desktop profile's runtime display dimensions against the physical host monitor
 * so e.g. a 4K profile launched on a 1366x768 laptop never leaks larger screen dimensions than the monitor.
 * Mobile/Android profiles keep their handset dimensions untouched.
 */
export function clampDesktopScreenToHostDisplay(
  settings: PartialProfileSettings | ProfileSettings | CoherentMutableSettings | null | undefined,
  hostDisplay: HostDisplayBounds | null | undefined
): ScreenClampResult {
  const mutable = (settings || {}) as Partial<CoherentMutableSettings>;
  const originalWidth = Number(mutable.display?.screenWidth || 0);
  const originalHeight = Number(mutable.display?.screenHeight || 0);

  if (!settings || typeof settings !== 'object') {
    return {
      clamped: false,
      originalWidth,
      originalHeight,
      clampedWidth: originalWidth,
      clampedHeight: originalHeight,
      reason: 'invalid_settings',
    };
  }

  if (isMobileProfileSettings(settings)) {
    return {
      clamped: false,
      originalWidth,
      originalHeight,
      clampedWidth: originalWidth,
      clampedHeight: originalHeight,
      reason: 'mobile_profile_skipped',
    };
  }

  if (!hostDisplay || !Number.isFinite(hostDisplay.width) || !Number.isFinite(hostDisplay.height) || hostDisplay.width <= 0 || hostDisplay.height <= 0) {
    return {
      clamped: false,
      originalWidth,
      originalHeight,
      clampedWidth: originalWidth,
      clampedHeight: originalHeight,
      reason: 'host_display_unavailable',
    };
  }

  const maxW = Math.max(1, Math.round(hostDisplay.width));
  const maxH = Math.max(1, Math.round(hostDisplay.height));

  if (originalWidth <= 0 || originalHeight <= 0) {
    return {
      clamped: false,
      originalWidth,
      originalHeight,
      clampedWidth: originalWidth,
      clampedHeight: originalHeight,
      reason: 'screen_unconfigured',
    };
  }

  if (originalWidth <= maxW && originalHeight <= maxH) {
    return {
      clamped: false,
      originalWidth,
      originalHeight,
      clampedWidth: originalWidth,
      clampedHeight: originalHeight,
      reason: 'fits_host_display',
    };
  }

  const clampedWidth = Math.min(originalWidth, maxW);
  const clampedHeight = Math.min(originalHeight, maxH);

  mutable.display = mutable.display || {};
  mutable.display.screenWidth = clampedWidth;
  mutable.display.screenHeight = clampedHeight;
  if (typeof hostDisplay.scaleFactor === 'number' && Number.isFinite(hostDisplay.scaleFactor) && hostDisplay.scaleFactor > 0) {
    mutable.display.deviceScaleFactor = hostDisplay.scaleFactor;
  }

  return {
    clamped: true,
    originalWidth,
    originalHeight,
    clampedWidth,
    clampedHeight,
    reason: 'clamped_to_host_display',
  };
}

export const VALID_WINDOWS_PLATFORM_VERSIONS = ['10.0.0', '14.0.0', '15.0.0', '19.0.0'] as const;
export const VALID_MACOS_PLATFORM_VERSIONS = [
  '14.8.8',
  '14.8.9',
  '15.7.9',
  '15.8.1',
  '15.8.2',
  '26.6.2',
  '26.7.2',
] as const;

const WINDOWS_PLATFORM_VERSION_SET = new Set<string>(VALID_WINDOWS_PLATFORM_VERSIONS);
const DEFAULT_MACOS_SETTLED = '15.8.2';
const DEFAULT_MACOS_M5_SETTLED = '26.7.2';

function extractAppleChipGeneration(webglRenderer?: string): number {
  if (!webglRenderer) return 0;
  const match = webglRenderer.match(/Apple\s+M(\d+)/i);
  return match?.[1] ? Number.parseInt(match[1], 10) || 0 : 0;
}

/**
 * Normalizes `Sec-CH-UA-Platform-Version` / `userAgentData.platformVersion` values to match
 * authentic Chromium OS reports (Win10/11 API contract, 3-part chip-coherent macOS releases,
 * empty Chrome Linux string, or `<major>.0.0` Android version).
 */
export function settleClientHintPlatformVersion(
  osKind: 'windows' | 'macos' | 'linux' | 'android',
  rawVersion?: string | null,
  options?: { webglRenderer?: string; ua?: string }
): string {
  const cleaned = typeof rawVersion === 'string' ? rawVersion.trim() : '';

  if (osKind === 'linux') {
    if (!cleaned || cleaned === '6.5.0') return '';
    return cleaned;
  }

  if (osKind === 'android') {
    const androidMatch = options?.ua?.match(/Android\s+([0-9]+)(?:\.[0-9]+)?/i);
    if (androidMatch?.[1]) {
      return `${androidMatch[1]}.0.0`;
    }
    if (/^(1[0-9])\.0\.0$/.test(cleaned)) {
      return cleaned;
    }
    return '14.0.0';
  }

  if (osKind === 'windows') {
    if (WINDOWS_PLATFORM_VERSION_SET.has(cleaned)) {
      return cleaned;
    }
    const major = Number.parseInt(cleaned.split('.')[0] || '', 10);
    if (Number.isFinite(major) && major > 0 && major < 13) {
      return '10.0.0';
    }
    return '19.0.0';
  }

  // macOS: Chrome enforces 3 parts (`major.minor.patch`) >= 12 and Apple Silicon chip release floor
  const gen = extractAppleChipGeneration(options?.webglRenderer);
  const minMajor = gen >= 5 ? 26 : gen === 4 ? 15 : 12;
  const fallbackMac = minMajor >= 26 ? DEFAULT_MACOS_M5_SETTLED : DEFAULT_MACOS_SETTLED;

  if (!cleaned) {
    return fallbackMac;
  }
  const rawParts = cleaned.split('.');
  if (rawParts.length < 1 || rawParts.length > 3) {
    return fallbackMac;
  }
  const numericParts = rawParts.map((p) => Number.parseInt(p, 10));
  if (numericParts.some((n) => !Number.isFinite(n) || n < 0 || !/^\d+$/.test(rawParts[numericParts.indexOf(n)] || ''))) {
    return fallbackMac;
  }
  const [maj, min = 0, pat = 0] = numericParts;
  if (maj < 12 || maj < minMajor) {
    return fallbackMac;
  }
  return `${maj}.${min}.${pat}`;
}
