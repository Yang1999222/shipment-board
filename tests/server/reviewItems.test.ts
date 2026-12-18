import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { createOrder, getOrder } from "../../server/services/orders.ts";
import {
  confirmTrackingMissingKeyReviews,
  createReviewItem,
  ignoreNonLogisticsReviews,
  listReviewItems,
  resolveReviewItem,
} from "../../server/services/reviewItems.ts";
import { listTasks } from "../../server/services/tasks.ts";

describe("review items", () => {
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

  it("enqueues review and resolves link_existing with package", async () => {
    const first = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-REVIEW-LINK-1",
      package: {
        carrier: "ECMS",
        trackingNo: "ESECMJ-REVIEW-A",
        stage: "delivered",
      },
    });
    expect(first.conflict).toBeNull();

    const review = await createReviewItem(db, {
      reason: "duplicate_merge_key",
      candidates: [{ id: first.order!.id }],
      proposed: {
        platform: "Amazon.co.jp",
        orderNo: "250-REVIEW-LINK-1",
        package: {
          carrier: "ECMS",
          trackingNo: "ESECMJ-REVIEW-B",
          stage: "in_transit",
        },
      },
    });

    const open = await listReviewItems(db);
    expect(open.some((r) => r.id === review.id)).toBe(true);

    const tasks = await listTasks(db);
    expect(
      tasks.some(
        (t) => t.objectType === "review_item" && t.objectId === review.id,
      ),
    ).toBe(true);

    const resolved = await resolveReviewItem(db, review.id, {
      action: "link_existing",
      targetOrderId: first.order!.id,
    });
    expect(resolved.ok).toBe(true);

    const full = await getOrder(db, first.order!.id);
    expect(full?.packages.length).toBe(2);
    expect(full?.status).toBe("部分签收");
  });

  it("link_existing accepts external orderNo as target", async () => {
    const first = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-4730893-8253417",
      package: {
        carrier: "Amazon",
        trackingNo: "GARMIN-LINK-A",
        stage: "in_transit",
      },
    });
    expect(first.conflict).toBeNull();

    const review = await createReviewItem(db, {
      reason: "ambiguous_tracking",
      candidates: [{ id: first.order!.id }],
      proposed: {
        platform: "Amazon.co.jp",
        orderNo: "250-4730893-8253417",
        package: {
          carrier: "Amazon",
          trackingNo: "GARMIN-LINK-B",
          stage: "in_transit",
        },
      },
    });

    const resolved = await resolveReviewItem(db, review.id, {
      action: "link_existing",
      // User pasted the visible 订单号, not the internal UUID.
      targetOrderId: "250-4730893-8253417",
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    expect(resolved.sideEffect?.orderId).toBe(first.order!.id);
    expect(resolved.sideEffect?.packageId).toBeTruthy();

    const full = await getOrder(db, first.order!.id);
    expect(full?.packages.length).toBe(2);
    const linkedId = String(resolved.sideEffect?.packageId);
    const block = full?.packageEvents?.find((b) => b.packageId === linkedId);
    expect((block?.events || []).length).toBeGreaterThan(0);
  });

  it("link_existing seeds mail summary into package timeline", async () => {
    const first = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-SEED-MAIL-1",
    });
    expect(first.conflict).toBeNull();

    const review = await createReviewItem(db, {
      reason: "missing_keys",
      candidates: [{ id: first.order!.id }],
      proposed: {
        platform: "邮件导入",
        notes: "请提交Amazon跟踪单号为ESECMJ9100000000的收货人信息",
        mail: {
          source: "qq_mail",
          subject: "请提交Amazon跟踪单号为ESECMJ9100000000的收货人信息以确保顺利通关",
          receivedAt: "2026-12-02T02:21:30.000Z",
        },
        package: {
          carrier: "ECMS",
          trackingNo: "ESECMJ9100000000",
          stage: "in_transit",
        },
      },
    });

    const resolved = await resolveReviewItem(db, review.id, {
      action: "link_existing",
      targetOrderId: first.order!.id,
    });
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const packageId = String(resolved.sideEffect?.packageId);
    const full = await getOrder(db, first.order!.id);
    const events =
      full?.packageEvents?.find((b) => b.packageId === packageId)?.events || [];
    expect(events[0]?.summary).toContain("ESECMJ9100000000");
    expect(events[0]?.eventType).toBe("review_link");
  });

  it("confirm_create forces a split account key order", async () => {
    const existing = await createOrder(db, {
      platform: "Buy&Ship",
      orderNo: "BS-REVIEW-SPLIT-1",
    });
    expect(existing.conflict).toBeNull();

    const review = await createReviewItem(db, {
      reason: "duplicate_merge_key",
      candidates: [{ id: existing.order!.id }],
      proposed: {
        platform: "Buy&Ship",
        orderNo: "BS-REVIEW-SPLIT-1",
        notes: "应拆成另一票",
      },
    });

    const resolved = await resolveReviewItem(db, review.id, {
      action: "confirm_create",
      note: "人工确认非同一单",
    });
    expect(resolved.ok).toBe(true);
    expect(resolved.sideEffect?.orderId).toBeTruthy();

    const again = await createOrder(db, {
      platform: "Buy&Ship",
      orderNo: "BS-REVIEW-SPLIT-1",
    });
    expect(again.conflict).toBe("duplicate_merge_key");
  });

  it("ignore closes without writing orders", async () => {
    const review = await createReviewItem(db, {
      reason: "manual",
      proposed: { platform: "X", orderNo: "Y" },
    });
    const resolved = await resolveReviewItem(db, review.id, {
      action: "ignore",
    });
    expect(resolved.ok).toBe(true);
    expect(resolved.item?.status).toBe("ignored");
    const open = await listReviewItems(db);
    expect(open.some((r) => r.id === review.id)).toBe(false);
  });

  it("confirm_create accepts Notion flat + tracking-only order key", async () => {
    const review = await createReviewItem(db, {
      reason: "missing_keys",
      proposed: {
        source: "notion_import",
        flat: {
          购物平台: "Buy&Ship",
          运单号: "TBABULKCONFIRM001",
          商品名称: "仓内确认件",
        },
      },
    });
    const resolved = await resolveReviewItem(db, review.id, {
      action: "confirm_create",
      actor: "test",
    });
    expect(resolved.ok).toBe(true);
    const side = resolved.sideEffect as
      | { orderId?: string; packageId?: string }
      | undefined;
    expect(side?.orderId).toBeTruthy();
    const order = await getOrder(db, side!.orderId!);
    expect(order?.platform).toBe("Buy&Ship");
    expect(order?.orderNo).toBe("TBABULKCONFIRM001");
    expect(order?.packages.some((p) => p.trackingNo === "TBABULKCONFIRM001")).toBe(
      true,
    );
  });

  it("bulk-confirms tracking missing_keys into orders", async () => {
    const a = await createReviewItem(db, {
      reason: "missing_keys",
      proposed: {
        platform: "Buy&Ship",
        package: { trackingNo: "TBABULK002", carrier: "Buy&Ship" },
        notes: "集运提示",
      },
    });
    const b = await createReviewItem(db, {
      reason: "extract_fail",
      proposed: { platform: "Buy&Ship", notes: "福袋开抢" },
    });
    const result = await confirmTrackingMissingKeyReviews(db, {
      actor: "test",
    });
    expect(result.created).toBeGreaterThanOrEqual(1);
    expect(result.ids).toContain(a.id);
    expect(result.ids).not.toContain(b.id);
    const open = await listReviewItems(db, { status: "open" });
    expect(open.some((r) => r.id === a.id)).toBe(false);
  });

  it("bulk-ignores 招商银行 import noise and keeps real logistics reviews", async () => {
    const bank = await createReviewItem(db, {
      reason: "missing_keys",
      proposed: {
        source: "notion_import",
        flat: { 购物平台: "招商银行", 商品名称: "信用卡账单" },
      },
    });
    const real = await createReviewItem(db, {
      reason: "missing_keys",
      proposed: {
        source: "notion_import",
        flat: { 购物平台: "Buy&Ship", 运单号: "TBA123", 商品名称: "仓内件" },
      },
    });
    const promo = await createReviewItem(db, {
      reason: "extract_fail",
      proposed: {
        platform: "Buy&Ship",
        notes: "🇯🇵 2027 日本福袋代購開搶 🎁",
        extract: { engine: "merchant" },
      },
    });
    const inquiry = await createReviewItem(db, {
      reason: "extract_fail",
      proposed: {
        platform: "Buy&Ship",
        notes: "Re: Shipping Order Inquiry 集運訂單查詢",
        extract: { engine: "merchant" },
      },
    });
    const tasksBefore = await listTasks(db, { status: "open" });
    const bankTasks = tasksBefore.filter((t) => t.objectId === bank.id);
    expect(bankTasks.length).toBeGreaterThan(0);

    const result = await ignoreNonLogisticsReviews(db, { actor: "test" });
    expect(result.ignored).toBeGreaterThanOrEqual(1);
    expect(result.ids).toContain(bank.id);
    expect(result.ids).toContain(promo.id);
    expect(result.ids).toContain(inquiry.id);
    expect(result.ids).not.toContain(real.id);

    const open = await listReviewItems(db, { status: "open" });
    expect(open.some((r) => r.id === bank.id)).toBe(false);
    expect(open.some((r) => r.id === real.id)).toBe(true);

    const tasksAfter = await listTasks(db, { status: "open" });
    expect(tasksAfter.some((t) => t.objectId === bank.id)).toBe(false);
  });
});
