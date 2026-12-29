/** 标题写着「已送达」「配達済み」这类的信：和「配達完了」一样，只当最新动态；到没到手看轨迹。单号、商品、信全是编的。 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderItems, orders, packages, reviewItems, stockUnits } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { addFollowupLeg } from "../../server/services/packageLegs.ts";
import { resolveReviewItem } from "../../server/services/reviewItems.ts";
import { ensureStock } from "../../server/services/stock/reconcile.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
const trusted = process.env.MAIL_TRUSTED_SENDERS;
beforeAll(async () => {
  process.env.FX_REFRESH = "0";
  process.env.MAIL_TRUSTED_SENDERS = "amazon.co.jp";
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(async () => {
  if (trusted === undefined) delete process.env.MAIL_TRUSTED_SENDERS;
  else process.env.MAIL_TRUSTED_SENDERS = trusted;
  await client.close();
});
const clear = () => client.exec("TRUNCATE orders, packages, source_records, audit_logs, stock_units, review_items, tasks CASCADE");
beforeEach(clear);

const [NO, T1, CUP] = ["250-9600001-1000001", "JD9600000001", "DEMO 保温杯 480ml"] as const;
const SHOP = "shipment-tracking@amazon.co.jp";
/** 正文都一样：总有一条进度条 */
const body = (track: boolean) => `您的包裹\n已发货\n正在派件\n已送达\n\n订单编号 ${NO}\n* ${CUP}\n数量: 1\n900 JPY\n${track ? `运单号: ${T1}\n` : ""}`;
async function mail(subject: string, { track = true, sender = SHOP }: { track?: boolean; sender?: string } = {}) {
  const r = await upsertSourceRecord(db, { source: "qq_mail", externalId: `d${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 5, 0, n)), subject, sender, rawText: body(track) });
  expect(await processSourceRecord(db, r.record.id)).toMatchObject({ ok: true });
}
async function state() {
  await ensureStock(db);
  return {
    orders: (await db.select().from(orders)).map((o) => [o.orderNo, o.status, o.latestSummary]),
    boxes: (await db.select().from(packages)).map((p) => [p.trackingNo, p.stage]),
    goods: (await db.select().from(orderItems)).map((i) => [i.name, i.quantity, i.cancelled]),
    places: (await db.select().from(stockUnits)).map((u) => [u.place, u.arrivedAt]),
  };
}
type State = Awaited<ReturnType<typeof state>>;
const WAYS: Record<string, (done: string) => Promise<void>> = {
  "先发货再送达": async (done) => { await mail("已发货：“DEMO”"); await mail(done); },
  "送到的是转运仓，后来换了后一段的单号，信才到": async (done) => {
    await mail("已发货：“DEMO”");
    const [box] = await db.select().from(packages).where(eq(packages.trackingNo, T1));
    await addFollowupLeg(db, box!.id, { trackingNo: "DEMO9600000009", carrier: "DEMO 转运" });
    await mail(done);
  },
  "没有单号": async (done) => { await mail("已订购：“DEMO”", { track: false }); await mail(done, { track: false }); },
  "看板里还没有这一单": async (done) => mail(done),
  "别人转发的，在核实队列里点新建": async (done) => {
    await mail(done, { sender: "demo@example.com" });
    const [item] = await db.select().from(reviewItems).where(eq(reviewItems.status, "open"));
    expect(await resolveReviewItem(db, item!.id, { action: "confirm_create", actor: "user" })).toMatchObject({ ok: true });
  },
};

describe.each(Object.entries(WAYS))("%s", (_, way) => {
  it("和「配達完了」的结果一样，不会变成到手", async () => {
    await way("配達完了：「DEMO」");
    const same: State = await state();
    expect(same.boxes.map((b) => b[1])).not.toContain("delivered");
    expect(same.places.map((p) => p[0])).not.toContain("inhand");
    for (const subject of ["已送达：“DEMO”", "配達済み：「DEMO」", "お届け済み：「DEMO」"]) {
      await clear();
      await way(subject);
      expect(await state(), subject).toEqual(same);
    }
  });
});

it("最新动态写「已签收」；进度条里的「已送达」不算，退货送到了不算", async () => {
  const latest = async () => (await db.select().from(orders))[0]!.latestSummary;
  await mail("已发货：“DEMO”");
  await mail("正在派送：“DEMO 已送达贴纸”");
  expect(await latest()).toBe("运输中");
  await mail("您的退货已送达：“DEMO”");
  expect(await latest()).not.toBe("已签收");
  await mail("已送达：“DEMO”");
  expect(await latest()).toBe("已签收");
});
