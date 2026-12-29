/**
 * 信先进核实队列，单子后来才有的（别的信建的、自己录的）：打开时现查，写明在看板里，点确认就并进去，不再说「还没有这一单」。
 * 单号、商品、信全是编的。
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orders, packages } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest/process.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { createOrder } from "../../server/services/orders.ts";
import { choiceIds } from "../../server/services/reviewChoices.ts";
import { createReviewItem, listReviewItems, resolveReviewItem } from "../../server/services/reviewItems.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
beforeAll(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(() => client.close());
beforeEach(async () => {
  vi.stubEnv("FX_REFRESH", "0");
  await client.exec("TRUNCATE orders, packages, source_records, audit_logs, review_items, tasks CASCADE");
});
afterEach(() => void vi.unstubAllEnvs());

const NO = "250-9620001-1000001";
/** 这种开头看不出是哪个亚马逊站 */
const ODD = "999-9620001-1000001";
const TRACK = "JD9620000000001";
const add = async (orderNo: string, more: object = {}) => ((await createOrder(db, { platform: "Amazon.co.jp", orderNo, items: [{ name: "DEMO 保温杯", quantity: 1 }], actor: "user", ...more })).order as { id: string }).id;
async function letter(subject: string, sender: string | null, body: string) {
  const { record } = await upsertSourceRecord(db, { source: "qq_mail", externalId: `live${++n}`, receivedAt: new Date(Date.UTC(2026, 11, 20, 0, n)), subject, sender, rawText: body });
  return processSourceRecord(db, record.id);
}
const waiting = () => listReviewItems(db, { status: "open" });
const listed = async () => (await waiting()).map((r) => r.choices.map((c) => c.orderId).sort());
const made = async () => (await db.select({ no: orders.orderNo }).from(orders)).length;
const boxes = async () => (await db.select({ no: packages.trackingNo }).from(packages)).map((p) => p.no);

describe("单子后来才有", () => {
  it.each<[string, string, string, () => Promise<unknown>]>([
    ["发件人不在白名单", "untrusted_sender", NO, () => (vi.stubEnv("MAIL_TRUSTED_SENDERS", "example.com"), letter("已发货：“DEMO 保温杯”", "order-update@amazon.co.jp", `Amazon.co.jp\n订单编号 ${NO}\n运单号: ${TRACK}\n* DEMO 保温杯\n数量: 1\n1,980 JPY\n总价\n1,980 JPY\n`))],
    ["认不出是哪个亚马逊站", "unknown_site", ODD, () => letter("Your Amazon order has shipped", null, `Your Amazon order has shipped.\nOrder #${ODD}\nTracking number: ${TRACK}\n`)],
  ])("%s：先是没有，建好后列出来；点确认并进去，不另建", async (_n, reason, no, send) => {
    await send();
    expect((await waiting()).map((r) => [r.reason, r.choices])).toEqual([[reason, []]]);
    const id = await add(no);
    const [item] = await waiting();
    expect(item!.choices).toEqual([expect.objectContaining({ orderId: id, name: no, goods: ["DEMO 保温杯 ×1"] })]);
    // 单子已经有了，不用再选是哪个站
    expect(await resolveReviewItem(db, item!.id, { action: "confirm_create", actor: "user" })).toMatchObject({ ok: true, sideEffect: { orderId: id } });
    expect([await made(), await boxes(), (await waiting()).length]).toEqual([1, [TRACK], 0]);
  });

  it("手动加的、没认出单号的，只要写着订单号都查", async () => {
    const id = await add(NO);
    for (const reason of ["manual", "extract_fail", "tracking_key_missing", "duplicate_merge_key"]) await createReviewItem(db, { reason, proposed: { platform: "Amazon.co.jp", orderNo: NO } });
    expect(await listed()).toEqual([[id], [id], [id], [id]]);
  });

  it("后来又删了：又写没有", async () => {
    await createReviewItem(db, { reason: "manual", proposed: { platform: "Amazon.co.jp", orderNo: NO } });
    const id = await add(NO);
    expect(await listed()).toEqual([[id]]);
    await db.delete(orders).where(eq(orders.id, id));
    expect(await listed()).toEqual([[]]);
  });

  it("同号有两张、只有拆开记的「号-2」：都列出来", async () => {
    await createReviewItem(db, { reason: "untrusted_sender", proposed: { platform: "Amazon.co.jp", orderNo: NO } });
    const part = await add(`${NO}-2`);
    expect(await listed()).toEqual([[part]]);
    const whole = await add(NO);
    expect(await listed()).toEqual([[part, whole].sort()]);
  });

  it("别家店碰巧一样的号不算；很短的号，店和号都一样才算，和点确认时认的一样", async () => {
    await createReviewItem(db, { reason: "manual", proposed: { platform: "DEMO 商店", orderNo: "8800001" } });
    await add("8800001", { platform: "另一家商店" });
    expect(await listed()).toEqual([[]]);
    await createReviewItem(db, { reason: "manual", proposed: { platform: "DEMO 商店", orderNo: "1024" } });
    await add("1024", { platform: "另一家商店" });
    await add("91024", { platform: "DEMO 商店" });
    expect(await listed()).toEqual([[], []]);
    const id = await add("1024", { platform: "DEMO 商店" });
    expect(await listed()).toEqual([[id], []]);
    const [item] = await waiting();
    expect(await resolveReviewItem(db, item!.id, { action: "confirm_create", actor: "user" })).toMatchObject({ ok: true, sideEffect: { orderId: id } });
  });

  it("取消信没写订单号、只写了快递单号：那一箱里的单都列出来", async () => {
    await createReviewItem(db, { reason: "untrusted_sender", proposed: { platform: "邮件导入", status: "已取消", trackingNo: TRACK } });
    await createReviewItem(db, { reason: "manual", proposed: { platform: "Amazon.co.jp", orderNo: NO } });
    expect(await listed()).toEqual([[], []]);
    const id = await add(NO, { package: { carrier: "日本邮政", trackingNo: TRACK } });
    expect(await listed()).toEqual([[id], [id]]);
  });
});

describe("一次列很多条", () => {
  /** 几种写法混着：四站、别家、带后缀、拆分新建的、带前缀的旧单号 */
  async function crowd(count: number) {
    const no = (i: number) => `25${i % 3}-96300${String(i % 7).padStart(2, "0")}-10000${String(i % 5).padStart(2, "0")}`;
    const rows = Array.from({ length: count }, (_, i) => {
      const orderNo = `${i % 11 === 0 ? "订单编号 " : ""}${i % 4 === 3 ? `880${i % 9}0001` : no(i)}${i % 5 === 1 ? `-${(i % 3) + 1}` : ""}`;
      const platform = ["Amazon.co.jp", "Amazon.de", "亚马逊", "DEMO 商店"][i % 4]!;
      return { platform, orderNo, mergeKey: `${platform}｜${orderNo}｜${i}`, status: "待发货", accountKey: i % 13 === 0 ? `review|split|0000${i}` : i % 17 === 0 ? `demo${i % 2}` : null };
    });
    await db.insert(orders).values(rows);
    for (let i = 0; i < 40; i++) {
      await createReviewItem(db, { reason: ["untrusted_sender", "unknown_site", "manual", "same_order_unclear"][i % 4]!, proposed: { platform: ["Amazon.co.jp", "亚马逊", "DEMO 商店"][i % 3], orderNo: `${i % 3 === 2 ? `880${i % 9}0001` : no(i)}${i % 10 === 9 ? "-2" : ""}` } });
    }
  }
  it("和一条一条去问的结果一样", async () => {
    await crowd(120);
    const all = await waiting();
    expect(all.filter((r) => r.choices.length).length).toBeGreaterThan(20);
    for (const r of all) expect(r.choices.map((c) => c.orderId).sort(), JSON.stringify(r.proposed)).toEqual((await choiceIds(db, r)).sort());
  });

  it("等着的信多了，问数据库的次数不跟着多", async () => {
    await crowd(30);
    const spy = vi.spyOn(client, "query");
    const asks = async () => (spy.mockClear(), await waiting(), spy.mock.calls.length);
    const many = await asks();
    await client.exec("DELETE FROM review_items WHERE id NOT IN (SELECT id FROM review_items LIMIT 2)");
    const few = await asks();
    spy.mockRestore();
    expect(few).toBeGreaterThan(0);
    expect(many).toBeLessThanOrEqual(few + 1);
  });
});
