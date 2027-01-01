/** 助手查「三天内到的」：今天是北京的今天，不是 UTC 的。数据全是编的。 */
import { expect, it } from "vitest";
import { createMemoryDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderPackages, orders, packages } from "../../server/db/schema.ts";
import { runTool } from "../../server/services/ai/chat.ts";

it("今天是北京的今天：1 月 1 日凌晨，12-31 的不算，1-4 的算", async () => {
  const { db, client } = await createMemoryDb();
  await applyMigrations(db);
  for (const [no, day] of [["DEMO-DUE-1", "2026-12-31"], ["DEMO-DUE-2", "2027-01-01"], ["DEMO-DUE-3", "2027-01-04"], ["DEMO-DUE-4", "2027-01-05"]] as const) {
    const [o] = await db.insert(orders).values({ platform: "demo", expectedDeliveryDate: day }).returning();
    const [p] = await db.insert(packages).values({ trackingNo: no, carrier: "Demo Post", stage: "in_transit" }).returning();
    await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
  }
  const out = JSON.parse(await runTool({ db, privacy: { allowProductName: false, allowAmount: false } as never, nowMs: Date.parse("2027-01-01T02:00:00+08:00"), model: "m", refs: new Map(), actions: [] }, "list_shipments", { filter: "due_soon" }));
  expect(out.shipments.map((s: { trackingNo: string }) => s.trackingNo).sort()).toEqual(["DEMO-DUE-2", "DEMO-DUE-3"]);
  await client.close();
});
