/**
 * 邮件里写了实付、订单还空着的金额：自动补上，拿不准的留给人点。
 *
 * - 订单确认信列的是整单，优先用它；几封说得不一样就不补。
 * - 只有发货信时，信里的件数要够整单、订单也只有一个包裹，才当整单；几封各写一部分的不补。
 * - 币种要和站点对得上；转运商、快递公司的信不看（里面是运费、税费）。
 * - 只填空的：手动锁定的、取消的、点过「不用改」的、同一个单号有两单的都不动。
 *
 * 读过的信在 source_records.process_result.amountFor 留记号：这封信给哪些订单号写了钱（没有就是空数组）。
 * 记的是单号不是订单，订单后来才建也对得上。
 */
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { AMAZON_SITES, siteFromPlatform } from "../../../shared/domain/amazonSite.ts";
import { isOrderConfirmation } from "../../../shared/domain/mailItems.ts";
import { readMailMoney, type MoneyHint, type MoneyReading, type ParsedMoney } from "../../../shared/domain/money.ts";
import { orderNoKey } from "../../../shared/domain/orderNo.ts";
import { extractMail } from "../../../src/domain/extract.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orderItems, orderPackages, orders, packages, sourceRecords } from "../../db/schema.ts";
import { detectForwarder } from "../forwarding.ts";
import { asFieldLocks } from "../orders/writes.ts";
import { isTrustedSender } from "./senders.ts";

/** 「按邮件核对」里点过「不用改」 */
export const MAIL_KEEP = "order.mail_keep";

const amountFor = sql<string[] | null>`${sourceRecords.processResult}->'amountFor'`;
const linkedOrder = sql<string | null>`${sourceRecords.processResult}->>'orderId'`;

type Read = MoneyReading & { mailId: string; /** 订单号（统一写法）；信里没写是空的 */ key: string; confirmed: boolean; pieces: number; trackingNo: string | null };
const columns = { id: sourceRecords.id, subject: sourceRecords.subject, from: sourceRecords.sender, linkHosts: sourceRecords.linkHosts, bodyText: sourceRecords.rawText };
type Mail = { id: string; subject: string | null; from: string | null; linkHosts: string | null; bodyText: string | null };

function readMail(m: Mail): Read[] {
  if (!isTrustedSender(m.from) || detectForwarder(`${m.from ?? ""}\n${m.subject ?? ""}`)) return [];
  const e = extractMail(m);
  const amazon = Boolean(e.merchant?.startsWith("amazon"));
  // 没写订单号的信只认亚马逊的：快递公司的信里也有「Total」，那是税费
  if (e.merchant === "buyship" || (!amazon && !e.orderNo)) return [];
  const money = readMailMoney({ subject: m.subject, body: String(m.bodyText ?? "").slice(0, 20_000) });
  const about = { mailId: m.id, confirmed: isOrderConfirmation(m.subject), pieces: (e.items ?? []).reduce((n, l) => n + l.quantity, 0), trackingNo: e.trackingNo ?? null };
  return [...money].flatMap(([no, r]) => (r.paid || r.maybe.length ? [{ ...about, ...r, key: orderNoKey(no || e.orderNo) }] : []));
}

/** 邮件正文存下后不变，读过一次就记住。 */
const known = new WeakMap<object, Map<string, Read[]>>();

async function readMails(db: AppDb, ids: string[]): Promise<Read[]> {
  let memo = known.get(db);
  if (!memo) known.set(db, (memo = new Map()));
  const fresh = ids.filter((id) => !memo.has(id));
  for (let i = 0; i < fresh.length; i += 200) {
    for (const m of await db.select(columns).from(sourceRecords).where(inArray(sourceRecords.id, fresh.slice(i, i + 200)))) memo.set(m.id, readMail(m));
    // 让一让：启动时别的请求也在等
    await new Promise((r) => setImmediate(r));
  }
  return ids.flatMap((id) => memo.get(id) ?? []);
}

export type AmountVerdict = {
  /** 拿得准的整单实付 */
  paid: (ParsedMoney & { mailId: string; confirmed: boolean }) | null;
  /** 拿不准的，给人看着点 */
  maybe: MoneyHint[];
};
type OrderRow = { id: string; orderNo: string | null; platform: string; currency: string | null };

const same = (a: ParsedMoney, b: ParsedMoney) => a.amount === b.amount && a.currency === b.currency;
const distinct = <T extends ParsedMoney>(list: T[]) => list.filter((a, i) => list.findIndex((b) => same(a, b)) === i);

function judge(o: OrderRow, size: { pieces: number; packages: number }, reads: Read[]): AmountVerdict {
  const site = siteFromPlatform(o.platform);
  // 别的店只写「¥」看不出是人民币还是日元，按登记的币种猜，但不自动填
  const money = (r: Read, m: ParsedMoney): ParsedMoney => ({ amount: m.amount, currency: !site && r.loose && o.currency ? o.currency : m.currency });
  const fits = (r: Read) => (site ? r.paid!.currency === AMAZON_SITES[site].currency : !r.loose && (!o.currency || o.currency === r.paid!.currency));
  // 有确认信就只看确认信：它写得含糊（比如用了礼品卡）时，发货信里的合计也不能当真
  const confirmed = reads.some((r) => r.confirmed);
  const from = confirmed ? reads.filter((r) => r.confirmed) : reads;
  const paid = from.filter((r) => r.paid).map((r) => ({ r, ...money(r, r.paid!) }));
  const totals = distinct(paid);
  const [first] = totals;
  const guess = (what: string) => totals.map((t) => ({ amount: t.amount, currency: t.currency, what }));
  if (first && totals.length === 1) {
    const { r } = first;
    const pieces = Math.max(...paid.map((p) => p.r.pieces));
    const whole = r.confirmed || (size.packages <= 1 && (size.pieces <= 1 || pieces >= size.pieces));
    if (whole && fits(r)) return { paid: { amount: first.amount, currency: first.currency, mailId: r.mailId, confirmed: r.confirmed }, maybe: [] };
    return { paid: null, maybe: guess(whole ? "合计" : "发货信里的合计，可能只是一部分") };
  }
  if (first && confirmed) return { paid: null, maybe: guess("几封确认信写的不一样").slice(0, 3) };
  if (first) {
    // 几封发货信各写一部分：单号各不相同才能加起来，单独哪个都不是整单
    const nos = new Set(paid.map((p) => p.r.trackingNo));
    if (nos.has(null) || nos.size !== paid.length || paid.some((p) => p.currency !== first.currency)) return { paid: null, maybe: [] };
    const sum = Math.round(paid.reduce((n, p) => n + p.amount, 0) * 100) / 100;
    return { paid: null, maybe: [{ amount: sum, currency: first.currency, what: `${paid.length} 封发货信加起来` }] };
  }
  return { paid: null, maybe: distinct(from.flatMap((r) => r.maybe.map((m) => ({ ...m, ...money(r, m) })))).slice(0, 3) };
}

/** 这几单在邮件里写的实付。同一个单号有几单时不知道是哪单的，只给线索。 */
export async function mailAmounts(db: AppDb, list: OrderRow[]): Promise<Map<string, AmountVerdict>> {
  const out = new Map<string, AmountVerdict>();
  if (!list.length) return out;
  const keyOf = new Map(list.map((o) => [o.id, orderNoKey(o.orderNo)]));
  const keys = [...new Set(keyOf.values())].filter(Boolean);
  const mails = await db
    .select({ id: sourceRecords.id, orderId: linkedOrder })
    .from(sourceRecords)
    .where(and(isNotNull(sourceRecords.rawText), or(inArray(linkedOrder, list.map((o) => o.id)), keys.length ? sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${amountFor}) k WHERE k IN ${keys})` : undefined)))
    .orderBy(asc(sourceRecords.receivedAt), asc(sourceRecords.id));
  if (!mails.length) return out;
  const reads = await readMails(db, mails.map((m) => m.id));
  if (!reads.length) return out;
  const orderOf = new Map(mails.map((m) => [m.id, m.orderId]));
  const ids = list.map((o) => o.id);
  const [items, boxes, numbers] = await Promise.all([
    db.select({ orderId: orderItems.orderId, quantity: orderItems.quantity, cancelled: orderItems.cancelled }).from(orderItems).where(inArray(orderItems.orderId, ids)),
    db.select({ orderId: orderPackages.orderId, stage: packages.stage }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(inArray(orderPackages.orderId, ids)),
    db.select({ no: orders.orderNo }).from(orders).where(isNotNull(orders.orderNo)),
  ]);
  const shared = new Map<string, number>();
  for (const { no } of numbers) shared.set(orderNoKey(no), (shared.get(orderNoKey(no)) ?? 0) + 1);
  for (const o of list) {
    const key = keyOf.get(o.id)!;
    // 信里或订单上没有单号的，才按当时并进哪一单来认
    const own = reads.filter((r) => (key && r.key ? r.key === key : orderOf.get(r.mailId) === o.id));
    if (!own.length) continue;
    const size = {
      pieces: items.filter((i) => i.orderId === o.id && !i.cancelled).reduce((n, i) => n + i.quantity, 0),
      packages: boxes.filter((b) => b.orderId === o.id && b.stage !== "cancelled").length,
    };
    const v = judge(o, size, own);
    out.set(o.id, v.paid && (shared.get(key) ?? 0) > 1 ? { paid: null, maybe: [{ amount: v.paid.amount, currency: v.paid.currency, what: "合计；看板里有两单是这个单号" }] } : v);
  }
  return out;
}

/** 点过「不用改」的单。 */
export async function keptOrders(db: AppDb): Promise<Set<string | null>> {
  return new Set((await db.select({ id: auditLogs.objectId }).from(auditLogs).where(and(eq(auditLogs.objectType, "order"), eq(auditLogs.action, MAIL_KEEP)))).map((l) => l.id));
}

/** 空着的金额补上；给了 `mails` 就只看这几封信说到的单。 */
async function fill(db: AppDb, mails?: Read[], now = new Date()): Promise<number> {
  let empty = (await db.select({ id: orders.id, orderNo: orders.orderNo, platform: orders.platform, currency: orders.currency, status: orders.status, locks: orders.fieldLocks, v: orders.rowVersion }).from(orders).where(isNull(orders.amount)))
    .filter((o) => !/取消|cancel/i.test(o.status) && !asFieldLocks(o.locks).amount?.locked);
  if (mails && empty.length) {
    const keys = new Set(mails.map((r) => r.key));
    const links = new Set((await db.select({ id: linkedOrder }).from(sourceRecords).where(inArray(sourceRecords.id, mails.map((r) => r.mailId)))).map((r) => r.id));
    empty = empty.filter((o) => keys.has(orderNoKey(o.orderNo)) || links.has(o.id));
  }
  if (!empty.length) return 0;
  const [verdicts, kept] = await Promise.all([mailAmounts(db, empty), keptOrders(db)]);
  let filled = 0;
  for (const o of empty) {
    const paid = verdicts.get(o.id)?.paid;
    if (!paid || kept.has(o.id) || (asFieldLocks(o.locks).currency?.locked && o.currency !== paid.currency)) continue;
    // 折人民币按下单那天的汇率现算（见 orders/fillAmounts.ts），这里只写原币
    const done = await db
      .update(orders)
      .set({ amount: String(paid.amount), currency: paid.currency, rowVersion: o.v + 1, updatedAt: now })
      .where(and(eq(orders.id, o.id), isNull(orders.amount)))
      .returning({ id: orders.id });
    if (!done.length) continue;
    filled++;
    await db.insert(auditLogs).values({
      actor: "mail_job", action: "order.mail_amount", objectType: "order", objectId: o.id,
      summary: `从${paid.confirmed ? "订单确认信" : "发货信"}补上采购金额 ${paid.amount} ${paid.currency}`,
      diff: { amount: String(paid.amount), currency: paid.currency, sourceRecordId: paid.mailId },
    });
  }
  return filled;
}

async function mark(db: AppDb, ids: string[], reads: Read[]) {
  for (const id of ids) {
    const keys = [...new Set(reads.filter((r) => r.mailId === id).map((r) => r.key))];
    await db.update(sourceRecords).set({ processResult: sql`coalesce(${sourceRecords.processResult}, '{}'::jsonb) || ${JSON.stringify({ amountFor: keys })}::jsonb` }).where(eq(sourceRecords.id, id));
  }
}

/** 刚处理完的一封信：读金额、留记号，空着的补上。和处理这封信在同一个事务里。 */
export async function fillFromMail(tx: AppDb, mailId: string): Promise<number> {
  const reads = await readMails(tx, [mailId]);
  await mark(tx, [mailId], reads);
  return reads.length ? fill(tx, reads) : 0;
}

const running = new WeakMap<object, Promise<{ read: number; filled: number }>>();

/**
 * 以前处理过、还没读过金额的信补读一遍（每封只读一次），再把还空着的金额补上；不联网。
 * 启动和每日同步都会叫它，同时叫只跑一次。
 */
export function backfillMailAmounts(db: AppDb): Promise<{ read: number; filled: number }> {
  const now = running.get(db);
  if (now) return now;
  const run = backfill(db).finally(() => running.delete(db));
  running.set(db, run);
  return run;
}

async function backfill(db: AppDb) {
  const todo = (await db.select({ id: sourceRecords.id }).from(sourceRecords).where(and(eq(sourceRecords.processStatus, "processed"), isNotNull(sourceRecords.rawText), isNull(amountFor)))).map((r) => r.id);
  const reads = await readMails(db, todo);
  return db.transaction(async (raw) => {
    const tx = raw as unknown as AppDb;
    await mark(tx, todo, reads);
    return { read: todo.length, filled: await fill(tx) };
  });
}
