/** v3 真合箱：合箱 → 填单号 → 箱里每个包裹挂上新单号、同单号只查一次；费用；拆开后恢复原样。数据是编造的。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, consolidationPackages, consolidations, costEntries, events, packageForwarding, packageLegs, packages, stockUnits } from "../../server/db/schema.ts";
import { createBox, createSplit, listBoxes, undoBox, updateBox } from "../../server/services/consolidations.ts";
import { addCost, packageCosts, removeCost, restoreCost, yearFees } from "../../server/services/costs.ts";
import { listPackageForwarding } from "../../server/services/forwarding.ts";
import { exportLedgerBackup, importLedgerBackup } from "../../server/services/ledgerBackup.ts";
import { completePackage, createOrder, getOrder, undoCompletePackage } from "../../server/services/orders.ts";
import { listPackageLegs, openPackageLeg, removeLastPackageLeg, setPackageTracking } from "../../server/services/packageLegs.ts";
import { listPackageRoutes } from "../../server/services/packageRoute.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";
import { deleteShipments, restoreTrash } from "../../server/services/trash.ts";
import { pollActivePackages, refreshPackageTrack } from "../../server/services/trackRefresh.ts";
import { call } from "./googleFake.ts";

const query = vi.hoisted(() => vi.fn());
vi.mock("../../scripts/providers/index.mjs", async (orig) => ({ ...(await orig<object>()), queryWithActiveProvider: query }));

describe("合箱", () => {
  let db: AppDb;
  let client: PGlite;
  let n = 0;

  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
  });
  afterAll(async () => {
    await client.close();
  });
  beforeEach(() => {
    query.mockReset();
    query.mockResolvedValue({ ok: true, status: "in_transit", provider: "fake", events: [] });
  });

  /** 一票已入仓的包裹。 */
  const parcel = async (opts: { warehouse?: string; forwarder?: "myus" | "jchere"; stage?: string } = {}) => {
    n += 1;
    const r = await createOrder(db, {
      platform: "Amazon.co.jp",
      orderNo: `DEMO-BOX-${n}`,
      items: [{ name: `Acme 商品 ${n}`, quantity: 1 }],
      package: { carrier: "ヤマト運輸", trackingNo: `DEMOIN${String(n).padStart(4, "0")}`, stage: opts.stage ?? "at_warehouse" },
      actor: "test",
    });
    const id = r.order!.packages![0]!.id;
    await db.insert(packageForwarding).values({ packageId: id, forwarder: opts.forwarder ?? "jchere", warehouse: opts.warehouse ?? "大阪仓" });
    return { id, orderId: r.order!.id, no: `DEMOIN${String(n).padStart(4, "0")}` };
  };
  const pkg = async (id: string) => (await db.select().from(packages).where(eq(packages.id, id)))[0]!;
  const ok = <T extends { ok: boolean }>(r: T) => {
    expect(r).toMatchObject({ ok: true });
    return r as Extract<T, { ok: true }>;
  };

  it("承运商认不出、但库里已经有同一个名字的，箱子、包裹、运输段都跟着用那种写法；改单号、拆箱也一样", async () => {
    await db.insert(packages).values([1, 2, 3].map((i) => ({ carrier: "Acme Express", trackingNo: `DEMOCARRIER${i}`, stage: "in_transit" })));
    const [a, b] = [await parcel(), await parcel()];
    const carriers = async (boxId: string) => {
      const [box] = await db.select().from(consolidations).where(eq(consolidations.id, boxId));
      return [box!.carrier, (await pkg(a.id)).carrier, (await listPackageLegs(db, a.id)).at(-1)!.carrier];
    };
    const made = ok(await createBox(db, { packageIds: [a.id, b.id], trackingNo: "DEMOOUTCARRIER1", carrier: "ACME  express" }));
    expect(await carriers(made.id)).toEqual(Array(3).fill("Acme Express"));
    ok(await updateBox(db, made.id, { trackingNo: "DEMOOUTCARRIER2", carrier: "acme express" }));
    expect(await carriers(made.id)).toEqual(Array(3).fill("Acme Express"));

    const c = await parcel();
    const split = ok(await createSplit(db, { parentPackageId: c.id, parts: [{ carrier: "acme  EXPRESS", trackingNo: "DEMOPART1" }, { carrier: "ACME express", trackingNo: "DEMOPART2" }] }));
    for (const id of split.outboundPackageIds) expect([(await pkg(id)).carrier, (await listPackageLegs(db, id)).at(-1)!.carrier]).toEqual(["Acme Express", "Acme Express"]);
  });

  it("合箱当场填单号和运费：每个包裹开新段、单号换新、不多出包裹；箱子列表里能看到", async () => {
    const a = await parcel();
    const b = await parcel();
    const box = ok(
      await createBox(db, { packageIds: [a.id, b.id], trackingNo: " demo box-0001 ", carrier: "佐川急便", fee: { amount: "3,200", currency: "JPY" }, note: "易碎" }),
    );
    for (const x of [a, b]) {
      expect(await pkg(x.id)).toMatchObject({ trackingNo: "DEMOBOX-0001", carrier: "佐川急便", stage: "in_transit" });
      expect((await listPackageLegs(db, x.id)).map((l) => [l.seq, l.trackingNo, l.consolidationId])).toEqual([
        [1, x.no, null],
        [2, "DEMOBOX-0001", box.id],
      ]);
      const order = await getOrder(db, x.orderId);
      expect(order!.packages).toHaveLength(1);
      expect(order!.status).toBe("运输中");
    }
    const view = (await listBoxes(db)).find((v) => v.id === box.id)!;
    expect(view).toMatchObject({ status: "shipped", forwarder: "jchere", warehouse: "大阪仓", trackingNo: "DEMOBOX-0001", note: "易碎" });
    expect(view.packages.map((p) => p.inboundNo)).toEqual([a.no, b.no]);
    expect(view.costs).toMatchObject([{ kind: "forwarding_fee", amount: "3200", currency: "JPY" }]);
    expect(Number(view.costs[0]!.cny)).toBeGreaterThan(0);
    expect((await listPackageRoutes(db))[a.id]).toEqual({ route: "forwarding", how: "consolidation" });
    // 箱子那段是跨境运输，不算「国内段单号」
    expect((await listPackageForwarding(db)).get(a.id)).toMatchObject({ forwarder: "jchere", domesticTrackingNo: null, domesticCarrier: null });
  });

  it("标完一个包裹，告诉人同一箱还有哪几个没标：到了、取消了、已经另开一段的不算；没合箱的什么都不说", async () => {
    const [a, b, c, d, e, alone] = [await parcel(), await parcel(), await parcel(), await parcel(), await parcel(), await parcel()];
    ok(await createBox(db, { packageIds: [a.id, b.id, c.id, d.id, e.id], trackingNo: "DEMOBOX-MATES", carrier: "佐川急便" }));
    await db.update(packages).set({ stage: "cancelled" }).where(eq(packages.id, d.id));
    await openPackageLeg(db, e.id, { trackingNo: "DEMOLAST-MATES", carrier: "顺丰" });
    const done = async (id: string) => (ok(await completePackage(db, id)) as { boxmates?: string[] }).boxmates;
    expect(await done(a.id)).toEqual([b.id, c.id]);
    expect(await done(b.id)).toEqual([c.id]);
    expect(await done(b.id)).toBeUndefined();
    expect(await done(c.id)).toEqual([]);
    expect(await done(e.id)).toEqual([]);
    expect(await done(alone.id)).toEqual([]);
    ok(await undoCompletePackage(db, c.id));
    expect((await pkg(c.id)).stage).toBe("in_transit");
  });

  it("先合箱、单号以后再填：没填之前包裹还在仓、不能进别的箱；填上后一起发出", async () => {
    const [a, b, c] = [await parcel(), await parcel(), await parcel()];
    const box = ok(await createBox(db, { packageIds: [a.id, b.id] }));
    expect(box.status).toBe("packed");
    expect((await pkg(a.id)).stage).toBe("at_warehouse");
    expect((await listBoxes(db))[0]).toMatchObject({ id: box.id, status: "packed", trackingNo: null });
    expect(await createBox(db, { packageIds: [a.id, c.id] })).toMatchObject({ ok: false, status: 409 });
    ok(await updateBox(db, box.id, { trackingNo: "SF1234567890123" }));
    // 没填承运商：按单号认
    expect(await pkg(b.id)).toMatchObject({ trackingNo: "SF1234567890123", carrier: "顺丰速运", stage: "in_transit" });
  });

  it("不能合的：不到 2 票、不同仓库、不同转运商、已签收、单号重复；失败时什么都不留下", async () => {
    const a = await parcel();
    const other = await parcel({ warehouse: "东京仓" });
    const myus = await parcel({ forwarder: "myus" });
    const done = await parcel({ stage: "delivered" });
    const before = (await db.select().from(consolidations)).length;
    const tryBox = (ids: string[], extra = {}) => createBox(db, { packageIds: ids, ...extra });
    expect(await tryBox([a.id])).toMatchObject({ ok: false, status: 409, message: expect.stringContaining("至少") });
    expect(await tryBox([a.id, other.id])).toMatchObject({ ok: false, message: expect.stringContaining("跨仓库") });
    expect(await tryBox([a.id, myus.id])).toMatchObject({ ok: false, message: expect.stringContaining("跨转运商") });
    expect(await tryBox([a.id, done.id])).toMatchObject({ ok: false, message: expect.stringContaining("已签收") });
    const b = await parcel();
    // 第二个包裹的单号撞上：第一个包裹已经开的段要跟着撤掉
    expect(await tryBox([a.id, b.id], { trackingNo: b.no })).toMatchObject({ ok: false, status: 409 });
    expect(await listPackageLegs(db, a.id)).toHaveLength(1);
    expect(await tryBox([a.id, b.id], { trackingNo: "坏单号" })).toMatchObject({ ok: false, status: 400 });
    expect(await tryBox([a.id, b.id], { fee: { amount: "-1", currency: "JPY" } })).toMatchObject({ ok: false, status: 400 });
    expect(await tryBox([a.id, "00000000-0000-4000-8000-000000000000"])).toMatchObject({ ok: false, status: 404 });
    expect((await db.select().from(consolidations)).length).toBe(before);
  });

  it("单号填错了改掉：旧单号查到的已签收作废，重新在途", async () => {
    const [a, b] = [await parcel(), await parcel()];
    const box = ok(await createBox(db, { packageIds: [a.id, b.id], trackingNo: "DEMOWRONG1" }));
    query.mockResolvedValue({ ok: true, status: "delivered", provider: "fake", events: [{ time: "2026-12-20 10:00", description: "已签收" }] });
    await refreshPackageTrack(db, a.id, { force: true });
    expect((await pkg(b.id)).stage).toBe("delivered");
    ok(await updateBox(db, box.id, { trackingNo: "DEMORIGHT1", carrier: "DHL" }));
    for (const x of [a, b]) {
      expect(await pkg(x.id)).toMatchObject({ trackingNo: "DEMORIGHT1", carrier: "DHL", stage: "in_transit" });
      const legs = await listPackageLegs(db, x.id);
      expect(legs).toHaveLength(2);
      expect(legs[1]).toMatchObject({ trackingNo: "DEMORIGHT1", stage: "in_transit", closedAt: null });
    }
    expect((await getOrder(db, a.orderId))!.status).toBe("运输中");
  });

  // 错单号写的「已签收」比对的早、比对的晚都试
  describe.each([["晚", "2026-12-20T02:00:00.000Z"], ["早", "2026-12-15T02:00:00.000Z"]])("错单号查到过已签收（比对的%s），改对以后到手时间照对的单号", (_name, wrongAt) => {
    const signed = (time: string) => query.mockResolvedValue({ ok: true, status: "delivered", provider: "fake", events: [{ time, description: "已签收" }] });
    const right = "2026-12-18T01:00:00.000Z";
    const arrived = async (id: string) => {
      await ensureStock(db);
      const [u] = await db.select().from(stockUnits).where(eq(stockUnits.packageId, id));
      return u!.receivedAt?.toISOString() ?? null;
    };
    const wrongBox = async () => {
      const [a, b] = [await parcel(), await parcel()];
      const box = ok(await createBox(db, { packageIds: [a.id, b.id], trackingNo: `DEMOSIGNWRONG${n}` }));
      signed(wrongAt);
      await refreshPackageTrack(db, a.id, { force: true });
      expect(await arrived(a.id)).toBe(wrongAt);
      ok(await updateBox(db, box.id, { trackingNo: `DEMOSIGNRIGHT${n}` }));
      return a.id;
    };

    it("合箱的单号：先退回在途，对的后来才签收", async () => {
      const id = await wrongBox();
      expect(await arrived(id)).toBeNull();
      signed(right);
      await refreshPackageTrack(db, id, { force: true });
      expect(await arrived(id)).toBe(right);
    });

    it("合箱的单号：对的早就签收了，库存中间没对过账", async () => {
      const id = await wrongBox();
      signed(right);
      await refreshPackageTrack(db, id, { force: true });
      expect(await arrived(id)).toBe(right);
      // 再查一次、再对一次，不再变
      await refreshPackageTrack(db, id, { force: true });
      expect(await arrived(id)).toBe(right);
    });

    it("普通包裹的单号：还没查到对的，先留着原来的；查到了就换", async () => {
      const p = await parcel({ stage: "in_transit" });
      signed(wrongAt);
      await refreshPackageTrack(db, p.id, { force: true });
      expect(await arrived(p.id)).toBe(wrongAt);
      await setPackageTracking(db, p.id, { trackingNo: `DEMOPLAINRIGHT${n}` });
      expect(await arrived(p.id)).toBe(wrongAt);
      signed(right);
      await refreshPackageTrack(db, p.id, { force: true });
      expect(await arrived(p.id)).toBe(right);
    });

    it("多出来的件：对账不会再补，到手时间不清", async () => {
      const p = await parcel({ stage: "in_transit" });
      signed(wrongAt);
      await refreshPackageTrack(db, p.id, { force: true });
      expect(await arrived(p.id)).toBe(wrongAt);
      await setPackageTracking(db, p.id, { trackingNo: `DEMOSURPLUS${n}` });
      await db.update(stockUnits).set({ surplus: true }).where(eq(stockUnits.packageId, p.id));
      signed(right);
      await refreshPackageTrack(db, p.id, { force: true });
      const [u] = await db.select().from(stockUnits).where(eq(stockUnits.packageId, p.id));
      expect(u!.receivedAt?.toISOString()).toBe(wrongAt);
    });
  });

  it("同单号一轮只查一次，结果写给箱里每个包裹", async () => {
    await db.update(packages).set({ stage: "delivered" }).where(sql`true`);
    const [a, b, c] = [await parcel(), await parcel(), await parcel()];
    ok(await createBox(db, { packageIds: [a.id, b.id, c.id], trackingNo: "DEMOONCE1" }));
    query.mockResolvedValue({ ok: true, status: "in_transit", provider: "fake", events: [{ time: "2026-12-21 08:00", description: "Acme 中转站 已发出" }] });
    const run = await pollActivePackages(db, { mode: "test" });
    expect(query).toHaveBeenCalledTimes(1);
    expect(run).toMatchObject({ ok: true, polled: 1 });
    for (const x of [a, b, c]) {
      const got = await db.select().from(events).where(eq(events.objectId, x.id));
      expect(got.filter((e) => e.summary === "Acme 中转站 已发出")).toHaveLength(1);
      expect(got.at(-1)!.packageLegId).toBe((await listPackageLegs(db, x.id))[1]!.id);
    }
    // 冷却时间内再来一轮：三个都算刚查过
    await pollActivePackages(db, { mode: "test" });
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("拆开：单号和阶段回到合箱前，费用一起删；签收了的、后面又加了单号的不能拆", async () => {
    const [a, b] = [await parcel(), await parcel()];
    const box = ok(await createBox(db, { packageIds: [a.id, b.id], trackingNo: "DEMOUNDO1", fee: { amount: "10", currency: "USD" } }));
    const leg = (await listPackageLegs(db, a.id))[1]!;
    expect(await removeLastPackageLeg(db, a.id, leg.id)).toMatchObject({ ok: false, status: 409, message: expect.stringContaining("合箱") });
    expect(ok(await undoBox(db, box.id))).toMatchObject({ packages: 2, costs: 1 });
    for (const x of [a, b]) {
      expect(await pkg(x.id)).toMatchObject({ trackingNo: x.no, carrier: "黑猫（Yamato）", stage: "at_warehouse" });
      expect(await listPackageLegs(db, x.id)).toHaveLength(1);
      expect((await getOrder(db, x.orderId))!.status).toBe("待集运");
    }
    expect(await db.select().from(costEntries).where(eq(costEntries.scopeId, box.id))).toHaveLength(0);
    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.action, "consolidation.undo"));
    expect(log!.diff).toMatchObject({ trackingNo: "DEMOUNDO1", costs: [{ currency: "USD" }] });

    const again = ok(await createBox(db, { packageIds: [a.id, b.id], trackingNo: "DEMOUNDO2" }));
    await db.update(packageLegs).set({ stage: "delivered" }).where(eq(packageLegs.consolidationId, again.id));
    expect(await undoBox(db, again.id)).toMatchObject({ ok: false, status: 409, message: expect.stringContaining("签收") });
    expect(await undoBox(db, "00000000-0000-4000-8000-000000000000")).toMatchObject({ ok: false, status: 404 });
  });

  it("费用：补税记在包裹上，详情里连同箱子的一起列；校验；按年合计；删掉", async () => {
    const [a, b] = [await parcel(), await parcel()];
    const box = ok(await createBox(db, { packageIds: [a.id, b.id], trackingNo: "DEMOFEE1", fee: { amount: "50", currency: "CNY", paidDay: "2024-06-01" } }));
    const tax = ok(await addCost(db, "package", a.id, { kind: "import_tax", amount: "88.5", currency: "CNY", paidDay: "2024-12-31", note: "海关税单" }));
    expect(tax.cost).toMatchObject({ kind: "import_tax", amount: "88.5", cny: "88.5", paidDay: "2024-12-31", note: "海关税单" });
    expect((await packageCosts(db, a.id)).map((c) => [c.kind, c.scopeType])).toEqual([
      ["import_tax", "package"],
      ["forwarding_fee", "consolidation"],
    ]);
    expect((await packageCosts(db, b.id)).map((c) => c.scopeId)).toEqual([box.id]);
    expect(await yearFees(db, 2024)).toEqual({ cny: "138.5", count: 2, uncounted: 0 });
    for (const bad of [{ kind: "x", amount: 1, currency: "CNY" }, { kind: "other", amount: "0", currency: "CNY" }, { kind: "other", amount: "1", currency: "" }, { kind: "other", amount: "1", currency: "CNY", paidDay: "2024-02-31" }, { kind: "other", amount: "1", currency: "CNY", paidDay: "2999-01-01" }]) {
      expect(await addCost(db, "package", a.id, bad)).toMatchObject({ ok: false, status: 400 });
    }
    expect(await addCost(db, "package", "00000000-0000-4000-8000-000000000000", { kind: "other", amount: "1", currency: "CNY" })).toMatchObject({ ok: false, status: 404 });
    ok(await removeCost(db, tax.cost.id));
    expect(await removeCost(db, tax.cost.id)).toMatchObject({ ok: false, status: 404 });
  });

  it("删除运单：税费一起存一起恢复；这期间箱子拆开了，恢复时不挂回去、不报错", async () => {
    const [a, b] = [await parcel(), await parcel()];
    const box = ok(await createBox(db, { packageIds: [a.id, b.id], trackingNo: "DEMOTRASH1" }));
    ok(await addCost(db, "package", a.id, { kind: "import_tax", amount: "20", currency: "CNY" }));
    const del = await deleteShipments(db, [{ orderId: a.orderId, packageId: a.id }], { withBill: true, actor: "test" });
    if (!del.ok) throw new Error("delete");
    expect(await db.select().from(costEntries).where(eq(costEntries.scopeId, a.id))).toHaveLength(0);
    ok(await undoBox(db, box.id));
    const back = await restoreTrash(db, [del.deleted[0]!.id], { actor: "test" });
    expect(back.failed).toEqual([]);
    expect(await packageCosts(db, a.id)).toHaveLength(1);
    expect(await db.select().from(consolidationPackages).where(eq(consolidationPackages.packageId, a.id))).toHaveLength(0);
    // 箱子没了，这一段变成普通的一段，可以单独删
    const legs = await listPackageLegs(db, a.id);
    expect(legs[1]!.consolidationId).toBeNull();
    expect((await removeLastPackageLeg(db, a.id, legs[1]!.id)).ok).toBe(true);
  });

  it("台账导出再导入：箱子、段、费用都在", async () => {
    const copy = await createMemoryDb();
    await applyMigrations(copy.db);
    const payload = JSON.parse(JSON.stringify(await exportLedgerBackup(db)));
    await importLedgerBackup(copy.db, payload);
    expect(await listBoxes(copy.db)).toEqual(await listBoxes(db));
    expect((await copy.db.select().from(costEntries)).length).toBe((await db.select().from(costEntries)).length);
    await copy.client.close();
  });

  it("删掉的费用点「撤销」：原样放回，编号、付款日、锁定的汇率都不变；连点两次还是一笔", async () => {
    const a = await parcel();
    const { cost } = ok(await addCost(db, "package", a.id, { kind: "import_tax", amount: "88.5", currency: "JPY", paidDay: "2026-12-01", note: "DEMO 补税" }));
    await db.update(costEntries).set({ fxRate: "0.05" }).where(eq(costEntries.id, cost.id));
    const row = async () => (await db.select().from(costEntries).where(eq(costEntries.id, cost.id)))[0];
    const before = await row();
    ok(await removeCost(db, cost.id));
    expect(await row()).toBeUndefined();
    expect(ok(await restoreCost(db, cost.id)).cost).toMatchObject({ id: cost.id, amount: "88.5", currency: "JPY", paidDay: "2026-12-01", note: "DEMO 补税" });
    ok(await restoreCost(db, cost.id));
    expect(await row()).toEqual(before);
    expect(await packageCosts(db, a.id)).toHaveLength(1);
    expect(await db.select().from(auditLogs).where(eq(auditLogs.action, "cost.restore"))).toHaveLength(1);
    // 删、撤销、再删：放回的是最后一次删的样子
    ok(await removeCost(db, cost.id));
    ok(await restoreCost(db, cost.id));
    expect(await row()).toEqual(before);
  });

  it("撤销不了的说清楚：没删过的、包裹已经不在的", async () => {
    expect(await restoreCost(db, "00000000-0000-4000-8000-000000000000")).toMatchObject({ ok: false, status: 404, message: expect.stringContaining("重新记一笔") });
    const a = await parcel();
    const { cost } = ok(await addCost(db, "package", a.id, { kind: "other", amount: "5", currency: "CNY" }));
    expect((await call(db, "DELETE", `/api/costs/${cost.id}`)).status).toBe(200);
    expect((await call(db, "POST", `/api/costs/${cost.id}/restore`)).status).toBe(200);
    expect((await call(db, "DELETE", `/api/costs/${cost.id}`)).status).toBe(200);
    await deleteShipments(db, [{ orderId: a.orderId, packageId: a.id }], { withBill: true, actor: "test" });
    expect(await restoreCost(db, cost.id)).toMatchObject({ ok: false, status: 404, message: "包裹不存在" });
    expect((await call(db, "POST", "/api/costs/nope/restore")).status).toBe(404);
  });

  it("接口", async () => {
    const [a, b] = [await parcel(), await parcel()];
    const made = await call(db, "POST", "/api/consolidations", { packageIds: [a.id, b.id] });
    expect(made).toMatchObject({ status: 200, json: { ok: true, status: "packed" } });
    const id = made.json.id as string;
    expect((await call(db, "POST", `/api/consolidations/${id}/costs`, { kind: "forwarding_fee", amount: "12", currency: "CNY" })).status).toBe(200);
    expect((await call(db, "PUT", `/api/consolidations/${id}`, { trackingNo: "DEMOHTTP1", carrier: "DHL" })).status).toBe(200);
    const list = (await call(db, "GET", "/api/consolidations")).json.boxes as { id: string; costs: { id: string }[] }[];
    const mine = list.find((x) => x.id === id)!;
    expect(mine.costs).toHaveLength(1);
    expect(((await call(db, "GET", `/api/packages/${a.id}/costs`)).json.costs as unknown[]).length).toBe(1);
    expect((await call(db, "DELETE", `/api/costs/${mine.costs[0]!.id}`)).status).toBe(200);
    expect((await call(db, "DELETE", `/api/consolidations/${id}`)).status).toBe(200);
    expect((await call(db, "DELETE", `/api/consolidations/${id}`)).status).toBe(404);
    expect((await call(db, "PUT", "/api/consolidations/nope", { trackingNo: "X1" })).status).toBe(404);
    const bill = (await call(db, "GET", "/api/bill?year=2024")).json;
    expect(bill.fees).toMatchObject({ count: 1 });
  });
});
