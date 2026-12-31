/**
 * 邮件里写了实付、订单还空着的金额：自动补上，拿不准的留给人点。
 *
 * - 订单确认信列的是整单，优先用它；几封说得不一样就不补。
 * - 只有发货信时，信里的件数要够整单、订单也只有一个包裹，才当整单；几封各写一部分的不补。
 * - 币种要和站点对得上；转运商、快递公司的信不看（里面是运费、税费）。
 * - 只填空的：手动锁定的、取消的、点过「不用改」的、同一个单号有两单的都不动。
 * - 同一个订单的另一张已经记了金额的，整单的数不填给这一张；知道整单多少时，减去另外几张的，当线索列出来。
 * - 拆开记的，信里的包裹记在另一张上的，不算这一张的。
 *
 * 读过的信在 source_records.process_result.amountFor 留记号：这封信给哪些订单号写了钱（没有就是空数组）。
 * 记的是单号不是订单，订单后来才建也对得上。
 */
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { AMAZON_SITES, siteFromPlatform } from "../../../shared/domain/amazonSite.ts";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { mailBody } from "../../../shared/domain/mailBody.ts";
import { isOrderConfirmation, isReturnMail, parcelMarks, type MailRead } from "../../../shared/domain/mailItems.ts";
import { readMailMoney, type MoneyHint, type MoneyReading, type ParsedMoney } from "../../../shared/domain/money.ts";
import { readNeedsAction } from "../../../shared/domain/needsAction.ts";
import { listedOrderNos, orderNoKey, wholeOrderNo } from "../../../shared/domain/orderNo.ts";
import { isSameOrder } from "../../../shared/domain/sameOrder.ts";
import { shopParcelIn } from "../../../shared/domain/shopParcel.ts";
import { foldRepeats } from "../../../shared/domain/stock.ts";
import { extractMail } from "../../../src/domain/extract.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orderItems, orderPackages, orders, packages, sourceRecords } from "../../db/schema.ts";
import { detectForwarder } from "../forwarding.ts";
import { withBoxes } from "../orders/boxes.ts";
import { amountOwners, mergedInto, type MergedInto } from "../orders/mergedInto.ts";
import type { MoneyMove } from "../orders/touched.ts";
import { splitOrders } from "../orders/splitOrders.ts";
import { asFieldLocks } from "../orders/writes.ts";
import { markMails, restAfter } from "./marks.ts";
import { isTrustedSender } from "./senders.ts";

/** 「按邮件核对」里点过「不用改」 */
export const MAIL_KEEP = "order.mail_keep";

const amountFor = sql<string[] | null>`${sourceRecords.processResult}->'amountFor'`;
const linkedOrder = sql<string | null>`${sourceRecords.processResult}->>'orderId'`;

type Read = MoneyReading & { mailId: string; /** 订单号（统一写法）；信里没写是空的 */ key: string; confirmed: boolean; pieces: number; trackingNo: string | null; shopParcel: string | null };
const columns = { id: sourceRecords.id, subject: sourceRecords.subject, from: sourceRecords.sender, linkHosts: sourceRecords.linkHosts, bodyText: sourceRecords.rawText };
type Mail = { id: string; subject: string | null; from: string | null; linkHosts: string | null; bodyText: string | null };

/** 一封存下的信读出来的东西：商品（按邮件核对用）和实付（补价格用），一次读好。 */
export type StoredMail = MailRead & { from: string | null; /** 哪家快递；没写是空的 */ carrier: string | null; /** 订单号（统一写法）；没写是空的 */ orderKey: string; /** 确认信里自成一行的订单号（统一写法）：一次结账拆成几单的，一封信列几个 */ orderKeys: string[]; money: Read[] };

function readMail(m: Mail): StoredMail {
  const e = extractMail(m, true);
  const amazon = Boolean(e.merchant?.startsWith("amazon"));
  const about = { confirmed: isOrderConfirmation(m.subject), trackingNo: e.trackingNo ?? null, shopParcel: amazon ? shopParcelIn(m.bodyText, e.orderNo) : null };
  const items = e.items ?? [];
  // 转运商的信里是运费。没写订单号的信只认亚马逊的：快递公司的信里也有「Total」，那是税费
  const paidMail = !detectForwarder(`${m.from ?? ""}\n${m.subject ?? ""}`) && e.merchant !== "buyship" && (amazon || Boolean(e.orderNo));
  const pieces = items.reduce((n, l) => n + l.quantity, 0);
  const body = mailBody(m.bodyText, 20_000);
  const read = paidMail ? [...readMailMoney({ subject: m.subject, body })] : [];
  // 催补税、补资料的信里，合计是税费
  const money = read.length && !amazon && readNeedsAction({ subject: m.subject, body: m.bodyText, sender: m.from }) ? [] : read;
  return { ...about, returned: isReturnMail(m.subject), from: m.from, carrier: e.carrier ?? null, orderKey: orderNoKey(e.orderNo), orderKeys: about.confirmed ? listedOrderNos(body).map(orderNoKey) : [], items, money: money.flatMap(([no, r]) => (r.paid || r.maybe.length ? [{ ...about, ...r, mailId: m.id, pieces, key: orderNoKey(no || e.orderNo) }] : [])) };
}

/** 邮件正文存下后不变，读过一次就记住。按信的 id 记，事务里也不用重读。 */
const known = new Map<string, StoredMail>();

/** 读这几封信；没读过的分批读，读几封就让别的请求先走。 */
export async function storedMails(db: AppDb, ids: string[]): Promise<Map<string, StoredMail>> {
  const fresh = ids.filter((id) => !known.has(id));
  let n = 0;
  for (let i = 0; i < fresh.length; i += 100) {
    for (const m of await db.select(columns).from(sourceRecords).where(inArray(sourceRecords.id, fresh.slice(i, i + 100)))) {
      if (!known.has(m.id)) known.set(m.id, readMail(m));
      await restAfter(++n);
    }
  }
  return new Map(ids.flatMap((id) => (known.has(id) ? [[id, known.get(id)!]] : [])));
}

/** 信里写的实付。不在可信发件人名单里的不算；名单随时会改，所以每次现查。 */
async function readMails(db: AppDb, ids: string[]): Promise<Read[]> {
  return [...(await storedMails(db, ids)).values()].flatMap((m) => (m.money.length && isTrustedSender(m.from) ? m.money : []));
}

export type AmountVerdict = {
  /** 拿得准的整单实付 */
  paid: (ParsedMoney & { mailId: string; confirmed: boolean }) | null;
  /** 拿不准的，给人看着点 */
  maybe: MoneyHint[];
  /** 没有确认信、分几箱发的：每箱多少。加起来的数在 maybe 里 */
  parcels?: number[];
};
type OrderRow = { id: string; orderNo: string | null; platform: string; currency: string | null };

const same = (a: ParsedMoney, b: ParsedMoney) => a.amount === b.amount && a.currency === b.currency;
const distinct = <T extends ParsedMoney>(list: T[]) => list.filter((a, i) => list.findIndex((b) => same(a, b)) === i);

/** 每个包裹一个数；有一封看不出是哪个包裹、或同一个包裹的几封写的不一样，就分不出来，返回空的。 */
function byParcel(paid: ({ r: Read } & ParsedMoney)[]): ParsedMoney[] {
  const own = new Map<string, ParsedMoney>();
  const marks = parcelMarks(paid.map((p) => p.r));
  for (const [i, p] of paid.entries()) {
    const had = own.get(marks[i]!);
    if (!marks[i] || (had && !same(had, p))) return [];
    own.set(marks[i]!, p);
  }
  return [...own.values()];
}

function judge(o: OrderRow, size: { pieces: number; packages: number }, reads: Read[], paidElsewhere: boolean): AmountVerdict {
  const site = siteFromPlatform(o.platform);
  // 别的店只写「¥」看不出是人民币还是日元，按登记的币种猜，但不自动填
  const money = (r: Read, m: ParsedMoney): ParsedMoney => ({ amount: m.amount, currency: !site && r.loose && o.currency ? o.currency : m.currency });
  const fits = (r: Read) => (site ? r.paid!.currency === AMAZON_SITES[site].currency : !r.loose && (!o.currency || o.currency === r.paid!.currency));
  // 有确认信就只看确认信：它写得含糊（比如用了礼品卡）时，发货信里的合计也不能当真
  const confirmed = reads.some((r) => r.confirmed);
  const from = confirmed ? reads.filter((r) => r.confirmed) : reads;
  const paid = from.filter((r) => r.paid).map((r) => ({ r, ...money(r, r.paid!) }));
  // 包裹各不相同的几封发货信，各写一部分：加起来才是整单，单独哪个都不是（两个包裹一样贵也别当成一个）
  const parcels = confirmed ? [] : byParcel(paid);
  if (paidElsewhere && (confirmed || parcels.length > 1)) return { paid: null, maybe: [] };
  if (parcels.length > 1) {
    if (parcels.some((p) => p.currency !== parcels[0]!.currency)) return { paid: null, maybe: [] };
    const sum = Math.round(parcels.reduce((n, p) => n + p.amount, 0) * 100) / 100;
    return { paid: null, maybe: [{ amount: sum, currency: parcels[0]!.currency, what: `${parcels.length} 封发货信加起来` }], parcels: parcels.map((p) => p.amount) };
  }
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
  // 几封发货信写的不一样，又看不出是不是同一个包裹：不猜
  if (first) return { paid: null, maybe: [] };
  return { paid: null, maybe: distinct(from.flatMap((r) => r.maybe.map((m) => ({ ...m, ...money(r, m) })))).slice(0, 3) };
}

type Part = { amount: string | null; currency: string | null };
/** 一张空着、同一个订单另外几张都记了金额：确认信写的整单减去它们。还有别的也空着、币种不一样的，算不出来。 */
function remainder(o: OrderRow, whole: Read[], others: readonly Part[]): MoneyHint[] {
  const { paid } = judge(o, { pieces: 0, packages: 0 }, whole.filter((r) => r.confirmed), false);
  if (!paid || others.some((x) => x.amount == null || x.currency !== paid.currency)) return [];
  const cents = (v: number | string) => Math.round(Number(v) * 100);
  const rest = others.reduce((n, x) => n + cents(x.amount!), 0);
  const left = cents(paid.amount) - rest;
  return left > 0 ? [{ amount: left / 100, currency: paid.currency, what: `整单 ${paid.amount} 减去另${others.length > 1 ? "外几" : "一"}张的 ${rest / 100}` }] : [];
}

/**
 * 这几单在邮件里写的实付。同一个单号有几单时不知道是哪单的，只给线索。
 * `pieces`：有的单件数记错了、正要改，按改好以后的件数看。
 */
export async function mailAmounts(db: AppDb, list: OrderRow[], pieces: ReadonlyMap<string, number> = new Map()): Promise<Map<string, AmountVerdict>> {
  const out = new Map<string, AmountVerdict>();
  if (!list.length) return out;
  const keyOf = new Map(list.map((o) => [o.id, orderNoKey(o.orderNo)]));
  // 「号-2」这样的，确认信写的是整号
  const wholeOf = new Map(list.map((o) => [o.id, orderNoKey(wholeOrderNo(o.orderNo)) || keyOf.get(o.id)!]));
  const keys = [...new Set([...keyOf.values(), ...wholeOf.values()])].filter(Boolean);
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
    db.select({ id: orderItems.id, orderId: orderItems.orderId, name: orderItems.name, quantity: orderItems.quantity, unitPrice: orderItems.unitPrice, sku: orderItems.sku, cancelled: orderItems.cancelled, raw: orderItems.raw }).from(orderItems).where(inArray(orderItems.orderId, ids)).then((l) => withBoxes(db, l)),
    db.select({ orderId: orderPackages.orderId, stage: packages.stage }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(inArray(orderPackages.orderId, ids)),
    db.select({ id: orders.id, orderNo: orders.orderNo, platform: orders.platform, accountKey: orders.accountKey, amount: orders.amount, currency: orders.currency, gone: sql<boolean>`${orders.status} ~* '取消|cancel'` }).from(orders).where(isNotNull(orders.orderNo)),
  ]);
  // 先按订单分好：几千单时逐单去整张表里找很慢
  const [byKey, byOrder] = [groupMap(reads, (r) => r.key), groupMap(reads, (r) => orderOf.get(r.mailId))];
  const [itemsOf, boxesOf] = [groupMap(items, (i) => i.orderId), groupMap(boxes, (b) => b.orderId)];
  const sameNo = groupMap(numbers, (x) => orderNoKey(x.orderNo));
  const split = await splitOrders(db, ids, numbers);
  for (const o of list) {
    const key = keyOf.get(o.id)!;
    // 信里或订单上没有单号的，才按当时并进哪一单来认
    const linked = byOrder.get(o.id) ?? [];
    const all = key ? [...(byKey.get(key) ?? []), ...linked.filter((r) => !r.key)] : linked;
    const own = all.some((r) => r.confirmed) ? all : all.filter((r) => !split.holds(o.id, r.trackingNo));
    const shared = sameNo.get(key) ?? [];
    const parts = split.parts(o.id);
    const others: Part[] = [...parts, ...(key ? shared.filter((x) => x.id !== o.id && !x.gone && !parts.some((p) => p.id === x.id) && isSameOrder(o, x)) : [])];
    const paidElsewhere = others.some((x) => x.amount != null);
    const left = paidElsewhere ? remainder(o, byKey.get(wholeOf.get(o.id)!) ?? [], others) : [];
    if (left.length) out.set(o.id, { paid: null, maybe: left });
    if (left.length || !own.length) continue;
    const size = {
      pieces: pieces.get(o.id) ?? foldRepeats((itemsOf.get(o.id) ?? []).filter((i) => !i.cancelled)).reduce((n, i) => n + i.quantity, 0),
      packages: (boxesOf.get(o.id) ?? []).filter((b) => b.stage !== "cancelled").length,
    };
    const v = judge(o, size, own, paidElsewhere);
    out.set(o.id, v.paid && shared.length > 1 ? { paid: null, maybe: [{ amount: v.paid.amount, currency: v.paid.currency, what: "合计；看板里有两单是这个单号" }] } : v);
  }
  return out;
}

/** 点过「不用改」、金额不能动的单；金额照的是并进来的那张时，那张点过的也算。给了 `ids` 就只看这几张有没有并着别的单。 */
export async function keptOrders(db: AppDb, ids?: string[]): Promise<Set<string>> {
  const said = new Set((await db.select({ id: auditLogs.objectId }).from(auditLogs).where(and(eq(auditLogs.objectType, "order"), eq(auditLogs.action, MAIL_KEEP)))).map((l) => l.id!));
  const merged = said.size ? await mergedInto(db, ids) : new Map<string, MergedInto>();
  if (!merged.size) return said;
  const blank = new Set((await db.select({ id: orders.id }).from(orders).where(and(inArray(orders.id, [...merged.keys()]), isNull(orders.amount)))).map((o) => o.id));
  return new Set([...said, ...[...merged].flatMap(([id, m]) => (amountOwners(m, blank.has(id)).some((x) => said.has(x)) ? [id] : []))]);
}

/** 还空着、可以自动补的单 */
const emptyOrders = async (db: AppDb) =>
  (await db.select({ id: orders.id, orderNo: orders.orderNo, platform: orders.platform, currency: orders.currency, status: orders.status, locks: orders.fieldLocks, v: orders.rowVersion }).from(orders).where(isNull(orders.amount)))
    .filter((o) => !/取消|cancel/i.test(o.status) && !asFieldLocks(o.locks).amount?.locked);

/** 空着的金额补上；给了 `mails` 就只看这几封信说到的单。 */
async function fill(db: AppDb, mails?: Read[], now = new Date()): Promise<number> {
  let empty = await emptyOrders(db);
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
    await restAfter(++filled);
    await db.insert(auditLogs).values({
      actor: "mail_job", action: "order.mail_amount", objectType: "order", objectId: o.id,
      summary: `从${paid.confirmed ? "订单确认信" : "发货信"}补上采购金额 ${paid.amount} ${paid.currency}`,
      diff: { amount: String(paid.amount), currency: paid.currency, sourceRecordId: paid.mailId, money: { was: { amount: null, currency: o.currency }, now: { amount: String(paid.amount), currency: paid.currency } } satisfies MoneyMove },
    });
  }
  return filled;
}

async function mark(db: AppDb, ids: string[], reads: Read[]) {
  const keys = new Map(ids.map((id) => [id, new Set<string>()]));
  for (const r of reads) keys.get(r.mailId)?.add(r.key);
  await markMails(db, new Map([...keys].map(([id, k]) => [id, { amountFor: [...k] }])));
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
  // 要用到的旧信先在事务外读好：在事务里读，别的查询都得等着
  await mailAmounts(db, await emptyOrders(db));
  return db.transaction(async (raw) => {
    const tx = raw as unknown as AppDb;
    await mark(tx, todo, reads);
    return { read: todo.length, filled: await fill(tx) };
  });
}
