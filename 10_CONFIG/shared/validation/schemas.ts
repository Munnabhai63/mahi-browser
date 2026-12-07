import { z } from 'zod';
import {
  AUTOMATION_STEP_TYPES,
  CONDITION_ELSE_ACTIONS,
  CONDITION_OPERATORS,
  STEP_LOOP_TYPES,
} from '../types/automation.js';

export const ProfileBookmarkSchema = z.looseObject({
  id: z.string().optional(),
  title: z.string(),
  url: z.string(),
  folder: z.string().optional(),
});

export const StoragePreferencesConfigSchema = z
  .looseObject({
    bookmarks: z.boolean().optional(),
    history: z.boolean().optional(),
    passwords: z.boolean().optional(),
    localStorage: z.boolean().optional(),
    extensions: z.boolean().optional(),
    session: z.boolean().optional(),
    indexedDb: z.boolean().optional(),
  })
  .optional();

export const BrowserConfigSchema = z
  .looseObject({
    engine: z.enum(['chromium', 'chrome', 'edge', 'camoufox']),
    version: z.string().default('131.0.0.0'),
    customExecutablePath: z.string().optional(),
    userAgent: z.string().min(5),
    startupUrl: z.string().optional().default(''),
    startupUrls: z.array(z.string()).optional(),
    homepage: z.string().optional().default(''),
    additionalArgs: z.array(z.string()).default([]),
    enableExtensions: z.boolean().default(true),
    enableSystemExtensions: z.boolean().optional(),
    hardwareAcceleration: z.boolean().default(true),
    restoreSessionOnStartup: z.boolean().optional(),
    imagesEnabled: z.boolean().optional(),
    mediaAutoplayEnabled: z.boolean().optional(),
    googleServicesEnabled: z.boolean().optional(),
    disableEncryption: z.boolean().optional(),
    bookmarks: z.array(ProfileBookmarkSchema).optional(),
  });

export const DisplayConfigSchema = z
  .looseObject({
    screenWidth: z.number().int().min(320).max(7680).default(1920),
    screenHeight: z.number().int().min(240).max(4320).default(1080),
    deviceScaleFactor: z.number().min(0.5).max(4).default(1),
    colorDepth: z.number().int().default(24),
  });

export const LocaleConfigSchema = z
  .looseObject({
    language: z.string().min(2).default('en-US'),
    timezone: z.string().min(2).default('America/New_York'),
    languagesList: z.array(z.string()).default(['en-US', 'en']),
    autoSyncFromIp: z.boolean().optional(),
  });

export const NetworkConfigSchema = z
  .looseObject({
    proxyId: z.string().optional(),
    directConnection: z.boolean().default(true),
    webrtc: z
      .enum([
        'default',
        'disabled',
        'public_interface_only',
        'based_on_ip',
        'proxy_only',
        'disable_non_proxied_udp',
        'allow_all',
        'noise',
      ])
      .default('default'),
    dnsServer: z.string().optional(),
    quic: z.enum(['auto', 'enabled', 'disabled']).optional(),
  });

export const PermissionsConfigSchema = z
  .looseObject({
    camera: z.enum(['prompt', 'allow', 'block']).default('prompt'),
    microphone: z.enum(['prompt', 'allow', 'block']).default('prompt'),
    geolocation: z.enum(['prompt', 'allow', 'block']).default('prompt'),
    notifications: z.enum(['prompt', 'allow', 'block']).default('prompt'),
    midi: z.enum(['prompt', 'allow', 'block']).default('prompt'),
    geolocationData: z
      .looseObject({
        fillBasedOnIp: z.boolean().optional(),
        customize: z.boolean().optional(),
        latitude: z.number().optional(),
        longitude: z.number().optional(),
        accuracy: z.number().optional(),
      })
      .optional(),
  });

export const FingerprintConfigSchema = z
  .looseObject({
    canvas: z.string().optional(),
    webgl: z.string().optional(),
    audio: z.string().optional(),
    clientRects: z.string().optional(),
    webrtc: z.string().optional(),
    webglVendor: z.string().optional(),
    webglRenderer: z.string().optional(),
    hardwareConcurrency: z.number().optional(),
    deviceMemory: z.number().optional(),
    canvasNoise: z.boolean().optional(),
    audioContextNoise: z.boolean().optional(),
    maxTouchPoints: z.number().optional(),
    fonts: z.array(z.string()).optional(),
    isM1: z.boolean().optional(),
    mediaDevices: z
      .looseObject({
        enableMasking: z.boolean().optional(),
        audioInputs: z.number().int().min(0).max(16).optional(),
        audioOutputs: z.number().int().min(0).max(16).optional(),
        videoInputs: z.number().int().min(0).max(16).optional(),
      })
      .optional(),
  })
  .optional();

export const FakeVideoCaptureSchema = z
  .looseObject({
    enable: z.boolean().optional(),
    filePath: z.string().optional(),
  })
  .optional();

export const MobileConfigSchema = z
  .looseObject({
    enable: z.boolean().optional(),
    width: z.number().optional(),
    height: z.number().optional(),
    deviceScaleFactor: z.number().optional(),
  })
  .optional();

export const ProfileSettingsSchema = z
  .looseObject({
    settingsVersion: z.number().int().min(0).optional(),
    browser: BrowserConfigSchema,
    fingerprint: FingerprintConfigSchema,
    display: DisplayConfigSchema,
    locale: LocaleConfigSchema,
    network: NetworkConfigSchema,
    permissions: PermissionsConfigSchema,
    storage: StoragePreferencesConfigSchema,
    fakeVideoCapture: FakeVideoCaptureSchema,
    mobile: MobileConfigSchema,
  });

export const CreateProfileDTOSchema = z.object({
  name: z.string().min(1, 'Profile name is required').max(100),
  description: z.string().max(500).optional().default(''),
  folder: z.string().max(50).optional().default('General'),
  tags: z.array(z.string()).optional().default([]),
  notes: z.string().max(5000).optional().default(''),
  ownerId: z.string().optional(),
  settings: ProfileSettingsSchema.partial().optional(),
});

export const UpdateProfileDTOSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
  folder: z.string().max(50).optional(),
  tags: z.array(z.string()).optional(),
  notes: z.string().max(5000).optional(),
  pinned: z.boolean().optional(),
  settings: ProfileSettingsSchema.partial().optional(),
});

export const CloneProfileDTOSchema = z.object({
  sourceProfileId: z.string().min(1),
  newName: z.string().min(1).max(100),
  copyCookies: z.boolean().default(true),
  copyHistory: z.boolean().default(false),
  copyExtensions: z.boolean().default(true),
  copyBrowserSettings: z.boolean().default(true),
});

export const CreateProxyDTOSchema = z.object({
  name: z.string().min(1, 'Proxy name is required').max(100),
  protocol: z.enum(['http', 'https', 'socks4', 'socks5']),
  host: z.string().min(1, 'Host is required'),
  port: z.number().int().min(1).max(65535),
  username: z.string().optional(),
  password: z.string().optional(),
  countryRegion: z.string().optional(),
  countryName: z.string().optional(),
  city: z.string().optional(),
  region: z.string().optional(),
  timezone: z.string().optional(),
  isp: z.string().optional(),
  asn: z.string().optional(),
  ip: z.string().optional(),
  notes: z.string().optional(),
});

export const UpdateProxyDTOSchema = CreateProxyDTOSchema.partial();

export const ProxyTestRequestSchema = z.object({
  proxyId: z.string().optional(),
  id: z.string().optional(),
  name: z.string().optional(),
  protocol: z.enum(['http', 'https', 'socks4', 'socks5']).optional(),
  host: z.string().optional(),
  port: z.union([z.number().int().min(1).max(65535), z.string()]).optional(),
  username: z.string().optional(),
  password: z.string().optional(),
  autoDetectProtocol: z.boolean().optional(),
  probeUdp: z.boolean().optional(),
});

export const StepConditionSchema = z.object({
  operator: z.enum(CONDITION_OPERATORS),
  target: z.string().optional(),
  expectedValue: z.string().optional(),
  elseAction: z.enum(CONDITION_ELSE_ACTIONS).optional(),
  elseTargetStepOrder: z.number().int().min(0).optional(),
});

export const StepLoopConfigSchema = z.object({
  loopType: z.enum(STEP_LOOP_TYPES),
  maxIterations: z.number().int().min(1).max(100),
  itemsListVariable: z.string().optional(),
  retryCondition: StepConditionSchema.optional(),
  iterationDelayMs: z.number().int().min(0).optional(),
});

export const AutomationStepSchema = z.object({
  id: z.string().min(1),
  order: z.number().int().min(0),
  type: z.enum(AUTOMATION_STEP_TYPES),

  label: z.string().optional(),
  target: z.string().optional(),
  value: z.string().optional(),
  timeoutMs: z.number().int().positive().optional(),
  continueOnError: z.boolean().optional().default(false),
  retryCount: z.number().int().min(0).max(10).optional(),
  retryDelayMs: z.number().int().min(0).optional(),
  condition: StepConditionSchema.optional(),
  loopConfig: StepLoopConfigSchema.optional(),
  outputVariableName: z.string().optional(),
  isSecret: z.boolean().optional(),
  humanize: z.boolean().optional(),
});

export const AutomationWorkflowSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1, 'Workflow name is required'),
  description: z.string().optional().default(''),
  steps: z.array(AutomationStepSchema).min(1, 'At least one step is required'),
  defaultProfileId: z.string().optional(),
});
