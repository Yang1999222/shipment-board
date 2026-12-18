import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { sourceRecords } from "../../server/db/schema.ts";
import {
  listSourceRecords,
  processSourceRecord,
  SOURCE_PROCESSING_LEASE_MS,
} from "../../server/services/mailIngest.ts";
import { listOrders } from "../../server/services/orders.ts";
import { listReviewItems } from "../../server/services/reviewItems.ts";
import { listTasks } from "../../server/services/tasks.ts";
import { buildDedupeKey } from "../../src/domain/mergeKey.ts";

describe("mail ingest process (no live IMAP)", () => {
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

  it("dedupe key is stable for qq_mail message ids", () => {
    expect(buildDedupeKey("qq_mail", "abc@qq.com")).toBe(
      "qq_mail｜abc@qq.com",
    );
  });

  it("T02: processing mid-run stays re-runnable until finished", async () => {
    const [row] = await db
      .insert(sourceRecords)
      .values({
        source: "qq_mail",
        externalId: "mail-t02-processing@local",
        receivedAt: new Date("2026-12-03T00:00:00.000Z"),
        subject: "信用卡账单",
        rawText: "招商银行信用卡还款提醒",
        storageUri: "test://t02",
        classification: "payment",
        processStatus: "processing",
        dedupeKey: "qq_mail｜mail-t02-processing@local",
      })
      .returning();

    const result = await processSourceRecord(db, row!.id);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.action).toBe("ignored");
    expect(result.idempotent).toBeUndefined();

    const again = await processSourceRecord(db, row!.id);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.idempotent).toBe(true);
  });

  it("processes logistics-like mail into review when keys incomplete", async () => {
    const [row] = await db
      .insert(sourceRecords)
      .values({
        source: "qq_mail",
        externalId: "mail-process-1@local",
        receivedAt: new Date("2026-11-29T00:00:00.000Z"),
        subject: "DHL 运单更新",
        rawText: "您的包裹运输中，运单号 JD014MAILTEST001，请留意签收。",
        storageUri: "test://1",
        classification: "tracking",
        processStatus: "pending",
        dedupeKey: "qq_mail｜mail-process-1@local",
      })
      .returning();

    const result = await processSourceRecord(db, row!.id);
    expect(result.ok).toBe(true);

    const listed = await listSourceRecords(db, { limit: 10 });
    const updated = listed.find((r) => r.id === row!.id);
    expect(updated?.processStatus).toBe("processed");

    const reviews = await listReviewItems(db);
    expect(reviews.length).toBeGreaterThan(0);
  });

  it("enqueues review for Amazon 已发货 without extractable keys", async () => {
    const before = (await listReviewItems(db)).length;
    const [row] = await db
      .insert(sourceRecords)
      .values({
        source: "qq_mail",
        externalId: "mail-amazon-ship@local",
        receivedAt: new Date("2026-11-29T02:00:00.000Z"),
        subject: "已发货：“ELECOM 鼠标”",
        rawText: "您的亚马逊订单已发货，详情请登录账户查看。unsubscribe",
        storageUri: "test://amazon-ship",
        classification: "shipment",
        processStatus: "pending",
        dedupeKey: "qq_mail｜mail-amazon-ship@local",
      })
      .returning();

    const result = await processSourceRecord(db, row!.id);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.action).toBe("review_enqueued");
    const reviews = await listReviewItems(db);
    expect(reviews.length).toBeGreaterThan(before);
    const latest = reviews.find((r) => r.sourceRecordId === row!.id);
    expect(latest?.reason).toBe("extract_fail");
    expect((latest?.proposed as { notes?: string })?.notes).toMatch(/ELECOM/);
  });

  it("creates order when Amazon 订单编号 is extractable", async () => {
    const [row] = await db
      .insert(sourceRecords)
      .values({
        source: "qq_mail",
        externalId: "mail-amazon-transit@local",
        receivedAt: new Date("2026-11-29T02:10:00.000Z"),
        subject: "配送途中： 订单编号 250-2042492-7099859",
        rawText: "您的亚马逊包裹正在配送途中。",
        storageUri: "test://amazon-transit",
        classification: "tracking",
        processStatus: "pending",
        dedupeKey: "qq_mail｜mail-amazon-transit@local",
      })
      .returning();

    const result = await processSourceRecord(db, row!.id);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.action).toBe("order_created");
      expect(result.orderId).toBeTruthy();
    }

    const again = await processSourceRecord(db, row!.id);
    expect(again.ok).toBe(true);
    if (again.ok) {
      expect(again.idempotent).toBe(true);
      expect(again.action).toBe("order_created");
    }
  });

  it("T01: back-to-back process does not duplicate orders", async () => {
    const orderNo = "250-7011001-7099001";
    const [row] = await db
      .insert(sourceRecords)
      .values({
        source: "qq_mail",
        externalId: "mail-t01-serial@local",
        receivedAt: new Date("2026-12-03T08:00:00.000Z"),
        subject: `配送途中： 订单编号 ${orderNo}`,
        rawText: "您的亚马逊包裹正在配送途中。",
        storageUri: "test://t01-serial",
        classification: "tracking",
        processStatus: "pending",
        dedupeKey: "qq_mail｜mail-t01-serial@local",
      })
      .returning();

    const beforeOrders = (await listOrders(db)).filter(
      (o) => o.orderNo === orderNo,
    ).length;
    const first = await processSourceRecord(db, row!.id);
    const second = await processSourceRecord(db, row!.id);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (first.ok) expect(first.action).toBe("order_created");
    if (second.ok) {
      expect(second.idempotent).toBe(true);
      expect(second.action).toBe("order_created");
    }
    expect(
      (await listOrders(db)).filter((o) => o.orderNo === orderNo).length,
    ).toBe(beforeOrders + 1);
  });

  it("T01: concurrent process claims once — no duplicate order/task/review", async () => {
    const orderNo = "250-7011002-7099002";
    const [row] = await db
      .insert(sourceRecords)
      .values({
        source: "qq_mail",
        externalId: "mail-t01-parallel@local",
        receivedAt: new Date("2026-12-03T08:05:00.000Z"),
        subject: `配送途中： 订单编号 ${orderNo}`,
        rawText: "您的亚马逊包裹正在配送途中。",
        storageUri: "test://t01-parallel",
        classification: "tracking",
        processStatus: "pending",
        dedupeKey: "qq_mail｜mail-t01-parallel@local",
      })
      .returning();

    const beforeOrders = (await listOrders(db)).filter(
      (o) => o.orderNo === orderNo,
    ).length;
    const beforeReviews = (await listReviewItems(db)).filter(
      (r) => r.sourceRecordId === row!.id,
    ).length;
    const beforeTasks = (await listTasks(db)).length;

    const [a, b] = await Promise.all([
      processSourceRecord(db, row!.id),
      processSourceRecord(db, row!.id),
    ]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);

    const actions = [a, b].map((r) => (r.ok ? r.action : "fail"));
    expect(actions).toContain("order_created");
    expect(
      actions.every(
        (x) => x === "order_created" || x === "in_progress",
      ),
    ).toBe(true);
    // B1: processing runs in one transaction, so the loser may either see the
    // claim in flight (in_progress) or, once the winner commits, get an
    // idempotent replay of its result. Only one call may do the work.
    const fresh = [a, b].filter(
      (r) =>
        r.ok &&
        r.action === "order_created" &&
        !(r as { idempotent?: boolean }).idempotent,
    );
    expect(fresh.length).toBe(1);

    for (let i = 0; i < 5; i++) {
      const latest = await processSourceRecord(db, row!.id);
      if (latest.ok && latest.idempotent) break;
      await new Promise((r) => setTimeout(r, 20));
    }

    expect(
      (await listOrders(db)).filter((o) => o.orderNo === orderNo).length,
    ).toBe(beforeOrders + 1);
    expect(
      (await listReviewItems(db)).filter((r) => r.sourceRecordId === row!.id)
        .length,
    ).toBe(beforeReviews);
    expect((await listTasks(db)).length).toBe(beforeTasks);

    expect(SOURCE_PROCESSING_LEASE_MS).toBeGreaterThan(0);
  });

  it("ignores marketing classified as non_logistics", async () => {
    const before = (await listReviewItems(db)).length;
    const [row] = await db
      .insert(sourceRecords)
      .values({
        source: "qq_mail",
        externalId: "mail-promo@local",
        receivedAt: new Date("2026-11-29T02:30:00.000Z"),
        subject: "Up to 25% off AI glasses ends soon",
        rawText: "Shop deals now. unsubscribe",
        storageUri: "test://promo",
        classification: "non_logistics",
        processStatus: "pending",
        dedupeKey: "qq_mail｜mail-promo@local",
      })
      .returning();

    const result = await processSourceRecord(db, row!.id);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.action).toBe("ignored");
    expect((await listReviewItems(db)).length).toBe(before);
  });

  it("ignores non-order mail without tracking/order", async () => {
    const [row] = await db
      .insert(sourceRecords)
      .values({
        source: "qq_mail",
        externalId: "mail-ignore-1@local",
        receivedAt: new Date("2026-11-29T01:00:00.000Z"),
        subject: "验证码通知",
        rawText: "您的验证码是 123456，5 分钟内有效。",
        storageUri: "test://2",
        processStatus: "pending",
        dedupeKey: "qq_mail｜mail-ignore-1@local",
      })
      .returning();

    const result = await processSourceRecord(db, row!.id);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.action).toBe("ignored");
  });

  it("ignores newsletter that only contains a QQ-like digit string", async () => {
    const [row] = await db
      .insert(sourceRecords)
      .values({
        source: "qq_mail",
        externalId: "mail-ignore-qq@local",
        receivedAt: new Date("2026-11-29T03:00:00.000Z"),
        subject: "您的银联卡提现有更新",
        rawText: "本邮件发送至 100000001@qq.example，请查收提现进度。",
        storageUri: "test://qq-digits",
        classification: "unknown",
        processStatus: "pending",
        dedupeKey: "qq_mail｜mail-ignore-qq@local",
      })
      .returning();

    const result = await processSourceRecord(db, row!.id);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.action).toBe("ignored");
  });
});
