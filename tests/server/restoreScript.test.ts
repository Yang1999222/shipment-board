/** npm run db:restore：不是数据库备份的（台账 JSON、随便一个文件夹）不能把数据库换掉。用临时文件夹里的空库。 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const script = resolve(import.meta.dirname, "../../scripts/restore-pglite.mjs");
const home = mkdtempSync(join(tmpdir(), "restore-script-"));
const db = join(home, "pglite");

const make = async (dir: string, orders: number) => {
  const pg = await PGlite.create(dir);
  await pg.exec(`create table orders (id int); insert into orders select generate_series(1, ${orders})`);
  await pg.close();
};
const count = async () => {
  const pg = await PGlite.create(db);
  const { rows } = await pg.query<{ n: number }>("select count(*)::int n from orders");
  await pg.close();
  return rows[0]!.n;
};
const restore = (from: string) => {
  const r = spawnSync(process.execPath, [script, "--from", from], { encoding: "utf8", env: { ...process.env, PGLITE_DATA_DIR: db, STORAGE_LOCATION_PATH: join(home, "none.json") } });
  return { code: r.status, said: r.stdout + r.stderr };
};

describe("npm run db:restore", () => {
  beforeAll(async () => {
    await make(db, 3);
    await make(join(home, "copy"), 5);
  }, 60_000);
  afterAll(() => rmSync(home, { recursive: true, force: true, maxRetries: 10 }));

  it("台账 JSON、不是数据库的文件夹、坏的备份：说清楚，数据库没动", async () => {
    const json = join(home, "ledger.json");
    writeFileSync(json, JSON.stringify({ orders: [] }));
    const junk = join(home, "junk");
    mkdirSync(junk);
    const broken = join(home, "broken");
    cpSync(join(home, "copy"), broken, { recursive: true });
    rmSync(join(broken, "global"), { recursive: true });
    for (const from of [json, junk]) expect(restore(from)).toMatchObject({ code: 1, said: expect.stringContaining("这不是数据库备份") });
    expect(restore(broken)).toMatchObject({ code: 1, said: expect.stringContaining("备份打不开") });
    expect(existsSync(`${db}.before-restore`)).toBe(false);
    expect(existsSync(`${db}.restoring`)).toBe(false);
    expect(await count()).toBe(3);
  }, 90_000);

  it("db:backup 拷出来的文件夹能恢复，原来的留着", async () => {
    const r = restore(join(home, "copy"));
    expect(r).toMatchObject({ code: 0, said: expect.stringContaining("订单 5 条") });
    expect(await count()).toBe(5);
    expect(readFileSync(join(`${db}.before-restore`, "PG_VERSION"), "utf8")).toBeTruthy();
    // 恢复错了，再从留着的那份恢复回去
    expect(restore(`${db}.before-restore`).code).toBe(0);
    expect(await count()).toBe(3);
  }, 90_000);
});
