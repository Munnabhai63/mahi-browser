/**
 * MAHI BROWSER — macOS Developer ID Signing, Hardened Runtime & Notarization Pipeline
 * Batch P0-D Architecture
 *
 * Implements:
 * - Apple Developer ID Application Signing
 * - macOS Hardened Runtime (--options runtime) with entitlements
 * - App Store Connect Notarytool submission & verification
 * - Apple Ticket Stapling (xcrun stapler staple)
 * - Gatekeeper verification (spctl --assess --type execute)
 * - Strict Gate: fails when MAHI_REQUIRE_SIGNING=1 / MAHI_PRODUCTION_RELEASE=1 without credentials
 * - Honest Dev Advisory Gate: if unset in local dev builds, reports CONFIGURED / CREDENTIALS REQUIRED
 *
 * NEVER commit private keys (.p12, .p8), passwords, or App Store Connect secrets.
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function isTruthyEnv(val) {
  return val === '1' || val === 'true';
}

function isSigningRequired(env = process.env) {
  return isTruthyEnv(env.MAHI_REQUIRE_SIGNING) || isTruthyEnv(env.MAHI_PRODUCTION_RELEASE);
}

async function signMac(context) {
  const appOutDir = context?.appOutDir;
  if (!appOutDir) {
    return;
  }

  const appPath = fs.existsSync(path.join(appOutDir, 'MAHI Browser.app'))
    ? path.join(appOutDir, 'MAHI Browser.app')
    : path.join(appOutDir, 'MAHI BROWSER.app');

  const appleCert = process.env.CSC_LINK || process.env.MAC_CSC_LINK;
  const certPassword = process.env.CSC_KEY_PASSWORD || process.env.MAC_CSC_KEY_PASSWORD;
  const appleId = process.env.APPLE_ID;
  const applePassword = process.env.APPLE_APP_SPECIFIC_PASSWORD || process.env.APPLE_PASSWORD;
  const appleTeamId = process.env.APPLE_TEAM_ID;

  const apiKey = process.env.APPLE_API_KEY;
  const apiIssuer = process.env.APPLE_API_ISSUER;
  const apiKeyId = process.env.APPLE_API_KEY_ID;

  const hasApiKeyNotary = Boolean(apiKey && apiIssuer && apiKeyId);
  const hasAppleIdNotary = Boolean(appleId && applePassword && appleTeamId);

  if (appleCert && (!certPassword || (!hasApiKeyNotary && !hasAppleIdNotary))) {
    throw new Error(
      '[macOS:ERROR] Incomplete macOS signing/notarization credentials: set CSC_KEY_PASSWORD and either (APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID) or (APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER).'
    );
  }

  // 1. Production macOS Signing & Notarization Gate
  if (appleCert && certPassword && (hasApiKeyNotary || hasAppleIdNotary)) {
    console.log(`[macOS:PRODUCTION] Beginning Developer ID Application signing and notarization for ${appPath}`);
    try {
      const entitlements = path.join(__dirname, '..', '13_ASSETS', 'resources', 'entitlements.mac.plist');

      // A. Deep code sign with hardened runtime
      execFileSync(
        'codesign',
        ['--deep', '--force', '--options', 'runtime', '--entitlements', entitlements, '--sign', 'Developer ID Application', appPath],
        { stdio: 'inherit' }
      );

      // B. Notarize with Apple Notarytool
      console.log('[macOS:PRODUCTION] Submitting to Apple Notary Service...');
      if (hasApiKeyNotary) {
        execFileSync(
          'xcrun',
          ['notarytool', 'submit', appPath, '--key', apiKey, '--key-id', apiKeyId, '--issuer', apiIssuer, '--wait'],
          { stdio: 'inherit' }
        );
      } else {
        execFileSync(
          'xcrun',
          ['notarytool', 'submit', appPath, '--apple-id', appleId, '--password', applePassword, '--team-id', appleTeamId, '--wait'],
          { stdio: 'inherit' }
        );
      }

      // C. Staple notarization ticket
      console.log('[macOS:PRODUCTION] Stapling ticket to application...');
      execFileSync('xcrun', ['stapler', 'staple', appPath], { stdio: 'inherit' });

      // D. Verify with Gatekeeper
      console.log('[macOS:PRODUCTION] Verifying Gatekeeper compliance...');
      execFileSync('spctl', ['--assess', '--type', 'execute', '--verbose', appPath], { stdio: 'inherit' });

      console.log('[macOS:PRODUCTION] Successfully signed, notarized, and stapled MAHI BROWSER for macOS.');
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[macOS:ERROR] Code signing or notarization failed: ${msg}`);
      throw err;
    }
  }

  // 2. Strict Signing Gate (Production Release CI / MAHI_REQUIRE_SIGNING=1)
  if (isSigningRequired(process.env)) {
    throw new Error(
      `[macOS:REQUIRED] Apple Developer ID signing and notarization credentials are required for ${path.basename(appPath)} when MAHI_REQUIRE_SIGNING=1.`
    );
  }

  // 3. Development / Local Build Advisory Mode
  console.log(
    `[macOS:CONFIGURED] No Apple Developer ID or Notarization credentials found in environment. ` +
      `Skipping notarization step for ${appPath}. ` +
      `STATUS: PRODUCTION SIGNING AND NOTARIZATION CREDENTIAL REQUIRED.`
  );
}

exports.default = signMac;
exports.isSigningRequired = isSigningRequired;
