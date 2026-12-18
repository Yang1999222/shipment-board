/**
 * 备份加密 (#29): a backup password encrypts later backups (AES-256-GCM,
 * `.tar.gz.enc`); restoring one needs the password, checked when it is chosen;
 * a backup made under an older password opens with that one, typed once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "../../server/db/schema.ts";
import type { AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { createOrder } from "../../server/services/orders.ts";
import { backupPassword, runBackup } from "../../server/services/autoBackup.ts";
import { saveBackupPassword } from "../../server/services/appSettings.ts";
import {
  applyPendingRestore,
  listSnapshots,
  pendingPath,
  pendingRestore,
  requestRestore,
} from "../../server/services/snapshots.ts";
import {
  BackupPasswordError,
  backupPasswordFrom,
  decryptBackup,
  encryptBackup,
  isEncrypted,
} from "../../scripts/lib/backupCrypto.mjs";
import { restoreSnapshotInto, snapshotOffline } from "../../scripts/lib/restoreSnapshot.mjs";
import { upgradeSnapshotFor } from "../../scripts/rollback.mjs";

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    return err instanceof BackupPasswordError ? err.code : "other";
  }
  return undefined;
}

describe("backupCrypto", () => {
  const plain = Buffer.from("订单 SECRET-ORDER-42 邮件原文 ".repeat(200));

  it("round-trips, and the file holds nothing readable", () => {
    const enc = encryptBackup(plain, "correct horse");
    expect(isEncrypted(enc)).toBe(true);
    expect(isEncrypted(plain)).toBe(false);
    expect(enc.includes(Buffer.from("SECRET-ORDER-42"))).toBe(false);
    expect(enc.includes(Buffer.from("correct horse"))).toBe(false);
    expect(decryptBackup(enc, "correct horse").equals(plain)).toBe(true);
    // A fresh salt and iv each time.
    expect(encryptBackup(plain, "correct horse").equals(enc)).toBe(false);
  });

  it("no password, a wrong one, or a changed byte: refused with a code", () => {
    const enc = encryptBackup(plain, "correct horse");
    expect(codeOf(() => decryptBackup(enc, ""))).toBe("password_needed");
    expect(codeOf(() => decryptBackup(enc, null))).toBe("password_needed");
    expect(codeOf(() => decryptBackup(enc, "Correct horse"))).toBe("wrong_password");
    for (const at of [3, 10, 30, 45, enc.length - 1]) {
      const bad = Buffer.from(enc);
      bad[at] = bad[at]! ^ 1;
      expect(codeOf(() => decryptBackup(bad, "correct horse"))).toBe("wrong_password");
    }
  });

  it("password source: BACKUP_PASSWORD wins, then the settings file; a damaged file is ignored", () => {
    const dir = mkdtempSync(join(tmpdir(), "bkpw-"));
    try {
      const file = join(dir, "app-settings.json");
      expect(backupPasswordFrom({}, file)).toBeNull();
      writeFileSync(file, JSON.stringify({ backup: { password: " from-page-1 " } }));
      expect(backupPasswordFrom({}, file)).toBe("from-page-1");
      expect(backupPasswordFrom({ BACKUP_PASSWORD: "from-env-12" }, file)).toBe("from-env-12");
      writeFileSync(file, "{oops");
      expect(backupPasswordFrom({}, file)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("encrypted backups and restore", () => {
  let tmp = "";
  beforeEach(() => {
    tmp = mkdtempSync(join(tmpdir(), "wuliu-enc-"));
    vi.stubEnv("PGLITE_DATA_DIR", join(tmp, "home", "pglite"));
    vi.stubEnv("BACKUP_DIR", join(tmp, "home", "backups"));
    vi.stubEnv("APP_SETTINGS_PATH", join(tmp, "home", "app-settings.json"));
    vi.stubEnv("BACKUP_PASSWORD", "");
    mkdirSync(join(tmp, "home"), { recursive: true });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(tmp, { recursive: true, force: true });
  });

  async function board() {
    const pglite = join(tmp, "home", "pglite");
    const client = new PGlite(pglite);
    await client.waitReady;
    const db = drizzle({ client, schema }) as unknown as AppDb;
    await applyMigrations(db);
    return { pglite, client, db };
  }

  it("a password set on the page encrypts later backups; an old password opens an old backup once", async () => {
    const { pglite, client, db } = await board();
    await createOrder(db, { platform: "淘宝", orderNo: "ENC-1", currency: "CNY", amount: "1" });

    const plainBackup = await runBackup(client);
    expect(plainBackup.ok && plainBackup.file.name).toMatch(/\.tar\.gz$/);

    saveBackupPassword("old-password-1");
    expect(backupPassword()).toBe("old-password-1");
    const settings = join(tmp, "home", "app-settings.json");
    if (process.platform !== "win32") expect(statSync(settings).mode & 0o777).toBe(0o600);
    const enc = await runBackup(client);
    expect(enc.ok).toBe(true);
    if (!enc.ok) return;
    expect(enc.file.name).toMatch(/^pglite-.+\.tar\.gz\.enc$/);
    const bytes = readFileSync(join(tmp, "home", "backups", enc.file.name));
    expect(isEncrypted(bytes)).toBe(true);
    expect(bytes.includes(Buffer.from("old-password-1"))).toBe(false);
    expect(decryptBackup(bytes, "old-password-1").subarray(0, 2).toString("hex")).toBe("1f8b");

    const snaps = listSnapshots();
    const encSnap = snaps.find((s) => s.name === enc.file.name)!;
    expect(encSnap).toMatchObject({ kind: "auto", encrypted: true });
    expect(snaps.find((s) => s.name !== enc.file.name)).toMatchObject({ encrypted: false });

    await createOrder(db, { platform: "淘宝", orderNo: "ENC-2", currency: "CNY", amount: "2" });
    saveBackupPassword("new-password-2");

    // Saved password no longer fits: asked for, wrong, then right. No safety
    // backup is taken while the password is wrong.
    const before = listSnapshots().length;
    expect(await requestRestore(client, encSnap.id)).toMatchObject({ ok: false, code: "password_needed" });
    expect(await requestRestore(client, encSnap.id, "nope-nope-nope")).toMatchObject({ ok: false, code: "wrong_password" });
    expect(listSnapshots()).toHaveLength(before);
    const ok = await requestRestore(client, encSnap.id, "old-password-1");
    expect(ok.ok).toBe(true);
    // The safety backup of the current data uses the current password.
    const safety = listSnapshots().find((s) => s.kind === "before-restore")!;
    expect(safety.encrypted).toBe(true);
    expect(JSON.stringify(ok)).not.toContain("old-password-1");
    expect(pendingRestore()?.password).toBe("old-password-1");
    if (process.platform !== "win32") expect(statSync(pendingPath()).mode & 0o777).toBe(0o600);
    await client.close();

    const rec = await applyPendingRestore();
    expect(rec).toMatchObject({ ok: true, orders: 1 });
    expect(existsSync(pendingPath())).toBe(false);
    expect(readFileSync(join(tmp, "home", "restore-last.json"), "utf8")).not.toContain("old-password-1");

    // The safety copy opens with the saved (new) password, no typing.
    expect(await requestRestore(null, safety.id)).toMatchObject({ ok: true });
    expect(pendingRestore()?.password).toBeUndefined();
    expect(await applyPendingRestore()).toMatchObject({ ok: true, orders: 2 });
    expect(existsSync(pglite)).toBe(true);
  }, 120_000);

  it("removing the password: later backups are plain; BACKUP_PASSWORD in .env wins over the page", async () => {
    const { client } = await board();
    saveBackupPassword("page-password-1");
    saveBackupPassword(null);
    expect(backupPassword()).toBeNull();
    const plain = await runBackup(client);
    expect(plain.ok && plain.file.name).toMatch(/\.tar\.gz$/);
    vi.stubEnv("BACKUP_PASSWORD", "env-password-1");
    saveBackupPassword("page-password-1");
    expect(backupPassword()).toBe("env-password-1");
    const enc = await runBackup(client, { label: "x" });
    expect(enc.ok).toBe(true);
    if (enc.ok) {
      const bytes = readFileSync(join(tmp, "home", "backups", enc.file.name));
      expect(decryptBackup(bytes, "env-password-1").length).toBeGreaterThan(0);
    }
    await client.close();
  }, 60_000);

  it("offline scripts (回退 / db:restore): encrypted snapshot, password needed, upgrade snapshot found", async () => {
    const { pglite, client, db } = await board();
    await createOrder(db, { platform: "淘宝", orderNo: "OFF-1", currency: "CNY", amount: "1" });
    await client.close();
    const safety = join(tmp, "home", "backups", "safety");
    const file = await snapshotOffline(pglite, safety, "upgrade-1.3.0-to-1.4.0", { password: "offline-pw-1" });
    expect(file).toMatch(/\.tar\.gz\.enc$/);
    expect(upgradeSnapshotFor(safety, "1.4.0")?.file).toBe(file);
    const target = join(tmp, "other", "pglite");
    expect(await restoreSnapshotInto(target, file)).toMatchObject({ ok: false, code: "password_needed" });
    expect(await restoreSnapshotInto(target, file, { password: "x" })).toMatchObject({ ok: false, code: "wrong_password" });
    expect(existsSync(target)).toBe(false);
    expect(await restoreSnapshotInto(target, file, { password: "offline-pw-1" })).toMatchObject({ ok: true, orders: 1 });
  }, 120_000);
});
