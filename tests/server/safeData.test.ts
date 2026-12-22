/**
 * 升级更安全 / 数据完整性自检 / 恢复备份 (#26): upgrade backups and the data
 * version record, the start-up self-check, and restoring a snapshot.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import * as schema from "../../server/db/schema.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations, MIGRATIONS } from "../../server/db/migrate.ts";
import { createOrder, listOrders } from "../../server/services/orders.ts";
import { runBackup } from "../../server/services/autoBackup.ts";
import {
  compareVersions,
  guardBeforeMigrations,
  planUpgrade,
  readDataVersion,
  recordDataVersion,
  UpgradeBackupError,
} from "../../server/services/upgradeGuard.ts";
import { checkDatabase, schemaTables } from "../../server/services/dbCheck.ts";
import {
  applyPendingRestore,
  cancelRestore,
  lastRestore,
  listSnapshots,
  pendingRestore,
  requestRestore,
  safetyDir,
  snapshotFile,
} from "../../server/services/snapshots.ts";
import { upgradeSnapshotFor } from "../../scripts/rollback.mjs";
// @ts-expect-error 纯 JS 脚本没有类型声明
import { compareVersions as releaseCompare } from "../../scripts/lib/release.mjs";

let tmp = "";
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "wuliu-safe-"));
  vi.stubEnv("PGLITE_DATA_DIR", join(tmp, "home", "pglite"));
  vi.stubEnv("BACKUP_DIR", join(tmp, "home", "backups"));
  mkdirSync(join(tmp, "home"), { recursive: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(tmp, { recursive: true, force: true });
});

async function memory() {
  const { db, client } = await createMemoryDb();
  return { db, client };
}

describe("compareVersions", () => {
  it("compares numerically", () => {
    expect(compareVersions("1.10.0", "1.9.3")).toBe(1);
    expect(compareVersions("1.2.0", "1.2")).toBe(0);
    expect(compareVersions("1.1.0", "1.2.0")).toBe(-1);
  });

  it("prerelease comes before the final release", () => {
    expect(compareVersions("3.0.0-alpha.1", "3.0.0")).toBe(-1);
    expect(compareVersions("3.0.0-alpha.10", "3.0.0-alpha.9")).toBe(1);
    expect(compareVersions("3.0.0-alpha.1", "2.66.3")).toBe(1);
    expect(releaseCompare("3.0.0-alpha.1", "3.0.0")).toBe(-1);
    expect(releaseCompare("3.0.0", "3.0.0-alpha.2")).toBe(1);
  });
});

describe("upgrade guard", () => {
  it("a brand-new database: no backup, version recorded without history", async () => {
    const { db, client } = await memory();
    const plan = await guardBeforeMigrations(db, client, "1.2.0");
    expect(plan).toMatchObject({ fresh: true, backup: null, from: null });
    await applyMigrations(db);
    recordDataVersion(plan);
    expect(readDataVersion()).toMatchObject({ version: "1.2.0", history: [] });
    expect(existsSync(safetyDir())).toBe(false);
    await client.close();
  }, 60_000);

  it("existing data first seen by this version: backs up, then records the step", async () => {
    const { db, client } = await memory();
    await applyMigrations(db);
    await createOrder(db, { platform: "淘宝", orderNo: "UP-1", currency: "CNY", amount: "1" });
    const plan = await guardBeforeMigrations(db, client, "1.2.0");
    expect(plan).toMatchObject({ fresh: false, from: null, pending: [], downgrade: false });
    expect(plan.backup).toMatch(/^pglite-upgrade-unknown-to-1\.2\.0-\d{4}-/);
    recordDataVersion(plan);
    expect(readDataVersion()?.history).toEqual([
      expect.objectContaining({ from: null, to: "1.2.0", backup: plan.backup, migrations: [] }),
    ]);
    // Same version again: nothing to do.
    const again = await guardBeforeMigrations(db, client, "1.2.0");
    expect(again.backup).toBeNull();
    recordDataVersion(again);
    expect(readDataVersion()?.history).toHaveLength(1);
    // Next version: labelled with both versions; listed as an upgrade snapshot.
    const next = await guardBeforeMigrations(db, client, "1.3.0");
    expect(next.backup).toMatch(/^pglite-upgrade-1\.2\.0-to-1\.3\.0-/);
    expect(listSnapshots().find((s) => s.name === next.backup)).toMatchObject({ kind: "upgrade", from: "1.2.0", to: "1.3.0" });
    expect(upgradeSnapshotFor(safetyDir(), "1.3.0")?.name).toBe(next.backup);
    expect(upgradeSnapshotFor(safetyDir(), "9.9.9")).toBeNull();
    // v3 预发布号带横杠：备份名、设置页列表、回退脚本三处要对得上。
    recordDataVersion(next);
    const alpha = await guardBeforeMigrations(db, client, "3.0.0-alpha.2");
    expect(alpha.backup).toMatch(/^pglite-upgrade-1\.3\.0-to-3\.0\.0-alpha\.2-\d{4}-/);
    expect(listSnapshots().find((s) => s.name === alpha.backup)).toMatchObject({ kind: "upgrade", from: "1.3.0", to: "3.0.0-alpha.2" });
    expect(upgradeSnapshotFor(safetyDir(), "3.0.0-alpha.2")?.name).toBe(alpha.backup);
    expect(upgradeSnapshotFor(safetyDir(), "3.0.0")).toBeNull();
    await client.close();
  }, 60_000);

  it("sees pending migrations, a downgrade, and migrations it does not know", async () => {
    const { db, client } = await memory();
    await applyMigrations(db);
    const lastId = MIGRATIONS[MIGRATIONS.length - 1]!.id;
    await db.execute(sql`DELETE FROM schema_migrations WHERE id = ${lastId}`);
    await db.execute(sql`INSERT INTO schema_migrations (id, description) VALUES ('9999_future', 'from a newer version')`);
    writeFileSync(join(tmp, "home", "data-version.json"), JSON.stringify({ version: "2.0.0", history: [] }));
    const plan = await planUpgrade(db, "1.2.0");
    expect(plan).toMatchObject({ pending: [lastId], unknown: ["9999_future"], downgrade: true, from: "2.0.0" });
    await client.close();
  }, 60_000);

  it("refuses to migrate when the backup fails and a migration would run", async () => {
    const { db, client } = await memory();
    await applyMigrations(db);
    const lastId = MIGRATIONS[MIGRATIONS.length - 1]!.id;
    await db.execute(sql`DELETE FROM schema_migrations WHERE id = ${lastId}`);
    // The backup folder cannot be created: a file is in the way.
    writeFileSync(join(tmp, "blocker"), "x");
    vi.stubEnv("BACKUP_DIR", join(tmp, "blocker", "backups"));
    await expect(guardBeforeMigrations(db, client, "1.2.0")).rejects.toBeInstanceOf(UpgradeBackupError);
    // No migration pending: a failed backup only warns.
    await applyMigrations(db);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    writeFileSync(join(tmp, "home", "data-version.json"), JSON.stringify({ version: "1.1.0", history: [] }));
    await expect(guardBeforeMigrations(db, client, "1.2.0")).resolves.toMatchObject({ backup: null });
    await client.close();
  }, 60_000);
});

describe("database self-check", () => {
  it("reads every table; a missing one is reported", async () => {
    const { db, client } = await memory();
    await applyMigrations(db);
    await createOrder(db, { platform: "淘宝", orderNo: "CHK-1", currency: "CNY", amount: "1" });
    const ok = await checkDatabase(db);
    expect(ok).toMatchObject({ ok: true, tables: schemaTables().length, orders: 1, problems: [] });
    expect(schemaTables()).toEqual(expect.arrayContaining(["orders", "packages", "fx_rates", "audit_logs"]));
    await db.execute(sql`DROP TABLE fx_rates`);
    const bad = await checkDatabase(db);
    expect(bad.ok).toBe(false);
    expect(bad.problems).toEqual(["fx_rates：表不存在"]);
    await client.close();
  }, 60_000);
});

describe("snapshots and restore", () => {
  it("only lists real snapshots and refuses path tricks", async () => {
    const auto = join(tmp, "home", "backups");
    mkdirSync(join(auto, "safety"), { recursive: true });
    writeFileSync(join(auto, "pglite-2026-12-01T00-00-00-000Z.tar.gz"), "a");
    writeFileSync(join(auto, "safety", "pglite-before-restore-2026-12-02T00-00-00-000Z.tar.gz"), "b");
    writeFileSync(join(auto, "notes.txt"), "c");
    const list = listSnapshots();
    expect(list.map((s) => s.kind).sort()).toEqual(["auto", "before-restore"]);
    expect(snapshotFile("auto/pglite-2026-12-01T00-00-00-000Z.tar.gz")).not.toBeNull();
    for (const bad of ["../x.tar.gz", "auto/../../etc/passwd", "safety/notes.txt", "auto/pglite-missing.tar.gz", 42, null]) {
      expect(snapshotFile(bad)).toBeNull();
    }
    expect((await requestRestore(null, "auto/../../x")).ok).toBe(false);
  });

  it("restores a real database at the next start, keeps the old one, can be undone", async () => {
    const pglite = join(tmp, "home", "pglite");
    const client = new PGlite(pglite);
    await client.waitReady;
    const db = drizzle({ client, schema }) as unknown as AppDb;
    await applyMigrations(db);
    await createOrder(db, { platform: "淘宝", orderNo: "R-1", currency: "CNY", amount: "1" });
    const first = await runBackup(client);
    expect(first.ok).toBe(true);
    await createOrder(db, { platform: "淘宝", orderNo: "R-2", currency: "CNY", amount: "2" });

    const id = listSnapshots().find((s) => s.kind === "auto")!.id;
    const req = await requestRestore(client, id);
    expect(req).toMatchObject({ ok: true, pending: { id } });
    // The current data (2 orders) was snapshotted first.
    const safety = listSnapshots().find((s) => s.kind === "before-restore");
    expect(safety?.name).toBe(req.ok ? req.pending.safety : "");
    await client.close();

    // Cancel and choose again: only the second one counts.
    expect(cancelRestore()).toBe(true);
    expect(pendingRestore()).toBeNull();
    await requestRestore(null, id);

    // "Restart".
    const rec = await applyPendingRestore();
    expect(rec).toMatchObject({ ok: true, orders: 1, id });
    expect(pendingRestore()).toBeNull();
    expect(lastRestore()).toMatchObject({ ok: true });
    expect(existsSync(`${pglite}.before-restore`)).toBe(true);
    expect(readdirSync(join(tmp, "home")).some((n) => n.endsWith(".restoring"))).toBe(false);

    const back = new PGlite(pglite);
    await back.waitReady;
    const bdb = drizzle({ client: back, schema }) as unknown as AppDb;
    expect((await listOrders(bdb)).map((o) => o.orderNo)).toEqual(["R-1"]);
    await back.close();

    // Undo: go back to the 恢复前 snapshot.
    await requestRestore(null, safety!.id);
    expect(await applyPendingRestore()).toMatchObject({ ok: true, orders: 2 });
    expect(await applyPendingRestore()).toBeNull();
  }, 120_000);

  it("a damaged snapshot is refused and the current data stays", async () => {
    const pglite = join(tmp, "home", "pglite");
    const client = new PGlite(pglite);
    await client.waitReady;
    const db = drizzle({ client, schema }) as unknown as AppDb;
    await applyMigrations(db);
    await createOrder(db, { platform: "淘宝", orderNo: "KEEP-1", currency: "CNY", amount: "1" });
    await client.close();
    const auto = join(tmp, "home", "backups");
    mkdirSync(auto, { recursive: true });
    writeFileSync(join(auto, "pglite-2026-12-01T00-00-00-000Z.tar.gz"), "not a snapshot");
    await requestRestore(null, "auto/pglite-2026-12-01T00-00-00-000Z.tar.gz");
    const rec = await applyPendingRestore();
    expect(rec?.ok).toBe(false);
    expect(rec?.message).toMatch(/当前数据没动/);
    expect(existsSync(`${pglite}.before-restore`)).toBe(false);
    const again = new PGlite(pglite);
    await again.waitReady;
    const { rows } = await again.query<{ n: number }>("select count(*)::int as n from orders");
    expect(rows[0]!.n).toBe(1);
    await again.close();
    expect(readFileSync(join(tmp, "home", "restore-last.json"), "utf8")).toContain('"ok": false');
  }, 120_000);
});
