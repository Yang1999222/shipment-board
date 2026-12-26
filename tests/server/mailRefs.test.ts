/** v3.9 一键打开那封信：按信、按订单查出来的，只有标题、发件人和怎么打开；帮手拿不到。邮箱、单号、标题全是编的。 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { MailRefs } from "../../shared/contracts/mailRef.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orderPackages, orders, packageLegs, packages, reviewItems, sourceRecords } from "../../server/db/schema.ts";
import { LOCAL_IDENTITY, runAs } from "../../server/identity.ts";
import { boxesOf } from "../../server/services/mailIngest/mailRefs.ts";
import { call } from "./googleFake.ts";

let db: AppDb;
let client: PGlite;
const dir = mkdtempSync(join(tmpdir(), "mail-refs-"));
beforeAll(async () => {
  vi.stubEnv("APP_SETTINGS_PATH", join(dir, "none.json"));
  for (const k of ["MAIL_PROVIDER", "MAIL_USER", "MAIL_AUTH_CODE"]) vi.stubEnv(k, "");
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
}, 60_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await client.close();
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
const order = async () => (await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo: `250-9800001-${1000000 + ++n}`, status: "已下单" }).returning())[0]!.id;
const mail = async (day: string, v: Partial<typeof sourceRecords.$inferInsert> = {}) =>
  (await db.insert(sourceRecords).values({ source: "qq_mail", externalId: `<demo-${++n}@shop.example>`, receivedAt: new Date(`2026-12-${day}T02:00:00Z`), subject: `DEMO 发货通知 ${n}`, sender: '"DEMO Shop" <no-reply@shop.example>', rawText: "DEMO 正文 ¥4,980", processStatus: "processed", dedupeKey: `demo-${n}`, ...v }).returning())[0]!.id;
const get = async (q: string, as = LOCAL_IDENTITY) => {
  const r = await runAs(as, () => call(db, "GET", `/api/mail/refs?${q}`));
  return { status: r.status, body: r.json as MailRefs };
};

it("按信查：标题、发件人、时间、有没有正文、去哪家邮箱；正文不给", async () => {
  const full = await mail("01");
  const bare = await mail("02", { rawText: null, source: "163", externalId: "nomid-00ff", sender: null });
  const dropped = await mail("03", { processStatus: "ignored" });
  const { body } = await get(`mails=${full},${bare},${dropped},not-an-id`);
  expect(Object.keys(body.mails).sort()).toEqual([full, bare, dropped].sort());
  expect(body.mails[full]).toMatchObject({ sender: '"DEMO Shop" <no-reply@shop.example>', at: "2026-12-01T02:00:00.000Z", hasText: true, boxes: ["qq"] });
  expect(body.mails[full]!.messageId).toMatch(/^demo-\d+@shop\.example$/);
  expect(body.mails[bare]).toMatchObject({ sender: null, hasText: false, boxes: ["163"], messageId: null });
  // 和看板无关的信，原来的接口也不给看正文
  expect(body.mails[dropped]!.hasText).toBe(false);
  expect(JSON.stringify(body)).not.toContain("4,980");
});

it("按订单查：建单的那封、写着这个订单号的、人归过来的都在，新的在前；别的单的不混进来", async () => {
  const [a, b, empty] = [await order(), await order(), await order()];
  const born = await mail("01", { processResult: { action: "order_created", orderId: a } });
  const both = await mail("03", { processResult: { action: "order_known", orderIds: [a, b] } });
  const settled = await mail("05", { processResult: { action: "review_enqueued" } });
  const dated = await mail("04", { processResult: { action: "ignored", arrivalOrderId: a } });
  const other = await mail("06", { processResult: { action: "order_updated", orderId: b } });
  const byHand = await mail("07", { processResult: { action: "review_enqueued" } });
  await db.insert(reviewItems).values([
    { reason: "weak_match", sourceRecordId: settled, status: "resolved", resolution: { action: "link", targetOrderId: a, sideEffect: { orderId: a } } },
    { reason: "extract_fail", sourceRecordId: byHand, status: "resolved", resolution: { action: "confirm_create", targetOrderId: null, sideEffect: { orderId: b } } },
  ]);
  const { orders: got } = (await get(`orders=${a},${b},${empty}`)).body;
  expect(got[a]!.map((m) => m.id)).toEqual([settled, dated, both, born]);
  expect(got[b]!.map((m) => m.id)).toEqual([byHand, other, both]);
  expect(got[empty]).toEqual([]);
  const made = (id: string) => got[id]!.filter((m) => m.made).map((m) => m.id);
  expect(made(a)).toEqual([born]);
  expect(made(b)).toEqual([byHand]);
});

it("没归到这一单、但信里写着它单号的也找出来，标「信里写着」；归给它的不重复、不改标", async () => {
  const own = async (orderNo: string, v: Partial<typeof orders.$inferInsert> = {}) => (await db.insert(orders).values({ platform: "Amazon.co.jp", orderNo, status: "已下单", ...v }).returning())[0]!.id;
  const [a, split, shop, short] = [await own("250-9811111-1000001"), await own("250-9822222-1000002-2"), await own("20269901-12", { platform: "DEMO 商店" }), await own("9833333")];
  const [box] = await db.insert(packages).values({ carrier: "DEMO", trackingNo: "400000009911" }).returning();
  await db.insert(orderPackages).values({ orderId: a, packageId: box!.id });
  await db.insert(packageLegs).values([{ packageId: box!.id, seq: 1, trackingNo: "DEMOJP99887766", closedAt: new Date() }, { packageId: box!.id, seq: 2, trackingNo: "400000009911" }]);

  const born = await mail("01", { rawText: "注文番号 250-9811111-1000001", processResult: { action: "order_created", orderId: a } });
  const title = await mail("02", { subject: "DEMO 250-9811111-1000001 発送", rawText: null, processResult: { action: "review_enqueued" } });
  const now = await mail("03", { rawText: "伝票番号：4000-0000-9911です", processResult: { action: "order_created", orderId: "00000000-0000-4000-8000-000000000000" } });
  const before = await mail("04", { rawText: "运单demojp99887766", processResult: { action: "review_enqueued" } });
  await mail("05", { rawText: "250-9811111-1000001", processStatus: "ignored" });
  // 前后还连着字母数字的是另一个号；太短的不找
  await mail("06", { rawText: "1250-9811111-1000001 250-9811111-10000012 X400000009911 4000000099110 DEMOJP998877665 9833333" });
  const whole = await mail("07", { rawText: "https://shop.example/o?id=250-9822222-1000002&x=1" });
  // 别家的「-12」「-13」可能是两个订单，不知道是不是拆的就不去尾巴
  await mail("08", { rawText: "20269901-13" });
  const plain = await mail("09", { rawText: "订单 20269901 已发货" });

  const got = (await get(`orders=${a},${split},${shop},${short}`)).body.orders;
  expect(got[a]!.map((m) => [m.id, m.made ?? false, m.named ?? false])).toEqual([[before, false, true], [now, false, true], [title, false, true], [born, true, false]]);
  expect(got[split]!.map((m) => m.id)).toEqual([whole]);
  expect(got[shop]).toEqual([]);
  expect(got[short]).toEqual([]);

  // 看板上另有一张「号」的，才知道是拆的
  await own("20269901", { platform: "DEMO 商店" });
  expect((await get(`orders=${shop}`)).body.orders[shop]!.map((m) => m.id)).toEqual([plain]);
});

it("帮手一律 403：标题里可能写着金额；成员和管理员能看", async () => {
  const id = await mail("08", { subject: "DEMO ご注文 ¥12,345" });
  const helper = await get(`mails=${id}`, { ...LOCAL_IDENTITY, role: "helper" } as typeof LOCAL_IDENTITY);
  expect(helper.status).toBe(403);
  expect(JSON.stringify(helper.body)).not.toContain("12,345");
  expect((await get(`mails=${id}`, { ...LOCAL_IDENTITY, role: "member" } as typeof LOCAL_IDENTITY)).body.mails[id]!.subject).toContain("12,345");
});

it("去哪家邮箱：认得来源就一家；只知道是邮箱的列出设置里接了的；自己填服务器的、粘贴进来的没有", () => {
  const set = () => ["qq", "gmail", "qq", "custom", null];
  expect(boxesOf("qq_mail", set)).toEqual(["qq"]);
  expect(boxesOf("gmail", set)).toEqual(["gmail"]);
  expect(boxesOf("mail", set)).toEqual(["qq", "gmail"]);
  expect(boxesOf("custom", set)).toEqual([]);
  for (const s of ["manual", "paste", "api"]) expect(boxesOf(s, set)).toEqual([]);
});
