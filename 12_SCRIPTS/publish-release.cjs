/**
 * MAHI BROWSER — Release Preparation, Integrity Verification & Atomic VPS Sync Helper
 *
 * Usage:
 *   node 12_SCRIPTS/publish-release.cjs [--dir release] [--version 1.5.3] [--generate] [--verify-live]
 *
 * - Without --verify-live: generates (if --generate) & cryptographically validates all
 *   release manifests (`latest.yml`, `latest-mac.yml`, `latest-linux.yml`, `latest.json`)
 *   against local artifacts and prints the exact atomic two-step VPS sync commands.
 * - With --verify-live: probes `https://mahibrowser.com/update/` and `/download/` endpoints
 *   to verify HTTP 200 status, `Cache-Control: no-store` on manifests, and binary headers.
 */

const fs = require('node:fs');
const path = require('node:path');
const {
  generateReleaseManifest,
  parseBuilderYamlManifest,
  verifyReleaseArtifacts,
} = require('./generate-release-manifest.cjs');

function parseCliArgs(argv) {
  const args = {
    dir: path.resolve(process.cwd(), 'release'),
    version: undefined,
    generate: false,
    verifyLive: false,
    allPlatforms: false,
    notes: undefined,
    feedBaseUrl: 'https://mahibrowser.com',
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--dir' && argv[i + 1]) {
      args.dir = path.resolve(process.cwd(), argv[++i]);
    } else if (token === '--version' && argv[i + 1]) {
      args.version = argv[++i];
    } else if (token === '--notes' && argv[i + 1]) {
      args.notes = argv[++i];
    } else if (token === '--feed' && argv[i + 1]) {
      args.feedBaseUrl = argv[++i].replace(/\/+$/, '');
    } else if (token === '--generate') {
      args.generate = true;
    } else if (token === '--verify-live') {
      args.verifyLive = true;
    } else if (token === '--all-platforms') {
      args.allPlatforms = true;
    }
  }
  return args;
}

function buildAtomicVpsSyncPlan({ releaseDir, version, host = 'mahibrowser.com' }) {
  const remoteUpdates = '/var/www/mahibrowser/updates';
  const remoteReleases = '/var/www/mahibrowser/releases';

  const setupFile = `MAHI-Browser-Setup-${version}.exe`;
  const portableFile = `MAHI-Browser-Portable-${version}.exe`;
  const hasFile = (name) => fs.existsSync(path.join(releaseDir, name));

  const updateBinaries = [];
  const releaseBinaries = [];
  const manifestFiles = [];

  if (hasFile(setupFile)) {
    updateBinaries.push(setupFile);
    if (hasFile(`${setupFile}.blockmap`)) updateBinaries.push(`${setupFile}.blockmap`);
    releaseBinaries.push(`${setupFile}:MAHI-Browser-Setup-latest.exe`);
  }
  if (hasFile(portableFile)) {
    updateBinaries.push(portableFile);
    releaseBinaries.push(`${portableFile}:MAHI-Browser-Portable-latest.exe`);
  }

  const macArmZip = `MAHI-Browser-${version}-macOS-arm64.zip`;
  const macX64Zip = `MAHI-Browser-${version}-macOS-x64.zip`;
  for (const zip of [macArmZip, macX64Zip]) {
    if (hasFile(zip)) {
      updateBinaries.push(zip);
      if (hasFile(`${zip}.blockmap`)) updateBinaries.push(`${zip}.blockmap`);
    }
  }

  for (const dmg of [`MAHI-Browser-${version}-macOS-arm64.dmg`, `MAHI-Browser-${version}-macOS-x64.dmg`]) {
    if (hasFile(dmg)) {
      updateBinaries.push(dmg);
      if (hasFile(`${dmg}.blockmap`)) updateBinaries.push(`${dmg}.blockmap`);
      releaseBinaries.push(`${dmg}:${dmg}`);
    }
  }

  const appImage = `MAHI-Browser-${version}-Linux-x86_64.AppImage`;
  if (hasFile(appImage)) {
    updateBinaries.push(appImage);
    releaseBinaries.push(`${appImage}:${appImage}`);
  }
  const deb = `MAHI-Browser-${version}-Linux-amd64.deb`;
  if (hasFile(deb)) {
    updateBinaries.push(deb);
    releaseBinaries.push(`${deb}:${deb}`);
  }

  for (const mf of ['latest.yml', 'latest-mac.yml', 'latest-linux.yml', 'latest.json', 'latest-beta.json']) {
    if (hasFile(mf)) manifestFiles.push(mf);
  }

  const commands = [
    '# 1. Upload installers, zips, and .blockmap files BEFORE updating manifests',
    ...updateBinaries.map((f) => `scp "${path.join(releaseDir, f)}" ${host}:${remoteUpdates}/${f}`),
    ...releaseBinaries.map((pair) => {
      const [srcName, dstName] = pair.split(':');
      return `scp "${path.join(releaseDir, srcName)}" ${host}:${remoteReleases}/${dstName}`;
    }),
    '# 2. Upload manifests to temporary paths, then activate atomically',
    ...manifestFiles.map((mf) => `scp "${path.join(releaseDir, mf)}" ${host}:${remoteUpdates}/${mf}.tmp`),
    manifestFiles.length > 0
      ? `ssh ${host} "${manifestFiles.map((mf) => `mv ${remoteUpdates}/${mf}.tmp ${remoteUpdates}/${mf}`).join(' && ')} && chown www-data:www-data ${remoteUpdates}/* ${remoteReleases}/* && chmod 644 ${remoteUpdates}/* ${remoteReleases}/*"`
      : '# (No manifest files found in release directory)',
    '# 3. Verify live feed headers (manifests uncached + 200 OK)',
    `curl -fsSI https://mahibrowser.com/update/latest.yml`,
    `node 12_SCRIPTS/publish-release.cjs --verify-live --version ${version}`,
  ];

  return { updateBinaries, releaseBinaries, manifestFiles, commands };
}

async function verifyLiveFeed(baseUrl, expectedVersion, options = {}) {
  const results = [];
  const checkManifest = async (relPath, required) => {
    const url = `${baseUrl}${relPath}`;
    const res = await fetch(url, { method: 'GET' });
    const cacheControl = res.headers.get('cache-control') || '';
    const body = res.ok ? await res.text() : '';
    let parsedVersion = '';

    if (res.ok && relPath.endsWith('.json')) {
      try {
        parsedVersion = String(JSON.parse(body).version || '');
      } catch {
        parsedVersion = 'INVALID_JSON';
      }
    } else if (res.ok && relPath.endsWith('.yml')) {
      parsedVersion = parseBuilderYamlManifest(body).version;
    }

    const noCacheOk = /no-store/i.test(cacheControl) && /no-cache/i.test(cacheControl);
    const enforceVersion = required || Boolean(options.allPlatforms);
    const versionOk = !expectedVersion || !enforceVersion || parsedVersion === expectedVersion;
    const passed = res.ok ? noCacheOk && versionOk : !required;

    results.push({
      endpoint: relPath,
      status: res.status,
      required,
      noCacheOk,
      version: parsedVersion || '-',
      passed,
    });
  };

  const checkHeadBinary = async (relPath) => {
    const url = `${baseUrl}${relPath}`;
    const res = await fetch(url, { method: 'HEAD' });
    const size = Number(res.headers.get('content-length') || '0');
    const cacheControl = res.headers.get('cache-control') || '';
    results.push({
      endpoint: relPath,
      status: res.status,
      required: true,
      noCacheOk: /max-age=/i.test(cacheControl),
      version: `${size} bytes`,
      passed: res.ok && size > 10_000_000,
    });
  };

  await checkManifest('/update/latest.yml', true);
  await checkManifest('/update/latest.json', true);
  await checkManifest('/update/latest-mac.yml', false);
  await checkManifest('/update/latest-linux.yml', false);
  await checkHeadBinary('/download/setup');
  await checkHeadBinary('/download/portable');

  return {
    passed: results.every((r) => r.passed),
    results,
  };
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.verifyLive) {
    console.log(`[ReleasePublish] Probing live update feed at ${args.feedBaseUrl}...`);
    const report = await verifyLiveFeed(args.feedBaseUrl, args.version, {
      allPlatforms: args.allPlatforms,
    });
    for (const row of report.results) {
      console.log(
        `  ${row.passed ? 'PASS' : 'FAIL'} ${row.endpoint} -> HTTP ${row.status} | cacheOk=${row.noCacheOk} | detail=${row.version}`
      );
    }
    if (!report.passed) {
      process.exitCode = 1;
    }
    return;
  }

  if (args.generate) {
    generateReleaseManifest({
      releaseDir: args.dir,
      version: args.version,
      releaseNotes: args.notes,
    });
  }

  const verification = verifyReleaseArtifacts({
    releaseDir: args.dir,
    version: args.version,
  });

  if (!verification.valid) {
    console.error('[ReleasePublish] Release artifact verification FAILED:');
    for (const err of verification.errors) {
      console.error(`  - ${err}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(
    `[ReleasePublish] Verified v${verification.version} manifests: ${verification.verifiedManifests.join(', ')}`
  );
  const plan = buildAtomicVpsSyncPlan({
    releaseDir: verification.releaseDir,
    version: verification.version,
  });
  console.log('\n[ReleasePublish] Atomic VPS Sync Commands:');
  for (const line of plan.commands) {
    console.log(line);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[ReleasePublish] Fatal error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}

module.exports = {
  parseCliArgs,
  buildAtomicVpsSyncPlan,
  verifyLiveFeed,
};
