import {
  DEFAULT_USER_AGENTS,
  getDefaultProfileSettings,
} from '../../10_CONFIG/shared/constants/defaults.js';
import type { CreateProfileDTO, Profile } from '../../10_CONFIG/shared/types/profile.js';

export type AndroidPresetKey = 'pixel8' | 'galaxyS23' | 'xiaomi14';

export interface AndroidDevicePreset {
  key: AndroidPresetKey;
  label: string;
  pillLabel: string;
  deployMenuLabel: string;
  namePrefix: string;
  shortTag: string;
  osSummary: string;
  userAgent: string;
  screenWidth: number;
  screenHeight: number;
  deviceScaleFactor: number;
  webglVendor: string;
  webglRenderer: string;
}

export const ANDROID_DEVICE_PRESETS: ReadonlyArray<AndroidDevicePreset> = [
  {
    key: 'pixel8',
    label: 'Google Pixel 8',
    pillLabel: '+ Google Pixel 8',
    deployMenuLabel: 'Deploy Google Pixel 8 (Android 14)',
    namePrefix: 'Pixel 8 (Android 14)',
    shortTag: 'PIXEL8',
    osSummary: 'Android 14 · 412×915 · Mali-G710',
    userAgent:
      DEFAULT_USER_AGENTS.find((u) => u.value.includes('Pixel 8'))?.value ||
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36',
    screenWidth: 412,
    screenHeight: 915,
    deviceScaleFactor: 2.625,
    webglVendor: 'ARM',
    webglRenderer: 'Mali-G710 MC10',
  },
  {
    key: 'galaxyS23',
    label: 'Samsung Galaxy S23',
    pillLabel: '+ Samsung Galaxy S23',
    deployMenuLabel: 'Deploy Samsung Galaxy S23 (Android 13)',
    namePrefix: 'Samsung Galaxy S23 (Android 13)',
    shortTag: 'GALAXYS23',
    osSummary: 'Android 13 · 390×844 · Adreno 740',
    userAgent:
      DEFAULT_USER_AGENTS.find((u) => u.value.includes('SM-S911B'))?.value ||
      'Mozilla/5.0 (Linux; Android 13; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36',
    screenWidth: 390,
    screenHeight: 844,
    deviceScaleFactor: 3,
    webglVendor: 'Qualcomm',
    webglRenderer: 'Adreno (TM) 740',
  },
  {
    key: 'xiaomi14',
    label: 'Xiaomi 14 Pro',
    pillLabel: '+ Xiaomi 14 Pro',
    deployMenuLabel: 'Deploy Xiaomi 14 Pro (Android 14)',
    namePrefix: 'Xiaomi 14 Pro (Android 14)',
    shortTag: 'XIAOMI14',
    osSummary: 'Android 14 · HyperOS · Adreno 750',
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; 23116PN5BC) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36',
    screenWidth: 412,
    screenHeight: 915,
    deviceScaleFactor: 3,
    webglVendor: 'Qualcomm',
    webglRenderer: 'Adreno (TM) 750',
  },
];

export function getAndroidDevicePreset(key: AndroidPresetKey): AndroidDevicePreset {
  return ANDROID_DEVICE_PRESETS.find((item) => item.key === key) || ANDROID_DEVICE_PRESETS[0];
}

/**
 * Returns true if the profile targets Android mobile emulation.
 */
export function isAndroidProfile(profile: Profile): boolean {
  return Boolean(
    profile.settings?.browser?.userAgent?.includes('Android') ||
      profile.settings?.mobile?.enable ||
      profile.tags?.includes('Android')
  );
}

/**
 * Builds a complete CreateProfileDTO for a 1-click Android mobile device preset.
 */
export function buildAndroidPresetCreateDto(
  deviceModel: AndroidPresetKey,
  suffixNumber?: number
): CreateProfileDTO {
  const preset = getAndroidDevicePreset(deviceModel);
  const base = getDefaultProfileSettings();
  const suffix = suffixNumber ?? Math.floor(Math.random() * 900 + 100);

  return {
    name: `${preset.namePrefix} #${suffix}`,
    folder: 'Android Devices',
    tags: ['Android', 'Mobile', preset.shortTag],
    notes: '',
    settings: {
      ...base,
      browser: {
        ...base.browser,
        engine: 'chrome',
        userAgent: preset.userAgent,
      },
      display: {
        ...base.display,
        screenWidth: preset.screenWidth,
        screenHeight: preset.screenHeight,
        deviceScaleFactor: preset.deviceScaleFactor,
        colorDepth: 24,
      },
      mobile: {
        enable: true,
        width: preset.screenWidth,
        height: preset.screenHeight,
        deviceScaleFactor: preset.deviceScaleFactor,
      },
      fingerprint: {
        ...base.fingerprint,
        maxTouchPoints: 5,
        webglVendor: preset.webglVendor,
        webglRenderer: preset.webglRenderer,
      },
      network: {
        ...base.network,
        directConnection: true,
      },
    },
  };
}
