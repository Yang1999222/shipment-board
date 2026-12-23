/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * v2.17.1：listPackageForwarding 改成一条查询后，结果要和旧的 6 条查询一模一样。
 * 旧实现原样留在这里当参照；造几百个随机组合的包裹（文字在不同字段、大小写、多段、
 * 手动指定、合箱先后、邮件标题、不认识的值），逐个比对。
 */
import { carrierName } from "../../shared/domain/names.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import {
  consolidationPackages,
  consolidations,
  events,
  orderPackages,
  orders,
  packageForwarding,
  packageLegs,
  packages,
  sourceRecords,
} from "../../server/db/schema.ts";
import {
  detectForwarder,
  isForwarderId,
  listPackageForwarding,
  type ForwarderId,
  type PackageForwarding,
} from "../../server/services/forwarding.ts";

type Row = Record<string, unknown>;
async function rows(db: AppDb, q: ReturnType<typeof sql>): Promise<Row[]> {
  const r = (await db.execute(q)) as unknown as { rows?: Row[] } | Row[];
  return Array.isArray(r) ? r : r.rows || [];
}

async function oldListPackageForwarding(db: AppDb): Promise<Map<string, PackageForwarding>> {
  const out = new Map<string, PackageForwarding>();
  const text = new Map<string, string[]>();
  const add = (id: string, s: unknown) => {
    if (typeof s !== "string" || !s) return;
    const list = text.get(id);
    if (list) list.push(s);
    else text.set(id, [s]);
  };

  const [manual, consol, pkgs, legs, orderText, mail] = await Promise.all([
    rows(db, sql`SELECT package_id, forwarder, warehouse FROM package_forwarding`),
    rows(
      db,
      sql`SELECT cp.package_id, c.forwarder, c.warehouse
          FROM consolidation_packages cp JOIN consolidations c ON c.id = cp.consolidation_id
          WHERE cp.role = 'inbound' AND (c.forwarder IS NOT NULL OR c.warehouse IS NOT NULL)
          ORDER BY c.created_at`,
    ),
    rows(db, sql`SELECT id, carrier, latest_summary FROM packages`),
    rows(
      db,
      sql`SELECT package_id, seq, carrier, tracking_no, origin, destination
          FROM package_legs ORDER BY package_id, seq`,
    ),
    rows(
      db,
      sql`SELECT op.package_id, o.platform, o.notes
          FROM order_packages op JOIN orders o ON o.id = op.order_id`,
    ),
    rows(
      db,
      sql`SELECT DISTINCT e.object_id AS package_id, sr.subject
          FROM events e JOIN source_records sr ON sr.id = e.source_record_id
          WHERE e.object_type = 'package'
            AND sr.subject ~* '(my ?us|buy ?(&|and) ?ship|buyandship|jchere)'`,
    ),
  ]);

  const consolBy = new Map<string, Row>();
  for (const r of consol) consolBy.set(String(r.package_id), r);
  const legsBy = new Map<string, Row[]>();
  for (const r of legs) {
    const id = String(r.package_id);
    const list = legsBy.get(id);
    if (list) list.push(r);
    else legsBy.set(id, [r]);
  }
  for (const r of pkgs) {
    add(String(r.id), r.carrier);
    add(String(r.id), r.latest_summary);
  }
  for (const r of orderText) {
    add(String(r.package_id), r.platform);
    add(String(r.package_id), r.notes);
  }
  for (const r of mail) add(String(r.package_id), r.subject);
  for (const [id, list] of legsBy) for (const l of list) add(id, l.carrier);
  const manualBy = new Map(manual.map((r) => [String(r.package_id), r]));

  for (const r of pkgs) {
    const id = String(r.id);
    const legList = legsBy.get(id) || [];
    const first = legList[0];
    const domestic = legList.find((l) => Number(l.seq) >= 2 && l.tracking_no);
    const m = manualBy.get(id);
    const c = consolBy.get(id);
    let forwarder: ForwarderId | null = null;
    let how: PackageForwarding["how"] = "text";
    let warehouse: string | null = null;
    if (m && isForwarderId(m.forwarder)) {
      forwarder = m.forwarder;
      how = "manual";
      warehouse = (m.warehouse as string | null) || null;
    }
    if (!forwarder && c) {
      const fromConsol = isForwarderId(c.forwarder) ? c.forwarder : detectForwarder(c.forwarder as string | null);
      if (fromConsol) {
        forwarder = fromConsol;
        how = "consolidation";
      }
    }
    if (!forwarder) forwarder = detectForwarder((text.get(id) || []).join("\n"));
    if (!warehouse) warehouse = (c?.warehouse as string | null) || (first && Number(first.seq) === 1 && legList.length > 1 ? (first.destination as string | null) : null) || null;
    if (!forwarder && !warehouse && !domestic) continue;
    out.set(id, {
      forwarder: forwarder || "other",
      how: forwarder ? how : "text",
      warehouse,
      domesticTrackingNo: domestic ? String(domestic.tracking_no) : null,
      domesticCarrier: domestic ? ((domestic.carrier as string | null) ?? null) : null,
    });
  }
  return out;
}


/** 固定种子的伪随机，失败时能复现。 */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const TEXTS = [null, "", "Acme Express", "MyUS · USPS", "myus.com shipment", "MY US warehouse", "museum shipping", "Buy&Ship 英国仓", "buy and ship", "BUYANDSHIP", "易购集运", "JChere 日本代购", "日本代购网", "jchere", "Amazon US", "顺丰"];

describe("listPackageForwarding 新旧实现一致", () => {
  let db: AppDb;
  let client: PGlite;
  beforeAll(async () => {
    const mem = await createMemoryDb();
    db = mem.db;
    client = mem.client;
    await applyMigrations(db);
    const r = rng(20261211);
    const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)]!;
    const [sr1] = await db.insert(sourceRecords).values({ source: "manual", externalId: "s1", receivedAt: new Date(), subject: "Buyandship：你的包裹已入库", dedupeKey: "s1" }).returning();
    const [sr2] = await db.insert(sourceRecords).values({ source: "manual", externalId: "s2", receivedAt: new Date(), subject: "Your MyUS package", dedupeKey: "s2" }).returning();
    const [sr3] = await db.insert(sourceRecords).values({ source: "manual", externalId: "s3", receivedAt: new Date(), subject: "易购集运 通知", dedupeKey: "s3" }).returning();
    const [c1] = await db.insert(consolidations).values({ forwarder: "Buy&Ship", warehouse: "英国仓", createdAt: new Date("2026-01-01") }).returning();
    const [c2] = await db.insert(consolidations).values({ forwarder: "myus", warehouse: null, createdAt: new Date("2026-02-01") }).returning();
    const [c3] = await db.insert(consolidations).values({ forwarder: null, warehouse: "日本仓", createdAt: new Date("2026-03-01") }).returning();
    const [c4] = await db.insert(consolidations).values({ forwarder: "Acme 集运", warehouse: null, createdAt: new Date("2026-04-01") }).returning();
    for (let i = 0; i < 400; i++) {
      const [p] = await db
        .insert(packages)
        .values({ trackingNo: `DEMO-EQ-${i}`, stage: "in_transit", carrier: pick(TEXTS), latestSummary: pick(TEXTS) })
        .returning();
      const pid = p!.id;
      const nOrders = pick([0, 1, 1, 1, 2]);
      for (let k = 0; k < nOrders; k++) {
        const [o] = await db.insert(orders).values({ platform: pick(["Demo Shop", "JChere", "美国亚马逊", "Buy&Ship 代购"]), notes: pick(TEXTS) }).returning();
        await db.insert(orderPackages).values({ orderId: o!.id, packageId: pid });
      }
      const nLegs = pick([0, 0, 1, 2, 3]);
      for (let s = 1; s <= nLegs; s++) {
        await db.insert(packageLegs).values({
          packageId: pid,
          seq: s,
          carrier: pick(TEXTS),
          trackingNo: pick([null, "", `DEMO-L-${i}-${s}`]),
          destination: pick([null, "", "美国特拉华州转运仓", "日本仓"]),
        });
      }
      if (r() < 0.15) await db.insert(packageForwarding).values({ packageId: pid, forwarder: pick(["myus", "buyandship", "jchere", "other", "bogus"]), warehouse: pick([null, "英国仓"]) });
      if (r() < 0.2) {
        const cs = [c1, c2, c3, c4].filter(() => r() < 0.5);
        for (const c of cs) await db.insert(consolidationPackages).values({ consolidationId: c!.id, packageId: pid, role: pick(["inbound", "inbound", "outbound"]) });
      }
      if (r() < 0.15) {
        await db.insert(events).values({ objectType: "package", objectId: pid, occurredAt: new Date(), summary: "邮件", sourceRecordId: pick([sr1, sr2, sr3])!.id });
      }
    }
  }, 120_000);
  afterAll(async () => {
    await client?.close();
  });

  it("每个包裹的结果都一样", async () => {
    const [a, b] = [await oldListPackageForwarding(db), await listPackageForwarding(db)];
    expect(a.size).toBeGreaterThan(100);
    const keys = new Set([...a.keys(), ...b.keys()]);
    // v3.7 承运商显示统一写法，老实现没有这一步，比之前补上
    for (const v of [...a.values(), ...b.values()]) if (v.domesticCarrier) v.domesticCarrier = carrierName(v.domesticCarrier);
    const diff: unknown[] = [];
    for (const k of keys) if (JSON.stringify(a.get(k)) !== JSON.stringify(b.get(k))) diff.push({ k, old: a.get(k), new: b.get(k) });
    expect(diff).toEqual([]);
    expect(b.size).toBe(a.size);
  });

  it("只读：查一次不会让写入计数变（不然所有读缓存都会失效）", async () => {
    const { writeEpoch } = await import("../../server/db/writeEpoch.ts");
    const before = writeEpoch(db);
    await listPackageForwarding(db);
    expect(writeEpoch(db)).toBe(before);
  });
});
