/**
 * 合箱（v3：一箱几个包裹，同一个下一段单号）和拆箱（1→M，inbound / outbound 两种角色）。
 * v3 以前的合箱另建一个「出库包裹」，旧数据里可能有；读的一侧还认（orders/lifecycle.ts）。
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { consolidateGate } from "../../src/domain/consolidationPreview.ts";
import { buildTrackingKey } from "../../src/domain/mergeKey.ts";
import type { PackageStage } from "../../src/domain/types.ts";
import type { BoxPackage, BoxView } from "../../shared/domain/boxes.ts";
import { carrierName, realCarrier } from "../../shared/domain/names.ts";
import { savedCarrier } from "./savedNames.ts";
import { matchWarehouse } from "../../shared/domain/warehouseMatch.ts";
import type { AppDb } from "../db/client.ts";
import { itemOrder } from "../db/itemOrder.ts";
import {
  auditLogs,
  consolidationPackages,
  consolidations,
  costEntries,
  orderItems,
  orderPackages,
  packageLegs,
  packages,
} from "../db/schema.ts";
import { currentActor } from "../identity.ts";
import { costView, insertCost, readCostInput } from "./costs.ts";
import { forwarderName, listPackageForwarding } from "./forwarding.ts";
import { loadFxIndex } from "./fxRates.ts";
import { packedNames } from "./orders/boxes.ts";
import { refreshOrderStatus } from "./orders.ts";
import { legWithTracking, listPackageLegs, openPackageLeg, readNextTracking, removeLastPackageLeg } from "./packageLegs.ts";
import { isUuid } from "./trash.ts";
import { listWarehouses } from "./warehouses.ts";

/** 返回失败时整个回滚：半箱开了新段、半箱没开比报错更糟。 */
async function inTransaction<T extends { ok: boolean }>(db: AppDb, run: (tx: AppDb) => Promise<T>): Promise<T> {
  let failed: T | null = null;
  try {
    return await db.transaction(async (tx) => {
      const r = await run(tx as unknown as AppDb);
      if (!r.ok) {
        failed = r;
        throw new Error("rollback");
      }
      return r;
    });
  } catch (err) {
    if (failed) return failed;
    throw err;
  }
}

const STAGES: PackageStage[] = [
  "pending_ship",
  "in_transit",
  "awaiting_pickup",
  "at_warehouse",
  "delivered",
  "cancelled",
  "unknown",
];

function asStage(raw?: string | null): PackageStage {
  if (raw && (STAGES as string[]).includes(raw)) return raw as PackageStage;
  return "in_transit";
}

export type BoxError = { ok: false; status: number; message: string };
type BoxRow = typeof consolidations.$inferSelect;

const BOX_STATUSES = ["packed", "shipped"];
export const BOX_MAX_PACKAGES = 100;
const BOX_LIST_MAX = 200;
const fail = (status: number, message: string): BoxError => ({ ok: false, status, message });

async function boxMembers(db: AppDb, boxId: string): Promise<string[]> {
  const rows = await db
    .select({ id: consolidationPackages.packageId })
    .from(consolidationPackages)
    .where(and(eq(consolidationPackages.consolidationId, boxId), eq(consolidationPackages.role, "inbound")));
  return rows.map((r) => r.id);
}

/** 填上单号发出：箱里每个包裹开一段新的运输段，用同一个单号。 */
async function shipBox(db: AppDb, box: BoxRow, packageIds: string[], next: { trackingNo: string; carrier: string }): Promise<BoxError | null> {
  for (const id of packageIds) {
    const dup = legWithTracking(await listPackageLegs(db, id), next.trackingNo);
    if (dup) return fail(409, `单号 ${next.trackingNo} 已经是箱里某个包裹的第 ${dup.seq} 段了，请核对`);
  }
  for (const id of packageIds) {
    await openPackageLeg(db, id, {
      ...next,
      stage: "in_transit",
      latestSummary: `合箱发出，单号 ${next.trackingNo}`,
      consolidationId: box.id,
    });
  }
  await db
    .update(consolidations)
    .set({ carrier: next.carrier || null, trackingNo: next.trackingNo, status: "shipped", shippedAt: new Date() })
    .where(eq(consolidations.id, box.id));
  return null;
}

/** 改已发出那一箱的单号（填错了）：箱里每个包裹的那一段一起改，从新单号重新查。 */
async function renumberBox(db: AppDb, box: BoxRow, next: { trackingNo: string; carrier: string }) {
  const changed = next.trackingNo !== box.trackingNo;
  const key = buildTrackingKey(next.carrier, next.trackingNo);
  const patch = { trackingNo: next.trackingNo, carrier: next.carrier || null, carrierTrackingKey: key, updatedAt: new Date() };
  // 旧单号查到的「已签收」不算数，否则新单号再也不会去查
  const restart = changed ? { stage: "in_transit", latestSummary: `合箱单号改为 ${next.trackingNo}` } : {};
  for (const id of await boxMembers(db, box.id)) {
    const legs = await listPackageLegs(db, id);
    const leg = legs.find((l) => l.consolidationId === box.id);
    if (!leg) continue;
    const isLast = leg.id === legs.at(-1)!.id;
    await db
      .update(packageLegs)
      .set({ ...patch, ...(changed ? { createdAt: new Date() } : {}), ...(isLast && changed ? { ...restart, closedAt: null } : {}) })
      .where(eq(packageLegs.id, leg.id));
    if (!isLast) continue;
    await db.update(packages).set({ ...patch, ...restart }).where(eq(packages.id, id));
    await refreshLinkedOrders(db, id);
  }
  await db.update(consolidations).set({ carrier: next.carrier || null, trackingNo: next.trackingNo }).where(eq(consolidations.id, box.id));
}

async function refreshLinkedOrders(db: AppDb, packageId: string) {
  const links = await db.select({ id: orderPackages.orderId }).from(orderPackages).where(eq(orderPackages.packageId, packageId));
  for (const l of links) await refreshOrderStatus(db, l.id);
}

/**
 * v3 合箱：同一转运商、同一仓库的包裹放进一箱。单号可以当场填，也可以等转运商给了再填。
 * 不另建「出库包裹」：填上单号后在原来的包裹上开新运输段，一单还是一个包裹。
 */
export async function createBox(
  db: AppDb,
  body: Record<string, unknown>,
): Promise<{ ok: true; id: string; status: BoxView["status"]; packageIds: string[] } | BoxError> {
  const ids = [...new Set((Array.isArray(body.packageIds) ? body.packageIds : []).map(String))];
  if (!ids.every((id) => isUuid(id))) return fail(400, "包裹编号不对");
  if (ids.length > BOX_MAX_PACKAGES) return fail(400, `一箱最多 ${BOX_MAX_PACKAGES} 个包裹`);
  const hasNo = String(body.trackingNo ?? "").trim() !== "";
  const next = hasNo ? readNextTracking(body) : null;
  if (next && "error" in next) return fail(400, next.error);
  const fee = body.fee ? readCostInput({ ...(body.fee as Record<string, unknown>), kind: "forwarding_fee" }) : null;
  if (fee && !fee.ok) return fail(400, `转运费：${fee.message}`);
  const note = String(body.note ?? "").trim().slice(0, 200) || null;

  const [forwarding, warehouses] = await Promise.all([listPackageForwarding(db), listWarehouses(db)]);
  return inTransaction(db, async (tx) => {
    const rows = ids.length ? await tx.select().from(packages).where(inArray(packages.id, ids)) : [];
    if (rows.length !== ids.length) return fail(404, "有包裹已经不存在了，刷新后重新勾选");
    const ended = rows.filter((p) => p.stage === "delivered" || p.stage === "cancelled").length;
    if (ended) return fail(409, `有 ${ended} 个包裹已签收或已取消，不能合箱`);
    const gate = consolidateGate(
      ids.map((id) => {
        const f = forwarding.get(id);
        return {
          forwarder: f?.forwarder ?? "other",
          forwarderName: forwarderName(f?.forwarder ?? "other"),
          warehouse: matchWarehouse(f?.warehouse, warehouses),
          warehouseText: f?.warehouse ?? null,
          // 入没入仓由页面把关：轨迹可能比实际慢，服务端不拦
          atWarehouse: true,
          stageLabel: "",
        };
      }),
    );
    if (!gate.ok) return fail(409, gate.reason);
    const waiting = await tx
      .select({ id: consolidationPackages.packageId })
      .from(consolidationPackages)
      .innerJoin(consolidations, eq(consolidations.id, consolidationPackages.consolidationId))
      .where(and(inArray(consolidationPackages.packageId, ids), eq(consolidations.status, "packed")));
    if (waiting.length) return fail(409, `有 ${waiting.length} 个包裹已经在另一箱里（等填单号）`);

    if (next) next.carrier = await savedCarrier(tx, next.carrier);
    const first = forwarding.get(ids[0]!);
    const [box] = await tx
      .insert(consolidations)
      .values({ forwarder: first?.forwarder ?? null, warehouse: first?.warehouse ?? null, note, status: "packed" })
      .returning();
    await tx.insert(consolidationPackages).values(ids.map((packageId) => ({ consolidationId: box!.id, packageId, role: "inbound" })));
    await tx.insert(auditLogs).values({
      actor: currentActor(),
      action: "consolidation.create",
      objectType: "consolidation",
      objectId: box!.id,
      summary: `合箱 ${ids.length} 票${next ? `，单号 ${next.trackingNo}` : "，单号待填"}`,
      diff: { packageIds: ids, trackingNo: next?.trackingNo ?? null, carrier: next?.carrier ?? null },
    });
    if (next) {
      const err = await shipBox(tx, box!, ids, next);
      if (err) return err;
    }
    if (fee?.ok) await insertCost(tx, "consolidation", box!.id, fee.value);
    return { ok: true as const, id: box!.id, status: next ? ("shipped" as const) : ("packed" as const), packageIds: ids };
  });
}

/** 填单号 / 改单号 / 改备注。 */
export async function updateBox(db: AppDb, id: string, body: Record<string, unknown>): Promise<{ ok: true; packageIds: string[] } | BoxError> {
  const next = body.trackingNo === undefined ? null : readNextTracking(body);
  if (next && "error" in next) return fail(400, next.error);
  return inTransaction(db, async (tx) => {
    const [box] = await tx.select().from(consolidations).where(eq(consolidations.id, id));
    if (!box || !BOX_STATUSES.includes(box.status ?? "")) return fail(404, "这一箱不存在了");
    const members = await boxMembers(tx, id);
    if (next) {
      next.carrier = await savedCarrier(tx, next.carrier);
      if (box.status === "packed") {
        const err = await shipBox(tx, box, members, next);
        if (err) return err;
      } else {
        for (const pid of members) {
          const dup = (await listPackageLegs(tx, pid)).find((l) => l.consolidationId !== id && l.trackingNo === next.trackingNo);
          if (dup) return fail(409, `单号 ${next.trackingNo} 已经是箱里某个包裹的第 ${dup.seq} 段了，请核对`);
        }
        await renumberBox(tx, box, next);
      }
    }
    if (body.note !== undefined) {
      await tx.update(consolidations).set({ note: String(body.note ?? "").trim().slice(0, 200) || null }).where(eq(consolidations.id, id));
    }
    await tx.insert(auditLogs).values({
      actor: currentActor(),
      action: "consolidation.update",
      objectType: "consolidation",
      objectId: id,
      summary: next ? `${box.trackingNo ? "改" : "填"}合箱单号 ${next.trackingNo}` : "改合箱备注",
      diff: { from: { trackingNo: box.trackingNo, carrier: box.carrier, note: box.note }, to: { ...(next ?? {}), note: body.note ?? box.note } },
    });
    return { ok: true as const, packageIds: next ? members : [] };
  });
}

/** 拆开（合错了）：箱里的包裹退回合箱前的单号和阶段，这一箱的费用一起删。 */
export async function undoBox(db: AppDb, id: string): Promise<{ ok: true; packages: number; costs: number } | BoxError> {
  return inTransaction(db, async (tx) => {
    const [box] = await tx.select().from(consolidations).where(eq(consolidations.id, id));
    if (!box || !BOX_STATUSES.includes(box.status ?? "")) return fail(404, "这一箱不存在了");
    const members = await boxMembers(tx, id);
    const remove: { packageId: string; legId: string }[] = [];
    for (const packageId of members) {
      const legs = await listPackageLegs(tx, packageId);
      const leg = legs.find((l) => l.consolidationId === id);
      if (!leg) continue;
      if (leg.stage === "delivered") return fail(409, "箱里有包裹已经签收，不能再拆开");
      if (leg.id !== legs.at(-1)!.id) return fail(409, "箱里有包裹后面又加了单号，先在它的详情里删掉后面那一段");
      remove.push({ packageId, legId: leg.id });
    }
    const costs = await tx
      .delete(costEntries)
      .where(and(eq(costEntries.scopeType, "consolidation"), eq(costEntries.scopeId, id)))
      .returning();
    // 先删箱子再退段：退段会重算订单状态，那时不能还当它们在箱里
    await tx.delete(consolidations).where(eq(consolidations.id, id));
    for (const r of remove) await removeLastPackageLeg(tx, r.packageId, r.legId, undefined, { fromBox: true });
    await tx.insert(auditLogs).values({
      actor: currentActor(),
      action: "consolidation.undo",
      objectType: "consolidation",
      objectId: id,
      summary: `拆开合箱（${members.length} 票${box.trackingNo ? `，单号 ${box.trackingNo}` : ""}${costs.length ? `，删掉 ${costs.length} 笔费用` : ""}）`,
      diff: {
        packageIds: members,
        trackingNo: box.trackingNo,
        carrier: box.carrier,
        costs: costs.map((c) => ({ kind: c.kind, amount: c.amount, currency: c.currency, paidAt: c.paidAt.toISOString(), note: c.note })),
      },
    });
    return { ok: true as const, packages: members.length, costs: costs.length };
  });
}

/** 箱子列表：待填单号的在前，其余从新到旧。包裹都删掉了的箱子不列。 */
export async function listBoxes(db: AppDb): Promise<BoxView[]> {
  const boxes = await db
    .select()
    .from(consolidations)
    .where(inArray(consolidations.status, BOX_STATUSES))
    .orderBy(sql`${consolidations.status} = 'packed' DESC`, desc(consolidations.createdAt), consolidations.id)
    .limit(BOX_LIST_MAX);
  if (!boxes.length) return [];
  const boxIds = boxes.map((b) => b.id);
  const [members, costs, fx] = await Promise.all([
    db
      .select({
        boxId: consolidationPackages.consolidationId,
        id: packages.id,
        stage: packages.stage,
        trackingNo: packages.trackingNo,
        orderId: orderPackages.orderId,
        name: orderItems.name,
      })
      .from(consolidationPackages)
      .innerJoin(packages, eq(packages.id, consolidationPackages.packageId))
      .leftJoin(orderPackages, eq(orderPackages.packageId, packages.id))
      .leftJoin(orderItems, eq(orderItems.orderId, orderPackages.orderId))
      .where(and(inArray(consolidationPackages.consolidationId, boxIds), eq(consolidationPackages.role, "inbound")))
      .orderBy(packages.createdAt, packages.id, ...itemOrder),
    db
      .select()
      .from(costEntries)
      .where(and(eq(costEntries.scopeType, "consolidation"), inArray(costEntries.scopeId, boxIds)))
      .orderBy(desc(costEntries.paidAt), costEntries.id),
    loadFxIndex(db),
  ]);
  const legs = members.length
    ? await db
        .select()
        .from(packageLegs)
        .where(inArray(packageLegs.packageId, [...new Set(members.map((m) => m.id))]))
        .orderBy(asc(packageLegs.seq))
    : [];
  const names = await packedNames(db, members.flatMap((m) => m.orderId ?? []));
  return boxes
    .map((b): BoxView => {
      const own = new Map<string, BoxPackage>();
      for (const m of members) {
        if (m.boxId !== b.id || own.has(m.id)) continue;
        const mine = legs.filter((l) => l.packageId === m.id);
        const at = mine.findIndex((l) => l.consolidationId === b.id);
        own.set(m.id, {
          id: m.id,
          orderId: m.orderId,
          name: (m.orderId && names(m.orderId, m.id)?.join("、")) || m.name || "（未命名商品）",
          inboundNo: at > 0 ? mine[at - 1]!.trackingNo : m.trackingNo,
          stage: m.stage,
        });
      }
      return {
        id: b.id,
        status: b.status as BoxView["status"],
        forwarder: b.forwarder,
        warehouse: b.warehouse,
        carrier: carrierName(b.carrier) || null,
        trackingNo: b.trackingNo,
        note: b.note,
        createdAt: b.createdAt.toISOString(),
        shippedAt: b.shippedAt?.toISOString() ?? null,
        packages: [...own.values()],
        costs: costs.filter((c) => c.scopeId === b.id).map((c) => costView(c, fx)),
      };
    })
    .filter((b) => b.packages.length > 0);
}

/**
 * T09 拆箱: one parent package → multiple outbound parts.
 * Parent becomes inbound (omitted from final delivery); parts are outbound.
 */
export async function createSplit(
  db: AppDb,
  input: {
    parentPackageId: string;
    parts: Array<{
      carrier?: string;
      trackingNo?: string;
      stage?: string;
    }>;
    forwarder?: string;
    consolidationNo?: string;
    warehouse?: string;
    actor?: string;
  },
) {
  const parentId = String(input.parentPackageId || "").trim();
  if (!parentId) {
    return { ok: false as const, message: "parentPackageId 必填" };
  }
  const partSpecs = Array.isArray(input.parts) ? input.parts : [];
  if (partSpecs.length < 2) {
    return { ok: false as const, message: "拆箱至少需要两个出库包裹" };
  }

  const [parent] = await db
    .select()
    .from(packages)
    .where(eq(packages.id, parentId));
  if (!parent) {
    return { ok: false as const, message: "母包裹不存在" };
  }

  // Reject if parent is already an outbound of another consolidation (cycle / re-split guard).
  const parentAsOutbound = await db
    .select()
    .from(consolidationPackages)
    .where(
      and(
        eq(consolidationPackages.packageId, parentId),
        eq(consolidationPackages.role, "outbound"),
      ),
    )
    .limit(1);
  if (parentAsOutbound.length) {
    return {
      ok: false as const,
      message: "母包裹已是合箱出库件，请对入库件拆箱或新建拆箱",
    };
  }

  const actor = input.actor || currentActor();
  const outboundIds: string[] = [];
  for (const part of partSpecs) {
    const carrier = (await savedCarrier(db, realCarrier(part.carrier, part.trackingNo) || realCarrier(parent.carrier, parent.trackingNo) || input.forwarder)) || null;
    const [child] = await db
      .insert(packages)
      .values({
        carrier,
        trackingNo: part.trackingNo || null,
        stage: asStage(part.stage),
        latestSummary: "拆箱出库",
      })
      .returning();
    outboundIds.push(child!.id);
    const { ensurePackageLeg, mirrorPackageOntoOpenLeg } = await import(
      "./packageLegs.ts"
    );
    await ensurePackageLeg(db, child!.id);
    await mirrorPackageOntoOpenLeg(db, child!.id, {
      stage: asStage(part.stage),
      carrier,
      trackingNo: part.trackingNo || null,
      latestSummary: "拆箱出库",
    });
  }

  const orderLinks = await db
    .select()
    .from(orderPackages)
    .where(eq(orderPackages.packageId, parentId));
  const orderIds = [...new Set(orderLinks.map((l) => l.orderId))];
  for (const orderId of orderIds) {
    for (const outboundId of outboundIds) {
      const existing = await db
        .select()
        .from(orderPackages)
        .where(
          and(
            eq(orderPackages.orderId, orderId),
            eq(orderPackages.packageId, outboundId),
          ),
        )
        .limit(1);
      if (existing.length) continue;
      await db.insert(orderPackages).values({
        orderId,
        packageId: outboundId,
        linkSource: "split",
      });
    }
  }

  const [consol] = await db
    .insert(consolidations)
    .values({
      forwarder: input.forwarder || null,
      consolidationNo: input.consolidationNo || null,
      warehouse: input.warehouse || null,
      status: "split",
    })
    .returning();

  await db.insert(consolidationPackages).values([
    {
      consolidationId: consol!.id,
      packageId: parentId,
      role: "inbound",
    },
    ...outboundIds.map((packageId) => ({
      consolidationId: consol!.id,
      packageId,
      role: "outbound",
    })),
  ]);

  await db.insert(auditLogs).values({
    actor,
    action: "consolidation.split",
    objectType: "consolidation",
    objectId: consol!.id,
    summary: `拆箱 parent=${parentId.slice(0, 8)} parts=${outboundIds.length}`,
    diff: {
      parentPackageId: parentId,
      outboundPackageIds: outboundIds,
      orderIds,
    },
  });

  for (const orderId of orderIds) {
    await refreshOrderStatus(db, orderId);
  }

  return {
    ok: true as const,
    consolidationId: consol!.id,
    parentPackageId: parentId,
    outboundPackageIds: outboundIds,
    orderIds,
  };
}
