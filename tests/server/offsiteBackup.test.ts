/** v3 异地备份：必须加密、试恢复通过才开启、断开后自己补、只删自己的旧文件。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { runAs } from "../../server/identity.ts";
import { readAppSettings, saveBackupPassword, saveOffsiteTargets } from "../../server/services/appSettings.ts";
import { runBackup } from "../../server/services/autoBackup.ts";
import { OFFSITE_SUBDIR, addOffsite, offsiteSuggestions, offsiteView, removeOffsite, syncOffsite } from "../../server/services/offsiteBackup.ts";
import { createOrder } from "../../server/services/orders.ts";
import { isEncrypted } from "../../scripts/lib/backupCrypto.mjs";
import { call } from "./googleFake.ts";

const PW = "demo backup pw";
let db: AppDb;
let client: PGlite;
let root = "";
let cloud = "";
let nas = "";

beforeAll(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  await createOrder(db, { platform: "Amazon.co.jp", orderNo: "250-0000001-0000001", itemName: "DEMO 杯子" });
}, 60_000);
afterAll(() => client.close());

beforeEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), "offsite-"));
  cloud = join(root, "cloud");
  nas = join(root, "nas");
  for (const d of [cloud, nas, join(root, "third"), join(root, "local")]) mkdirSync(d);
  vi.stubEnv("BACKUP_DIR", join(root, "local"));
  vi.stubEnv("APP_SETTINGS_PATH", join(root, "app-settings.json"));
  vi.stubEnv("BACKUP_PASSWORD", "");
  vi.stubEnv("BACKUP_KEEP", "2");
  return () => vi.unstubAllEnvs();
});

const inCloud = () => readdirSync(join(cloud, OFFSITE_SUBDIR)).filter((n) => !n.startsWith("."));

describe("异地备份", () => {
  it("没设备份密码、密码输错、文件夹不行：都不开启，也不留下设置", async () => {
    expect(await addOffsite(client, cloud, PW)).toMatchObject({ ok: false, code: "no_password" });
    saveBackupPassword(PW);
    expect(await addOffsite(client, cloud, "记错了的密码")).toMatchObject({ ok: false, code: "wrong_password" });
    expect(await addOffsite(client, "relative/path", PW)).toMatchObject({ ok: false, code: "bad_folder" });
    expect(await addOffsite(client, join(root, "local"), PW)).toMatchObject({ ok: false, code: "same_place" });
    vi.stubEnv("PGLITE_DATA_DIR", nas);
    expect(await addOffsite(client, nas, PW)).toMatchObject({ ok: false, code: "same_place" });
    // 路径打错：不替他新建一个
    expect(await addOffsite(client, join(root, "typo"), PW)).toMatchObject({ ok: false, code: "bad_folder" });
    expect(existsSync(join(root, "typo"))).toBe(false);
    expect(readAppSettings().backup.offsite).toBeUndefined();
    expect(readdirSync(cloud)).toEqual([]);
  });

  it("开启：备份过去的是加密文件，试恢复读得出订单；再加同一处不行", async () => {
    saveBackupPassword(PW);
    expect(await addOffsite(client, cloud, PW)).toMatchObject({ ok: true, orders: 1, sameDisk: true });
    const [name] = inCloud();
    expect(isEncrypted(readFileSync(join(cloud, OFFSITE_SUBDIR, name!)))).toBe(true);
    expect(offsiteView()).toMatchObject([{ dir: cloud, files: 1, upToDate: true, lastError: null }]);
    expect(await addOffsite(client, join(cloud, OFFSITE_SUBDIR), PW)).toMatchObject({ ok: false, code: "duplicate" });
  });

  it("最多两处；换密码不影响已设的位置", async () => {
    saveBackupPassword(PW);
    const at = "2026-12-22T00:00:00.000Z";
    saveOffsiteTargets([{ dir: cloud, verifiedAt: at }, { dir: nas, verifiedAt: at }]);
    expect(await addOffsite(client, join(root, "third"), PW)).toMatchObject({ ok: false, code: "too_many" });
    saveBackupPassword("another demo pw");
    expect(readAppSettings().backup.offsite).toHaveLength(2);
  });

  it("那边断开时记下原因、不在本机建空目录；连回来自动补；旧的只删自己的", async () => {
    saveBackupPassword(PW);
    await addOffsite(client, cloud, PW);
    writeFileSync(join(cloud, OFFSITE_SUBDIR, "我的文件.txt"), "keep");
    renameSync(cloud, `${cloud}-gone`);
    await new Promise((r) => setTimeout(r, 5));
    expect((await runBackup(client)).ok).toBe(true);
    await syncOffsite();
    expect(offsiteView()[0]).toMatchObject({ upToDate: false, lastError: expect.stringContaining("没连上") });
    expect(existsSync(cloud)).toBe(false);
    renameSync(`${cloud}-gone`, cloud);
    await syncOffsite();
    expect(offsiteView()[0]).toMatchObject({ files: 2, upToDate: true, lastError: null });
    await new Promise((r) => setTimeout(r, 5));
    await runBackup(client);
    await syncOffsite();
    expect(offsiteView()[0]).toMatchObject({ files: 2, upToDate: true });
    expect(inCloud()).toContain("我的文件.txt");
    expect(removeOffsite(cloud)).toBe(true);
    expect(removeOffsite(cloud)).toBe(false);
    expect(inCloud()).toHaveLength(3);
  });

  it("找得到网盘文件夹；设置文件坏了不影响启动", async () => {
    expect(offsiteSuggestions({ OneDrive: root } as NodeJS.ProcessEnv, join(root, "nohome"))).toEqual([root]);
    writeFileSync(join(root, "app-settings.json"), JSON.stringify({ backup: { password: PW, offsite: [null, { dir: 5 }, { dir: cloud }] } }));
    expect(readAppSettings().backup).toMatchObject({ password: PW, offsite: [{ dir: cloud }] });
  });

  it("接口：开着异地备份时不能取消加密；成员看不到路径、不能改", async () => {
    saveBackupPassword(PW);
    saveOffsiteTargets([{ dir: cloud, verifiedAt: "2026-12-22T00:00:00.000Z" }]);
    expect((await call(db, "DELETE", "/api/backups/password")).json).toMatchObject({ ok: false, code: "offsite_on" });
    expect((await call(db, "GET", "/api/backups")).json.offsite.targets).toHaveLength(1);
    await runAs({ kind: "member", id: "m1", name: "帮手", role: "member" }, async () => {
      expect((await call(db, "GET", "/api/backups")).json.offsite).toBeNull();
      expect((await call(db, "POST", "/api/backups/offsite", { dir: nas, password: PW })).status).toBe(403);
      expect((await call(db, "DELETE", "/api/backups/offsite", { dir: cloud })).status).toBe(403);
    });
    expect((await call(db, "DELETE", "/api/backups/offsite", { dir: cloud })).json).toMatchObject({ ok: true, offsite: { targets: [] } });
  });
});
