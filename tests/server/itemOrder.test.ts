/**
 * v3.13.0 按编号列的地方（「包裹和商品」卡片这些），一单里几样商品照填的先后；后来加的，编号接在现有的后面，排在最后。
 * 现有的编号专门给到最大的那一头：随便取一个新编号，几乎一定排到它们前面去。数据全是编的。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { idsAfter, idsInOrder } from "../../server/services/orders/itemIds.ts";
import { createOrder } from "../../server/services/orders/writes.ts";
import { call } from "./googleFake.ts";

const [A, B, C, D, E, F] = ["DEMO 甲款杯子", "DEMO 乙款毛巾", "DEMO 丙款台灯", "DEMO 丁款雨伞", "DEMO 戊款水壶", "DEMO 己款闹钟"] as const;
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const NO = "250-9410001-1000001";

let db: AppDb;
let client: PGlite;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  await client.exec("truncate orders, packages, source_records, review_items, audit_logs, deleted_shipments cascade");
});

const rowsOf = async <T>(q: string) => ((await db.execute(sql.raw(q))) as unknown as { rows: T[] }).rows;
const ok = async (method: string, path: string, body?: object) => {
  const r = await call(db, method, path, body);
  if (r.status >= 300 || r.json?.ok === false) throw new Error(`前提不成立 ${method} ${path} ${r.status} ${r.text.slice(0, 300)}`);
  return r.json;
};
let k = 0;
/** 来一封确认信，写着这几样 */
async function mail(names: readonly string[]): Promise<string> {
  const r = await upsertSourceRecord(db, {
    source: "qq_mail", externalId: `order${++k}`, receivedAt: new Date(Date.UTC(2026, 11, 5, 0, k)), subject: "已订购：“DEMO”", sender: "auto-confirm@amazon.co.jp",
    rawText: `Amazon.co.jp\n订单编号\n${NO}\n\n${names.map((name) => `* ${name}\n  数量: 1\n  900 JPY\n`).join("\n")}\n总价\n${names.length * 900} JPY\n`,
  });
  expect(await processSourceRecord(db, r.record.id)).toMatchObject({ ok: true });
  return (await rowsOf<{ id: string }>("select id from orders"))[0]!.id;
}
/** 现有的几样换成最大那一头的编号，先后照给的 */
const toTop = async (names: readonly string[]) => {
  for (const [i, name] of names.entries()) await rowsOf(`update order_items set id = 'fffffff0-0000-4000-8000-00000000000${i}' where name = '${name}'`);
};
/** 「包裹和商品」卡片上的先后 */
const shown = async (id: string): Promise<string[]> => (await ok("GET", `/api/orders/${id}/parcels`)).view.items.map((i: { name: string }) => i.name);

describe("编号", () => {
  const rising = (list: readonly string[]) => list.every((x, i) => i === 0 || list[i - 1]! < x);

  it("都比最后那个大，自己也从小到大，样子还是普通的编号", () => {
    for (let i = 0; i < 2000; i++) {
      const [last] = idsInOrder(1);
      const ids = idsAfter(last, 1 + (i % 5));
      expect(ids).toHaveLength(1 + (i % 5));
      expect(rising([last!, ...ids]) && ids.every((x) => V4.test(x)), `${last} ${ids}`).toBe(true);
    }
  });

  it("这一单还没有商品：和一次填几样的一样", () => {
    const ids = idsAfter(undefined, 20);
    expect(new Set(ids).size).toBe(20);
    expect(rising(ids) && ids.every((x) => V4.test(x))).toBe(true);
    expect(idsAfter(undefined, 0)).toEqual([]);
    expect(idsAfter(idsInOrder(1)[0], 0)).toEqual([]);
  });

  it.each([
    "ffff0000-0000-4000-8000-000000000000",
    "ffffffff-ffff-4fff-8000-000000000000",
    "ffffffff-ffff-4fff-bfff-fffffffffff0",
    "00000000-0000-4000-8000-000000000001",
    // 不是普通样子的编号，后面照样接得上
    "00000000-0000-0000-0000-000000000001",
    "12345678-9abc-1def-0fff-ffffffffffff",
  ])("最后那个是 %s", (last) => {
    const ids = idsAfter(last, 5);
    expect(ids).toHaveLength(5);
    expect(rising([last, ...ids]) && ids.every((x) => V4.test(x)), ids.join(" ")).toBe(true);
  });

  it("真到头了也不会卡住，照样给", () => {
    expect(new Set(idsAfter("ffffffff-ffff-4fff-bfff-ffffffffffff", 3)).size).toBe(3);
  });

  it("一样一样加两万次，每次都排在最后", () => {
    let last: string | undefined = "ffffffff-0000-4000-8000-000000000000";
    for (let i = 0; i < 20_000; i++) {
      const [next] = idsAfter(last, 1);
      if (!(next! > last!)) throw new Error(`第 ${i} 次：${last} 后面给了 ${next}`);
      last = next;
    }
  });

  it("数据库按编号排，和这里比大小一样", async () => {
    const ids = [...idsInOrder(200), ...idsAfter("ffff0000-0000-4000-8000-000000000000", 50), ...idsAfter("00000000-0000-4000-8000-000000000000", 50)];
    const got = await rowsOf<{ id: string }>(`select x::text as id from unnest(array[${ids.map((x) => `'${x}'`).join(",")}]::uuid[]) x order by x`);
    expect(got.map((r) => r.id)).toEqual([...ids].sort());
  });
});

describe("后来加的排在最后", () => {
  it("一次填几样，照填的先后", async () => {
    const names = Array.from({ length: 12 }, (_, i) => `DEMO 第 ${i + 1} 样`);
    const made = await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, items: names.map((name) => ({ name })) });
    expect(await shown(made.order!.id)).toEqual(names);
  });

  it("后面的信多写了两样，再一封又多写一样：都接在后面", async () => {
    const id = await mail([A, B, C]);
    await toTop([A, B, C]);
    await mail([D, E, A, B, C]);
    expect(await shown(id)).toEqual([A, B, C, D, E]);
    await mail([F, D, E, A, B, C]);
    expect(await shown(id)).toEqual([A, B, C, D, E, F]);
  });

  it("按邮件核对补上漏记的两样；又漏了一样，再补一次：都接在后面", async () => {
    const id = await mail([A, B, C]);
    await rowsOf(`delete from order_items where name <> '${A}'`);
    await toTop([A]);
    const fix = () => ok("POST", "/api/stock/mail-check", { apply: [id] });
    expect(await fix()).toMatchObject({ changed: 1 });
    expect(await shown(id)).toEqual([A, B, C]);
    await rowsOf(`delete from order_items where name = '${B}'`);
    expect(await fix()).toMatchObject({ changed: 1 });
    expect(await shown(id)).toEqual([A, C, B]);
  });

  it("在「包裹和商品」里一次补两样：照填的先后接在后面", async () => {
    const id = (await createOrder(db, { platform: "Amazon.co.jp", orderNo: NO, items: [{ name: A }, { name: B }], package: { trackingNo: "JD9410000001" } })).order!.id;
    await toTop([A, B]);
    const { view } = await ok("GET", `/api/orders/${id}/parcels`);
    const items = view.items.map((i: { id: string }) => ({ itemId: i.id, quantity: 1 }));
    await ok("PUT", `/api/orders/${id}/parcels`, { parcels: [{ id: view.parcels[0].id, items }], newItems: [{ key: "n1", name: D, quantity: 1 }, { key: "n2", name: C, quantity: 1 }] });
    expect(await shown(id)).toEqual([A, B, D, C]);
  });

  it("老单的编号是乱的：原来的先后不变，新加的还是在最后", async () => {
    const id = await mail([A, B, C]);
    await toTop([C, A, B]);
    expect(await shown(id)).toEqual([C, A, B]);
    await mail([D, A, B, C]);
    expect(await shown(id)).toEqual([C, A, B, D]);
  });

  it("取消了的那一样也算：编号最大的是它，新加的接在它后面", async () => {
    await mail([A, B, C]);
    await toTop([A, C, B]);
    await rowsOf(`update order_items set cancelled = true where name = '${B}'`);
    await mail([D, A, B, C]);
    expect((await rowsOf<{ name: string }>("select name from order_items order by id")).map((r) => r.name)).toEqual([A, C, B, D]);
  });
});
