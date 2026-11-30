/**
 * MAHI BROWSER — Windows Authenticode Signing Pipeline
 *
 * Supports secure CI/CD signing via environment variables:
 * - WIN_CSC_LINK or CSC_LINK (Path to PKCS#12 / PFX file or base64-encoded PFX payload)
 * - WIN_CSC_KEY_PASSWORD or CSC_KEY_PASSWORD (Password for certificate)
 * - CERT_THUMBPRINT or WIN_CERT_THUMBPRINT (FIPS hardware token / Windows certificate store SHA-1 thumbprint)
 * - SIGNTOOL_PATH (Optional path to signtool.exe)
 * - MAHI_REQUIRE_SIGNING=1 (Strict mode: fail instead of skipping when credentials are missing)
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function isTruthyEnv(val) {
  return val === '1' || val === 'true';
}

function isSigningRequired(env = process.env) {
  return isTruthyEnv(env.MAHI_REQUIRE_SIGNING) || isTruthyEnv(env.MAHI_PRODUCTION_RELEASE);
}

function resolveSigntool(env = process.env) {
  if (env.SIGNTOOL_PATH && fs.existsSync(env.SIGNTOOL_PATH)) {
    return env.SIGNTOOL_PATH;
  }
  const defaultKits = [
    'C:\\Program Files (x86)\\Windows Kits\\10\\bin\\10.0.19041.0\\x64\\signtool.exe',
    'C:\\Program Files (x86)\\Windows Kits\\10\\bin\\10.0.22621.0\\x64\\signtool.exe',
    'C:\\Program Files (x86)\\Windows Kits\\10\\App Certification Kit\\signtool.exe',
  ];
  for (const p of defaultKits) {
    if (fs.existsSync(p)) return p;
  }
  return 'signtool.exe';
}

function resolvePfxCertificateFile(certLink) {
  if (!certLink || typeof certLink !== 'string') {
    return { pfxPath: null, cleanupTemp: false };
  }
  const trimmed = certLink.trim();
  if (fs.existsSync(trimmed)) {
    return { pfxPath: trimmed, cleanupTemp: false };
  }

  const looksLikePath = /[\\/]/.test(trimmed) || /\.(pfx|p12)$/i.test(trimmed);
  if (looksLikePath) {
    throw new Error(`[Authenticode:ERROR] Certificate file not found at WIN_CSC_LINK path: ${trimmed}`);
  }

  const base64Clean = trimmed.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  const decoded = Buffer.from(base64Clean, 'base64');
  if (decoded.length < 32) {
    throw new Error('[Authenticode:ERROR] WIN_CSC_LINK value is neither a readable file path nor valid base64 PKCS#12 data.');
  }

  const tempPfx = path.join(os.tmpdir(), `mahi-win-cert-${process.pid}-${Date.now()}.pfx`);
  fs.writeFileSync(tempPfx, decoded, { mode: 0o600 });
  return { pfxPath: tempPfx, cleanupTemp: true };
}

async function sign(configuration) {
  const targetPath = configuration?.path;
  const certLink = process.env.WIN_CSC_LINK || process.env.CSC_LINK;
  const certPassword = process.env.WIN_CSC_KEY_PASSWORD || process.env.CSC_KEY_PASSWORD;
  const certThumbprint = process.env.CERT_THUMBPRINT || process.env.WIN_CERT_THUMBPRINT;

  if (!targetPath) {
    return;
  }

  const signtool = resolveSigntool();
  const timestampServer = process.env.TIMESTAMP_SERVER || 'http://timestamp.digicert.com';

  // 1A. Production Hardware Token / Certificate Store Mode (FIPS 140-2 USB Dongle / Cloud HSM)
  if (certThumbprint) {
    console.log(`[Authenticode:PRODUCTION:HARDWARE_TOKEN] Signing artifact: ${path.basename(targetPath)}`);
    try {
      execFileSync(
        signtool,
        [
          'sign',
          '/sha1',
          certThumbprint,
          '/fd',
          'sha256',
          '/d',
          'MAHI Browser — By Mahipal Choudhary',
          '/du',
          'https://mahibrowser.com',
          '/tr',
          timestampServer,
          '/td',
          'sha256',
          targetPath,
        ],
        { stdio: 'inherit' }
      );
      console.log(`[Authenticode:PRODUCTION] Successfully signed with Authenticode token: ${path.basename(targetPath)}`);
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[Authenticode:ERROR] Signtool signing failed: ${msg}`);
      throw err;
    }
  }

  // 1B. Production PFX File / Base64 Mode
  if (certLink) {
    if (!certPassword) {
      throw new Error('[Authenticode:ERROR] WIN_CSC_KEY_PASSWORD / CSC_KEY_PASSWORD is required when WIN_CSC_LINK is set.');
    }
    const { pfxPath, cleanupTemp } = resolvePfxCertificateFile(certLink);
    console.log(`[Authenticode:PRODUCTION:PFX] Signing artifact: ${path.basename(targetPath)}`);
    try {
      execFileSync(
        signtool,
        [
          'sign',
          '/f',
          pfxPath,
          '/p',
          certPassword,
          '/fd',
          'sha256',
          '/d',
          'MAHI Browser — By Mahipal Choudhary',
          '/du',
          'https://mahibrowser.com',
          '/tr',
          timestampServer,
          '/td',
          'sha256',
          targetPath,
        ],
        { stdio: 'inherit' }
      );
      console.log(`[Authenticode:PRODUCTION] Successfully signed with Authenticode PFX: ${path.basename(targetPath)}`);
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[Authenticode:ERROR] Signtool signing failed: ${msg}`);
      throw err;
    } finally {
      if (cleanupTemp && pfxPath) {
        try {
          fs.unlinkSync(pfxPath);
        } catch (cleanupErr) {
          console.warn(
            `[Authenticode:WARN] Could not remove temporary PFX file: ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`
          );
        }
      }
    }
  }

  // 2. Strict Signing Gate (Production Release CI / MAHI_REQUIRE_SIGNING=1)
  if (isSigningRequired(process.env)) {
    throw new Error(
      `[Authenticode:REQUIRED] Code signing credentials are required (set WIN_CSC_LINK + WIN_CSC_KEY_PASSWORD or CERT_THUMBPRINT) to sign ${path.basename(targetPath)}.`
    );
  }

  // 3. Development / Local Build Mode: Informative advisory without breaking dev packaging
  console.log(
    `[Authenticode:CONFIGURED] No code signing certificate found in environment (WIN_CSC_LINK / CERT_THUMBPRINT). ` +
      `Skipping binary signing for: ${path.basename(targetPath)}. ` +
      `STATUS: PRODUCTION CODE SIGNING CREDENTIAL REQUIRED.`
  );
}

exports.default = sign;
exports.isSigningRequired = isSigningRequired;
exports.resolveSigntool = resolveSigntool;
