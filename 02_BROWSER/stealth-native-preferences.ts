import fs from 'node:fs';
import path from 'node:path';
import type { Profile, ProfileSettings, PartialProfileSettings } from '../10_CONFIG/shared/types/profile.js';
import { normalizeCustomStartupUrls } from '../10_CONFIG/shared/utils/launch-arguments.js';
import { createLogger } from '../07_BACKEND/utils/logger.js';

interface ChromiumPreferencesDocument {
  mahi?: Record<string, unknown>;
  gologin?: Record<string, unknown>;
  intl?: {
    accept_languages?: string;
    [key: string]: unknown;
  };
  security?: {
    https_first_mode_enabled?: boolean;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

type StealthPreferencesInputSettings =
  | (PartialProfileSettings & {
      locale?: PartialProfileSettings['locale'] & { languages?: string[] };
      permissions?: PartialProfileSettings['permissions'] & {
        geolocationData?: { latitude: number; longitude: number; accuracy?: number };
      };
    })
  | (ProfileSettings & {
      locale?: ProfileSettings['locale'] & { languages?: string[] };
      permissions?: ProfileSettings['permissions'] & {
        geolocationData?: { latitude: number; longitude: number; accuracy?: number };
      };
    })
  | null
  | undefined;
const log = createLogger('stealth-native-preferences');

export {
  getDeterministicSeed,
  getNoiseValueFromSeed,
  validateAndNormalizeFingerprintCoherence,
} from '../10_CONFIG/shared/utils/fingerprint-coherence.js';

export type {
  WebGpuAdapterConfig,
  FingerprintCoherenceReport,
} from '../10_CONFIG/shared/utils/fingerprint-coherence.js';

import {
  getDeterministicSeed,
  getDeterministicWebglLimits,
  getNoiseValueFromSeed,
  validateAndNormalizeFingerprintCoherence,
} from '../10_CONFIG/shared/utils/fingerprint-coherence.js';
import { sanitizeProxyServerForChrome } from './launcher/chromium-args-builder.js';

/**
 * Injects the MAHI Native Stealth Preference Schema into Default/Preferences.
 * Step 4 operates as a hybrid JS/DNR + native preference schema bridge awaiting
 * full Step 5 custom C++ Chromium core hooks.
 *
 * Both 'mahi' and 'gologin' root dictionaries are populated with identical configurations
 * to ensure 100% backward compatibility with multi-core resolvers and legacy test assertions.
 */
export function injectNativeStealthPreferences(
  storageDir: string,
  profile: Profile,
  settings: StealthPreferencesInputSettings,
  proxyIp?: string,
  options?: {
    dnsServer?: string;
    proxyPref?: {
      mode: 'fixed_servers' | 'direct';
      server?: string;
      bypassList?: string;
    };
  }
): void {
  try {
    const defaultDir = path.join(storageDir, 'Default');
    if (!fs.existsSync(defaultDir)) {
      fs.mkdirSync(defaultDir, { recursive: true });
    }

    const prefsPath = path.join(defaultDir, 'Preferences');
    let prefs: ChromiumPreferencesDocument = {};
    if (fs.existsSync(prefsPath)) {
      try {
        prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8')) as ChromiumPreferencesDocument;
      } catch {
        prefs = {};
      }
    }

    // Derive noise mathematically from immutable profile.id so renaming never shifts device fingerprint
    const seed = getDeterministicSeed(profile.id || profile.name || 'mahi');
    const canvasNoiseVal = getNoiseValueFromSeed(seed, 500000);
    const audioNoiseVal = getNoiseValueFromSeed(seed, 1000000);
    const webglNoiseVal = getNoiseValueFromSeed(seed, 750000);

    const { normalizedSettings } = validateAndNormalizeFingerprintCoherence(settings);
    const effectiveSettings = normalizedSettings;

    const fp = effectiveSettings?.fingerprint || {};
    const display = effectiveSettings?.display || {};
    const locale = effectiveSettings?.locale || {};
    const browser = effectiveSettings?.browser || {};
    const ua = browser.userAgent || '';
    const isMobile = Boolean(
      ua.includes('Android') ||
      ua.includes('Mobile') ||
      effectiveSettings?.mobile?.enable
    );
    const isMac = !isMobile && ua.includes('Macintosh');
    const isLinux = !isMobile && !isMac && (ua.includes('Linux') || ua.includes('X11'));
    const isMacM1 = Boolean(isMac && (fp.isM1 || fp.architecture === 'arm64'));
    const glLimits = getDeterministicWebglLimits(seed, isMobile);

    // WebGL Vendor & Renderer
    const webglVendor = fp.webglVendor || (isMobile ? 'ARM' : 'Google Inc. (NVIDIA)');
    const webglRenderer = fp.webglRenderer || (
      isMobile
        ? 'Mali-G710 MC10'
        : 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)'
    );

    // WebGPU Hardware Descriptors (Dawn Pipeline)
    const gpuArch = isMobile ? 'valhall' : (isMacM1 ? 'apple-m1' : 'ampere');
    const gpuVendor = isMobile ? 'arm' : (isMacM1 ? 'apple' : 'nvidia');
    const gpuDevice = isMobile ? 'Mali-G710' : (isMacM1 ? 'Apple M1' : 'NVIDIA GeForce RTX 3060');

    // Language list (supports both locale.languagesList and locale.languages)
    const languagesList = Array.isArray(locale.languagesList) && locale.languagesList.length > 0
      ? locale.languagesList
      : (Array.isArray(locale.languages) && locale.languages.length > 0
        ? locale.languages
        : ['en-US', 'en']);

    // Fake Video Capture (Facial KYC / Video Loop bypass)
    const fakeVideoEnabled = Boolean(settings?.fakeVideoCapture?.enable && settings?.fakeVideoCapture?.filePath);
    const fakeVideoFile = fakeVideoEnabled ? String(settings?.fakeVideoCapture?.filePath || '') : '';

    const canvasDisabled = fp.canvas === 'off' || fp.canvas === 'real';
    const clientRectsDisabled = fp.clientRects === 'off' || fp.clientRects === 'real';
    const audioDisabled = fp.audio === 'off' || fp.audio === 'real';
    const webglDisabled = fp.webgl === 'off' || fp.webgl === 'real';

    const nativeMahiStealthConfig: Record<string, unknown> = {
      // 1. 2D Canvas Noise (Skia engine hooks)
      canvasMode: canvasDisabled ? 'off' : 'noise',
      canvasNoise: canvasDisabled ? 0 : canvasNoiseVal,
      canvasCntPixels: 10,

      // 2. ClientRects DOM Jitter (Layout fingerprinting protection)
      client_rects_noise_enable: !clientRectsDisabled,
      get_client_rects_noise: !clientRectsDisabled,

      // 3. AudioContext Floating Point Delta
      audioContext: {
        enable: !audioDisabled,
        noiseValue: audioDisabled ? 0 : audioNoiseVal,
      },

      // 4. WebGL Native Metadata & Buffer Limits
      webgl: {
        metadata: {
          mode: webglDisabled ? 'off' : 'mask',
          vendor: webglVendor,
          renderer: webglRenderer,
        },
      },
      webgl_noise_enable: !webglDisabled,
      webgl_noise_value: webglDisabled ? 0 : webglNoiseVal,
      webglParams: {
        antialiasing: true,
        textureMaxAnisotropyExt: 16,
        glParamValues: {},
        supportedFunctions: [],
        extensions: [],
        webGl: {
          extensions: [],
        },
      },
      webGl: {
        maxTextureSize: isMobile ? glLimits.maxTextureSize : 16384,
        maxRenderbufferSize: isMobile ? glLimits.maxRenderbufferSize : 16384,
        maxVaryingVectors: isMobile ? glLimits.maxVaryingVectors : 30,
        maxVertexTextureImageUnits: isMobile ? glLimits.maxVertexAttribs : 16,
        maxVertexUniformVectors: isMobile ? glLimits.maxVertexUniformVectors : 4096,
      },

      // 5. WebGPU High Performance Adapter Masking (Dawn Engine)
      webGpu: {
        supportedAdapters: {
          highPerformance: {
            info: {
              architecture: gpuArch,
              vendor: gpuVendor,
              device: gpuDevice,
              description: `${gpuDevice} Native Direct3D12/Metal Driver`,
            },
            features: [],
            limits: {},
            textureFormatCapabilities: {},
            flags: {
              isFallbackAdapter: false,
            },
          },
        },
      },

      // 6. Virtual Video Camera Feed (KYC Bypass)
      fake_video_capture: {
        enable: fakeVideoEnabled,
        file_name: fakeVideoFile,
      },

      // 7. Mobile & Apple Silicon Hardware Masking
      mobile: {
        enable: isMobile,
        width: isMobile ? (display.screenWidth || 412) : 0,
        height: isMobile ? (display.screenHeight || 915) : 0,
        device_scale_factor: isMobile ? (display.deviceScaleFactor || 2.625) : 1,
      },
      is_m1: isMacM1,

      // 8. Navigator & Platform Descriptors
      navigator: {
        max_touch_points: isMobile ? 5 : (fp.maxTouchPoints ?? 0),
        platform: fp.platform || (isMobile ? 'Linux armv8l' : (isMac ? 'MacIntel' : (isLinux ? 'Linux x86_64' : 'Win32'))),
      },
      userAgent: ua,
      os: fp.platform || (isMobile ? 'Linux armv8l' : (isMac ? 'MacIntel' : (isLinux ? 'Linux x86_64' : 'Win32'))),
      hardwareArchitecture: isMobile ? 'arm' : (isMacM1 ? 'arm' : (fp.architecture || 'x86')),
      hardwareConcurrency: fp.hardwareConcurrency || 16,
      deviceMemory: fp.deviceMemory || 16,
      battery: {
        is_masking: true,
      },

      // 9. Media Devices Enumeration
      mediaDevices: {
        enable: fp.mediaDevices?.enableMasking !== false,
        audioInputs: typeof fp.mediaDevices?.audioInputs === 'number' ? fp.mediaDevices.audioInputs : 1,
        audioOutputs: typeof fp.mediaDevices?.audioOutputs === 'number' ? fp.mediaDevices.audioOutputs : 1,
        videoInputs: typeof fp.mediaDevices?.videoInputs === 'number' ? fp.mediaDevices.videoInputs : 1,
        uid: `mahi_media_${profile.id.substring(0, 8)}`,
      },

      // 10. Localization & Network Language Headers
      languages: languagesList,
      langHeader: languagesList.join(','),
      locale: languagesList[0] || 'en-US',
      doNotTrack: 1,

      // 11. Security, Extensions & Validation
      unpinable_extension_names: ['mahi-stealth', 'gologin-stealth'],
      browserValidation: true,
      plugins: {
        all_enable: true,
        flash_enable: false,
      },
      profile_id: profile.id,
      startupUrl: normalizeCustomStartupUrls(settings?.browser?.startupUrl)[0] || '',
      startup_urls: normalizeCustomStartupUrls(settings?.browser?.startupUrl, settings?.browser?.startupUrls),
      ...(options?.dnsServer ? { dns: options.dnsServer } : {}),
    };

    // Timezone injection
    if (locale.timezone && String(locale.timezone).trim().toLowerCase() !== 'auto') {
      nativeMahiStealthConfig.timezone = {
        id: locale.timezone,
      };
    }

    // Geolocation injection
    if (settings?.permissions?.geolocationData) {
      const geo = settings.permissions.geolocationData;
      nativeMahiStealthConfig.geoLocation = {
        mode: settings.permissions.geolocation || 'prompt',
        fillBasedOnIp: geo.fillBasedOnIp ?? !geo.customize,
        customize: Boolean(geo.customize),
        latitude: geo.latitude,
        longitude: geo.longitude,
        accuracy: geo.accuracy || 100,
      };
    }

    // WebRTC mode & Public IP / ICE blackhole spoofing
    const configuredWebrtc = (settings?.network?.webrtc || '').toLowerCase();
    if (configuredWebrtc === 'disabled') {
      nativeMahiStealthConfig.webrtc = {
        enable: false,
        mode: 'disabled',
        isEmptyIceList: true,
        should_fill_empty_ice_list: true,
      };
    } else if (
      proxyIp ||
      configuredWebrtc === 'based_on_ip' ||
      configuredWebrtc === 'public_interface_only' ||
      configuredWebrtc === 'default_public_interface_only' ||
      configuredWebrtc === 'disable_non_proxied_udp' ||
      configuredWebrtc === 'proxy_only'
    ) {
      nativeMahiStealthConfig.webrtc = {
        enable: true,
        mode: 'alerted',
        fillBasedOnIp: configuredWebrtc === 'based_on_ip' || configuredWebrtc === 'public_interface_only' || Boolean(proxyIp),
        ...(proxyIp ? { publicIP: proxyIp } : {}),
        should_fill_empty_ice_list: true,
      };
      if (proxyIp) {
        nativeMahiStealthConfig.network = {
          enable: true,
          mask: true,
        };
      }
    }

    // Chrome >= 135 Preferences.proxy support
    if (options?.proxyPref) {
      const cleanServer =
        options.proxyPref.mode === 'fixed_servers' ? sanitizeProxyServerForChrome(options.proxyPref.server) : undefined;
      if (options.proxyPref.mode === 'fixed_servers' && cleanServer) {
        prefs.proxy = {
          mode: 'fixed_servers',
          server: cleanServer,
          bypass_list: options.proxyPref.bypassList || '<-loopback>',
        };
        nativeMahiStealthConfig.proxy = {
          mode: 'fixed_servers',
          server: cleanServer,
        };
      } else {
        prefs.proxy = { mode: 'direct' };
      }
    }

    // Attach native schema to the root of Chromium Preferences
    prefs.mahi = nativeMahiStealthConfig;
    prefs.gologin = nativeMahiStealthConfig; // Legacy mirror for compatibility with C++ engine and existing tests

    // Configure native Chromium intl.accept_languages so navigator.languages and HTTP Accept-Language match natively
    if (languagesList.length > 0) {
      if (!prefs.intl || typeof prefs.intl !== 'object' || Array.isArray(prefs.intl)) {
        prefs.intl = {};
      }
      prefs.intl.accept_languages = languagesList.join(',');
      prefs.intl.selected_languages = languagesList.join(',');
      prefs.intl.app_locale = languagesList[0];
    }

    // Disable HTTPS-First Mode interstitial to allow seamless proxy & HTTP testing
    if (!prefs.security || typeof prefs.security !== 'object') {
      prefs.security = {};
    }
    prefs.security.https_first_mode_enabled = false;

    fs.writeFileSync(prefsPath, JSON.stringify(prefs, null, 2), { encoding: 'utf8', mode: 0o666 });
  } catch (err) {
    log.error(`[StealthNativePreferences] Failed to inject native preferences into ${storageDir}:`, err);
  }
}
