import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { importManualSources } from "../../server/services/mailIngest/manualImport.ts";
import { getOrder } from "../../server/services/orders.ts";
import { listReviewItems, resolveReviewItem } from "../../server/services/reviewItems.ts";
import { orders } from "../../server/db/schema.ts";

describe("站点判断不了的亚马逊邮件", () => {
  let db: AppDb;
  let client: PGlite;

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });

  afterAll(async () => {
    await client.close();
  });

  it("进待核实，选了站点才能建单", async () => {
    await importManualSources(db, {
      items: [{ subject: "Your Amazon order has shipped", text: "Your Amazon order has shipped.\nOrder #999-7777777-1111111" }],
    });
    expect(await db.select().from(orders)).toHaveLength(0);
    const [item] = await listReviewItems(db);
    expect(item!.reason).toBe("unknown_site");

    const blocked = await resolveReviewItem(db, item!.id, { action: "confirm_create" });
    expect(blocked.ok).toBe(false);

    const done = await resolveReviewItem(db, item!.id, { action: "confirm_create", platform: "Amazon.de" });
    expect(done.ok).toBe(true);
    const [row] = await db.select().from(orders);
    expect(row).toMatchObject({ platform: "Amazon.de", siteSource: "manual", orderNo: "999-7777777-1111111" });
    expect((await getOrder(db, row!.id))?.platform).toBe("Amazon.de");
  });

  it("发件人域名能认出站点时直接建单", async () => {
    await importManualSources(db, {
      items: [
        {
          subject: "Your Amazon order has shipped",
          from: "shipment-tracking@amazon.co.uk",
          text: "Your Amazon order has shipped.\nOrder #999-8888888-2222222",
        },
      ],
    });
    const rows = await db.select().from(orders);
    expect(rows.find((r) => r.orderNo === "999-8888888-2222222")).toMatchObject({
      platform: "Amazon.co.uk",
      siteSource: "mail_domain",
    });
  });
});
