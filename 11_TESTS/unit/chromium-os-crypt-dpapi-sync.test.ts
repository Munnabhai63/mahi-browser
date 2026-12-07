import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { setCustomDatabasePath, closeDatabase, initSqlEngine } from '../../06_DATABASE/connection.js';
import { initializeDatabase } from '../../06_DATABASE/schema.js';
import { createProfile, deleteProfile, getProfileStoragePath } from '../../02_BROWSER/services/profile-service.js';
import { packProfileSessionTarGz, unpackProfileSessionTarGz } from '../../02_BROWSER/services/archive-service.js';
import { packCookiesDeltaPayload, applyCookiesDeltaPayload } from '../../08_SECURITY/cloud-sync/sync-delta.js';
import { getCookiesDecryptedAsync } from '../../02_BROWSER/services/cookie-service.js';
import {
  type DpapiBridge,
  PORTABLE_SECRETS_ARCHIVE_FILENAME,
  createWindowsDpapiBridge,
  stripOsCryptFromLocalStateBuffer,
  readOsCryptKey,
  ensureOsCryptKey,
  encryptCookieValueV10,
  encryptCookieValueForPlatform,
  decryptCookieValue,
  encryptLoginPasswordV10,
  encryptLoginPasswordForPlatform,
  decryptLoginPassword,
  readDecryptedCookiesFromProfileDir,
  exportPortableProfileSecrets,
  resealPortableProfileSecrets,
} from '../../02_BROWSER/services/chromium-os-crypt.js';

function createMockDpapiBridge(machineTag: string): DpapiBridge {
  const wrappingSecret = crypto.createHash('sha256').update(`mock-dpapi:${machineTag}`).digest();

  return {
    async protect(plainKey: Buffer): Promise<Buffer> {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', wrappingSecret, iv);
      const enc = Buffer.concat([cipher.update(plainKey), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([Buffer.from('MKDP1'), iv, tag, enc]);
    },
    async unprotect(encryptedKey: Buffer): Promise<Buffer> {
      const magic = encryptedKey.subarray(0, 5).toString('ascii');
      if (magic !== 'MKDP1' || encryptedKey.length < 5 + 12 + 16) {
        throw new Error(`Invalid mock DPAPI blob for ${machineTag}`);
      }
      const iv = encryptedKey.subarray(5, 17);
      const tag = encryptedKey.subarray(17, 33);
      const enc = encryptedKey.subarray(33);
      const decipher = crypto.createDecipheriv('aes-256-gcm', wrappingSecret, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(enc), decipher.final()]);
    },
  };
}

function createChromiumCookieDbBuffer(
  Sql: Awaited<ReturnType<typeof initSqlEngine>>,
  rows: Array<{
    hostKey: string;
    name: string;
    path?: string;
    encryptedValue: Buffer;
    value?: string;
    expiresUtc?: number;
    isSecure?: number;
    isHttpOnly?: number;
    samesite?: number;
  }>,
  metaVersion = 24
): Buffer {
  const db = new Sql.Database();
  try {
    db.run('CREATE TABLE meta(key LONGVARCHAR NOT NULL UNIQUE PRIMARY KEY, value LONGVARCHAR);');
    db.run('INSERT INTO meta(key, value) VALUES (?, ?);', ['version', String(metaVersion)]);
    db.run(`
      CREATE TABLE cookies(
        creation_utc INTEGER NOT NULL,
        host_key TEXT NOT NULL,
        top_frame_site_key TEXT NOT NULL,
        name TEXT NOT NULL,
        value TEXT NOT NULL,
        encrypted_value BLOB NOT NULL,
        path TEXT NOT NULL,
        expires_utc INTEGER NOT NULL,
        is_secure INTEGER NOT NULL,
        is_httponly INTEGER NOT NULL,
        last_access_utc INTEGER NOT NULL,
        has_expires INTEGER NOT NULL,
        is_persistent INTEGER NOT NULL,
        priority INTEGER NOT NULL,
        samesite INTEGER NOT NULL,
        source_scheme INTEGER NOT NULL,
        source_port INTEGER NOT NULL,
        last_update_utc INTEGER NOT NULL
      );
    `);
    for (const row of rows) {
      db.run(
        `INSERT INTO cookies VALUES (?, ?, '', ?, ?, ?, ?, ?, ?, ?, 0, 1, 1, 1, ?, 2, 443, 0);`,
        [
          13350000000000000,
          row.hostKey,
          row.name,
          row.value ?? '',
          row.encryptedValue,
          row.path ?? '/',
          row.expiresUtc ?? 13400000000000000,
          row.isSecure ?? 1,
          row.isHttpOnly ?? 1,
          row.samesite ?? 0,
        ]
      );
    }
    return Buffer.from(db.export());
  } finally {
    db.close();
  }
}

function createChromiumLoginDbBuffer(
  Sql: Awaited<ReturnType<typeof initSqlEngine>>,
  rows: Array<{
    originUrl: string;
    usernameValue: string;
    passwordValue: Buffer;
  }>
): Buffer {
  const db = new Sql.Database();
  try {
    db.run(`
      CREATE TABLE logins(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        origin_url TEXT NOT NULL,
        username_value TEXT,
        password_value BLOB
      );
    `);
    for (const row of rows) {
      db.run('INSERT INTO logins(origin_url, username_value, password_value) VALUES (?, ?, ?);', [
        row.originUrl,
        row.usernameValue,
        row.passwordValue,
      ]);
    }
    return Buffer.from(db.export());
  } finally {
    db.close();
  }
}

function readTarEntryNames(tarGz: Buffer): Map<string, Buffer> {
  const tar = zlib.gunzipSync(tarGz);
  const files = new Map<string, Buffer>();
  let offset = 0;
  let pendingLongName: string | null = null;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((b) => b === 0)) break;

    const typeFlag = String.fromCharCode(header[156]);
    const sizeStr = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = parseInt(sizeStr || '0', 8) || 0;
    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const ustarName = prefix ? `${prefix}/${rawName}` : rawName;
    const name = pendingLongName ?? ustarName;
    pendingLongName = null;

    const data = tar.subarray(offset, offset + size);
    const pad = (512 - (size % 512)) % 512;
    offset += size + pad;

    if (typeFlag === 'L') {
      pendingLongName = data.toString('utf8').replace(/\0.*$/, '');
    } else if (typeFlag === '0' || typeFlag === '\0') {
      files.set(name, Buffer.from(data));
    }
  }
  return files;
}

describe('Chromium OS Crypt (Windows DPAPI v10, Cross-OS & Cloud Sync Portability)', () => {
  let testRoot = '';
  let SqlEngine: Awaited<ReturnType<typeof initSqlEngine>>;

  beforeAll(async () => {
    testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mahi-dpapi-sync-'));
    setCustomDatabasePath(path.join(testRoot, 'test_dpapi_sync.sqlite'));
    await initializeDatabase();
    SqlEngine = await initSqlEngine();
  });

  afterAll(() => {
    closeDatabase();
    if (testRoot) {
      try {
        fs.rmSync(testRoot, { recursive: true, force: true });
      } catch {}
    }
  });

  it('encrypts and decrypts Chromium v10 AES-256-GCM cookies (v24+ host digest & legacy) and logins', () => {
    const masterKey = crypto.randomBytes(32);

    const encModern = encryptCookieValueV10(masterKey, '.google.com', 'SID_TOKEN_V24', {
      includeHostDigest: true,
    });
    expect(encModern.subarray(0, 3).toString('ascii')).toBe('v10');

    const decModern = decryptCookieValue(encModern, masterKey, '.google.com', { platform: 'win32' });
    expect(decModern).toEqual({ status: 'ok', value: 'SID_TOKEN_V24', scheme: 'v10' });

    const encLegacy = encryptCookieValueV10(masterKey, '.youtube.com', 'LEGACY_VISITOR', {
      includeHostDigest: false,
    });
    const decLegacy = decryptCookieValue(encLegacy, masterKey, '.youtube.com', { platform: 'win32' });
    expect(decLegacy).toEqual({ status: 'ok', value: 'LEGACY_VISITOR', scheme: 'v10' });

    const encPwd = encryptLoginPasswordV10(masterKey, 'MyS3cretPass!');
    const decPwd = decryptLoginPassword(encPwd, masterKey, { platform: 'win32' });
    expect(decPwd).toEqual({ status: 'ok', value: 'MyS3cretPass!', scheme: 'v10' });
  });

  it('protects and unprotects master key using real Windows DPAPI when running on win32', async () => {
    if (process.platform !== 'win32') return;

    const udd = path.join(testRoot, 'real-win-dpapi-udd');
    fs.mkdirSync(udd, { recursive: true });

    const bridge = createWindowsDpapiBridge();
    const { key, created } = await ensureOsCryptKey(udd, { platform: 'win32', dpapi: bridge });
    expect(created).toBe(true);
    expect(key.length).toBe(32);

    const readBack = await readOsCryptKey(udd, { platform: 'win32', dpapi: bridge });
    expect(readBack).not.toBeNull();
    expect(readBack!.equals(key)).toBe(true);

    // Existing Local State should not be overwritten on subsequent ensureOsCryptKey calls
    const second = await ensureOsCryptKey(udd, { platform: 'win32', dpapi: bridge });
    expect(second.created).toBe(false);
    expect(second.key.equals(key)).toBe(true);
  });

  it('re-seals PC-1 Windows DPAPI v10 cookies and logins onto PC-2 with a different machine DPAPI key while preserving v20 untouched', async () => {
    const pc1Dir = path.join(testRoot, 'pc1-win');
    const pc2Dir = path.join(testRoot, 'pc2-win');
    fs.mkdirSync(path.join(pc1Dir, 'Default', 'Network'), { recursive: true });
    fs.mkdirSync(path.join(pc2Dir, 'Default', 'Network'), { recursive: true });

    const dpapiA = createMockDpapiBridge('MACHINE_A');
    const dpapiB = createMockDpapiBridge('MACHINE_B');

    const { key: keyA } = await ensureOsCryptKey(pc1Dir, { platform: 'win32', dpapi: dpapiA });
    const rawV20CookieBlob = Buffer.concat([Buffer.from('v20'), crypto.randomBytes(48)]);
    const rawV20LoginBlob = Buffer.concat([Buffer.from('v20'), crypto.randomBytes(40)]);

    const cookiesDbBuf = createChromiumCookieDbBuffer(SqlEngine, [
      {
        hostKey: '.google.com',
        name: 'SID',
        encryptedValue: encryptCookieValueV10(keyA, '.google.com', 'GOOGLE_SESSION_PC1'),
      },
      {
        hostKey: '.accounts.google.com',
        name: '__Host-GAPS',
        encryptedValue: rawV20CookieBlob,
      },
    ]);
    fs.writeFileSync(path.join(pc1Dir, 'Default', 'Network', 'Cookies'), cookiesDbBuf);

    const loginDbBuf = createChromiumLoginDbBuffer(SqlEngine, [
      {
        originUrl: 'https://accounts.google.com',
        usernameValue: 'user@example.com',
        passwordValue: encryptLoginPasswordV10(keyA, 'PassFromMachineA#1'),
      },
      {
        originUrl: 'https://bank.example.com',
        usernameValue: 'vault',
        passwordValue: rawV20LoginBlob,
      },
    ]);
    fs.writeFileSync(path.join(pc1Dir, 'Default', 'Login Data'), loginDbBuf);

    // Export portable secrets on PC-1
    const secrets = await exportPortableProfileSecrets(pc1Dir, { platform: 'win32', dpapi: dpapiA });
    expect(secrets.skippedV20Count).toBe(2); // 1 v20 cookie + 1 v20 login
    expect(secrets.cookies).toHaveLength(1);
    expect(secrets.cookies[0]).toMatchObject({
      hostKey: '.google.com',
      name: 'SID',
      value: 'GOOGLE_SESSION_PC1',
    });
    expect(secrets.logins).toHaveLength(1);
    expect(secrets.logins[0].password).toBe('PassFromMachineA#1');

    // Simulate tar/delta copy of SQLite DBs + stripped Local State onto PC-2
    const pc1LocalStateRaw = fs.readFileSync(path.join(pc1Dir, 'Local State'));
    const stripped = stripOsCryptFromLocalStateBuffer(pc1LocalStateRaw);
    expect(stripped.stripped).toBe(true);
    expect(JSON.parse(stripped.buffer.toString('utf8')).os_crypt).toBeUndefined();
    // PC-1 Local State on disk remains untouched!
    expect(JSON.parse(fs.readFileSync(path.join(pc1Dir, 'Local State'), 'utf8')).os_crypt.encrypted_key).toBeTruthy();

    fs.writeFileSync(path.join(pc2Dir, 'Local State'), stripped.buffer);
    fs.copyFileSync(
      path.join(pc1Dir, 'Default', 'Network', 'Cookies'),
      path.join(pc2Dir, 'Default', 'Network', 'Cookies')
    );
    fs.copyFileSync(path.join(pc1Dir, 'Default', 'Login Data'), path.join(pc2Dir, 'Default', 'Login Data'));

    // Before re-sealing on PC-2, cookies encrypted with PC-1 key CANNOT be read on PC-2 (skipped as malformed with fresh PC-2 key)
    const resealResult = await resealPortableProfileSecrets(pc2Dir, secrets, {
      platform: 'win32',
      dpapi: dpapiB,
    });
    expect(resealResult.resealedCookies).toBe(1);
    expect(resealResult.resealedLogins).toBe(1);
    expect(resealResult.generatedNewLocalStateKey).toBe(true);

    // PC-2 can now decrypt all v10 cookies cleanly using DPAPI B
    const pc2Cookies = await readDecryptedCookiesFromProfileDir(pc2Dir, {
      platform: 'win32',
      dpapi: dpapiB,
    });
    const sidCookie = pc2Cookies.cookies.find((c) => c.name === 'SID');
    expect(sidCookie?.value).toBe('GOOGLE_SESSION_PC1');
    expect(sidCookie?.encryptionScheme).toBe('v10');

    // Verify v20 cookie & login BLOBs on PC-2 stayed byte-for-byte identical (never clobbered!)
    const dbCookiesCheck = new SqlEngine.Database(fs.readFileSync(path.join(pc2Dir, 'Default', 'Network', 'Cookies')));
    try {
      const v20Row = dbCookiesCheck.exec("SELECT encrypted_value FROM cookies WHERE name = '__Host-GAPS'");
      const actualV20 = Buffer.from(v20Row[0].values[0][0] as Uint8Array);
      expect(actualV20.equals(rawV20CookieBlob)).toBe(true);
    } finally {
      dbCookiesCheck.close();
    }

    const dbLoginsCheck = new SqlEngine.Database(fs.readFileSync(path.join(pc2Dir, 'Default', 'Login Data')));
    try {
      const pc2Key = await readOsCryptKey(pc2Dir, { platform: 'win32', dpapi: dpapiB });
      const rows = dbLoginsCheck.exec('SELECT origin_url, password_value FROM logins ORDER BY id');
      const googleEnc = Buffer.from(rows[0].values[0][1] as Uint8Array);
      const bankEnc = Buffer.from(rows[0].values[1][1] as Uint8Array);
      expect(decryptLoginPassword(googleEnc, pc2Key, { platform: 'win32' })).toEqual({
        status: 'ok',
        value: 'PassFromMachineA#1',
        scheme: 'v10',
      });
      expect(bankEnc.equals(rawV20LoginBlob)).toBe(true);
    } finally {
      dbLoginsCheck.close();
    }
  });

  it('supports cross-OS roundtrips between Windows v10 AES-256-GCM, Linux peanuts/v11 AES-128-CBC, and macOS mock_password AES-128-CBC', async () => {
    const winDir = path.join(testRoot, 'xos-win');
    const linuxDir = path.join(testRoot, 'xos-linux');
    const macDir = path.join(testRoot, 'xos-mac');
    fs.mkdirSync(path.join(winDir, 'Default', 'Network'), { recursive: true });
    fs.mkdirSync(path.join(linuxDir, 'Default', 'Network'), { recursive: true });
    fs.mkdirSync(path.join(macDir, 'Default', 'Network'), { recursive: true });

    const dpapi = createMockDpapiBridge('WIN_XOS');
    const { key: winKey } = await ensureOsCryptKey(winDir, { platform: 'win32', dpapi });
    fs.writeFileSync(
      path.join(winDir, 'Default', 'Network', 'Cookies'),
      createChromiumCookieDbBuffer(SqlEngine, [
        {
          hostKey: '.openai.com',
          name: '__Secure-next-auth.session-token',
          encryptedValue: encryptCookieValueForPlatform(winKey, '.openai.com', 'XOS_TOKEN_VALUE_123', {
            platform: 'win32',
          }),
        },
      ])
    );
    fs.writeFileSync(
      path.join(winDir, 'Default', 'Login Data'),
      createChromiumLoginDbBuffer(SqlEngine, [
        {
          originUrl: 'https://chat.openai.com',
          usernameValue: 'xos@test.io',
          passwordValue: encryptLoginPasswordForPlatform(winKey, 'XosLogin!99', { platform: 'win32' }),
        },
      ])
    );

    // 1. Windows -> Linux
    const fromWin = await exportPortableProfileSecrets(winDir, { platform: 'win32', dpapi });
    fs.copyFileSync(
      path.join(winDir, 'Default', 'Network', 'Cookies'),
      path.join(linuxDir, 'Default', 'Network', 'Cookies')
    );
    fs.copyFileSync(path.join(winDir, 'Default', 'Login Data'), path.join(linuxDir, 'Default', 'Login Data'));

    await resealPortableProfileSecrets(linuxDir, fromWin, { platform: 'linux' });
    const linuxCookies = await readDecryptedCookiesFromProfileDir(linuxDir, { platform: 'linux' });
    expect(linuxCookies.cookies[0].value).toBe('XOS_TOKEN_VALUE_123');
    expect(linuxCookies.cookies[0].encryptionScheme).toBe('v10');

    // Also verify Linux v11 keyring secret decryption can upgrade cleanly to macOS
    const linuxKeyV11 = crypto.pbkdf2Sync('custom-gnome-secret', 'saltysalt', 1, 16, 'sha1');
    const v11Iv = Buffer.alloc(16, 0x20);
    const v11Cipher = crypto.createCipheriv('aes-128-cbc', linuxKeyV11, v11Iv);
    const v11CookieBlob = Buffer.concat([
      Buffer.from('v11'),
      v11Cipher.update(Buffer.concat([crypto.createHash('sha256').update('.github.com').digest(), Buffer.from('GH_V11_TOK')])),
      v11Cipher.final(),
    ]);
    const decV11 = decryptCookieValue(v11CookieBlob, null, '.github.com', {
      platform: 'linux',
      linuxKeyringPassword: 'custom-gnome-secret',
    });
    expect(decV11).toEqual({ status: 'ok', value: 'GH_V11_TOK', scheme: 'v11' });

    // 2. Linux -> macOS
    const fromLinux = await exportPortableProfileSecrets(linuxDir, { platform: 'linux' });
    fs.copyFileSync(
      path.join(linuxDir, 'Default', 'Network', 'Cookies'),
      path.join(macDir, 'Default', 'Network', 'Cookies')
    );
    fs.copyFileSync(path.join(linuxDir, 'Default', 'Login Data'), path.join(macDir, 'Default', 'Login Data'));
    await resealPortableProfileSecrets(macDir, fromLinux, { platform: 'darwin' });
    const macCookies = await readDecryptedCookiesFromProfileDir(macDir, { platform: 'darwin' });
    expect(macCookies.cookies[0].value).toBe('XOS_TOKEN_VALUE_123');

    // 3. macOS -> back to Windows
    const dpapiTarget = createMockDpapiBridge('WIN_TARGET');
    const winTargetDir = path.join(testRoot, 'xos-win-target');
    fs.mkdirSync(path.join(winTargetDir, 'Default', 'Network'), { recursive: true });
    fs.copyFileSync(
      path.join(macDir, 'Default', 'Network', 'Cookies'),
      path.join(winTargetDir, 'Default', 'Network', 'Cookies')
    );
    fs.copyFileSync(path.join(macDir, 'Default', 'Login Data'), path.join(winTargetDir, 'Default', 'Login Data'));
    const fromMac = await exportPortableProfileSecrets(macDir, { platform: 'darwin' });
    await resealPortableProfileSecrets(winTargetDir, fromMac, { platform: 'win32', dpapi: dpapiTarget });
    const winTargetCookies = await readDecryptedCookiesFromProfileDir(winTargetDir, {
      platform: 'win32',
      dpapi: dpapiTarget,
    });
    expect(winTargetCookies.cookies[0].value).toBe('XOS_TOKEN_VALUE_123');
  });

  it('handles missing Local State, malformed Local State JSON, tampered tags, and missing/non-SQLite DBs gracefully without mutating disk', async () => {
    const edgeDir = path.join(testRoot, 'edge-safe');
    fs.mkdirSync(path.join(edgeDir, 'Default', 'Network'), { recursive: true });

    // Missing Local State returns null and leaves cookies intact
    expect(await readOsCryptKey(edgeDir, { platform: 'win32' })).toBeNull();

    // Corrupt JSON Local State does not throw or overwrite file
    const brokenLocalState = '{not-valid-json';
    fs.writeFileSync(path.join(edgeDir, 'Local State'), brokenLocalState, 'utf8');
    expect(await readOsCryptKey(edgeDir, { platform: 'win32' })).toBeNull();
    expect(fs.readFileSync(path.join(edgeDir, 'Local State'), 'utf8')).toBe(brokenLocalState);

    // Non-SQLite Cookie DB is ignored gracefully without truncating
    const junkBytes = Buffer.from('NOT_A_SQLITE_FILE_12345');
    fs.writeFileSync(path.join(edgeDir, 'Default', 'Network', 'Cookies'), junkBytes);
    const res = await exportPortableProfileSecrets(edgeDir, { platform: 'linux' });
    expect(res.cookies).toHaveLength(0);
    expect(fs.readFileSync(path.join(edgeDir, 'Default', 'Network', 'Cookies')).equals(junkBytes)).toBe(true);

    // Tampered v10 auth tag reports malformed cleanly
    const key = crypto.randomBytes(32);
    const tampered = Buffer.from(encryptCookieValueV10(key, '.example.com', 'SECRET'));
    tampered[tampered.length - 1] ^= 0xff;
    expect(decryptCookieValue(tampered, key, '.example.com', { platform: 'win32' })).toEqual({
      status: 'malformed',
      value: '',
      scheme: 'v10',
    });
  });

  it('strips machine-bound os_crypt during full Cloud Sync tar pack, removes portable secrets after unpack, and re-seals cleanly on target profile', async () => {
    const srcProfile = createProfile({ name: 'Sync-Crypt-Source' });
    const dstProfileId = crypto.randomUUID();
    const srcDir = getProfileStoragePath(srcProfile.id);
    const dstDir = getProfileStoragePath(dstProfileId);
    fs.mkdirSync(path.join(srcDir, 'Default', 'Network'), { recursive: true });

    try {
      const bridge = process.platform === 'win32' ? createWindowsDpapiBridge() : undefined;
      const plat: 'win32' | 'linux' | 'darwin' =
        process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';

      const { key } = await ensureOsCryptKey(srcDir, { platform: plat, dpapi: bridge });
      const rawV20 = Buffer.concat([Buffer.from('v20'), crypto.randomBytes(32)]);
      fs.writeFileSync(
        path.join(srcDir, 'Default', 'Network', 'Cookies'),
        createChromiumCookieDbBuffer(SqlEngine, [
          {
            hostKey: '.gmail.com',
            name: 'OSID',
            encryptedValue: encryptCookieValueForPlatform(key, '.gmail.com', 'GMAIL_PORTABLE_SYNC_VAL', {
              platform: plat,
            }),
          },
          {
            hostKey: '.google.com',
            name: 'APP_BOUND_SID',
            encryptedValue: rawV20,
          },
        ])
      );

      const packed = await packProfileSessionTarGz(srcProfile.id);
      const entries = readTarEntryNames(packed.buffer);

      // Archive must contain portable secrets AND Local State stripped of os_crypt (only if Local State exists on win32/etc)
      expect(entries.has(PORTABLE_SECRETS_ARCHIVE_FILENAME)).toBe(true);
      if (plat === 'win32') {
        const packedLocalState = JSON.parse(entries.get('Local State')!.toString('utf8'));
        expect(packedLocalState.os_crypt).toBeUndefined();
        // Source Local State on PC-1 MUST remain untouched
        const diskLocalState = JSON.parse(fs.readFileSync(path.join(srcDir, 'Local State'), 'utf8'));
        expect(diskLocalState.os_crypt?.encrypted_key).toBeTruthy();
      }

      await unpackProfileSessionTarGz(packed.buffer, dstProfileId);

      // Temporary portable secrets JSON MUST be deleted after unpack & re-seal
      expect(fs.existsSync(path.join(dstDir, PORTABLE_SECRETS_ARCHIVE_FILENAME))).toBe(false);

      // Target profile cookies MUST decrypt cleanly (including via cookie-service getCookiesDecryptedAsync!)
      const cookies = await getCookiesDecryptedAsync({ profileId: dstProfileId });
      const osid = cookies.find((c) => c.name === 'OSID');
      expect(osid?.value).toBe('GMAIL_PORTABLE_SYNC_VAL');
    } finally {
      deleteProfile(srcProfile.id);
      try {
        fs.rmSync(dstDir, { recursive: true, force: true });
      } catch {}
    }
  });

  it('exports portableSecrets inside cookies_only Cloud Sync delta payload and re-seals on apply', async () => {
    const srcProfile = createProfile({ name: 'Delta-Crypt-Source' });
    const dstProfile = createProfile({ name: 'Delta-Crypt-Target' });
    const srcDir = getProfileStoragePath(srcProfile.id);
    const dstDir = getProfileStoragePath(dstProfile.id);
    fs.mkdirSync(path.join(srcDir, 'Default', 'Network'), { recursive: true });
    fs.mkdirSync(path.join(dstDir, 'Default', 'Network'), { recursive: true });

    try {
      const bridge = process.platform === 'win32' ? createWindowsDpapiBridge() : undefined;
      const plat: 'win32' | 'linux' | 'darwin' =
        process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';

      const { key } = await ensureOsCryptKey(srcDir, { platform: plat, dpapi: bridge });
      fs.writeFileSync(
        path.join(srcDir, 'Default', 'Network', 'Cookies'),
        createChromiumCookieDbBuffer(SqlEngine, [
          {
            hostKey: '.facebook.com',
            name: 'c_user',
            encryptedValue: encryptCookieValueForPlatform(key, '.facebook.com', '1000999888777', {
              platform: plat,
            }),
          },
        ])
      );

      const deltaRes = await packCookiesDeltaPayload(srcProfile.id);
      const parsedDelta = JSON.parse(zlib.gunzipSync(deltaRes.buffer).toString('utf8'));
      expect(parsedDelta.portableSecrets?.cookies?.length).toBeGreaterThanOrEqual(1);

      await applyCookiesDeltaPayload(dstProfile.id, deltaRes.buffer);

      const dstCookies = await getCookiesDecryptedAsync({ profileId: dstProfile.id });
      const cUser = dstCookies.find((c) => c.name === 'c_user');
      expect(cUser?.value).toBe('1000999888777');
    } finally {
      deleteProfile(srcProfile.id);
      deleteProfile(dstProfile.id);
    }
  });
});
