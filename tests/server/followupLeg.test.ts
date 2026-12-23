/** v2.58.0 手动加入后续转运单：开新段、换当前单号、查重 / 校验、删掉最后一段并恢复。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, packages } from "../../server/db/schema.ts";
import { correctPackageStage, createOrder } from "../../server/services/orders.ts";
import { normalizeTrackingNo } from "../../shared/domain/tracking.ts";
import { addFollowupLeg, listPackageLegs, removeLastPackageLeg } from "../../server/services/packageLegs.ts";
import { call } from "./googleFake.ts";

describe("手动加入后续转运单", () => {
  let db: AppDb;
  let client: PGlite;
  const mk = async (no: string) => {
    const r = await createOrder(db, {
      platform: "Demo Shop",
      orderNo: `DEMO-${no}`,
      items: [{ name: "Acme 手环", quantity: 1 }],
      package: { carrier: "黑猫（Yamato）", trackingNo: no, stage: "in_transit" },
      actor: "test",
    });
    return r.order!.packages![0]!.id;
  };
  const pkg = async (id: string) => (await db.select().from(packages).where(eq(packages.id, id)))[0]!;

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });
  afterAll(async () => {
    await client.close();
  });

  it("加入：上一段收尾、新段开着、包裹换成新单号（去空格转大写）；删掉后恢复、上一段重新打开", async () => {
    const id = await mk("1234567890");
    const r = await addFollowupLeg(db, id, { carrier: " 顺丰速运 ", trackingNo: " sf 1234 5678 " });
    expect(r).toMatchObject({ ok: true, leg: { seq: 2, trackingNo: "SF12345678", carrier: "顺丰速运", stage: "in_transit" } });
    let legs = await listPackageLegs(db, id);
    expect(legs.map((l) => [l.seq, l.trackingNo, Boolean(l.closedAt)])).toEqual([
      [1, "1234567890", true],
      [2, "SF12345678", false],
    ]);
    expect(await pkg(id)).toMatchObject({ trackingNo: "SF12345678", carrier: "顺丰速运", stage: "in_transit" });

    const del = await removeLastPackageLeg(db, id, legs[1]!.id, "test");
    expect(del).toEqual({ ok: true, restoredTrackingNo: "1234567890" });
    legs = await listPackageLegs(db, id);
    expect(legs).toHaveLength(1);
    expect(legs[0]!.closedAt).toBeNull();
    expect(await pkg(id)).toMatchObject({ trackingNo: "1234567890", carrier: "黑猫（Yamato）" });
    const audit = await db.select().from(auditLogs).where(eq(auditLogs.action, "package.leg_remove"));
    expect(audit[0]!.summary).toBe("删除运输段 #2（SF12345678）");
  });

  it("上一段本来就收尾了（到仓）：删掉后续段后不重新打开", async () => {
    const id = await mk("1Z999AA10123456784");
    await correctPackageStage(db, id, { toStage: "at_warehouse", reason: "到仓", actor: "test" });
    const r = await addFollowupLeg(db, id, { trackingNo: "DEMO-CN-0001" });
    expect(r.ok).toBe(true);
    const legs = await listPackageLegs(db, id);
    await removeLastPackageLeg(db, id, legs[1]!.id);
    const after = await listPackageLegs(db, id);
    expect(after[0]!.closedAt).not.toBeNull();
    expect((await pkg(id)).stage).toBe("at_warehouse");
  });

  it("不填承运商：按单号认；认不出就清空，不拿上一段的承运商去查新单号", async () => {
    const id = await mk("DEMO-JP-0009");
    await addFollowupLeg(db, id, { trackingNo: "SF1234567890123" });
    expect(await pkg(id)).toMatchObject({ trackingNo: "SF1234567890123", carrier: "顺丰速运" });
    await addFollowupLeg(db, id, { trackingNo: "DEMO-UNKNOWN-1" });
    expect(await pkg(id)).toMatchObject({ trackingNo: "DEMO-UNKNOWN-1", carrier: null, carrierTrackingKey: null });
  });

  it("校验：空、非法字符、太长、重复（含第一段）；只能删最后一段、第一段不能删", async () => {
    const id = await mk("DEMO-JP-0002");
    expect(await addFollowupLeg(db, id, { trackingNo: "  " })).toMatchObject({ ok: false, status: 400 });
    expect(await addFollowupLeg(db, id, { trackingNo: "ab/12" })).toMatchObject({ ok: false, status: 400 });
    expect(await addFollowupLeg(db, id, { trackingNo: "A".repeat(65) })).toMatchObject({ ok: false, status: 400 });
    expect(await addFollowupLeg(db, id, { trackingNo: "demo-jp-0002" })).toMatchObject({ ok: false, status: 409, message: "这个单号已经在第 1 段了" });
    expect((await addFollowupLeg(db, id, { trackingNo: "DEMO-CN-0002" })).ok).toBe(true);
    expect((await addFollowupLeg(db, id, { trackingNo: "DEMO-CN-0003" })).ok).toBe(true);
    const legs = await listPackageLegs(db, id);
    expect(legs.map((l) => l.seq)).toEqual([1, 2, 3]);
    expect(await removeLastPackageLeg(db, id, legs[1]!.id)).toMatchObject({ ok: false, message: "只能删除最后一段" });
    expect((await removeLastPackageLeg(db, id, legs[2]!.id)).ok).toBe(true);
    expect((await pkg(id)).trackingNo).toBe("DEMO-CN-0002");
    expect((await removeLastPackageLeg(db, id, legs[1]!.id)).ok).toBe(true);
    expect(await removeLastPackageLeg(db, id, legs[0]!.id)).toMatchObject({ ok: false, message: "第一段不能删除" });
    expect(await addFollowupLeg(db, "00000000-0000-4000-8000-000000000000", { trackingNo: "DEMO-X" })).toMatchObject({ ok: false, status: 404 });
    expect(normalizeTrackingNo(" a b-1 ")).toBe("AB-1");
  });

  it("接口：POST /legs/followup、DELETE /legs/:legId", async () => {
    const id = await mk("DEMO-US-0003");
    const add = await call(db, "POST", `/api/packages/${id}/legs/followup`, { carrier: "中通快递", trackingNo: "demo-zt-0003" });
    expect(add.status).toBe(200);
    expect(add.json.leg).toMatchObject({ seq: 2, trackingNo: "DEMO-ZT-0003" });
    expect((await call(db, "POST", `/api/packages/${id}/legs/followup`, { trackingNo: "DEMO-ZT-0003" })).status).toBe(409);
    expect((await call(db, "POST", "/api/packages/nope/legs/followup", { trackingNo: "X" })).status).toBe(404);
    const legs = (await call(db, "GET", `/api/packages/${id}/legs`)).json.legs as { id: string }[];
    expect((await call(db, "DELETE", `/api/packages/${id}/legs/${legs[0]!.id}`)).status).toBe(409);
    const del = await call(db, "DELETE", `/api/packages/${id}/legs/${legs[1]!.id}`);
    expect(del.json).toEqual({ ok: true, restoredTrackingNo: "DEMO-US-0003" });
  });
});
