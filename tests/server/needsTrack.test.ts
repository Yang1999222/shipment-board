/** 「要你办的」看轨迹：办好了自己消失、轨迹写着在等收件人办的（交证件、去申报、去缴税）也列、同一个包裹只列一行。数据全是编的。 */
import type { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createMemoryDb, type AppDb } from "../../server/db/client.ts";
import { applyMigrations } from "../../server/db/migrate.ts";
import { auditLogs, events, orders, packages, reviewItems, sourceRecords, tasks } from "../../server/db/schema.ts";
import { processSourceRecord } from "../../server/services/mailIngest.ts";
import { finishNeeds, needsTodos, settleNeeds } from "../../server/services/mailIngest/needsAction.ts";
import { reviewAuto } from "../../server/services/mailIngest/reviewSweep.ts";
import { upsertSourceRecord } from "../../server/services/mailIngest/sourceStore.ts";
import { completePackage, createOrder } from "../../server/services/orders.ts";
import { addFollowupLeg } from "../../server/services/packageLegs.ts";
import { ingestTrackWebhook } from "../../server/services/trackRefresh.ts";
import { shanghaiDay } from "../../server/services/fxRates.ts";
import { listReviewItems } from "../../server/services/reviewItems.ts";
import { needsText } from "../../shared/domain/needsAction.ts";
import { detailFocus } from "../../src/domain/detailFocus.ts";

let db: AppDb;
let client: PGlite;
let n = 0;
const T0 = Date.now();
const ago = (h: number) => new Date(T0 - h * 3_600_000);
const day = (h: number) => shanghaiDay(ago(h));

beforeAll(async () => {
  ({ db, client } = await createMemoryDb());
  await applyMigrations(db);
});
afterAll(async () => client.close());
beforeEach(async () => {
  for (const t of [tasks, reviewItems, sourceRecords, events, orders, packages]) await db.delete(t);
});

const COURIER = "DEMO 快递 <noreply@courier.example>";
const ASK = "请尽快提交身份证等信息";
async function mail(h: number, m: { subject?: string; text?: string; sender?: string }) {
  const got = await upsertSourceRecord(db, { source: "qq_mail", externalId: `track-${++n}@example.com`, receivedAt: ago(h), subject: m.subject ?? `您的包裹：${ASK}`, rawText: m.text ?? "", sender: m.sender ?? COURIER });
  if (!got.inserted) throw new Error("没存进去");
  await processSourceRecord(db, got.record.id);
}
/** 一单一个包裹 */
async function parcel(no: string, orderNo = `250-93${String(++n).padStart(5, "0")}-1000001`) {
  const o = (await createOrder(db, { platform: "Amazon.co.jp", orderNo, items: [{ name: "DEMO 商品", quantity: 1 }], package: { carrier: "ECMS", trackingNo: no, stage: "in_transit" } })).order!;
  return { orderId: o.id, orderNo, packageId: o.packages[0]!.id };
}
/** 照快递推送的路走一遍 */
const track = (no: string, ...list: [number, string][]) => ingestTrackWebhook(db, { trackingNo: no, events: list.map(([h, description]) => ({ time: ago(h).toISOString(), description })) });
const rows = async () => (await needsTodos(db)).map((t) => [t.title, t.detail]);
const items = () => db.select().from(reviewItems);
const WAIT = "正在等待收货人提供补充资料（身份证信息等）";
const DOCS = "上传清关资料或身份信息";

it("信对得上包裹：轨迹写了「已成功上传」，首页不列，核实项、待办一起收，写明照哪一条；翻得到", async () => {
  const p = await parcel("JD9000000921");
  await track("JD9000000921", [50, "身份信息已验证"]); // 来信以前的不算
  await mail(40, { text: "运单号：JD9000000921" });
  expect(await rows()).toHaveLength(1);
  await track("JD9000000921", [30, "航班已起飞"]);
  expect(await rows()).toHaveLength(1);
  await track("JD9000000921", [20, "已成功上传收货人信息"]);
  expect(await rows()).toEqual([]);
  const [item] = await items();
  expect(item).toMatchObject({ status: "resolved", resolvedBy: "track_job", resolution: { action: "auto_done", note: `按轨迹收的：${day(20)}「已成功上传收货人信息」`, sideEffect: { orderId: p.orderId, packageId: p.packageId } } });
  expect((await db.select().from(tasks)).every((t) => t.status === "done")).toBe(true);
  expect((await db.select().from(auditLogs).where(eq(auditLogs.action, "review.needs_done"))).at(-1)!.summary).toContain("按轨迹收起 1 封信");
  expect((await reviewAuto(db)).settled).toMatchObject({ total: 1, items: [{ packageId: p.packageId, why: expect.stringContaining("已成功上传") }] });

  // 又来新信，重新出现
  await mail(10, { text: "运单号：JD9000000921" });
  expect(await rows()).toHaveLength(1);
});

it("放行、派送、签收、手动点已到手，也都收；信里只写买东西的订单号也对得上", async () => {
  for (const [i, end] of ["海关已放行", "上海浦东营业点 正在派送", "快件已签收"].entries()) {
    const no = `JD900000093${i}`;
    await parcel(no);
    await mail(40, { text: `运单号：${no}` });
    expect(await rows(), end).toHaveLength(1);
    await ingestTrackWebhook(db, { trackingNo: no, status: end.includes("签收") ? "已签收" : undefined, events: [{ time: ago(5).toISOString(), description: end }] });
    expect(await rows(), end).toEqual([]);
  }
  const p = await parcel("JD9000000935", "250-9300009-1000009");
  await mail(40, { text: "订单号：250-9300009-1000009" });
  expect(await rows()).toHaveLength(1);
  await completePackage(db, p.packageId, { actor: "demo" });
  expect(await rows()).toEqual([]); // 首页马上不列，核实项下次收拾时收
  expect(await settleNeeds(db)).toBe(1);
  expect(await settleNeeds(db)).toBe(0);
});

it("对不上包裹的、催税费的、一单几个包裹没都办好的，照旧等人点", async () => {
  await mail(40, { text: "运单号：JD9000000999" });
  await parcel("JD9000000941");
  await mail(39, { subject: "请缴纳包裹进口税费", text: "运单号：JD9000000941" });
  await track("JD9000000941", [20, "海关已放行"]);
  expect((await rows()).map((r) => r[0])).toEqual(["补缴税费", DOCS]);
  await db.delete(reviewItems);

  await parcel("JD9000000942");
  await parcel("JD9000000943");
  await mail(38, { text: "这次的包裹有 JD9000000942 和 JD9000000943。" });
  await track("JD9000000942", [20, "海关已放行"]);
  expect(await rows()).toHaveLength(1);
  await track("JD9000000943", [20, "海关已放行"]);
  expect(await rows()).toEqual([]);
});

it("转运商的信对上的是寄到仓库那个包裹：在仓库签收不算办好了", async () => {
  await parcel("JD9000000951");
  await mail(40, { subject: "请补充清关资料", text: "转运单号：ZY9000001051\n包裹 JD9000000951 已到仓。", sender: "MyUS <service@myus.com>" });
  await ingestTrackWebhook(db, { trackingNo: "JD9000000951", status: "已签收", events: [{ time: ago(5).toISOString(), description: "快件已签收" }] });
  expect(await rows()).toHaveLength(1);
});

it("轨迹写着在等证件：列一行，写哪家、单号、从哪天开始等；轨迹变了自己消失；没有「看信」的编号", async () => {
  const p = await parcel("JD9000000961");
  await track("JD9000000961", [60, WAIT], [50, "航班已起飞"], [40, "Additional information is required to process through customs"]);
  expect(await needsTodos(db)).toEqual([{ kind: "needs", title: DOCS, detail: `ECMS · 运单 JD9000000961 · 从 ${day(60)} 开始等`, thumb: null, orderId: p.orderId, packageId: p.packageId }]);
  await track("JD9000000961", [30, "身份信息已验证"]);
  expect(await rows()).toEqual([]);
  await track("JD9000000961", [20, "身份证信息审核未通过，请重新上传"]);
  expect(await rows()).toHaveLength(1);
  await track("JD9000000961", [10, "海关已放行"]);
  expect(await rows()).toEqual([]);
});

describe("轨迹写着要去申报、去缴税", () => {
  const TAX = "等待收件人缴税";
  const taxMail = (h: number, no: string) => mail(h, { subject: "请缴纳包裹进口税费", text: `运单号：${no}` });

  it("列一行，有「打开运单」没有「办好了」；税已缴、放行、退走了，自己消失", async () => {
    const no = "JD9000000962";
    const p = await parcel(no);
    await track(no, [60, "【上海市】邮件需申报，请前往办理后领取"]);
    expect(await needsTodos(db)).toEqual([{ kind: "needs", title: "办理清关申报", detail: `ECMS · 运单 ${no} · 从 ${day(60)} 开始等`, thumb: null, orderId: p.orderId, packageId: p.packageId }]);
    await track(no, [50, "请补缴税款后领取"]);
    expect(await rows()).toEqual([["补缴税费", `ECMS · 运单 ${no} · 从 ${day(50)} 开始等`]]);
    for (const [i, end] of ["税款已缴清", "海关已放行", "快件已退回寄件人"].entries()) {
      await track(no, [40 - i * 10, end]);
      expect(await rows(), end).toEqual([]);
      await track(no, [35 - i * 10, TAX]);
      expect(await rows(), end).toHaveLength(1);
    }
  });

  it("税没说谁去缴的也列，缴了、放行了自己消失", async () => {
    const no = "JD9000000977";
    await parcel(no);
    for (const [i, [wait, done]] of [["等待缴税", "税款已缴清"], ["税费未付", "海关已放行"], ["Awaiting tax payment", "正在派送"]].entries()) {
      await track(no, [60 - i * 10, wait!]);
      expect(await rows(), wait).toEqual([["补缴税费", `ECMS · 运单 ${no} · 从 ${day(60 - i * 10)} 开始等`]]);
      await track(no, [55 - i * 10, done!]);
      expect(await rows(), done).toEqual([]);
    }
  });

  it("申报没说谁去办的、税写明别人缴的，只亮灯，不列；已经到取件点的也不列", async () => {
    for (const [i, s] of ["邮件需申报", "申报有误，请联系处理", "税费未付，由承运商代缴"].entries()) {
      await parcel(`JD900000097${i + 3}`);
      await track(`JD900000097${i + 3}`, [60, s]);
    }
    const p = await parcel("JD9000000976");
    await track("JD9000000976", [60, TAX]);
    expect((await needsTodos(db)).map((t) => t.packageId)).toEqual([p.packageId]);
    await db.update(packages).set({ stage: "awaiting_pickup" }).where(eq(packages.id, p.packageId));
    expect(await rows()).toEqual([]);
  });

  it("信要证件、轨迹催税：并成一行，写明税是轨迹说的；点了「办好了」，税那一行还在", async () => {
    const no = "JD9000000982";
    const p = await parcel(no);
    await mail(50, { text: `运单号：${no}` });
    await track(no, [40, TAX]);
    const [row, ...others] = await needsTodos(db);
    expect(others).toEqual([]);
    expect(row).toMatchObject({ title: `${DOCS}、补缴税费`, detail: `没认出是哪家 · 运单 ${no} · 最近一封 ${day(50)} · 来过 1 封 · 轨迹写着还要补缴税费，从 ${day(40)} 开始等`, packageId: p.packageId, mail: { left: "补缴税费" } });
    await finishNeeds(db, row!.mail!.reviewIds, "demo");
    expect(await rows()).toEqual([["补缴税费", `ECMS · 运单 ${no} · 从 ${day(40)} 开始等`]]);
    await track(no, [30, "海关已放行"]);
    expect(await rows()).toEqual([]);
  });

  it("信和轨迹催的都是税：一行，点了「办好了」都不列；轨迹再催一次才列。放行了，信那一行照旧等人点", async () => {
    const no = "JD9000000983";
    await parcel(no);
    await taxMail(50, no);
    await track(no, [40, TAX]);
    const [row, ...others] = await needsTodos(db);
    expect(others).toEqual([]);
    expect(row).toMatchObject({ title: "补缴税费", detail: expect.stringContaining(`轨迹也写着在等，从 ${day(40)} 开始`) });
    expect(row!.mail!.left).toBeUndefined();
    await finishNeeds(db, row!.mail!.reviewIds, "demo");
    expect(await rows()).toEqual([]);
    await db.update(reviewItems).set({ resolvedAt: ago(30) });
    await track(no, [20, TAX]);
    expect((await rows()).map((r) => r[0])).toEqual(["补缴税费"]);

    await taxMail(15, no);
    await track(no, [10, "海关已放行"]);
    expect((await rows()).map((r) => r[0])).toEqual(["补缴税费"]);
  });

  it("信要的是税、轨迹等的是证件：在核实队列里收了信，证件那一行还在", async () => {
    const no = "JD9000000984";
    await parcel(no);
    await track(no, [50, WAIT]);
    await taxMail(40, no);
    await finishNeeds(db, (await items()).map((r) => r.id), "demo");
    expect((await rows()).map((r) => r[0])).toEqual([DOCS]);
  });

  it("一封信说了两个包裹，其中一个轨迹催税：还是一行，写明是哪个", async () => {
    await parcel("JD9000000985");
    const b = await parcel("JD9000000986");
    await mail(50, { text: "这次的包裹有 JD9000000985 和 JD9000000986。" });
    await track("JD9000000985", [45, WAIT]);
    await track("JD9000000986", [40, TAX]);
    const [row, ...others] = await needsTodos(db);
    expect(others).toEqual([]);
    expect(row).toMatchObject({ title: `${DOCS}、补缴税费`, packageId: b.packageId });
    expect(row!.detail).toMatch(new RegExp(`轨迹也写着在等，从 ${day(45)} 开始 · 运单 JD9000000986 轨迹写着还要补缴税费，从 ${day(40)} 开始等$`));
  });

  it("首页、核实队列、运单详情写的是同一句", async () => {
    const no = "JD9000000987";
    await parcel(no);
    await taxMail(50, no);
    await track(no, [40, TAX]);
    const queue = (await listReviewItems(db)).map((r) => r.needs?.text);
    const focus = detailFocus({ phase: "customs", quietSince: ago(40).getTime(), nowMs: T0, portStats: null, events: [{ at: ago(40).getTime(), summary: TAX }] })!;
    expect([(await rows())[0]![0], ...queue, focus.next.action === "needs" ? needsText(focus.next.needs) : ""]).toEqual(["补缴税费", "补缴税费", "补缴税费"]);
  });
});

it("只认现在这个单号的轨迹；一箱几个包裹同一个单号，只列一行", async () => {
  const p = await parcel("JD9000000971");
  await track("JD9000000971", [60, WAIT]);
  expect(await rows()).toHaveLength(1);
  await addFollowupLeg(db, p.packageId, { carrier: "SF", trackingNo: "SF9000000000971" });
  expect(await rows()).toEqual([]);

  await parcel("JD9000000972");
  await parcel("JD9000000972");
  await track("JD9000000972", [60, WAIT]);
  expect(await rows()).toHaveLength(1);
});

it("同一个包裹又有信又有轨迹，只列一行；点了「办好了」就不再列，快递再催一次才列", async () => {
  await parcel("JD9000000981");
  await mail(50, { text: "运单号：JD9000000981" });
  await mail(45, { subject: "请缴纳包裹进口税费", text: "运单号：JD9000000981" });
  await track("JD9000000981", [48, WAIT]);
  const [row, ...more] = await needsTodos(db);
  expect(more).toEqual([]);
  expect(row).toMatchObject({ title: `${DOCS}、补缴税费`, detail: `没认出是哪家 · 运单 JD9000000981 · 最近一封 ${day(45)} · 来过 2 封 · 轨迹也写着在等，从 ${day(48)} 开始` });
  expect(await finishNeeds(db, row!.mail!.reviewIds, "demo")).toMatchObject({ ok: true, done: 2 });
  expect(await rows()).toEqual([]);
  // 点了之后快递又催：时间比点的那一刻晚
  await db.update(reviewItems).set({ resolvedAt: ago(20) });
  await track("JD9000000981", [10, "等待收件人上传身份证"]);
  expect(await rows()).toHaveLength(1);
});
