const fs = require('node:fs');
const path = require('node:path');

const landingDir = path.resolve(__dirname, '..');
const assetsDir = path.join(landingDir, 'assets');
const publicDir = path.join(landingDir, 'public');
const targetAssets = path.join(publicDir, 'assets');

if (!fs.existsSync(publicDir)) {
  fs.mkdirSync(publicDir, { recursive: true });
}

if (!fs.existsSync(targetAssets)) {
  try {
    const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(assetsDir, targetAssets, symlinkType);
    console.log(`[prepare-public] Linked ${assetsDir} -> ${targetAssets}`);
  } catch (err) {
    console.log(`[prepare-public] Symlink failed (${err.message}), falling back to recursive copy...`);
    fs.cpSync(assetsDir, targetAssets, { recursive: true });
    console.log(`[prepare-public] Copied ${assetsDir} -> ${targetAssets}`);
  }
}

// Keep static export index.html & version metadata synchronized with package.json & theme.html
const rootPkgPath = path.join(landingDir, '..', 'package.json');
const rootPkg = fs.existsSync(rootPkgPath) ? JSON.parse(fs.readFileSync(rootPkgPath, 'utf8')) : null;
const appVersion = rootPkg?.version || '1.7.0';
const themeHtmlPath = path.join(publicDir, 'theme.html');
const indexHtmlPath = path.join(publicDir, 'index.html');
if (fs.existsSync(themeHtmlPath)) {
  let themeText = fs.readFileSync(themeHtmlPath, 'utf8');
  const nextThemeText = themeText
    .replace(/MAHI Browser v\d+\.\d+\.\d+ Released/g, `MAHI Browser v${appVersion} Released`)
    .replace(/MAHI Browser \(v\d+\.\d+\.\d+\)/g, `MAHI Browser (v${appVersion})`)
    .replace(/MAHI Browser v\d+\.\d+\.\d+/g, `MAHI Browser v${appVersion}`)
    .replace(/Download v\d+\.\d+\.\d+ Free/g, `Download v${appVersion} Free`)
    .replace(/BENCHMARKS &amp; FEATURES • v\d+\.\d+\.\d+|TECHNICAL OVERVIEW &amp; BENCHMARKS • v\d+\.\d+\.\d+/g, `TECHNICAL OVERVIEW &amp; BENCHMARKS • v${appVersion}`)
    .replace(/"softwareVersion":"[^"]+"/g, `"softwareVersion":"${appVersion}"`);
  if (nextThemeText !== themeText) {
    fs.writeFileSync(themeHtmlPath, nextThemeText, 'utf8');
    themeText = nextThemeText;
    console.log(`[prepare-public] Synchronized theme.html version markers -> v${appVersion}`);
  }
  const themeContent = Buffer.from(themeText, 'utf8');
  const currentIndex = fs.existsSync(indexHtmlPath) ? fs.readFileSync(indexHtmlPath) : null;
  if (!currentIndex || !themeContent.equals(currentIndex)) {
    fs.writeFileSync(indexHtmlPath, themeContent);
    console.log('[prepare-public] Synchronized public/theme.html -> public/index.html');
  }
}
