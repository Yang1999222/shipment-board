/**
 * 读缓存（v1.9.1）：写入计数 + GET /api/orders 结果缓存。
 * 关键是不能回旧数据：任何写入之后，下一次读必须重新查。
 */
import { describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createMemoryDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { isReadOnlySql, writeEpoch } from "../../server/db/writeEpoch.ts";
import { cachedRead } from "../../server/http/readCache.ts";
import { orders } from "../../server/db/schema.ts";

async function freshDb() {
  const { db, client } = await createMemoryDb();
  await applyMigrations(db);
  return { db, client };
}

describe("write epoch", () => {
  it("knows reads from writes", () => {
    expect(isReadOnlySql("select 1")).toBe(true);
    expect(isReadOnlySql("  /* x */ SELECT * from orders")).toBe(true);
    expect(isReadOnlySql("(select 1) union (select 2)")).toBe(true);
    expect(isReadOnlySql("insert into orders values (1)")).toBe(false);
    expect(isReadOnlySql("with x as (delete from orders returning *) select * from x")).toBe(false);
    expect(isReadOnlySql("update orders set status = 'x'")).toBe(false);
    expect(isReadOnlySql(undefined)).toBe(false);
  });

  it("reads leave it alone; writes, exec and transactions move it", async () => {
    const { db, client } = await freshDb();
    const e0 = writeEpoch(db)!;
    await db.select().from(orders);
    await db.execute(sql`select count(*) from orders`);
    expect(writeEpoch(db)).toBe(e0);

    await db.insert(orders).values({ platform: "Acme", status: "ordered", mergeKey: "k1" } as never);
    const e1 = writeEpoch(db)!;
    expect(e1).toBeGreaterThan(e0);

    await db.transaction(async (tx) => {
      await tx.select().from(orders);
    });
    const e2 = writeEpoch(db)!;
    expect(e2).toBeGreaterThan(e1);

    await client.exec("select 1");
    expect(writeEpoch(db)!).toBeGreaterThan(e2);
    expect(writeEpoch(client)).toBe(writeEpoch(db));
  });

  it("an untracked object has no epoch", () => {
    expect(writeEpoch({})).toBeNull();
  });
});

describe("cachedRead", () => {
  it("builds once while nothing is written, shares concurrent calls", async () => {
    const { db } = await freshDb();
    let builds = 0;
    const build = async () => ({ n: ++builds });
    const [a, b, c] = await Promise.all([1, 2, 3].map(() => cachedRead(db, "k", build)));
    expect(builds).toBe(1);
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect((await cachedRead(db, "k", build)).json).toBe('{"n":1}');
    expect(builds).toBe(1);
    // gzip is made once and reused
    const g1 = await a.gzipped();
    expect(await a.gzipped()).toBe(g1);
  });

  it("rebuilds after any write", async () => {
    const { db } = await freshDb();
    let builds = 0;
    const build = async () => ({ n: ++builds });
    await cachedRead(db, "k", build);
    await db.insert(orders).values({ platform: "Acme", status: "ordered", mergeKey: "k2" } as never);
    expect((await cachedRead(db, "k", build)).json).toBe('{"n":2}');
  });

  it("does not keep a result when a write happened while it was being built", async () => {
    const { db } = await freshDb();
    let builds = 0;
    const first = await cachedRead(db, "k", async () => {
      builds++;
      await db.insert(orders).values({ platform: "Acme", status: "ordered", mergeKey: "k3" } as never);
      return { n: builds };
    });
    expect(first.json).toBe('{"n":1}');
    await cachedRead(db, "k", async () => ({ n: ++builds }));
    expect(builds).toBe(2);
  });

  it("does not keep a failed build", async () => {
    const { db } = await freshDb();
    await expect(cachedRead(db, "k", async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect((await cachedRead(db, "k", async () => ({ ok: 1 }))).json).toBe('{"ok":1}');
  });

  it("keys are separate, and separate databases never share", async () => {
    const one = await freshDb();
    const two = await freshDb();
    expect((await cachedRead(one.db, "a", async () => "A")).json).toBe('"A"');
    expect((await cachedRead(one.db, "b", async () => "B")).json).toBe('"B"');
    expect((await cachedRead(two.db, "a", async () => "other")).json).toBe('"other"');
  });

  it("an untracked database is never cached", async () => {
    let builds = 0;
    const fake = {};
    await cachedRead(fake, "k", async () => ++builds);
    await cachedRead(fake, "k", async () => ++builds);
    expect(builds).toBe(2);
  });
});

describe("order list warmer (v1.9.2)", () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("warms at start, and again after writes go quiet — only while the board is in use", async () => {
    const { startOrderListWarmer, noteBoardListRead } = await import("../../server/http/orderListWarmer.ts");
    const { db } = await freshDb();
    let builds = 0;
    let clock = 1_000_000;
    const stop = startOrderListWarmer(db, async () => void builds++, { quietMs: 30, activeMs: 1000, now: () => clock });
    expect(builds).toBe(1); // at start

    // nobody has read the board list: writes do not trigger a rebuild
    await db.insert(orders).values({ platform: "Acme", status: "ordered", mergeKey: "w1" } as never);
    await wait(80);
    expect(builds).toBe(1);

    // the board is in use: a burst of writes → one rebuild after they go quiet
    noteBoardListRead(clock);
    for (let i = 0; i < 3; i++) await db.insert(orders).values({ platform: "Acme", status: "ordered", mergeKey: `w2-${i}` } as never);
    expect(builds).toBe(1);
    await wait(80);
    expect(builds).toBe(2);

    // last read too long ago: no more warming
    clock += 5000;
    await db.insert(orders).values({ platform: "Acme", status: "ordered", mergeKey: "w3" } as never);
    await wait(80);
    expect(builds).toBe(2);

    stop();
  });

  it("a failing warm-up never throws", async () => {
    const { startOrderListWarmer } = await import("../../server/http/orderListWarmer.ts");
    const { db } = await freshDb();
    const stop = startOrderListWarmer(db, async () => Promise.reject(new Error("db busy")), { quietMs: 10 });
    await wait(20);
    stop();
  });
});
