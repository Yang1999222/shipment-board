/** v3.7 数据整理：只数个数，各项和各自的窗口对得上（全是编的数据）。 */
import { afterEach, beforeEach, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, orderItems, orders, reviewItems, sourceRecords } from "../../server/db/schema.ts";
import type { TidyItem } from "../../shared/domain/tidy.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
beforeEach(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterEach(() => client.close());

const tidy = async () => (await call(db, "GET", "/api/tidy")).json.items as TidyItem[];

it("什么都没有时是空的；件数多记几件、没价格、没分类、待核实都数得对，改好就少一项", async () => {
  expect(await tidy()).toEqual([]);
  const no = "250-0000001-0000001";
  const [o] = await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: no }).returning();
  await db.insert(orderItems).values({ orderId: o!.id, name: "DEMO 保温杯 480ml", quantity: 7 });
  await db.insert(auditLogs).values({ actor: "mail_job", action: "order.create", objectType: "order", objectId: o!.id, summary: "建单" });
  await db.insert(sourceRecords).values({
    source: "qq_mail", externalId: "m1", receivedAt: new Date(), subject: "已订购", sender: "auto-confirm@amazon.co.jp", classification: "order", dedupeKey: "m1",
    rawText: `订单编号\n${no}\n\n* DEMO 保温杯 480ml\n  数量: 1\n  3000 JPY\n\n总价\n3000 JPY\n`, processResult: { action: "order_created", orderId: o!.id },
  } as never);
  await db.insert(reviewItems).values({ reason: "missing_keys", proposed: {} } as never);
  expect(await tidy()).toEqual([
    { kind: "mail", total: 1, extra: 6 }, { kind: "price", total: 1 }, { kind: "category", total: 1 }, { kind: "review", total: 1 },
  ]);
  await call(db, "POST", "/api/stock/mail-check", { apply: [o!.id] });
  expect((await tidy()).map((i) => i.kind)).toEqual(["category", "review"]);
});
