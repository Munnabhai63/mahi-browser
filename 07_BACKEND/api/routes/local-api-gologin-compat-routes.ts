import type http from 'node:http';
import { processManager } from '../../../02_BROWSER/process-manager.js';
import { getProfileDebugPort } from '../../../02_BROWSER/launcher.js';
import { getProfileById } from '../../../02_BROWSER/services/profile-service.js';
import { getCookies } from '../../../02_BROWSER/services/cookie-service.js';
import {
  getLocalApiOwnerId,
  parseBody,
  requireUserOrAdminAuth,
  resolveCdpWebSocketEndpoint,
  sendJSON,
} from './local-api-auth.js';

/**
 * GoLogin-compatible Local Automation REST API routes (127.0.0.1 daemon).
 * Preserves fail-closed MAHI auth & ownership checks on every mutating or profile data route.
 */
export async function handleGoLoginCompatRoutes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  method: string,
  parsedUrl: URL
): Promise<boolean> {
  // 1. Minimal server liveness probe (matching /health zero-leakage standard)
  if (pathname === '/service/check-server' && method === 'GET') {
    sendJSON(res, 200, { status: 'HEALTHY', ok: true });
    return true;
  }

  // 2. Start profile: POST /browser/start-profile { profileId, sync?, allowCdpDebugPort?, timeoutMs? }
  if (pathname === '/browser/start-profile' && method === 'POST') {
    const body = await parseBody<{
      profileId?: string;
      sync?: boolean;
      allowCdpDebugPort?: boolean;
      timeoutMs?: number;
      remoteApiOptions?: { debuggingPort?: number };
    }>(req);
    if (!requireUserOrAdminAuth(req, res, parsedUrl, body, 'profiles:launch')) return true;

    const profileId = typeof body?.profileId === 'string' ? body.profileId.trim() : '';
    if (!profileId) {
      sendJSON(res, 400, { success: false, error: 'Missing required profileId in request body' });
      return true;
    }

    const activeOwnerId = getLocalApiOwnerId();
    const profile = getProfileById(profileId, activeOwnerId);
    if (!profile) {
      sendJSON(res, 404, { success: false, error: 'Profile not found or access denied' });
      return true;
    }

    const alreadyRunning = processManager.isRunning(profileId);
    const wantsAutomation =
      body?.sync !== true &&
      (body?.allowCdpDebugPort !== false || typeof body?.remoteApiOptions?.debuggingPort === 'number');

    const result = alreadyRunning
      ? { success: true, pid: processManager.getActivePid(profileId) }
      : await processManager.startProfile(profileId, {
          mode: wantsAutomation ? 'automation' : 'normal',
          ...(typeof body?.allowCdpDebugPort === 'boolean' ? { allowCdpDebugPort: body.allowCdpDebugPort } : {}),
        });

    if (!result.success) {
      sendJSON(res, 500, { success: false, error: result.error || 'Failed to start browser profile' });
      return true;
    }

    if (!wantsAutomation) {
      sendJSON(res, 200, {
        success: true,
        status: 'success',
        profileId,
        pid: result.pid,
        alreadyRunning,
        cdpDisabled: true,
      });
      return true;
    }

    const debugPort = processManager.getDebugPort(profileId) ?? getProfileDebugPort(profileId);
    const timeoutMs =
      typeof body?.timeoutMs === 'number' && Number.isFinite(body.timeoutMs)
        ? Math.min(Math.max(body.timeoutMs, 50), 15000)
        : 2500;
    const cdp = await resolveCdpWebSocketEndpoint(debugPort, { timeoutMs });

    sendJSON(res, 200, {
      success: true,
      status: 'success',
      profileId,
      pid: result.pid,
      alreadyRunning,
      debugPort,
      httpEndpoint: cdp.httpEndpoint,
      wsEndpoint: cdp.wsEndpoint,
      wsUrl: cdp.wsEndpoint,
    });
    return true;
  }

  // 3. Stop profile: POST /browser/stop-profile { profileId } or POST /close/:id
  const closeMatch = pathname.match(/^\/close\/([^/]+)$/);
  if ((pathname === '/browser/stop-profile' || closeMatch) && method === 'POST') {
    const body = await parseBody<{ profileId?: string }>(req);
    if (!requireUserOrAdminAuth(req, res, parsedUrl, body, 'profiles:launch')) return true;

    const rawId = closeMatch
      ? decodeURIComponent(closeMatch[1])
      : typeof body?.profileId === 'string'
        ? body.profileId.trim()
        : parsedUrl.searchParams.get('profileId')?.trim() || '';

    if (!rawId) {
      sendJSON(res, 400, { success: false, error: 'Missing profileId' });
      return true;
    }

    const activeOwnerId = getLocalApiOwnerId();
    const profile = getProfileById(rawId, activeOwnerId);
    if (!profile) {
      sendJSON(res, 404, { success: false, error: 'Profile not found or access denied' });
      return true;
    }

    const stopResult = await processManager.stopProfile(rawId);
    if (!stopResult.success) {
      sendJSON(res, 500, { success: false, error: stopResult.error || 'Failed to stop profile' });
      return true;
    }

    sendJSON(res, 200, {
      success: true,
      status: 'STOPPED',
      profileId: rawId,
    });
    return true;
  }

  // 4. Cookies summary stats: GET /cookies/:id/cookies_stats
  const cookieStatsMatch = pathname.match(/^\/cookies\/([^/]+)\/cookies_stats$/);
  if (cookieStatsMatch && method === 'GET') {
    if (!requireUserOrAdminAuth(req, res, parsedUrl, undefined, 'profiles:read')) return true;

    const profileId = decodeURIComponent(cookieStatsMatch[1]);
    const activeOwnerId = getLocalApiOwnerId();
    const profile = getProfileById(profileId, activeOwnerId);
    if (!profile) {
      sendJSON(res, 404, { success: false, error: 'Profile not found or access denied' });
      return true;
    }

    const cookies = getCookies({ profileId });
    const domainCounts = new Map<string, number>();
    let sessionCount = 0;
    let persistentCount = 0;
    let secureCount = 0;
    let httpOnlyCount = 0;

    for (const c of cookies) {
      const dom = c.domain || 'unknown';
      domainCounts.set(dom, (domainCounts.get(dom) || 0) + 1);
      if (!c.expires || c.expires <= 0) {
        sessionCount += 1;
      } else {
        persistentCount += 1;
      }
      if (c.secure) secureCount += 1;
      if (c.httpOnly) httpOnlyCount += 1;
    }

    const topDomains = Array.from(domainCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20)
      .map(([domain, count]) => ({ domain, count }));

    sendJSON(res, 200, {
      success: true,
      profileId,
      total: cookies.length,
      domainsCount: domainCounts.size,
      sessionCount,
      persistentCount,
      secureCount,
      httpOnlyCount,
      topDomains,
    });
    return true;
  }

  // 5. Cookies list: GET /cookies/:id
  const cookiesMatch = pathname.match(/^\/cookies\/([^/]+)$/);
  if (cookiesMatch && method === 'GET') {
    if (!requireUserOrAdminAuth(req, res, parsedUrl, undefined, 'profiles:read')) return true;

    const profileId = decodeURIComponent(cookiesMatch[1]);
    const activeOwnerId = getLocalApiOwnerId();
    const profile = getProfileById(profileId, activeOwnerId);
    if (!profile) {
      sendJSON(res, 404, { success: false, error: 'Profile not found or access denied' });
      return true;
    }

    const cookies = getCookies({ profileId });
    sendJSON(res, 200, {
      success: true,
      profileId,
      count: cookies.length,
      cookies,
    });
    return true;
  }

  return false;
}
