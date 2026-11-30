/**
 * Browser & Node shared privacy sanitizer for crash/error telemetry.
 * Strips bearer/JWT tokens, cookies, passwords, secrets, emails, DB URLs,
 * and local OS home-directory usernames before telemetry leaves client or enters DB.
 */

export type ErrorTelemetrySource = 'desktop-main' | 'desktop-renderer' | 'gateway';
export type ErrorTelemetrySeverity = 'WARNING' | 'ERROR' | 'CRITICAL';

const SENSITIVE_TEXT_LIMITS = {
  errorName: 120,
  message: 500,
  stack: 2000,
  route: 200,
  os: 80,
  appVersion: 40,
  component: 120,
} as const;

export function truncateTelemetryText(input: string, maxLen: number): string {
  if (!input) return '';
  return input.length > maxLen ? `${input.slice(0, Math.max(0, maxLen - 3))}...` : input;
}

/**
 * Redacts credentials, JWTs, headers, cookies, connection URIs, email addresses,
 * and OS user home directories (Windows `Users\<name>` and POSIX `/Users/<name>`, `/home/<name>`).
 */
export function sanitizeTelemetryText(input: unknown, maxLen = 1000): string {
  if (input === null || input === undefined) return '';
  const raw = typeof input === 'string' ? input : String(input);
  if (!raw.trim()) return '';

  const scrubbed = raw
    // JWT / Bearer tokens
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{10,}/gi, 'Bearer [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    // MAHI / Stripe / GitHub / generic secret tokens
    .replace(/\b(mahi_(?:live|test|sess|key|tok)_[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9]{12,}|sk_(?:live|test)_[A-Za-z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g, '[REDACTED_TOKEN]')
    // Sensitive HTTP headers
    .replace(/\b(Authorization)\s*:\s*(?:(?:Bearer|Basic|Token)\s+)?([^\s,\r\n'"]+)/gi, '$1: [REDACTED]')
    .replace(/\b(Cookie|Set-Cookie)\s*:\s*[^\s;=,\r\n]+=[^\s;\r\n]+(?:;\s*[^\s;=,\r\n]+=[^\s;\r\n]+)*/gi, '$1: [REDACTED]')
    .replace(/\b(X-Admin-Secret|X-Master-Secret|X-API-Key|X-Mahi-Token|X-Merchant-Key)\s*:\s*([^\s,\r\n'"]+)/gi, '$1: [REDACTED]')
    // Key=value / key: value credential pairs
    .replace(
      /\b(password|passwd|passphrase|secret|client_secret|refresh_token|access_token|id_token|api_key|apiKey|apikey|private_key|auth_token|proxy_pass|token|adminSecret|session_id|sessionId|totp|jwt|dsn)\s*[=:]\s*(['"]?)([^\s'",;)}\r\n]+)\2/gi,
      '$1=[REDACTED]'
    )
    // URL query token parameters
    .replace(
      /([?&](?:token|code|secret|password|key|apiKey|access_token|refresh_token|adminSecret)=)([^&\s'"#]+)/gi,
      '$1[REDACTED]'
    )
    // Connection URIs with credentials
    .replace(/\b((?:postgres|postgresql|mysql|redis|rediss|https?):\/\/[^:/\s@]+:)([^@\s]+)@/gi, '$1[REDACTED]@')
    // Private key blocks
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    // Email addresses
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[EMAIL_REDACTED]')
    // Local file paths containing OS usernames (Windows & macOS & Linux)
    .replace(/([A-Za-z]:\\Users\\)([^\\\s/:*?"<>|]+)/gi, '$1[USER]')
    .replace(/([A-Za-z]:\/Users\/)([^/\s:*?"<>|]+)/gi, '$1[USER]')
    .replace(/(\/Users\/)([^/\s:]+)/g, '$1[USER]')
    .replace(/(\/home\/)([^/\s:]+)/g, '$1[USER]');

  return truncateTelemetryText(scrubbed.trim(), maxLen);
}

export interface ClientErrorTelemetryInput {
  source: ErrorTelemetrySource;
  appVersion: string;
  os: string;
  errorName: string;
  message: string;
  stack?: string;
  stackHash?: string;
  route?: string;
  statusCode?: number;
  severity?: ErrorTelemetrySeverity;
  component?: string;
}

export function sanitizeClientTelemetryPayload(input: ClientErrorTelemetryInput): ClientErrorTelemetryInput {
  return {
    source: input.source,
    appVersion: truncateTelemetryText(String(input.appVersion || '0.0.0').trim(), SENSITIVE_TEXT_LIMITS.appVersion) || '0.0.0',
    os: truncateTelemetryText(String(input.os || 'unknown').trim(), SENSITIVE_TEXT_LIMITS.os) || 'unknown',
    errorName: sanitizeTelemetryText(input.errorName || 'Error', SENSITIVE_TEXT_LIMITS.errorName) || 'Error',
    message: sanitizeTelemetryText(input.message || 'Unknown error', SENSITIVE_TEXT_LIMITS.message) || 'Unknown error',
    ...(input.stack ? { stack: sanitizeTelemetryText(input.stack, SENSITIVE_TEXT_LIMITS.stack) } : {}),
    ...(input.stackHash ? { stackHash: input.stackHash } : {}),
    ...(input.route ? { route: sanitizeTelemetryText(input.route, SENSITIVE_TEXT_LIMITS.route) } : {}),
    ...(typeof input.statusCode === 'number' ? { statusCode: input.statusCode } : {}),
    ...(input.severity ? { severity: input.severity } : {}),
    ...(input.component ? { component: sanitizeTelemetryText(input.component, SENSITIVE_TEXT_LIMITS.component) } : {}),
  };
}
