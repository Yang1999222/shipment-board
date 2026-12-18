import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { notionImportRows, notionMirrors } from "../../server/db/schema.ts";
import { createMemoryNotionClient } from "../../server/services/notionClient.ts";
import {
  applyNotionImportRows,
  runNotionMirrorSync,
  stageFromSnapshotOrders,
  stageNotionImportPages,
} from "../../server/services/notionSync.ts";
import { createOrder, listOrders } from "../../server/services/orders.ts";
import { listReviewItems } from "../../server/services/reviewItems.ts";

describe("P4 Notion mirror sync", () => {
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

  it("creates Notion pages for local orders", async () => {
    const notion = createMemoryNotionClient();
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-p4-0001-0001",
      currency: "JPY",
      amount: 1200,
      notes: "Mirror Widget",
      status: "待发货",
      items: [{ name: "Mirror Widget" }],
      package: { carrier: "ECMS", trackingNo: "ESECMJP40001" },
      actor: "test",
    });
    expect(created.conflict).toBeNull();

    const result = await runNotionMirrorSync(db, {
      mode: "all",
      client: notion,
      actor: "test",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.synced).toBeGreaterThanOrEqual(1);
    expect(result.failed).toBe(0);
    expect(notion.pages.size).toBeGreaterThanOrEqual(1);

    const [mirror] = await db
      .select()
      .from(notionMirrors)
      .where(eq(notionMirrors.orderId, created.order!.id));
    expect(mirror?.status).toBe("synced");
    expect(mirror?.notionPageId).toBeTruthy();
  });

  it("skips unchanged payload on second sync", async () => {
    const notion = createMemoryNotionClient();
    await createOrder(db, {
      platform: "iHerb",
      orderNo: "8000P4SKIP",
      status: "运输中",
      items: [{ name: "Skip Me" }],
      actor: "test",
    });
    const first = await runNotionMirrorSync(db, {
      mode: "all",
      client: notion,
      actor: "test",
    });
    expect(first.ok).toBe(true);
    const second = await runNotionMirrorSync(db, {
      mode: "all",
      client: notion,
      actor: "test",
    });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.skipped).toBeGreaterThanOrEqual(1);
    }
  });

  it("keeps local order intact when Notion is down", async () => {
    const notion = createMemoryNotionClient();
    notion.failNext = 2;
    notion.failMessage = "Notion unavailable for drill";
    const created = await createOrder(db, {
      platform: "Amazon.com",
      orderNo: "112-notion-down-1",
      status: "运输中",
      items: [{ name: "Local Survives" }],
      package: { carrier: "UPS", trackingNo: "1ZNOTIONDOWN" },
      actor: "test",
    });
    expect(created.conflict).toBeNull();
    const orderId = created.order!.id;

    const failRun = await runNotionMirrorSync(db, {
      mode: "order",
      orderId,
      client: notion,
      actor: "test",
    });
    expect(failRun.ok).toBe(true);
    if (failRun.ok) expect(failRun.failed).toBe(1);

    const stillThere = await listOrders(db);
    const row = stillThere.find((o) => o.id === orderId);
    expect(row?.orderNo).toBe("112-notion-down-1");
    expect(row?.packages?.length).toBe(1);

    const [mirror] = await db
      .select()
      .from(notionMirrors)
      .where(eq(notionMirrors.orderId, orderId));
    expect(mirror?.status).toBe("retry_wait");
    expect(mirror?.lastError).toMatch(/unavailable/i);
    expect(mirror?.nextAttemptAt).toBeTruthy();
  });

  it("records retry_wait and succeeds on due/retry when next_attempt due", async () => {
    const notion = createMemoryNotionClient();
    const created = await createOrder(db, {
      platform: "Buy&Ship",
      orderNo: "BS-P4-RETRY",
      status: "待取件",
      items: [{ name: "Retry Bag" }],
      actor: "test",
    });
    notion.failNext = 1;
    const failRun = await runNotionMirrorSync(db, {
      mode: "order",
      orderId: created.order!.id,
      client: notion,
      actor: "test",
    });
    expect(failRun.ok).toBe(true);
    if (failRun.ok) expect(failRun.failed).toBe(1);

    const [failedMirror] = await db
      .select()
      .from(notionMirrors)
      .where(eq(notionMirrors.orderId, created.order!.id));
    expect(failedMirror?.status).toBe("retry_wait");
    expect(failedMirror?.attempts).toBe(1);

    // Make due immediately so mode=due/retry picks it up.
    await db
      .update(notionMirrors)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(notionMirrors.orderId, created.order!.id));

    const retry = await runNotionMirrorSync(db, {
      mode: "due",
      client: notion,
      actor: "test",
    });
    expect(retry.ok).toBe(true);
    if (retry.ok) {
      expect(retry.synced).toBeGreaterThanOrEqual(1);
      expect(retry.failed).toBe(0);
    }
    const [okMirror] = await db
      .select()
      .from(notionMirrors)
      .where(eq(notionMirrors.orderId, created.order!.id));
    expect(okMirror?.status).toBe("synced");
  });

  it("stages Notion pages for import without creating orders", async () => {
    const result = await stageNotionImportPages(db, [
      {
        id: "notion-page-import-1",
        properties: {
          商品名称: {
            type: "title",
            title: [{ plain_text: "Staged Item" }],
          },
          购物平台: {
            type: "rich_text",
            rich_text: [{ plain_text: "Amazon.com" }],
          },
          订单号: {
            type: "rich_text",
            rich_text: [{ plain_text: "111-222-333" }],
          },
          订单状态: { type: "select", select: { name: "待发货" } },
        },
      },
    ]);
    expect(result.staged).toBe(1);
  });

  it("ignores 招商银行 rows instead of flooding review", async () => {
    await stageFromSnapshotOrders(db, [
      {
        pageId: "snap-bank-1",
        item: "信用卡账单",
        platform: "招商银行",
        orderId: "CARD-1",
        status: "待核实",
      },
    ]);
    const [bankRow] = await db
      .select()
      .from(notionImportRows)
      .where(eq(notionImportRows.notionPageId, "snap-bank-1"));
    const applied = await applyNotionImportRows(db, {
      ids: [bankRow!.id],
      actor: "test",
    });
    expect(applied.ignored).toBe(1);
    expect(applied.reviewed).toBe(0);
  });

  it("stages snapshot then applies create / update / review", async () => {
    const staged = await stageFromSnapshotOrders(db, [
      {
        pageId: "snap-create-1",
        item: "Import Camera",
        platform: "Amazon.co.jp",
        orderId: "250-import-9001-9001",
        carrier: "ECMS · ESECMJIMP9001",
        trackingNo: "ESECMJIMP9001",
        status: "运输中",
        amount: "JPY 3200",
      },
      {
        pageId: "snap-track-only",
        item: "Track Only Box",
        platform: "",
        orderId: "",
        carrier: "DHL · 9998887771",
        trackingNo: "9998887771",
        status: "运输中",
      },
    ]);
    expect(staged.staged).toBe(2);

    const before = (await listOrders(db)).length;
    const reviewsBefore = (await listReviewItems(db)).length;
    const applied = await applyNotionImportRows(db, { actor: "test" });
    expect(applied.created).toBeGreaterThanOrEqual(1);
    expect(applied.reviewed).toBeGreaterThanOrEqual(1);
    expect((await listOrders(db)).length).toBeGreaterThan(before);
    expect((await listReviewItems(db)).length).toBeGreaterThan(reviewsBefore);

    // Re-stage same order with new tracking and apply → update
    await stageFromSnapshotOrders(db, [
      {
        pageId: "snap-create-1",
        item: "Import Camera",
        platform: "Amazon.co.jp",
        orderId: "250-import-9001-9001",
        carrier: "ECMS · ESECMJIMP9002",
        trackingNo: "ESECMJIMP9002",
        status: "待取件",
        amount: "JPY 3200",
      },
    ]);
    const second = await applyNotionImportRows(db, { actor: "test" });
    expect(second.updated).toBeGreaterThanOrEqual(1);
    const orders = await listOrders(db);
    const hit = orders.find((o) => o.orderNo === "250-import-9001-9001");
    expect(hit).toBeTruthy();
    expect(hit?.packages?.some((p) => p.trackingNo === "ESECMJIMP9002")).toBe(
      true,
    );

    // Re-apply track-only after re-stage must not duplicate review items
    const reviewsMid = (await listReviewItems(db)).length;
    await stageFromSnapshotOrders(db, [
      {
        pageId: "snap-track-only",
        item: "Track Only Box",
        platform: "",
        orderId: "",
        carrier: "DHL · 9998887771",
        trackingNo: "9998887771",
        status: "运输中",
      },
    ]);
    const third = await applyNotionImportRows(db, { actor: "test" });
    expect(third.skipped).toBeGreaterThanOrEqual(1);
    expect((await listReviewItems(db)).length).toBe(reviewsMid);
  });
});
