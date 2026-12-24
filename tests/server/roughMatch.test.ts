/** 按单号粗筛：和整本台账读出来比，认出来的必须一样。单号全是编的。 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderPackages, orders, packageLegs, packages, sourceRecords } from "../../server/db/schema.ts";
import { markMails } from "../../server/services/mailIngest/marks.ts";
import { listMatchCandidates, sameOrdersInLedger, trackingOwners, trackingText } from "../../server/services/orders.ts";
import { findSameOrders } from "../../shared/domain/sameOrder.ts";
import { buildMergeKey, buildTrackingKey } from "../../src/domain/mergeKey.ts";
import { decideMatch } from "../../src/domain/match.ts";

let db: AppDb;
let client: PGlite;
const digits = ["250-9400001-1000001", "250-9400002-1000002", "250-9400003-1000003"];
/** 同一个号的各种写法 */
const write: ((n: string) => string)[] = [
  (n) => n, (n) => `订单编号 ${n}`, (n) => `Order # ${n}`, (n) => n.replace(/-/g, " - "), (n) => n.replace(/-/g, "–"), (n) => `\u200b${n}\u200e`,
  (n) => n.replace(/\d/g, (d) => String.fromCharCode(0xff10 + Number(d))), (n) => n.replace(/-/g, ""), (n) => `${n}-1`, (n) => ` ${n}\t`, (n) => n.replace(/-/g, "_"), (n) => `amazon 注文番号：${n}`,
];
const others = ["demo-ab.12345", "DEMO AB12345", "ＤＥＭＯAB12345", "demo/ab12345", "ab12345", "12", "A-1", "100%_50"];
const nos = [...digits.flatMap((d) => write.map((w) => w(d))), ...others];
const platforms = ["Amazon.co.jp", "Amazon.de", "亚马逊", "Mercari", "mercari ", "邮件导入", ""];
const parcels = ["JD9400000001", "jd 9400-000001", "ＪＤ9400000001", "JD9400000002", "1Z-DEMO-0001", "SHORT1", "JD9400000001\u200b"];
const carriers = ["京东", "京东物流", "JD", "DEMO 快递", null];

beforeAll(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
  let i = 0;
  for (const orderNo of [...nos, null]) {
    const platform = platforms[i % platforms.length]!;
    // 有的合并键是旧的（没去前缀），有的没有
    const mergeKey = i % 3 === 0 ? null : i % 3 === 1 ? `旧键｜${platform}｜${orderNo}` : ((buildMergeKey({ platform, orderNo }) ?? "空") + (i % 2 ? "" : `｜${i}`));
    const [o] = await db.insert(orders).values({ platform, orderNo, mergeKey, accountKey: i % 7 === 3 ? `review|split|${i}` : i % 5 === 2 ? "DEMO 账号" : null }).returning();
    const trackingNo = parcels[i % parcels.length]!;
    const carrier = carriers[i % carriers.length] ?? null;
    const [p] = await db.insert(packages).values({ carrier, trackingNo: i % 6 === 5 ? null : trackingNo, carrierTrackingKey: i % 4 ? null : buildTrackingKey(carrier, trackingNo) }).returning();
    await db.insert(orderPackages).values({ orderId: o!.id, packageId: p!.id });
    if (i % 4 === 1) await db.insert(packageLegs).values({ packageId: p!.id, seq: 1, trackingNo: parcels[(i + 3) % parcels.length]! });
    i++;
  }
}, 60_000);
afterAll(() => client.close());

const sorted = (l: readonly string[] | undefined) => [...(l ?? [])].sort();
const verdict = (d: ReturnType<typeof decideMatch>) => ({ ...d, candidateIds: sorted(d.candidateIds) });

describe("按单号粗筛", () => {
  it("订单号：粗筛和全读认出来的一样，而且真的少读了", async () => {
    const all = await listMatchCandidates(db);
    const seen = new Set<string>();
    for (const orderNo of [...nos, "250-9499999-1999999"]) for (const platform of platforms) {
      const ref = { platform, orderNo };
      const few = await listMatchCandidates(db, ref);
      expect(verdict(decideMatch({ ...ref, existing: few })), `${platform}｜${orderNo}`).toEqual(verdict(decideMatch({ ...ref, existing: all })));
      const same = sorted(findSameOrders(ref, all).map((o) => o.id));
      expect(sorted(findSameOrders(ref, few).map((o) => o.id))).toEqual(same);
      // 没有完全一样的合并键时，建单前查重也是同一个答案
      const mergeKey = buildMergeKey(ref);
      if (!all.some((o) => mergeKey && o.mergeKey === mergeKey)) expect(sorted((await sameOrdersInLedger(db, ref)).map((o) => o.id))).toEqual(same);
      seen.add(decideMatch({ ...ref, existing: few }).reason);
    }
    // 几种结论都碰到过，不是全都没认出来
    expect([...seen].sort()).toEqual(expect.arrayContaining(["amazon_order_no", "ambiguous_duplicates", "exact_merge_key", "no_match"]));
    expect((await listMatchCandidates(db, { platform: "Mercari", orderNo: "DEMO-999999" })).length).toBeLessThan(all.length / 2);
  });

  it("快递单号：粗筛和全读认出来的一样", async () => {
    const [all, owners] = [await listMatchCandidates(db), await trackingOwners(db)];
    let hit = 0;
    for (const trackingNo of [...parcels, "JD9499999999", "", null]) {
      for (const carrier of [...carriers, "京东快递"]) {
        const ref = { carrier, trackingNo };
        const got = decideMatch({ ...ref, existing: await listMatchCandidates(db, ref) });
        expect(verdict(got), `${carrier} ${trackingNo}`).toEqual(verdict(decideMatch({ ...ref, existing: all })));
        if (got.reason !== "missing_keys") hit++;
      }
      const key = trackingText(trackingNo);
      const by = (l: { packageId: string; current: boolean }[] | undefined) => sorted((l ?? []).map((o) => `${o.packageId} ${o.current}`));
      expect(by((await trackingOwners(db, trackingNo)).get(key))).toEqual(by(owners.get(key)));
    }
    expect(hit).toBeGreaterThan(3);
  });
});

it("一次给很多封信添记号：原有的不动，超过一批也都写上", async () => {
  const ids = (await db.insert(sourceRecords).values(Array.from({ length: 501 }, (_, i) => ({ source: "qq_mail", externalId: `k${i}`, dedupeKey: `k${i}`, receivedAt: new Date(), processResult: i % 2 ? { action: "order_updated" } : null }))).returning({ id: sourceRecords.id })).map((r) => r.id);
  await markMails(db, new Map(ids.slice(1).map((id, i) => [id, { arrivalDay: `d${i}`, amountFor: ["引号\"和'单引号"] }])));
  const rows = new Map((await db.select().from(sourceRecords)).map((r) => [r.id, r.processResult]));
  expect(rows.get(ids[0]!)).toBeNull();
  expect(rows.get(ids[1]!)).toEqual({ action: "order_updated", arrivalDay: "d0", amountFor: ["引号\"和'单引号"] });
  expect(rows.get(ids[500]!)).toEqual({ arrivalDay: "d499", amountFor: ["引号\"和'单引号"] });
  await markMails(db, new Map());
  await db.delete(sourceRecords).where(eq(sourceRecords.source, "qq_mail"));
});
