/** v3.1.0 回到上个版本：可以只退代码（数据不变），也可以代码和数据一起退（需求 §11 C2）。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { agoText, readChoice, rollbackAdvice } from "../../scripts/rollback.mjs";
import { enteredSince, snapshotOffline } from "../../scripts/lib/restoreSnapshot.mjs";

const HOUR = 3_600_000;

describe("回退的建议", () => {
  it("录过新内容就建议只退代码；没录过就建议一起退；数不出来按录过算", () => {
    expect(rollbackAdvice([{ label: "订单", count: 5 }, { label: "页面操作", count: 12 }], 72 * HOUR)).toEqual({
      codeOnly: true,
      summary: "升级到现在 3 天，之后录了：订单 5、页面操作 12。",
    });
    expect(rollbackAdvice([], 5 * HOUR)).toEqual({ codeOnly: false, summary: "升级到现在 5 小时，之后没有录过新内容。" });
    expect(rollbackAdvice(null, HOUR / 2).codeOnly).toBe(true);
    expect(agoText(47 * HOUR)).toBe("47 小时");
  });

  it("只认 1 和 2（全角也行），其他都是取消", () => {
    expect(["1", " 2 ", "１", "", "y", "12"].map(readChoice)).toEqual(["code", "data", "code", "cancel", "cancel", "cancel"]);
  });
});

describe("回到上个版本（真的跑一遍脚本）", () => {
  const src = resolve(import.meta.dirname, "../..");
  let root = "";
  let home = "";
  let repo = "";
  const pglite = () => join(home, "pglite");
  const git = (...a: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...a], { cwd: repo, encoding: "utf8" }).trim();
  const rollback = (...a: string[]) => {
    const env: NodeJS.ProcessEnv = { ...process.env, PGLITE_DATA_DIR: pglite(), BACKUP_DIR: join(home, "backups"), APP_SETTINGS_PATH: join(home, "app-settings.json"), API_PORT: "1", BACKUP_PASSWORD: "" };
    const r = spawnSync(process.execPath, ["scripts/rollback.mjs", "--no-start", ...a], { cwd: repo, env, encoding: "utf8", timeout: 150_000 });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  async function sql<T>(text: string): Promise<T[]> {
    const pg = new PGlite(pglite());
    try {
      return (await pg.query<T>(text)).rows;
    } finally {
      await pg.close();
    }
  }
  const names = async () => (await sql<{ no: string }>("select no from orders order by no")).map((r) => r.no);
  const version = () => JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).version as string;
  const kept = () => readdirSync(join(home, "backups", "safety")).filter((n) => n.startsWith("pglite-before-rollback-"));
  let upgradedAt = new Date();

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "rollback-"));
    home = join(root, "home");
    repo = join(root, "repo");
    mkdirSync(home);
    mkdirSync(repo);
    cpSync(join(src, "scripts"), join(repo, "scripts"), { recursive: true });
    symlinkSync(join(src, "node_modules"), join(repo, "node_modules"), "junction");
    writeFileSync(join(repo, ".gitignore"), "node_modules\n");
    git("init", "-q", "-b", "main");
    for (const v of ["1.0.0", "1.1.0"]) {
      writeFileSync(join(repo, "package.json"), JSON.stringify({ name: "demo", type: "module", version: v }));
      git("add", "-A");
      git("commit", "-qm", v);
      git("tag", `v${v}`);
    }
    await sql("select 1");
    const pg = new PGlite(pglite());
    await pg.exec("create table orders (no text, created_at timestamptz default now()); create table audit_logs (actor text, created_at timestamptz default now()); insert into orders values ('OLD-1', now() - interval '1 hour');");
    await pg.close();
    const snap = await snapshotOffline(pglite(), join(home, "backups", "safety"), "upgrade-1.0.0-to-1.1.0");
    expect(snap).toContain("pglite-upgrade-1.0.0-to-1.1.0-");
    upgradedAt = new Date();
    await sql("insert into orders values ('NEW-2', now() + interval '1 second')");
    await sql("insert into audit_logs values ('user', now() + interval '1 second'), ('mail_job', now() + interval '1 second')");
  }, 180_000);
  afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));

  it("数得出升级后录的内容，系统自动做的不算；表不存在就跳过", async () => {
    expect(await enteredSince(pglite(), upgradedAt)).toEqual([
      { label: "订单", count: 1 },
      { label: "页面操作", count: 1 },
    ]);
  }, 90_000);

  it("不是在窗口里运行、又没带参数：什么都不改", async () => {
    const r = rollback();
    expect(r.out).toContain("只退代码（建议）");
    expect(r.out).toContain("已取消，什么都没改");
    expect(version()).toBe("1.1.0");
    expect(await names()).toEqual(["NEW-2", "OLD-1"]);
  }, 180_000);

  it("只退代码：版本回去，数据一条不少", async () => {
    const r = rollback("--code-only", "--yes");
    expect(r.out).toContain("已回到 v1.0.0");
    expect(r.code).toBe(0);
    expect(version()).toBe("1.0.0");
    expect(await names()).toEqual(["NEW-2", "OLD-1"]);
    expect(kept()).toEqual([]);
    git("checkout", "-q", "v1.1.0");
  }, 180_000);

  it("数据库被另一个看板占着时先停下", () => {
    // 占着数据库的是正在跑测试的这个进程
    writeFileSync(`${pglite()}.lock.json`, JSON.stringify({ pid: process.pid }));
    const r = rollback("--yes");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("正被另一个看板使用");
    expect(version()).toBe("1.1.0");
    rmSync(`${pglite()}.lock.json`);
  }, 180_000);

  it("一起退：数据回到升级前，现在的另存一份", async () => {
    const r = rollback("--with-data", "--yes");
    expect(r.out).toContain("数据已回到升级前（订单 1 条）");
    expect(version()).toBe("1.0.0");
    expect(await names()).toEqual(["OLD-1"]);
    expect(kept()).toHaveLength(1);
  }, 180_000);
});
