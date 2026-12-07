export type ProxyProtocol = 'http' | 'https' | 'socks4' | 'socks5';

export type ProxyStatus = 'CONNECTED' | 'FAILED' | 'UNKNOWN' | 'TESTING' | 'LIVE' | 'READY';

export interface ProxyItem {
  id: string;
  name: string;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string;
  password?: string; // Stored encrypted at rest, sanitized when sent to renderer
  hasPassword?: boolean; // Safe flag indicating presence
  countryRegion?: string; // ISO 3166-1 alpha-2 (e.g. US, GB, IN, DE)
  countryName?: string;
  city?: string;
  region?: string;
  timezone?: string;
  isp?: string;
  asn?: string;
  ip?: string;
  notes?: string;
  status: ProxyStatus;
  latencyMs?: number;
  lastTestedAt?: string;
  assignedProfileCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProxyDTO {
  name: string;
  protocol: ProxyProtocol;
  host: string;
  port: number;
  username?: string;
  password?: string;
  countryRegion?: string;
  countryName?: string;
  city?: string;
  region?: string;
  timezone?: string;
  isp?: string;
  asn?: string;
  ip?: string;
  notes?: string;
}

export interface UpdateProxyDTO {
  name?: string;
  protocol?: ProxyProtocol;
  host?: string;
  port?: number;
  username?: string;
  password?: string;
  countryRegion?: string;
  countryName?: string;
  city?: string;
  region?: string;
  timezone?: string;
  isp?: string;
  asn?: string;
  ip?: string;
  status?: ProxyStatus;
  latencyMs?: number;
  notes?: string;
}

export interface ProxyTestRequest extends Partial<CreateProxyDTO> {
  proxyId?: string;
  id?: string;
  /** When true, falls back through http -> socks5 -> https -> socks4 if protocol was omitted. */
  autoDetectProtocol?: boolean;
  /** Runs pre-launch UDP/STUN/MASQUE reachability probe unless explicitly false. */
  probeUdp?: boolean;
}

export type ProxyUdpMethod = 'socks5-udp-associate' | 'http-masque-bind' | 'https-masque-bind' | 'none';

export interface ProxyUdpReachability {
  supported: boolean;
  v4Ms: number | null;
  v6Ms: number | null;
  ms: number | null;
  quic: boolean;
  webrtc: boolean;
  families: Array<'ipv4' | 'ipv6'>;
  method: ProxyUdpMethod;
  publicAddress?: string;
  error?: string;
}

export interface ProxyTestResult {
  success: boolean;
  latencyMs: number;
  detectedProtocol?: ProxyProtocol;
  ip?: string;
  country?: string;
  countryCode?: string;
  region?: string;
  city?: string;
  timezone?: string;
  isp?: string;
  asn?: string;
  org?: string;
  udpReach?: ProxyUdpReachability;
  errorCode?: string;
  errorMessage?: string;
}
