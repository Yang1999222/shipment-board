import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs } from "../../server/db/schema.ts";
import { matchRoute } from "../../server/http/router.ts";
import { ROUTES } from "../../server/routes/index.ts";
import {
  REMARK_MAX_LENGTH,
  applyMailExtractUpdate,
  createOrder,
  getOrder,
  listOrders,
  normalizeRemark,
  setOrderRemark,
} from "../../server/services/orders.ts";

describe("order remark (备注)", () => {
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

  it("normalizes: trims, keeps inner newlines, empty → null, caps length", () => {
    expect(normalizeRemark("  送朋友\r\n记得开票  ")).toBe("送朋友\n记得开票");
    expect(normalizeRemark("   ")).toBeNull();
    expect(normalizeRemark(null)).toBeNull();
    expect(normalizeRemark(undefined)).toBeNull();
    expect(normalizeRemark("x".repeat(REMARK_MAX_LENGTH + 50))).toHaveLength(REMARK_MAX_LENGTH);
  });

  it("manual create stores the remark apart from notes and lists it", async () => {
    const created = await createOrder(db, {
      platform: "本地录入",
      notes: "Whoop 表带",
      remark: "  送朋友的  ",
      items: [{ name: "Whoop 表带", quantity: 1 }],
      package: { carrier: "顺丰", trackingNo: "SF1000REMARK1", stage: "in_transit" },
    });
    const id = created.order!.id;
    const got = await getOrder(db, id);
    expect(got?.notes).toBe("Whoop 表带");
    expect(got?.remark).toBe("送朋友的");
    const listed = await listOrders(db, {});
    expect(listed.find((o) => o.id === id)?.remark).toBe("送朋友的");
  });

  it("set, change and clear the remark; each change is audited", async () => {
    const created = await createOrder(db, { platform: "本地录入", notes: "耳机" });
    const id = created.order!.id;
    expect((await getOrder(db, id))?.remark ?? null).toBeNull();

    const first = await setOrderRemark(db, id, "转 DHL 清关");
    expect(first).toMatchObject({ ok: true, remark: "转 DHL 清关" });
    const second = await setOrderRemark(db, id, "转 DHL 清关");
    expect(second).toMatchObject({ ok: true, unchanged: true });
    const cleared = await setOrderRemark(db, id, "  ");
    expect(cleared).toMatchObject({ ok: true, remark: null });
    expect((await getOrder(db, id))?.remark ?? null).toBeNull();

    const audits = await db.select().from(auditLogs).where(eq(auditLogs.objectId, id));
    const remarkAudits = audits.filter((a) => a.action === "order.remark");
    expect(remarkAudits.map((a) => a.summary)).toEqual(["备注：转 DHL 清关", "清空备注"]);
  });

  it("does not bump row version, so it never conflicts with field edits", async () => {
    const created = await createOrder(db, { platform: "本地录入", notes: "相机包" });
    const id = created.order!.id;
    const before = (await getOrder(db, id))!.rowVersion;
    await setOrderRemark(db, id, "等降价再买第二个");
    expect((await getOrder(db, id))!.rowVersion).toBe(before);
  });

  it("mail re-parse leaves the remark alone", async () => {
    const created = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: "250-REMARK-0001",
      notes: "旧品名",
      remark: "生日礼物",
    });
    const id = created.order!.id;
    await applyMailExtractUpdate(db, id, { notes: "邮件里的新品名", latestSummary: "已发货" });
    const got = await getOrder(db, id);
    expect(got?.remark).toBe("生日礼物");
  });

  it("unknown order → not ok", async () => {
    const res = await setOrderRemark(db, "00000000-0000-0000-0000-000000000000", "x");
    expect(res.ok).toBe(false);
  });

  it("POST /api/orders/:id/remark reaches the remark route first", () => {
    const path = "/api/orders/abc-123/remark";
    const first = ROUTES.find((r) => matchRoute(r, "POST", path));
    expect(first).toBeTruthy();
    expect(String(first!.pattern)).toContain("remark");
    expect(matchRoute(first!, "POST", path)?.[1]).toBe("abc-123");
  });
});
