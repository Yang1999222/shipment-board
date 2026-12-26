/** v3.9 一键打开那封信：按信、按订单查出来的，只有标题、发件人和怎么打开；帮手拿不到。邮箱、单号、标题全是编的。 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { MailRefs } from "../../shared/contracts/mailRef.ts";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { orders, reviewItems, sourceRecords } from "../../server/db/schema.ts";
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
