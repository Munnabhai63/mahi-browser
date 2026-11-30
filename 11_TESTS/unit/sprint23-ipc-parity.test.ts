import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const rootDir = path.resolve(__dirname, '../..');

function walkTsFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.next') {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkTsFiles(fullPath));
    } else if (/\.(ts|tsx|js|mjs|cjs)$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

function extractTopLevelMemberKeys(fileName: string, source: string, targetName: string): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const keys: string[] = [];

  function visit(node: ts.Node): void {
    if (ts.isInterfaceDeclaration(node) && node.name.text === targetName) {
      for (const member of node.members) {
        if ('name' in member && member.name) {
          keys.push(member.name.getText(sf));
        }
      }
      return;
    }
    if (
      ts.isVariableDeclaration(node) &&
      node.name.getText(sf) === targetName &&
      node.initializer &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      for (const prop of node.initializer.properties) {
        if (prop.name) {
          keys.push(prop.name.getText(sf));
        }
      }
      return;
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return keys;
}

describe('Sprint 2.3 — Electron IPC Bridge 1:1 Parity & Dead-Channel Removal', () => {
  const preloadSrc = fs.readFileSync(path.join(rootDir, '10_CONFIG/preload/index.ts'), 'utf8');
  const ipcTypesSrc = fs.readFileSync(path.join(rootDir, '10_CONFIG/shared/types/ipc.ts'), 'utf8');
  const fallbackSrc = fs.readFileSync(path.join(rootDir, '01_UI/api-fallback.ts'), 'utf8');

  it('has zero duplicate ipcMain registrations and 1:1 parity with preload/index.ts', () => {
    const runtimeDirs = [
      '02_BROWSER',
      '03_HARDWARE',
      '04_LICENSING',
      '05_AUTH',
      '07_BACKEND',
      '08_SECURITY',
      '09_AUTOMATION',
    ];
    const runtimeFiles = runtimeDirs.flatMap((d) => walkTsFiles(path.join(rootDir, d)));
    const runtimeContents = runtimeFiles.map((filePath) => ({
      filePath,
      content: fs.readFileSync(filePath, 'utf8'),
    }));

    const handlerRegistrations: Array<{ channel: string; filePath: string }> = [];
    const emittedEvents = new Set<string>();

    for (const { filePath, content } of runtimeContents) {
      for (const m of content.matchAll(/ipcMain\.(?:handle|on)\(\s*['"]([^'"]+)['"]/g)) {
        handlerRegistrations.push({ channel: m[1], filePath });
      }
      for (const m of content.matchAll(/webContents(?:\?)?\.send\(\s*['"]([^'"]+)['"]/g)) {
        emittedEvents.add(m[1]);
      }
    }

    // Zero duplicate ipcMain registrations
    const counts = new Map<string, number>();
    for (const { channel } of handlerRegistrations) {
      counts.set(channel, (counts.get(channel) ?? 0) + 1);
    }
    const duplicates = [...counts.entries()].filter(([, count]) => count > 1);
    expect(duplicates).toEqual([]);

    // Parse all invoke and subscribe channels declared in preload/index.ts
    const preloadInvokeChannels = new Set<string>();
    for (const m of preloadSrc.matchAll(/ipcRenderer\.invoke\(\s*['"]([^'"]+)['"]/g)) {
      preloadInvokeChannels.add(m[1]);
    }
    const preloadEventChannels = new Set<string>();
    for (const m of preloadSrc.matchAll(/(?:ipcRenderer\.on|subscribeIpc)(?:<[^>]+>)?\(\s*['"]([^'"]+)['"]/g)) {
      preloadEventChannels.add(m[1]);
    }

    const registeredInvokeSet = new Set(handlerRegistrations.map((h) => h.channel));

    // Zero unexposed ipcMain handlers
    const unexposedHandlers = [...registeredInvokeSet].filter(
      (ch) => !preloadInvokeChannels.has(ch) && !preloadEventChannels.has(ch)
    );
    expect(unexposedHandlers).toEqual([]);

    // Every preload invoke channel has a registered backend handler
    const missingHandlers = [...preloadInvokeChannels].filter((ch) => !registeredInvokeSet.has(ch));
    expect(missingHandlers).toEqual([]);

    // Every preload event listener has a matching backend webContents.send emitter
    const missingEmitters = [...preloadEventChannels].filter((ch) => !emittedEvents.has(ch));
    expect(missingEmitters).toEqual([]);
  });

  it('maintains 1:1 method key parity across preload, MahiBrowserAPI, and api-fallback', () => {
    const preloadKeys = new Set(extractTopLevelMemberKeys('preload/index.ts', preloadSrc, 'api'));
    const interfaceKeys = new Set(extractTopLevelMemberKeys('shared/types/ipc.ts', ipcTypesSrc, 'MahiBrowserAPI'));
    const fallbackKeys = new Set(extractTopLevelMemberKeys('01_UI/api-fallback.ts', fallbackSrc, 'fallbackMahiAPI'));

    expect(preloadKeys.size).toBeGreaterThan(200);
    expect(interfaceKeys.size).toBe(preloadKeys.size);
    expect(fallbackKeys.size).toBe(preloadKeys.size);

    // Every preload key must exist in MahiBrowserAPI and vice-versa
    expect([...preloadKeys].filter((k) => !interfaceKeys.has(k))).toEqual([]);
    expect([...interfaceKeys].filter((k) => !preloadKeys.has(k))).toEqual([]);

    // Every fallback key must match MahiBrowserAPI 1:1
    expect([...fallbackKeys].filter((k) => !interfaceKeys.has(k))).toEqual([]);
    expect([...interfaceKeys].filter((k) => !fallbackKeys.has(k))).toEqual([]);
  });

  it('preserves Proxy Catalog, Layer 3/4 channels, and confirms dead/duplicate channels are removed', () => {
    const requiredRetained = [
      'getProxyCatalog',
      'getProxyProviders',
      'generateProxySession',
      'rotateProxySession',
      'releaseProxySession',
      'getProxySessions',
      'getProxyUsage',
      'downloadAndRestoreProfile',
      'getFeatureFlags',
      'checkFeatureFlag',
      'teamWorkspaceList',
      'getMyLicense',
      'checkCapability',
      'generateStatisticalFingerprint',
    ];
    for (const method of requiredRetained) {
      expect(preloadSrc).toContain(`${method}:`);
      expect(ipcTypesSrc).toContain(method);
      expect(fallbackSrc).toContain(`${method}:`);
    }

    const removedChannels = [
      'mahi:generate-statistical-fingerprint',
      'extensions:getStore',
      'extensions:installFromStore',
      'extensions:installBatch',
      'distribution:getInfo',
      'distribution:openFolder',
      'distribution:fixShortcuts',
      'distribution:createProfileShortcut',
      'license:statusChanged',
      'license:statusToast',
      'license:getOnlineStatus',
      'license:checkOnlineNow',
      'license:getLimits',
      'commercial:getHwid',
      'commercial:getPlans',
      'app:getDynamicPrice',
      'account:getStatus',
      'account:refreshPlanLimits',
      'account:refreshToken',
      'profiles:getById',
      'profiles:getStatus',
      'profiles:getRunningProfiles',
      'profiles:getStats',
      'dashboard:getMetrics',
      'proxies:getById',
      'automation:getById',
      'system:getBrowsers',
      'importer:parseNetscape',
      'synchronizer:updateConfig',
      'workspace:getById',
      'workspace:update',
      'workspace:delete',
      'workspace:addMember',
      'workspace:updateMemberRole',
      'workspace:deleteMember',
      'workspace:assignProfile',
      'workspace:exportBundle',
      'workspace:importBundle',
      'starterProfiles:getTemplateById',
      'starterProfiles:isUserNew',
    ];
    for (const ch of removedChannels) {
      expect(preloadSrc).not.toContain(`'${ch}'`);
    }
  });
});
