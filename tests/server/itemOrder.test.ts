/**
 * v3.13 一单里几样商品，各处都按填的先后列：清单、详情、库存、恢复、合并、台账进出、退回旧版再升上来。
 * 编号是随机的，这里专门给倒着的编号；改一样的价，它在库里的存放位置会往后跑，先后不能跟着变。数据全是编的。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations, MIGRATIONS } from "../../server/db/migrate.ts";
import { orderItems, orders } from "../../server/db/schema.ts";
import { exportLedgerBackup, importLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { createOrder, patchOrderFields } from "../../server/services/orders/writes.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { loadStock } from "../../server/services/stock/view.ts";
import { titleFor } from "../../server/services/trash.ts";
import { call } from "./googleFake.ts";

const [A, B, C, D] = ["DEMO 甲款杯子", "DEMO 乙款毛巾", "DEMO 丙款台灯", "DEMO 丁款雨伞"] as const;
/** 编号从大到小：按编号排就正好反过来 */
const ID = (n: number, k = 0) => `${(9 - n).toString(16).repeat(8)}-0000-4000-8000-${String(k).padStart(12, "0")}`;

let db: AppDb;
let client: PGlite;
let n = 0;
const rowsOf = async <T>(q: string, on = db) => ((await on.execute(sql.raw(q))) as unknown as { rows: T[] }).rows;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  await client.exec("truncate orders, packages, deleted_shipments cascade");
});

const ok = async (method: string, path: string, body?: object, on = db) => {
  const r = await call(on, method, path, body);
  if (r.status >= 300 || r.json?.ok === false) throw new Error(`前提不成立 ${method} ${path} ${r.status} ${r.text.slice(0, 300)}`);
  return r.json;
};
/** 直接写库，编号倒着给 */
async function make(names: readonly string[], o: { no?: string; prices?: string[]; amount?: string; quantity?: number } = {}): Promise<string> {
  const k = ++n;
  const orderNo = o.no ?? `DEMO-SEQ-${k}`;
  const [row] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo, mergeKey: `Amazon.co.jp｜${orderNo}｜${k}`, currency: "CNY", amount: o.amount ?? null, status: "已签收" }).returning();
  await db.insert(orderItems).values(names.map((name, i) => ({ id: ID(i, k), orderId: row!.id, name, quantity: o.quantity ?? 1, unitPrice: o.prices?.[i] ?? null })));
  return row!.id;
}
/** 改过这一样：它在库里换到最后面存。挪到别的单再挪回来，走不走索引读出来都是新位置 */
async function touch(orderId: string, name: string, on = db) {
  const [other] = await rowsOf<{ id: string }>("insert into orders (platform, status) values ('DEMO', '待发货') returning id", on);
  await rowsOf(`update order_items set order_id = '${other!.id}' where order_id = '${orderId}' and name = '${name}'`, on);
  await rowsOf(`update order_items set order_id = '${orderId}' where order_id = '${other!.id}'`, on);
  await rowsOf(`delete from orders where id = '${other!.id}'`, on);
}
const inList = async (id: string, on = db): Promise<string[]> => (await ok("GET", "/api/orders?view=board", undefined, on)).orders.find((x: { id: string }) => x.id === id).items.map((i: { name: string }) => i.name);
const inDetail = async (id: string, on = db): Promise<string[]> => (await ok("GET", `/api/orders/${id}`, undefined, on)).order.items.map((i: { name: string }) => i.name);
const inStock = async (id: string): Promise<string[]> => {
  await ensureStock(db);
  return [...(await loadStock(db)).units].filter((u) => u.orderId === id).map((u) => u.name);
};
const both = async (id: string, names: readonly string[], on = db) => {
  expect(await inList(id, on), "清单").toEqual(names);
  expect(await inDetail(id, on), "详情").toEqual(names);
};

describe("填的先后", () => {
  it("一次填几样，编号倒着也照填的列；改过一样，先后不变；再补的排最后", async () => {
    const id = await make([A, B, C]);
    await both(id, [A, B, C]);
    await touch(id, A);
    await both(id, [A, B, C]);
    await db.insert(orderItems).values({ id: ID(8, n), orderId: id, name: D });
    await touch(id, B);
    await both(id, [A, B, C, D]);
  });

  it("页面上新增的单也一样；改名改的是打头的那样，最近删除写的也是它", async () => {
    const made = await createOrder(db, { platform: "Amazon.co.jp", orderNo: "DEMO-SEQ-NEW", items: [A, B, C].map((name) => ({ name })) });
    const id = made.order!.id;
    await touch(id, A);
    await both(id, [A, B, C]);
    expect((await titleFor(db, id))!.title).toBe(A);
    await patchOrderFields(db, id, { itemName: D });
    await both(id, [D, B, C]);
  });

  it("同一单里同名的两行，件列在库存里先填的在前", async () => {
    const id = await make([A, A], { prices: ["10", "20"] });
    await ensureStock(db);
    const units = (await loadStock(db)).units.filter((u) => u.orderId === id);
    expect(units.map((u) => u.id)).toEqual((await rowsOf<{ id: string }>(`select u.id from stock_units u join order_items i on i.id = u.order_item_id where i.order_id = '${id}' order by i.unit_price::numeric`)).map((r) => r.id));
    expect(await inStock(id)).toEqual([A, A]);
  });
});

describe("合并、最近删除", () => {
  it("删掉再恢复，先后不变；恢复以后再补的排最后", async () => {
    const id = await make([A, B, C]);
    await touch(id, A);
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: id }] });
    const [t] = await rowsOf<{ id: string }>("select id from deleted_shipments");
    expect((await ok("POST", "/api/trash/restore", { ids: [t!.id] })).failed).toEqual([]);
    await both(id, [A, B, C]);
    await db.insert(orderItems).values({ id: ID(8, n), orderId: id, name: D });
    await both(id, [A, B, C, D]);
  });

  it("旧版本删的单，存的行里没有先后：照存的列，再补的排最后", async () => {
    const id = await make([A, B, C]);
    await ok("POST", "/api/shipments/delete", { items: [{ orderId: id }] });
    await rowsOf(`update deleted_shipments set payload = jsonb_set(payload, '{orderItems}', (select jsonb_agg(x - 'seq' order by i) from jsonb_array_elements(payload->'orderItems') with ordinality as e(x, i)))`);
    const [t] = await rowsOf<{ id: string }>("select id from deleted_shipments");
    expect((await ok("POST", "/api/trash/restore", { ids: [t!.id] })).failed).toEqual([]);
    await db.insert(orderItems).values({ id: ID(8, n), orderId: id, name: D });
    await touch(id, A);
    await both(id, [A, B, C, D]);
  });

  it("合并订单、再拆开，两张单都还是填的先后", async () => {
    const keep = await make([A, B, C], { no: "250-9410001-1000001" });
    const drop = await make([A, B, C], { no: "订单编号 250-9410001-1000001" });
    await touch(keep, A);
    await touch(drop, B);
    const merged = await ok("POST", "/api/orders/merge", { keepId: keep, dropIds: [drop], itemsFrom: drop });
    expect(merged.ok).toBe(true);
    await both(keep, [A, B, C]);
    const [t] = await rowsOf<{ id: string }>(`select id from deleted_shipments where order_id = '${drop}'`);
    expect((await ok("POST", "/api/trash/restore", { ids: [t!.id] })).failed).toEqual([]);
    await both(keep, [A, B, C]);
    await both(drop, [A, B, C]);
  });
});

describe("表格导入、邮件建单", () => {
  it("一单几行，照表格里的先后", async () => {
    const rows = [A, B, C, D].map((name, i) => ({ row: i + 2, orderNo: "DEMO-SEQ-T", platform: "日本亚马逊", name, quantity: 1, currency: "JPY" }));
    const r = await ok("POST", "/api/import/table", { fileName: "demo.csv", rows });
    const id = r.results[0].orderId as string;
    await touch(id, A);
    await both(id, [A, B, C, D]);
  });

  it("一封信里几样，照信里的先后；后面的信多写一样，排最后", async () => {
    const NO = "250-9410002-1000001";
    const mail = async (k: number, names: readonly string[], total: number) => {
      const r = await upsertSourceRecord(db, {
        source: "qq_mail", externalId: `seq${k}`, receivedAt: new Date(Date.UTC(2026, 11, 5, k)), subject: "已订购：“DEMO”", sender: "auto-confirm@amazon.co.jp",
        rawText: `Amazon.co.jp\n订单编号\n${NO}\n\n${names.map((name) => `* ${name}\n  数量: 1\n  900 JPY\n`).join("\n")}\n总价\n${total} JPY\n`,
      });
      const done = (await processSourceRecord(db, r.record.id)) as { ok: boolean; orderId?: string };
      expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
    };
    await mail(1, [A, B, C], 2700);
    const [o] = await rowsOf<{ id: string }>("select id from orders");
    await touch(o!.id, A);
    await both(o!.id, [A, B, C]);
    await mail(2, [D, A, B, C], 3600);
    await both(o!.id, [A, B, C, D]);
  });
});

describe("台账导出、导进空库", () => {
  const empty = async () => {
    const mem = await createMemoryDb();
    await applyMigrations(mem.db);
    return mem;
  };

  it("先后跟着走；导完再补的排最后，不会跑到最前面", async () => {
    const id = await make([A, B, C]);
    await touch(id, A);
    const file = JSON.parse(JSON.stringify(await exportLedgerBackup(db)));
    // 文件里的行打乱了也一样
    file.orderItems.reverse();
    const to = await empty();
    await importLedgerBackup(to.db, file);
    await both(id, [A, B, C], to.db);
    await to.db.insert(orderItems).values({ id: ID(8, n), orderId: id, name: D });
    await both(id, [A, B, C, D], to.db);
    await to.client.close();
  }, 60_000);

  it("以前的版本导出的没有先后，照文件里的来", async () => {
    const id = await make([A, B, C]);
    const file = JSON.parse(JSON.stringify(await exportLedgerBackup(db)));
    const at = [A, B, C] as readonly string[];
    file.orderItems = file.orderItems.map((r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).filter(([k]) => k !== "seq"))).sort((x: { name: string }, y: { name: string }) => at.indexOf(x.name) - at.indexOf(y.name));
    const to = await empty();
    await importLedgerBackup(to.db, file);
    await touch(id, A, to.db);
    await to.db.insert(orderItems).values({ id: ID(8, n), orderId: id, name: D });
    await both(id, [A, B, C, D], to.db);
    await to.client.close();
  }, 60_000);
});

describe("升级、退回旧版再升上来", () => {
  const SEQ = MIGRATIONS.findIndex((m) => m.id === "0041_item_seq");
  /** 升级前的库：前一版的迁移都跑过，没有 seq */
  const old = async () => {
    const mem = await createMemoryDb();
    await applyMigrations(mem.db);
    await mem.db.execute(sql`ALTER TABLE order_items DROP COLUMN IF EXISTS seq`);
    await mem.db.execute(sql`DELETE FROM schema_migrations WHERE id = '0041_item_seq'`);
    return mem;
  };
  /** 旧版本读清单：没写排序 */
  const asOld = async (on: AppDb) => (await rowsOf<{ order_id: string; name: string }>("select order_id, name from order_items", on)).map((r) => `${r.order_id} ${r.name}`);
  const asNew = async (on: AppDb) => (await rowsOf<{ order_id: string; name: string }>("select order_id, name from order_items order by seq, id", on)).map((r) => `${r.order_id} ${r.name}`);

  it("老单在清单上的先后一个不变，不会每一单都记成改过", async () => {
    expect(SEQ).toBeGreaterThan(0);
    const { db: on, client: c } = await old();
    for (let i = 0; i < 300; i++) {
      const id = ID(i % 9, 1000 + i);
      await rowsOf(`insert into orders (id, platform, status) values ('${id}', 'Amazon.co.jp', '待发货')`, on);
      await rowsOf(`insert into order_items (order_id, name) values ${[A, B, C].map((x) => `('${id}', '${x}${i}')`).join(",")}`, on);
    }
    // 改过、删过的行，存放的位置和当初填的不一样了
    await rowsOf("update order_items set sku = 'x' where name like '%7'", on);
    await rowsOf("delete from order_items where name like '%3'", on);
    await rowsOf("update order_items set sku = 'y' where name like '%乙%4'", on);
    const before = await asOld(on);
    const logged = (await rowsOf<{ n: number }>("select count(*)::int as n from order_list_changes", on))[0]!.n;
    expect(await applyMigrations(on)).toEqual(["0041_item_seq"]);
    expect(await asNew(on)).toEqual(before);
    expect((await rowsOf<{ n: number }>("select count(*)::int as n from order_list_changes", on))[0]!.n).toBe(logged);
    // 升完新加的排在所有老行后面
    const [first] = await rowsOf<{ id: string }>("select id from orders limit 1", on);
    await on.insert(orderItems).values({ orderId: first!.id, name: D });
    expect((await asNew(on)).at(-1)).toBe(`${first!.id} ${D}`);
    await c.close();
  }, 60_000);

  it("退回旧版：照旧能写；再升上来，那期间写的排在后面", async () => {
    const id = await make([A, B]);
    // 旧版本不认识 seq，写的时候不带
    await rowsOf(`insert into order_items (id, order_id, name, quantity) values ('${ID(8, n)}', '${id}', '${C}', 1)`);
    expect(await applyMigrations(db)).toEqual([]);
    await touch(id, A);
    await both(id, [A, B, C]);
  });
});

describe("钱不跟着先后变", () => {
  it("除不尽的整单金额：摊到每一件的数，和先后怎么排没关系", async () => {
    const costs = async (id: string) => {
      await ensureStock(db);
      return rowsOf<{ name: string; id: string; seq: number; cost: string }>(`select i.name, i.id, u.seq, u.item_cost_cny::text as cost from stock_units u join order_items i on i.id = u.order_item_id where i.order_id = '${id}' order by i.id, u.seq`);
    };
    const id = await make([A, B, C], { amount: "100", quantity: 2 });
    const before = await costs(id);
    expect(before.map((r) => Number(r.cost)).reduce((x, y) => x + y, 0)).toBeCloseTo(100, 6);
    // 先后整个反过来，再对一次账
    await db.execute(sql`update order_items set seq = -seq where order_id = ${id}`);
    await db.update(orders).set({ amount: "100.01" }).where(eq(orders.id, id));
    await ensureStock(db);
    await db.update(orders).set({ amount: "100" }).where(eq(orders.id, id));
    expect(await costs(id)).toEqual(before);
  });
});
