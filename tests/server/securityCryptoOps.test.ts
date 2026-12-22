/**
 * Security regression tests for crypto, secrets, snapshots, storage location,
 * locks, log redaction, and backup/ops hygiene.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { open, seal, secretKeyPath } from "../../scripts/lib/secretBox.mjs";
import {
  BackupPasswordError,
  backupPasswordFrom,
  decryptBackup,
  encryptBackup,
} from "../../scripts/lib/backupCrypto.mjs";
import {
  lockPathForDataDir as lockPathJs,
  acquireDataDirLock as acquireJs,
} from "../../scripts/lib/dataDirLock.mjs";
import {
  acquireDataDirLock as acquireTs,
  lockPathForDataDir as lockPathTs,
} from "../../server/db/dataDirLock.ts";
import {
  readAppSettings,
  saveBackupPassword,
  saveOffsiteTargets,
} from "../../server/services/appSettings.ts";
import { listBackups } from "../../server/services/autoBackup.ts";
import {
  pendingPath,
  pendingRestore,
  requestRestore,
  snapshotFile,
} from "../../server/services/snapshots.ts";
import { freezeWrites, writeFreezePath } from "../../server/services/writeFreeze.ts";
import {
  checkFolder,
  resetStorageLocationForTests,
  saveStorageLocation,
} from "../../server/storageLocation.ts";
import {
  localDay,
  redact,
  startLogFile,
  stopLogFileForTests,
} from "../../server/logFile.ts";

describe("secretBox strict validation", () => {
  let tmp = "";
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "sec-box-"));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("round-trips empty and UTF-8 values and rejects malformed base64 / IV / tag lengths", () => {
    const key = join(tmp, "secret.key");
    const box = seal("top-secret-口令", key);
    expect(open(box, key)).toBe("top-secret-口令");
    expect(open(seal("", key), key)).toBe("");

    // Truncated / wrong-length IV and auth tag.
    expect(open({ ...box, iv: Buffer.alloc(8).toString("base64") }, key)).toBeNull();
    expect(open({ ...box, iv: Buffer.alloc(16).toString("base64") }, key)).toBeNull();
    expect(open({ ...box, tag: Buffer.alloc(12).toString("base64") }, key)).toBeNull();
    expect(open({ ...box, tag: Buffer.alloc(20).toString("base64") }, key)).toBeNull();

    // Non-strict base64 (whitespace, invalid chars, missing padding, non-zero pad bits).
    expect(open({ ...box, data: `${box.data}!` }, key)).toBeNull();
    expect(open({ ...box, iv: ` ${box.iv} ` }, key)).toBeNull();
    expect(open({ ...box, tag: box.tag.replace(/=+$/, "") }, key)).toBeNull();
    const paddedData = Buffer.from("a").toString("base64"); // "YQ=="
    expect(open({ ...box, data: paddedData.replace("Q", "R") }, key)).toBeNull();
  });

  it("respects explicit env argument in secretKeyPath", () => {
    const settings = join(tmp, "app-settings.json");
    const customKey = join(tmp, "custom.key");
    const keyPathWithEnv = secretKeyPath as (settingsPath: string, env?: Record<string, string | undefined>) => string;
    vi.stubEnv("SECRET_KEY_PATH", customKey);
    expect(secretKeyPath(settings)).toBe(resolve(customKey));
    expect(keyPathWithEnv(settings, {})).toBe(resolve(tmp, "secret.key"));
    expect(keyPathWithEnv(settings, { SECRET_KEY_PATH: customKey })).toBe(resolve(customKey));
  });
});

describe("backupCrypto and sealed passwords", () => {
  let tmp = "";
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "sec-bkp-"));
    vi.stubEnv("PGLITE_DATA_DIR", join(tmp, "home", "pglite"));
    vi.stubEnv("BACKUP_DIR", join(tmp, "home", "backups"));
    vi.stubEnv("APP_SETTINGS_PATH", join(tmp, "home", "app-settings.json"));
    vi.stubEnv("BACKUP_PASSWORD", "");
    vi.stubEnv("SECRET_KEY_PATH", "");
    mkdirSync(join(tmp, "home"), { recursive: true });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("seals backup.password in app-settings.json and migrates legacy plaintext on read", () => {
    const settingsFile = join(tmp, "home", "app-settings.json");
    saveBackupPassword("super-secret-pw-1");
    const rawSaved = readFileSync(settingsFile, "utf8");
    expect(rawSaved).not.toContain("super-secret-pw-1");
    const parsed = JSON.parse(rawSaved) as { backup: { password: { v: number } } };
    expect(parsed.backup.password).toMatchObject({ v: 1 });
    expect(readAppSettings().backup.password).toBe("super-secret-pw-1");
    expect(backupPasswordFrom({}, settingsFile)).toBe("super-secret-pw-1");
    vi.stubEnv("SECRET_KEY_PATH", join(tmp, "wrong.key"));
    expect(backupPasswordFrom({}, settingsFile)).toBe("super-secret-pw-1");
    expect(backupPasswordFrom({ SECRET_KEY_PATH: join(tmp, "wrong.key") }, settingsFile)).toBeNull();
    vi.stubEnv("SECRET_KEY_PATH", "");
    if (process.platform !== "win32") expect(statSync(settingsFile).mode & 0o777).toBe(0o600);

    // Legacy plaintext is still readable and gets resealed on disk automatically.
    writeFileSync(settingsFile, JSON.stringify({ backup: { password: " legacy-plain-pw " } }));
    // The settings cache goes by mtime: two writes in one millisecond look like one.
    utimesSync(settingsFile, new Date(), new Date(Date.now() + 2000));
    expect(backupPasswordFrom({}, settingsFile)).toBe("legacy-plain-pw");
    expect(readAppSettings().backup.password).toBe("legacy-plain-pw");
    const migrated = readFileSync(settingsFile, "utf8");
    expect(migrated).not.toContain("legacy-plain-pw");
    expect(JSON.parse(migrated).backup.password).toMatchObject({ v: 1 });
    expect(backupPasswordFrom({}, settingsFile)).toBe("legacy-plain-pw");
  });

  it("rejects truncated or tampered encrypted backups", () => {
    const enc = encryptBackup(Buffer.from("payload"), "pw-123456");
    expect(() => decryptBackup(enc.subarray(0, 40), "pw-123456")).toThrow(BackupPasswordError);
    const badTag = Buffer.from(enc);
    badTag[8 + 16 + 12] = badTag[8 + 16 + 12]! ^ 0xff;
    expect(() => decryptBackup(badTag, "pw-123456")).toThrow(BackupPasswordError);
  });

  it("keeps the offsite backup folders when the password is sealed or another setting is saved", () => {
    saveBackupPassword("super-secret-pw-1");
    const offsite = [{ dir: "/mnt/demo-nas/board", verifiedAt: "2026-12-22T00:00:00.000Z" }];
    saveOffsiteTargets(offsite);
    saveBackupPassword("super-secret-pw-2");
    expect(readAppSettings().backup).toEqual({ password: "super-secret-pw-2", offsite });
    expect(readFileSync(join(tmp, "home", "app-settings.json"), "utf8")).not.toContain("super-secret-pw");
  });

  it("warns when the saved backup password can no longer be opened", () => {
    const settingsFile = join(tmp, "home", "app-settings.json");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    writeFileSync(settingsFile, JSON.stringify({ backup: { password: { v: 1, iv: "AAAAAAAAAAAAAAAA", tag: "AAAAAAAAAAAAAAAAAAAAAA==", data: "AAAA" } } }));
    expect(readAppSettings().backup.password).toBeUndefined();
    expect(warn.mock.calls.flat().join(" ")).toContain("备份密码解不开");
    warn.mockRestore();
  });

  it("seals typed password in restore-pending.json while returning plain in memory", async () => {
    const bkDir = join(tmp, "home", "backups");
    mkdirSync(bkDir, { recursive: true });
    const name = "pglite-2026-12-01T00-00-00-000Z.tar.gz.enc";
    writeFileSync(join(bkDir, name), encryptBackup(Buffer.from("fake-tar"), "old-pw-9999"));
    const res = await requestRestore(null, `auto/${name}`, "old-pw-9999");
    expect(res.ok).toBe(true);
    const rawPending = readFileSync(pendingPath(), "utf8");
    expect(rawPending).not.toContain("old-pw-9999");
    expect(JSON.parse(rawPending).password).toMatchObject({ v: 1 });
    expect(pendingRestore()?.password).toBe("old-pw-9999");
    if (process.platform !== "win32") expect(statSync(pendingPath()).mode & 0o777).toBe(0o600);
  });

  it.skipIf(process.platform === "win32")("ignores symlinked backup files in listBackups and snapshotFile", () => {
    const bkDir = join(tmp, "home", "backups");
    mkdirSync(bkDir, { recursive: true });
    const outside = join(tmp, "outside.tar.gz");
    writeFileSync(outside, "secret");
    const linkName = "pglite-2026-12-02T00-00-00-000Z.tar.gz";
    symlinkSync(outside, join(bkDir, linkName));
    expect(listBackups(bkDir)).toEqual([]);
    expect(snapshotFile(`auto/${linkName}`)).toBeNull();
  });
});

describe("storageLocation, locks, writeFreeze, and logFile", () => {
  let tmp = "";
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "sec-ops-"));
    vi.stubEnv("STORAGE_LOCATION_PATH", join(tmp, "pointer.json"));
    for (const k of ["PGLITE_DATA_DIR", "APP_SETTINGS_PATH", "PROVIDER_SETTINGS_PATH", "BACKUP_DIR"]) {
      vi.stubEnv(k, "");
    }
    resetStorageLocationForTests();
  });
  afterEach(() => {
    stopLogFileForTests();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    resetStorageLocationForTests();
    rmSync(tmp, { recursive: true, force: true });
  });

  it.skipIf(process.platform === "win32")("blocks symlinks into project or system dirs and rejects dataDir inside backupDir", () => {
    const toProj = join(tmp, "link-proj");
    symlinkSync(resolve("server"), toProj);
    expect(checkFolder(join(toProj, "sub"), "数据文件夹")).toMatchObject({ ok: false });

    const toSys = join(tmp, "link-sys");
    symlinkSync("/etc", toSys);
    expect(checkFolder(join(toSys, "sub"), "数据文件夹")).toMatchObject({ ok: false });

    const danglingSys = join(tmp, "link-dangling-sys");
    symlinkSync("/etc/nonexistent-board-dir", danglingSys);
    expect(checkFolder(join(danglingSys, "sub"), "数据文件夹")).toMatchObject({ ok: false });

    const bk = join(tmp, "backups");
    mkdirSync(bk, { recursive: true });
    expect(saveStorageLocation({ backupDir: bk })).toMatchObject({ ok: true });
    expect(saveStorageLocation({ dataDir: join(bk, "nested-data") })).toMatchObject({ ok: false });
    expect(saveStorageLocation({ dataDir: bk })).toMatchObject({ ok: false });

    const linkBk = join(tmp, "link-bk");
    symlinkSync(bk, linkBk);
    expect(saveStorageLocation({ dataDir: join(linkBk, "nested-data") })).toMatchObject({ ok: false });
  });

  it("strips trailing Windows backslashes and writes lock/freeze files with mode 0o600", () => {
    expect(writeFreezePath("C:\\board\\data\\pglite\\\\")).toBe("C:\\board\\data\\pglite.write-freeze.json");
    expect(lockPathTs("C:\\board\\data\\pglite\\\\")).toBe("C:\\board\\data\\pglite.lock.json");
    expect(lockPathJs("C:\\board\\data\\pglite\\\\")).toBe("C:\\board\\data\\pglite.lock.json");

    const dir = join(tmp, "db");
    freezeWrites({ reason: "test" }, dir);
    acquireTs(dir, { mode: "maintenance", owner: "t1", force: true });
    if (process.platform !== "win32") {
      expect(statSync(writeFreezePath(dir)).mode & 0o777).toBe(0o600);
      expect(statSync(lockPathTs(dir)).mode & 0o777).toBe(0o600);
    }
    const dir2 = join(tmp, "db2");
    acquireJs(dir2, { mode: "maintenance", owner: "t2", force: true });
    if (process.platform !== "win32") {
      expect(statSync(lockPathJs(dir2)).mode & 0o777).toBe(0o600);
    }
  });

  it("redacts case-insensitive short secrets, cookies, session tokens, and production stdout", () => {
    expect(redact("KEY=ABC123&SIGN=XYZ987")).toBe("KEY=***&SIGN=***");
    expect(redact("board_session=sess_123456789")).toBe("board_session=***");
    expect(redact("Cookie: board_session=abc123; theme=dark")).toBe("Cookie: ***");
    expect(redact("Set-Cookie: board_session=xyz789; HttpOnly; Path=/")).toBe("Set-Cookie: ***");
    expect(redact("Authorization: bearer abcdefgh12345678")).toBe("Authorization: bearer ***");
    expect(redact("mergeKey=amazon:250-1 signal=ok")).toBe("mergeKey=amazon:250-1 signal=ok");

    const d = join(tmp, "logs");
    vi.stubEnv("LOG_DIR", d);
    vi.stubEnv("NODE_ENV", "production");
    const printed: string[] = [];
    // Spy before startLogFile wraps console.log: vitest does not send it to process.stdout.
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => {
      printed.push(a.map(String).join(" "));
    });
    expect(startLogFile(join(tmp, "pglite"))).toBe(d);
    console.log("cookie: board_session=SECRET_COOKIE_VAL; x=1");
    expect(printed.join("")).not.toContain("SECRET_COOKIE_VAL");
    expect(printed.join("")).toContain("cookie: ***");
    const file = join(d, `board-${localDay()}.log`);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, "utf8")).not.toContain("SECRET_COOKIE_VAL");
    if (process.platform !== "win32") {
      expect(statSync(d).mode & 0o777).toBe(0o700);
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
  });
});
