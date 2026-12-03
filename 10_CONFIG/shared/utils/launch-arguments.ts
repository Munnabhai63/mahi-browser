/**
 * Launch argument sanitizer & validator for Chromium profiles.
 * Prevents user-supplied custom CLI flags from overriding core isolation,
 * proxy routing, DNS leak protection, remote debugging, or sandbox guards.
 */

export const FORBIDDEN_LAUNCH_ARGUMENTS: readonly string[] = [
  '--user-data-dir',
  '--disable-encryption',
  '--donut-pie',
  '--webrtc-ip-handling-policy',
  '--font-masking-mode',
  '--load-extension',
  '--disable-extensions-except',
  '--restore-last-session',
  '--lang',
  '--window-size',
  '--enable-logging',
  '--v',
  '--vmodule',
  '--disable-webgl2',
  '--webgl-antialiasing-mode',
  '--proxy-server',
  '--host-resolver-rules',
  '--remote-debugging-port',
  '--remote-debugging-address',
  '--no-sandbox',
];

export interface LaunchArgumentsValidationResult {
  valid: string[];
  invalid: string[];
  normalizedText: string;
}

const BYPASS_LIST_REGEX = /^--proxy-bypass-list=(?:"[^"\r\n]+"|[^\s"]+)(?:\s*)$/;
const STANDARD_ARG_REGEX =
  /^--[a-zA-Z0-9-]+(?:=(?:"[a-zA-Z0-9\s,.:/_-]+"|[a-zA-Z0-9_.:/-]+(?:=[a-zA-Z0-9_.:/-]+)?(?:,[a-zA-Z0-9_.:/-]+(?:=[a-zA-Z0-9_.:/-]+)?)*))?$/;

function extractFlagName(argument: string): string {
  const eqIdx = argument.indexOf('=');
  return (eqIdx >= 0 ? argument.slice(0, eqIdx) : argument).toLowerCase();
}

function isForbiddenArgument(argument: string): boolean {
  const flagName = extractFlagName(argument);
  return FORBIDDEN_LAUNCH_ARGUMENTS.some((forbidden) => flagName === forbidden || argument.toLowerCase().startsWith(`${forbidden}=`));
}

/**
 * Validates newline-separated text or string array of Chromium CLI launch flags.
 * Splits safely, enforces safe flag syntax, and blocks security/isolation overrides.
 */
export function validateLaunchArguments(raw: string | string[] | undefined | null): LaunchArgumentsValidationResult {
  if (!raw) {
    return { valid: [], invalid: [], normalizedText: '' };
  }

  const lines = Array.isArray(raw) ? raw : raw.split(/\r?\n/);
  const valid: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();

  for (const item of lines) {
    const trimmed = typeof item === 'string' ? item.trim() : '';
    if (!trimmed) {
      continue;
    }

    const matchesFormat = trimmed.startsWith('--proxy-bypass-list=')
      ? BYPASS_LIST_REGEX.test(trimmed)
      : STANDARD_ARG_REGEX.test(trimmed);

    const isSafe = trimmed.startsWith('--') && matchesFormat && !isForbiddenArgument(trimmed);

    if (!isSafe) {
      invalid.push(trimmed);
      continue;
    }

    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      valid.push(trimmed);
    }
  }

  return {
    valid,
    invalid,
    normalizedText: valid.join('\n'),
  };
}

/**
 * Returns true for empty values, about:blank, or generic newtab placeholders so launchers
 * never pass about:blank onto the Chromium command line or default startup_urls.
 */
export function isBlankOrDefaultStartupUrl(rawUrl?: string | null): boolean {
  const clean = typeof rawUrl === 'string' ? rawUrl.trim().toLowerCase() : '';
  return (
    clean.length === 0 ||
    clean === 'about:blank' ||
    clean === 'about:newtab' ||
    clean === 'chrome://newtab' ||
    clean === 'chrome://newtab/'
  );
}

/**
 * Normalizes single and multi-URL startup settings, stripping empty or about:blank entries.
 * When non-empty startupUrls list is provided, it takes precedence cleanly over legacy startupUrl.
 */
export function normalizeCustomStartupUrls(
  startupUrl?: string | null,
  startupUrls?: string[] | null
): string[] {
  const cleanList = Array.isArray(startupUrls)
    ? startupUrls
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter((item) => item.length > 0 && !isBlankOrDefaultStartupUrl(item))
    : [];

  const candidates =
    cleanList.length > 0
      ? cleanList
      : typeof startupUrl === 'string'
        ? [startupUrl]
        : [];

  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of candidates) {
    const trimmed = item.trim();
    if (!trimmed || isBlankOrDefaultStartupUrl(trimmed)) {
      continue;
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      result.push(trimmed);
    }
  }

  return result;
}
