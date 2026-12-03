/**
 * MAHI BROWSER — Release Manifest, Integrity Checksum & Validation Helper
 *
 * Generates cryptographic release manifests (latest.json and latest-beta.json)
 * containing SHA-256 and SHA-512 checksums, file sizes, and release metadata,
 * and validates electron-builder YAML manifests (`latest.yml`, `latest-mac.yml`, `latest-linux.yml`).
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function calculateHash(filePath, algorithm, encoding = 'hex') {
  const hash = crypto.createHash(algorithm);
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    for (;;) {
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, null);
      if (bytesRead <= 0) break;
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
    return hash.digest(encoding);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Lightweight deterministic parser for electron-builder latest*.yml manifests.
 * Avoids external YAML dependencies in release scripts while enforcing strict field checks.
 */
function parseBuilderYamlManifest(ymlContent) {
  const lines = String(ymlContent || '').split(/\r?\n/);
  let version = '';
  let releaseDate = '';
  let topPath = '';
  let topSha512 = '';
  const files = [];
  let inFiles = false;
  let currentFile = null;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    if (trimmed === 'files:') {
      inFiles = true;
      currentFile = null;
      continue;
    }

    if (inFiles) {
      if (rawLine.startsWith('  - ')) {
        if (currentFile) files.push(currentFile);
        currentFile = {};
        const rest = trimmed.slice(2).trim();
        const sep = rest.indexOf(':');
        if (sep !== -1) {
          const k = rest.slice(0, sep).trim();
          const v = rest.slice(sep + 1).trim().replace(/^['"]|['"]$/g, '');
          currentFile[k] = k === 'size' ? Number(v) : v;
        }
        continue;
      }
      if (rawLine.startsWith('    ') && currentFile) {
        const sep = trimmed.indexOf(':');
        if (sep !== -1) {
          const k = trimmed.slice(0, sep).trim();
          const v = trimmed.slice(sep + 1).trim().replace(/^['"]|['"]$/g, '');
          currentFile[k] = k === 'size' ? Number(v) : v;
        }
        continue;
      }
      if (currentFile) {
        files.push(currentFile);
        currentFile = null;
      }
      inFiles = false;
    }

    const sep = trimmed.indexOf(':');
    if (sep !== -1) {
      const key = trimmed.slice(0, sep).trim();
      const val = trimmed.slice(sep + 1).trim().replace(/^['"]|['"]$/g, '');
      if (key === 'version') version = val;
      else if (key === 'releaseDate') releaseDate = val;
      else if (key === 'path') topPath = val;
      else if (key === 'sha512') topSha512 = val;
    }
  }

  if (currentFile) files.push(currentFile);
  return { version, releaseDate, path: topPath, sha512: topSha512, files };
}

function resolveChangelogReleaseNotes(version) {
  try {
    const changelogPath = path.join(__dirname, '..', 'CHANGELOG.md');
    if (!fs.existsSync(changelogPath)) return null;
    const raw = fs.readFileSync(changelogPath, 'utf8');
    const escaped = String(version).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const headingMatch = raw.match(new RegExp(`^##\\s+\\[?v?${escaped}\\]?[^\\r\\n]*$`, 'm'));
    if (!headingMatch || headingMatch.index === undefined) return null;
    const afterHeading = raw.slice(headingMatch.index + headingMatch[0].length);
    const nextHeadingIdx = afterHeading.search(/^##\s+/m);
    const section = (nextHeadingIdx >= 0 ? afterHeading.slice(0, nextHeadingIdx) : afterHeading).trim();
    const bullets = section
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith('- '))
      .map((line) => line.slice(2).trim())
      .filter(Boolean);
    return bullets.length > 0 ? bullets.join('\n') : null;
  } catch {
    return null;
  }
}

function generateReleaseManifest(options = {}) {
  const releaseDir = options.releaseDir || path.join(__dirname, '..', 'release');
  const pkgPath = path.join(__dirname, '..', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

  const version = options.version || pkg.version || '1.0.0';
  const channel = options.channel || (version.includes('beta') ? 'BETA' : 'STABLE');
  const releaseNotes =
    options.releaseNotes ||
    process.env.MAHI_RELEASE_NOTES ||
    resolveChangelogReleaseNotes(version) ||
    `MAHI Browser v${version}: Stability, anti-detect fingerprint, and security updates.`;

  if (!fs.existsSync(releaseDir)) {
    fs.mkdirSync(releaseDir, { recursive: true });
  }

  // Find Windows installer binaries inside releaseDir (exclude elevate helpers & -latest copies)
  const allExes = fs
    .readdirSync(releaseDir)
    .filter((f) => f.endsWith('.exe') && !f.includes('elevate') && !f.includes('-latest'));
  const setupExes = allExes.filter((f) => /Setup/.test(f));
  if (setupExes.length !== 1) {
    throw new Error(`Expected exactly one Setup exe, found: ${setupExes.join(', ')}`);
  }

  const manifestFiles = allExes.map((fileName) => {
    const fullPath = path.join(releaseDir, fileName);
    const stats = fs.statSync(fullPath);
    const sha256 = calculateHash(fullPath, 'sha256', 'hex');
    const sha512 = calculateHash(fullPath, 'sha512', 'hex');

    return {
      name: fileName,
      url: `https://mahibrowser.com/update/${encodeURIComponent(fileName)}`,
      size: stats.size,
      sha256,
      sha512,
      arch: 'x64',
    };
  });

  const primaryFile = manifestFiles.find((f) => f.name === setupExes[0]);
  if (!primaryFile) throw new Error('Setup exe missing from manifest files');

  const manifest = {
    version,
    primaryArtifact: primaryFile.name,
    releaseDate: new Date().toISOString(),
    channel,
    minAppVersion: '1.0.0',
    mandatory: Boolean(options.mandatory),
    releaseNotes,
    sha256: primaryFile.sha256,
    sha512: primaryFile.sha512,
    files: manifestFiles,
  };

  const outputName = channel === 'BETA' ? 'latest-beta.json' : 'latest.json';
  const outputPath = path.join(releaseDir, outputName);
  fs.writeFileSync(outputPath, JSON.stringify(manifest, null, 2), 'utf8');

  console.log(`[ReleaseManifest] Generated ${outputName} for v${version} (${manifestFiles.length} file(s))`);
  return manifest;
}

/**
 * Verifies local release artifacts & manifests before uploading to VPS /update/ feed.
 * Validates latest.yml, latest.json, and optional latest-mac.yml / latest-linux.yml.
 */
function verifyReleaseArtifacts(options = {}) {
  const releaseDir = options.releaseDir || path.join(__dirname, '..', 'release');
  const pkgPath = path.join(__dirname, '..', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const expectedVersion = options.version || pkg.version;
  const errors = [];
  const verifiedManifests = [];
  const artifacts = [];

  if (!fs.existsSync(releaseDir)) {
    throw new Error(`Release directory does not exist: ${releaseDir}`);
  }

  const verifyBuilderYml = (ymlFileName, required) => {
    const ymlPath = path.join(releaseDir, ymlFileName);
    if (!fs.existsSync(ymlPath)) {
      if (required) errors.push(`Missing required manifest: ${ymlFileName}`);
      return;
    }

    const parsed = parseBuilderYamlManifest(fs.readFileSync(ymlPath, 'utf8'));
    if (!parsed.version) {
      errors.push(`${ymlFileName}: missing version field`);
      return;
    }
    if (expectedVersion && parsed.version !== expectedVersion) {
      errors.push(`${ymlFileName}: version=${parsed.version} does not match expected ${expectedVersion}`);
    }
    if (!Array.isArray(parsed.files) || parsed.files.length === 0) {
      errors.push(`${ymlFileName}: contains no file entries`);
      return;
    }

    for (const entry of parsed.files) {
      const artifactName = entry.url;
      if (!artifactName) {
        errors.push(`${ymlFileName}: file entry missing url`);
        continue;
      }
      const artifactPath = path.join(releaseDir, artifactName);
      if (!fs.existsSync(artifactPath)) {
        errors.push(`${ymlFileName}: referenced artifact not found on disk: ${artifactName}`);
        continue;
      }

      const actualSize = fs.statSync(artifactPath).size;
      if (typeof entry.size === 'number' && entry.size > 0 && actualSize !== entry.size) {
        errors.push(`${ymlFileName}: size mismatch for ${artifactName} (manifest=${entry.size}, actual=${actualSize})`);
      }

      if (!entry.sha512) {
        errors.push(`${ymlFileName}: missing sha512 for ${artifactName}`);
      } else {
        const actualSha512B64 = calculateHash(artifactPath, 'sha512', 'base64');
        if (actualSha512B64 !== entry.sha512) {
          errors.push(`${ymlFileName}: SHA-512 mismatch for ${artifactName}`);
        }
      }

      const blockmapName = `${artifactName}.blockmap`;
      const hasBlockmap = fs.existsSync(path.join(releaseDir, blockmapName));
      artifacts.push({ name: artifactName, size: actualSize, hasBlockmap, manifest: ymlFileName });
    }

    verifiedManifests.push(ymlFileName);
  };

  verifyBuilderYml('latest.yml', options.requireWindows !== false);
  verifyBuilderYml('latest-mac.yml', Boolean(options.requireMac));
  verifyBuilderYml('latest-linux.yml', Boolean(options.requireLinux));

  const jsonName = expectedVersion?.includes('beta') ? 'latest-beta.json' : 'latest.json';
  const jsonPath = path.join(releaseDir, jsonName);
  if (!fs.existsSync(jsonPath)) {
    if (options.requireJson !== false) errors.push(`Missing required manifest: ${jsonName}`);
  } else {
    try {
      const parsedJson = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      if (expectedVersion && parsedJson.version !== expectedVersion) {
        errors.push(`${jsonName}: version=${parsedJson.version} does not match expected ${expectedVersion}`);
      }
      if (!Array.isArray(parsedJson.files) || parsedJson.files.length === 0) {
        errors.push(`${jsonName}: files array is empty`);
      } else {
        for (const f of parsedJson.files) {
          const artifactPath = path.join(releaseDir, f.name || '');
          if (!f.name || !fs.existsSync(artifactPath)) {
            errors.push(`${jsonName}: referenced file missing: ${f.name || '(unnamed)'}`);
            continue;
          }
          const actualSha256 = calculateHash(artifactPath, 'sha256', 'hex');
          if (f.sha256 && actualSha256 !== String(f.sha256).toLowerCase()) {
            errors.push(`${jsonName}: SHA-256 mismatch for ${f.name}`);
          }
          const actualSha512Hex = calculateHash(artifactPath, 'sha512', 'hex');
          if (f.sha512 && actualSha512Hex !== String(f.sha512).toLowerCase()) {
            errors.push(`${jsonName}: SHA-512 mismatch for ${f.name}`);
          }
        }
      }
      verifiedManifests.push(jsonName);
    } catch (parseErr) {
      errors.push(`${jsonName}: invalid JSON (${parseErr instanceof Error ? parseErr.message : String(parseErr)})`);
    }
  }

  return {
    valid: errors.length === 0,
    version: expectedVersion,
    releaseDir,
    verifiedManifests,
    artifacts,
    errors,
  };
}

if (require.main === module) {
  const customDir = process.argv[2] ? path.resolve(process.argv[2]) : undefined;
  generateReleaseManifest({ releaseDir: customDir });
}

module.exports = {
  generateReleaseManifest,
  calculateHash,
  parseBuilderYamlManifest,
  verifyReleaseArtifacts,
};
