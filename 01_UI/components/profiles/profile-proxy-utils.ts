import type { ProxyProtocol } from '../../../10_CONFIG/shared/types/proxy.js';
import { parseUniversalProxyString } from '../../../10_CONFIG/shared/utils/proxy-parser.js';

export interface ParsedProxyString {
  protocol: ProxyProtocol;
  protocolExplicit?: boolean;
  host: string;
  port: number;
  username?: string;
  password?: string;
}

/**
 * Delegates to single-source parseUniversalProxyString.
 */
export function parseProxyString(raw: string): ParsedProxyString | null {
  return parseUniversalProxyString(raw);
}
