/**
 * MAHI Browser — Platform Adapter & Cross-Platform Abstraction
 * Phase 9 Architecture
 *
 * Provides authoritative cross-platform abstractions for:
 * 1. Platform & Architecture Identification (win32, darwin, linux, arm64, x64)
 * 2. Operating System Specific Application & Profile Storage Paths
 * 3. Process Tree Management & Clean Termination (taskkill / POSIX signal trees)
 * 4. Window Focus & Activation (AppActivate / osascript / wmctrl)
 * 5. Safe Archive Extraction (tar / unzip / PowerShell fallback)
 * 6. System Browser Detection across Windows, macOS, and Linux
 * 7. Desktop Shortcut Creation (.lnk, .desktop, .command)
 * 8. Hardware Resource Usage Sampling
 * 9. Cross-OS Profile Portability Policy & Emulation Validation
 * 10. Platform Capability Matrix & Honest Gate Reporting
 */

import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import type { BrowserEngine, Profile } from '../../10_CONFIG/shared/types/profile.js';
import { createLogger } from '../../07_BACKEND/utils/logger.js';

const log = createLogger('platform-adapter');
const execFileAsync = promisify(execFile);
const winCpuPrevSamples = new Map<number, { totalCpuSec: number; timestampMs: number }>();

function encodePowerShellScript(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

function toPsFromBase64Expr(value: string): string {
  const b64 = Buffer.from(value, 'utf8').toString('base64');
  return `[System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64}'))`;
}

export type SupportedOs = 'win32' | 'darwin' | 'linux';
export type SupportedArch = 'x64' | 'arm64' | 'ia32';

export interface PlatformCapabilities {
  platform: SupportedOs;
  arch: SupportedArch;
  isAppleSilicon: boolean;
  secureStorageType: 'DPAPI' | 'KEYCHAIN' | 'SECRET_SERVICE_OR_AESGCM';
  shortcutType: 'LNK' | 'DESKTOP' | 'COMMAND';
  processKillStrategy: 'TASKKILL' | 'POSIX_PROCESS_GROUP';
  windowFocusStrategy: 'POWERSHELL_SHELL' | 'OSASCRIPT' | 'WMCTRL_X11';
  adbRotatorSupported: boolean;
  cdpSyncSupported: boolean;
  managedEngineSupported: boolean;
}

export interface SystemBrowserCandidate {
  name: string;
  engine: BrowserEngine;
  path: string;
}

export interface CrossOsProfilePolicy {
  policy: 'EMULATED_PORTABLE';
  profilePlatform: 'win32' | 'darwin' | 'linux';
  hostPlatform: SupportedOs;
  isCrossOs: boolean;
  emulatedNavigatorPlatform: 'Win32' | 'MacIntel' | 'Linux x86_64';
  emulatedGpuVendor: string;
  emulatedGpuRenderer: string;
}

export class PlatformAdapter {
  private static instance: PlatformAdapter | null = null;

  public static getInstance(): PlatformAdapter {
    if (!PlatformAdapter.instance) {
      PlatformAdapter.instance = new PlatformAdapter();
    }
    return PlatformAdapter.instance;
  }

  // ==========================================================================
  // 1. PLATFORM & ARCHITECTURE IDENTIFICATION
  // ==========================================================================

  public getPlatform(): SupportedOs {
    const p = process.platform;
    if (p === 'win32' || p === 'darwin' || p === 'linux') return p;
    return 'linux';
  }

  public getArch(): SupportedArch {
    const a = process.arch;
    if (a === 'arm64' || a === 'ia32') return a;
    return 'x64';
  }

  public isWindows(): boolean {
    return this.getPlatform() === 'win32';
  }

  public isMac(): boolean {
    return this.getPlatform() === 'darwin';
  }

  public isLinux(): boolean {
    return this.getPlatform() === 'linux';
  }

  public isAppleSilicon(): boolean {
    return this.isMac() && this.getArch() === 'arm64';
  }

  // ==========================================================================
  // 2. APP DATA & PROFILE STORAGE PATHS
  // ==========================================================================

  public getAppDataDir(overridePlatform?: SupportedOs): string {
    const plat = overridePlatform || this.getPlatform();
    const home = os.homedir();

    if (plat === 'win32') {
      const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
      return path.join(appData, 'mahi-browser');
    }

    if (plat === 'darwin') {
      return path.join(home, 'Library', 'Application Support', 'mahi-browser');
    }

    // Linux: standard XDG_CONFIG_HOME fallback
    const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
    return path.join(xdgConfig, 'mahi-browser');
  }

  public getProfileStorageBaseDir(overridePlatform?: SupportedOs): string {
    return path.join(this.getAppDataDir(overridePlatform), 'profiles');
  }

  // ==========================================================================
  // 3. SYSTEM BROWSER CANDIDATES
  // ==========================================================================

  public getSystemBrowserCandidates(overridePlatform?: SupportedOs): SystemBrowserCandidate[] {
    const plat = overridePlatform || this.getPlatform();
    const candidates: SystemBrowserCandidate[] = [];

    if (plat === 'win32') {
      const localAppData = process.env.LOCALAPPDATA || '';
      const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
      const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

      candidates.push(
        { name: 'Google Chrome', engine: 'chrome', path: path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe') },
        { name: 'Google Chrome', engine: 'chrome', path: path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe') },
        { name: 'Google Chrome', engine: 'chrome', path: path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') },
        { name: 'Microsoft Edge', engine: 'edge', path: path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
        { name: 'Microsoft Edge', engine: 'edge', path: path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
        { name: 'Microsoft Edge', engine: 'edge', path: path.join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
        { name: 'Brave Browser', engine: 'chrome', path: path.join(programFiles, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe') },
        { name: 'Chromium', engine: 'chromium', path: path.join(localAppData, 'Chromium', 'Application', 'chrome.exe') }
      );
    } else if (plat === 'darwin') {
      const home = os.homedir();
      candidates.push(
        { name: 'Google Chrome', engine: 'chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
        { name: 'Google Chrome', engine: 'chrome', path: path.join(home, 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome') },
        { name: 'Microsoft Edge', engine: 'edge', path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
        { name: 'Brave Browser', engine: 'chrome', path: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser' },
        { name: 'Chromium', engine: 'chromium', path: '/Applications/Chromium.app/Contents/MacOS/Chromium' }
      );
    } else {
      // Linux
      candidates.push(
        { name: 'Google Chrome', engine: 'chrome', path: '/usr/bin/google-chrome' },
        { name: 'Google Chrome Stable', engine: 'chrome', path: '/usr/bin/google-chrome-stable' },
        { name: 'Chromium Browser', engine: 'chromium', path: '/usr/bin/chromium-browser' },
        { name: 'Chromium', engine: 'chromium', path: '/usr/bin/chromium' },
        { name: 'Chromium (Snap)', engine: 'chromium', path: '/snap/bin/chromium' },
        { name: 'Brave Browser', engine: 'chrome', path: '/usr/bin/brave-browser' },
        { name: 'Microsoft Edge', engine: 'edge', path: '/usr/bin/microsoft-edge' }
      );
    }

    return candidates;
  }

  // ==========================================================================
  // 4. PROCESS TREE TERMINATION & WINDOW FOCUS
  // ==========================================================================

  private isProcessAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      return code === 'EPERM';
    }
  }

  private async waitForProcessExit(pid: number, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    while (this.isProcessAlive(pid)) {
      if (Date.now() >= deadline) {
        return false;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    return true;
  }

  /**
   * Returns true while Chromium's `SingletonLock` entry (file or POSIX symlink) still exists in `storageDir`.
   */
  public hasSingletonLock(storageDir?: string): boolean {
    if (!storageDir) return false;
    try {
      fs.lstatSync(path.join(storageDir, 'SingletonLock'));
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Polls until BOTH the process has exited and any `SingletonLock` in `storageDir` has been released.
   */
  public async waitForProcessAndLockRelease(
    pid: number,
    storageDir?: string,
    timeoutMs = 3000
  ): Promise<boolean> {
    const safePid = Number.isInteger(pid) && pid > 0 ? pid : 0;
    const deadline = Date.now() + Math.max(0, timeoutMs);
    while (Date.now() < deadline) {
      const processDone = safePid === 0 || !this.isProcessAlive(safePid);
      const lockDone = !this.hasSingletonLock(storageDir);
      if (processDone && lockDone) {
        return true;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return (safePid === 0 || !this.isProcessAlive(safePid)) && !this.hasSingletonLock(storageDir);
  }

  public async terminateProcess(
    pid: number,
    gracefulTimeoutMs = 3500,
    options?: { storageDir?: string; lockReleaseTimeoutMs?: number }
  ): Promise<boolean> {
    const safePid = Math.trunc(Number(pid));
    if (!Number.isFinite(safePid) || safePid <= 0) {
      return false;
    }

    if (this.isWindows()) {
      try {
        // First request graceful window close (WM_CLOSE) WITHOUT /F so Chromium flushes Sessions/ and Cookies-wal cleanly
        await execFileAsync('taskkill', ['/PID', String(safePid)], { timeout: 5000 }).catch(() => null);
        const exitedGracefully = await this.waitForProcessAndLockRelease(
          safePid,
          options?.storageDir,
          gracefulTimeoutMs
        );
        if (!exitedGracefully && this.isProcessAlive(safePid)) {
          await execFileAsync('taskkill', ['/F', '/T', '/PID', String(safePid)], { timeout: 5000 }).catch(() => null);
          await this.waitForProcessAndLockRelease(
            safePid,
            options?.storageDir,
            options?.lockReleaseTimeoutMs ?? 1500
          );
        }
        winCpuPrevSamples.delete(safePid);
        return true;
      } catch {
        return false;
      }
    }

    // POSIX (macOS & Linux): send SIGTERM and wait cleanly before SIGKILL fallback
    try {
      try {
        process.kill(-safePid, 'SIGTERM');
      } catch {
        process.kill(safePid, 'SIGTERM');
      }

      const exitedGracefully = await this.waitForProcessExit(safePid, gracefulTimeoutMs);
      if (!exitedGracefully && this.isProcessAlive(safePid)) {
        try {
          process.kill(-safePid, 'SIGKILL');
        } catch (groupErr) {
          try {
            process.kill(safePid, 'SIGKILL');
          } catch (pidErr) {
            log.debug('platform-adapter SIGKILL fallback skipped', { pid: safePid, groupErr, pidErr });
          }
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  public async focusWindow(pid: number, profileName: string): Promise<boolean> {
    const safePid = Math.trunc(Number(pid));
    if (!Number.isFinite(safePid) || safePid <= 0) {
      return false;
    }

    if (this.isWindows()) {
      try {
        const script = [
          '$wshell = New-Object -ComObject WScript.Shell',
          `$profName = ${toPsFromBase64Expr(profileName)}`,
          `$ok = $wshell.AppActivate(${safePid})`,
          'if (-not $ok) { [void]$wshell.AppActivate($profName) }',
        ].join('\n');
        execFile(
          'powershell',
          ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellScript(script)],
          () => {}
        );
        return true;
      } catch {
        return false;
      }
    }

    if (this.isMac()) {
      try {
        const script = `tell application "System Events" to set frontmost of (first process whose unix id is ${safePid}) to true`;
        execFile('osascript', ['-e', script], () => {});
        return true;
      } catch {
        return false;
      }
    }

    // Linux X11/Wayland fallback
    try {
      const { stdout } = await execFileAsync('wmctrl', ['-lp'], { timeout: 2000 });
      const lines = stdout.split('\n');
      for (const line of lines) {
        const parts = line.trim().split(/\s+/);
        if (parts.length >= 3 && Number(parts[2]) === safePid) {
          await execFileAsync('wmctrl', ['-i', '-a', parts[0]], { timeout: 2000 });
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  // ==========================================================================
  // 5. ARCHIVE EXTRACTION (CROSS-PLATFORM)
  // ==========================================================================

  public async extractZip(zipPath: string, destDir: string): Promise<void> {
    if (!fs.existsSync(destDir)) {
      fs.mkdirSync(destDir, { recursive: true });
    }

    // 1. Try native bsdtar (Available on Windows 10/11, macOS, and Linux)
    try {
      await execFileAsync('tar', ['-xf', zipPath, '-C', destDir]);
      return;
    } catch (tarErr) {
      log.debug('platform-adapter bsdtar extraction failed, trying OS fallback', { zipPath, err: tarErr });
    }

    // 2. Platform-specific fallback
    if (this.isWindows()) {
      const psScript = `Expand-Archive -LiteralPath ${toPsFromBase64Expr(zipPath)} -DestinationPath ${toPsFromBase64Expr(destDir)} -Force`;
      await execFileAsync('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellScript(psScript)]);
    } else {
      await execFileAsync('unzip', ['-q', '-o', zipPath, '-d', destDir]);
    }
  }

  // ==========================================================================
  // 6. DESKTOP SHORTCUT CREATION
  // ==========================================================================

  public async createShortcut(
    profileId: string,
    profileName: string,
    appExecutablePath: string,
    iconPath: string
  ): Promise<{ success: boolean; shortcutPath: string; error?: string }> {
    const desktopDir = path.join(os.homedir(), 'Desktop');
    const safeName = profileName.replace(/[\r\n/\\?%*:|"<>]/g, '-').trim() || 'Profile';
    const safeProfileId = profileId.replace(/[^a-zA-Z0-9_-]/g, '');

    if (this.isWindows()) {
      const shortcutPath = path.join(desktopDir, `MAHI - ${safeName}.lnk`);
      try {
        const psScript = [
          '$WshShell = New-Object -ComObject WScript.Shell',
          `$shortcutPath = ${toPsFromBase64Expr(shortcutPath)}`,
          `$targetPath = ${toPsFromBase64Expr(appExecutablePath)}`,
          `$arguments = ${toPsFromBase64Expr(`--profile-id=${safeProfileId}`)}`,
          `$workDir = ${toPsFromBase64Expr(process.cwd())}`,
          `$desc = ${toPsFromBase64Expr(`Launch MAHI Profile: ${safeName}`)}`,
          `$iconFile = ${toPsFromBase64Expr(iconPath || '')}`,
          '$s = $WshShell.CreateShortcut($shortcutPath)',
          '$s.TargetPath = $targetPath',
          '$s.Arguments = $arguments',
          '$s.WorkingDirectory = $workDir',
          '$s.Description = $desc',
          'if ($iconFile -and (Test-Path -LiteralPath $iconFile)) { $s.IconLocation = "$iconFile,0" }',
          '$s.Save()',
        ].join('\n');
        execFileSync(
          'powershell',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePowerShellScript(psScript)],
          { stdio: 'ignore' }
        );
        return { success: true, shortcutPath };
      } catch (err: unknown) {
        return { success: false, shortcutPath: '', error: err instanceof Error ? err.message : String(err) };
      }
    }

    if (this.isLinux()) {
      const shortcutPath = path.join(desktopDir, `mahi-${safeProfileId}.desktop`);
      try {
        const safeExec = appExecutablePath.replace(/[\r\n"]/g, '');
        const safeIcon = (iconPath || 'mahi-browser').replace(/[\r\n]/g, '');
        const content = `${[
          '[Desktop Entry]',
          'Type=Application',
          `Name=MAHI — ${safeName}`,
          `Comment=Launch MAHI Browser Profile ${safeName}`,
          `Exec="${safeExec}" --profile-id=${safeProfileId}`,
          `Icon=${safeIcon}`,
          'Terminal=false',
          'Categories=Network;WebBrowser;',
        ].join('\n')}\n`;

        fs.writeFileSync(shortcutPath, content, { encoding: 'utf8', mode: 0o755 });
        return { success: true, shortcutPath };
      } catch (err: unknown) {
        return { success: false, shortcutPath: '', error: err instanceof Error ? err.message : String(err) };
      }
    }

    // macOS: Shell launch script in Desktop
    const shortcutPath = path.join(desktopDir, `MAHI - ${safeName}.command`);
    try {
      const safeExecShell = appExecutablePath.replace(/'/g, "'\\''").replace(/[\r\n]/g, '');
      const scriptContent = `#!/bin/bash\n'${safeExecShell}' --profile-id=${safeProfileId} &\nexit 0\n`;
      fs.writeFileSync(shortcutPath, scriptContent, { encoding: 'utf8', mode: 0o755 });
      return { success: true, shortcutPath };
    } catch (err: unknown) {
      return { success: false, shortcutPath: '', error: err instanceof Error ? err.message : String(err) };
    }
  }

  // ==========================================================================
  // 7. HARDWARE RESOURCE USAGE SAMPLING
  // ==========================================================================

  public async sampleProcessResources(pids: number[]): Promise<Record<number, { memoryMB: number; cpuPercent: number }>> {
    const result: Record<number, { memoryMB: number; cpuPercent: number }> = {};
    const safePids = pids.map((p) => Math.trunc(Number(p))).filter((p) => Number.isFinite(p) && p > 0);
    if (safePids.length === 0) return result;

    if (this.isWindows()) {
      try {
        const nowMs = Date.now();
        const cpuCount = Math.max(1, os.cpus().length);
        const psScript = `Get-Process -Id ${safePids.join(',')} -ErrorAction SilentlyContinue | Select-Object Id, WorkingSet64, CPU | ConvertTo-Json -Compress`;
        const { stdout } = await execFileAsync(
          'powershell',
          ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellScript(psScript)],
          { timeout: 3000 }
        );
        const raw = stdout.trim();
        if (!raw) return result;
        const parsed = JSON.parse(raw);
        const items = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of items) {
          if (item?.Id) {
            const pidNum = Number(item.Id);
            const totalCpuSec = typeof item.CPU === 'number' && Number.isFinite(item.CPU) ? item.CPU : 0;
            let cpuPercent = 0;
            const prev = winCpuPrevSamples.get(pidNum);
            if (prev && nowMs > prev.timestampMs && totalCpuSec >= prev.totalCpuSec) {
              const dtSec = (nowMs - prev.timestampMs) / 1000;
              cpuPercent = Math.min(100, Number((((totalCpuSec - prev.totalCpuSec) / (dtSec * cpuCount)) * 100).toFixed(1)));
            }
            winCpuPrevSamples.set(pidNum, { totalCpuSec, timestampMs: nowMs });
            result[pidNum] = {
              memoryMB: Math.round((item.WorkingSet64 || 0) / (1024 * 1024)),
              cpuPercent,
            };
          }
        }
        return result;
      } catch {
        safePids.forEach((p) => { result[p] = { memoryMB: 0, cpuPercent: 0 }; });
        return result;
      }
    }

    // POSIX (macOS & Linux) via ps
    try {
      const { stdout } = await execFileAsync('ps', ['-p', safePids.join(','), '-o', 'pid=,rss=,%cpu='], { timeout: 3000 });
      const lines = stdout.trim().split('\n');
      for (const line of lines) {
        const parts = line.trim().split(/\s+/);
        if (parts.length >= 3) {
          const pid = parseInt(parts[0], 10);
          const rssKB = parseInt(parts[1], 10);
          const cpu = parseFloat(parts[2]);
          if (!Number.isNaN(pid)) {
            result[pid] = {
              memoryMB: Math.round(rssKB / 1024),
              cpuPercent: !Number.isNaN(cpu) ? cpu : 0,
            };
          }
        }
      }
    } catch {
      safePids.forEach((p) => { result[p] = { memoryMB: 0, cpuPercent: 0 }; });
    }
    return result;
  }

  // ==========================================================================
  // 8. CROSS-OS PROFILE POLICY & EMULATION
  // ==========================================================================

  public resolveCrossOsProfilePolicy(profile: Partial<Profile>): CrossOsProfilePolicy {
    const userAgent = profile.settings?.browser?.userAgent || '';
    let profilePlatform: 'win32' | 'darwin' | 'linux' = 'win32';

    if (userAgent.includes('Macintosh')) {
      profilePlatform = 'darwin';
    } else if (userAgent.includes('Linux')) {
      profilePlatform = 'linux';
    }

    const hostPlatform = this.getPlatform();
    const isCrossOs = profilePlatform !== hostPlatform;

    let emulatedNavigatorPlatform: 'Win32' | 'MacIntel' | 'Linux x86_64' = 'Win32';
    let emulatedGpuVendor = 'Google Inc. (NVIDIA)';
    let emulatedGpuRenderer = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0, D3D11)';

    if (profilePlatform === 'darwin') {
      emulatedNavigatorPlatform = 'MacIntel';
      emulatedGpuVendor = 'Google Inc. (Apple)';
      emulatedGpuRenderer = 'ANGLE (Apple, Apple M3 Pro, OpenGL 4.1 Metal - 88.1)';
    } else if (profilePlatform === 'linux') {
      emulatedNavigatorPlatform = 'Linux x86_64';
      emulatedGpuVendor = 'Google Inc. (Mesa)';
      emulatedGpuRenderer = 'ANGLE (Mesa, Mesa Intel HD Graphics 630 (KBL GT2), OpenGL 4.6)';
    }

    return {
      policy: 'EMULATED_PORTABLE',
      profilePlatform,
      hostPlatform,
      isCrossOs,
      emulatedNavigatorPlatform,
      emulatedGpuVendor,
      emulatedGpuRenderer,
    };
  }

  // ==========================================================================
  // 9. PLATFORM CAPABILITY MATRIX
  // ==========================================================================

  public getCapabilities(): PlatformCapabilities {
    const platform = this.getPlatform();
    const arch = this.getArch();

    return {
      platform,
      arch,
      isAppleSilicon: this.isAppleSilicon(),
      secureStorageType: platform === 'win32' ? 'DPAPI' : platform === 'darwin' ? 'KEYCHAIN' : 'SECRET_SERVICE_OR_AESGCM',
      shortcutType: platform === 'win32' ? 'LNK' : platform === 'darwin' ? 'COMMAND' : 'DESKTOP',
      processKillStrategy: platform === 'win32' ? 'TASKKILL' : 'POSIX_PROCESS_GROUP',
      windowFocusStrategy: platform === 'win32' ? 'POWERSHELL_SHELL' : platform === 'darwin' ? 'OSASCRIPT' : 'WMCTRL_X11',
      adbRotatorSupported: true,
      cdpSyncSupported: true,
      managedEngineSupported: true,
    };
  }
}

export const platformAdapter = PlatformAdapter.getInstance();
