/**
 * v3.1 按邮件核对：订单记的件数、商品、金额和邮件里写的对不上时列出来，人点了才改。
 * 旧版本把网址里的「x7」当过件数，一单多件的只记了第一件，日亚中文邮件的「总价」没读到。
 *
 * - 件数、少记的商品：只查收邮件自动建的单；手动录入的件数以人填的为准。合并过的单，看件数照的是哪张。
 *   同名的几行是以前重复识别出来的（foldRepeats），当一行看，改就一起改；分开买的，加起来比（countLines）。
 *   加起来比信里写的整单还多的，不知道该减哪行：只叫人看一眼（looks），不能点「改」。
 * - 金额空着的：拿得准的平时已经自动补了（mailIngest/amounts.ts），这里是剩下的。
 * - 金额少记的：邮件自动建的单，以前只记了商品价、漏了税和运费。没人碰过金额、登记的正好等于
 *   确认信里单价乘件数的合计（或者漏记了几样、正好等于记下的那几样的合计），而信里写的实付更高，才列。人填的和信里不一样，不提示。
 * - 没有确认信、分几箱发的：金额是从信里来的、只记了其中几箱的合计，列出加起来的数。
 * - 点过「不用改」的单不再列。同一个订单号分开留着几张单的也不列：信里写的是整单，不知道哪件是哪张的。
 */
import { and, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { MailFix, MailFixLine, MailFixLook } from "../../../shared/contracts/stock.ts";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { countFix, countLines } from "../../../shared/domain/mailCounts.ts";
import { orderLinesFromMails, type MailRead, type OrderLine } from "../../../shared/domain/mailItems.ts";
import { orderNoKey } from "../../../shared/domain/orderNo.ts";
import { isSplitOnPurpose, sameOrderKey } from "../../../shared/domain/sameOrder.ts";
import { foldRepeats, type Folded, type RepeatRow } from "../../../shared/domain/stock.ts";
import { preferFullerProductName } from "../../../src/domain/extract.ts";
import type { AppDb } from "../../db/client.ts";
import { jsonRows } from "../../db/jsonRows.ts";
import { keep } from "../../db/keep.ts";
import { auditLogs, orderItems, orders, reviewItems, sourceRecords } from "../../db/schema.ts";
import { currentActor } from "../../identity.ts";
import { fail, type Done, type StockFail } from "../actionResult.ts";
import { MAIL_KEEP as KEEP, mailAmounts, storedMails, type StoredMail } from "../mailIngest/amounts.ts";
import { isTrustedSender } from "../mailIngest/senders.ts";
import { orderRows } from "../stock/rows.ts";
import { withBoxes } from "./boxes.ts";
import { idsAfter } from "./itemIds.ts";
import { refreshOrderStatus } from "./lifecycle.ts";
import { packFromMails } from "./mailParcels.ts";
import { alone, amountOwners, mergedInto } from "./mergedInto.ts";
import { splitOrders } from "./splitOrders.ts";
import { amountByHand, amountTouched, type MoneyMove } from "./touched.ts";
import { asFieldLocks } from "./writes.ts";

/** 按邮件核对看的表。多读了一张就要加进来。 */
export const MAIL_CHECK_TABLES = ["orders", "order_items", "order_packages", "order_item_allocations", "packages", "package_legs", "source_records", "review_items", "audit_logs"];

export const mailFixes = (db: AppDb): Promise<MailFix[]> => keep(db, "mail_fixes", MAIL_CHECK_TABLES, () => findFixes(db), process.env.MAIL_TRUSTED_SENDERS);

type Head = { id: string; orderNo: string | null; platform: string; accountKey: string | null };
/** 「不是重复的」记在这里（orders/duplicates.ts） */
const SEPARATE = "order.not_duplicate";

/** 同一个订单号、说过要分开留着的几张单。确认信列的是整单，拿来改其中一张会改错，这些都不核对。 */
async function keptApart(db: AppDb, heads: readonly Head[]): Promise<Set<string>> {
  const groups = [...groupMap(heads, sameOrderKey)].flatMap(([key, list]) => (key && list.length > 1 ? [list] : []));
  if (!groups.length) return new Set();
  const said = (await db.select({ diff: auditLogs.diff }).from(auditLogs).where(eq(auditLogs.action, SEPARATE))).map((r) => new Set((r.diff as { orderIds?: string[] } | null)?.orderIds ?? []));
  const apart = groups.filter((list) => list.some((o) => isSplitOnPurpose(o.accountKey)) || said.some((ids) => list.every((o) => ids.has(o.id))));
  return new Set(apart.flat().map((o) => o.id));
}

/**
 * 每单收到过的信：处理时并进这一单的；还有没并进哪一单、但写的订单号正好是这一单的（来的时候同号有两张单，后来合并了）。
 * 按订单号认的，发件人要可信，看板里也只能有一张单是这个号。核实队列里点过「忽略」的不算。
 */
async function readMails(db: AppDb, orderIds: string[], heads: readonly Head[]): Promise<Map<string, StoredMail[]>> {
  const linked = sql<string | null>`${sourceRecords.processResult}->>'orderId'`;
  const loose = and(sql`${linked} IS NULL`, eq(sourceRecords.processStatus, "processed"), sql`${sourceRecords.processResult}->>'action' IN ('order_known', 'review_enqueued')`);
  const [links, ignored] = await Promise.all([
    db.select({ id: sourceRecords.id, orderId: linked }).from(sourceRecords).where(and(isNotNull(sourceRecords.rawText), or(inArray(linked, orderIds), loose))).orderBy(sourceRecords.receivedAt, sourceRecords.id),
    db.select({ id: reviewItems.sourceRecordId }).from(reviewItems).where(eq(reviewItems.status, "ignored")),
  ]);
  const skip = new Set(ignored.map((r) => r.id));
  const mails = await storedMails(db, links.map((l) => l.id));
  const byNo = groupMap(heads, (h) => orderNoKey(h.orderNo));
  const ownerOf = (id: string) => {
    const m = mails.get(id);
    const own = m?.orderKey && !skip.has(id) && isTrustedSender(m.from) ? byNo.get(m.orderKey) : undefined;
    return own?.length === 1 ? own[0]!.id : null;
  };
  const out = groupMap(links, (l) => l.orderId ?? ownerOf(l.id));
  return new Map(orderIds.map((id) => [id, (out.get(id) ?? []).flatMap((l) => mails.get(l.id) ?? [])]));
}

const wholeOrder = (reads: MailRead[]) => orderLinesFromMails(reads, preferFullerProductName);

const cents = (n: number) => Math.round(n * 100);
/** 确认信里单价乘件数的合计；有一件没写单价就不知道。 */
function goodsTotal(reads: MailRead[]): number | null {
  const lines = reads.some((r) => r.confirmed) ? wholeOrder(reads) : [];
  return lines.length && lines.every((l) => l.unitPrice != null) ? cents(lines.reduce((n, l) => n + l.unitPrice! * l.quantity, 0)) : null;
}

/** 单上现在记着的那几样，照信里的单价加起来：漏记了几样的单，金额多半也只记了这几样的。有一样对不上、没写单价就不知道。 */
function ownTotal(reads: MailRead[], listed: OrderLine[], own: Folded<RepeatRow>[]): number | null {
  if (!own.length || !reads.some((r) => r.confirmed)) return null;
  const hits = [...countLines(own, listed)].flatMap(([l, c]) => (c ? [{ price: l.unitPrice, ...c }] : []));
  if (new Set(hits.flatMap((h) => h.rows)).size !== own.length || hits.some((h) => h.price == null)) return null;
  return cents(hits.reduce((n, h) => n + h.price! * h.had, 0));
}

/** 几箱里有一箱以上写了合计 */
const boxed = (reads: StoredMail[]) => !reads.some((r) => r.confirmed) && new Set(reads.flatMap((r) => (r.trackingNo && r.money.length ? [r.trackingNo] : []))).size > 1;
/** 登记的数正好是其中几箱加起来的，不是全部：后来的几箱还没算进去。 */
function someOf(amount: number, parcels: readonly number[]): boolean {
  let sums = new Set([0]);
  for (const p of parcels.slice(0, 12)) sums = new Set([...sums].flatMap((s) => [s, s + cents(p)]));
  return cents(amount) > 0 && sums.has(cents(amount)) && cents(amount) < parcels.reduce((n, p) => n + cents(p), 0);
}

/** 和信里对不上的商品行。locked：商品名锁定了，不加新的。 */
function linesOff(listed: OrderLine[], own: Folded<RepeatRow>[], locked: boolean): MailFixLine[] {
  const lines: MailFixLine[] = [];
  const hits = countLines(own, listed);
  for (const l of listed) {
    const said = hits.get(l);
    if (said === null) continue; // 有几行都像，分不清是哪一行
    // 信里看不全的（没写单号，不知道是不是另一个包裹），记得比信里多不算错
    // 分开买的几行加起来比信里多，不知道该减哪行：不列在这里，另外叫人看一眼（looksOff）
    if (said ? said.had === l.quantity || (said.had > l.quantity && (!l.exact || said.rows.length > 1)) : locked) continue;
    lines.push({ itemId: said?.row.id ?? null, name: said?.row.name ?? l.name, from: said?.had ?? null, to: l.quantity, unitPrice: l.unitPrice == null ? null : String(l.unitPrice), ...(said ? countFix(said, l) : {}) });
  }
  return lines;
}

/** 信里写的是整单的件数，单上同名几行加起来还多：可能是同一样记重了，说不准，叫人看一眼。 */
function looksOff(listed: OrderLine[], own: Folded<RepeatRow>[]): MailFixLook[] {
  return [...countLines(own, listed)].flatMap(([l, c]) => (c && l.exact && c.rows.length > 1 && c.had > l.quantity ? [{ name: c.row.name, rows: c.rows.length, have: c.had, said: l.quantity }] : []));
}

/** 能点「改」的；别的只是叫人看一眼。 */
const canFix = (f: MailFix) => f.lines.length > 0 || f.amount != null;

/** 给了 `only` 就只看这几单。 */
async function findFixes(db: AppDb, only?: string[]): Promise<MailFix[]> {
  const into = await mergedInto(db, only);
  const [heads, logs] = await Promise.all([
    orderRows(db),
    jsonRows(db, auditLogs, { id: auditLogs.objectId, action: auditLogs.action, actor: auditLogs.actor, touched: amountTouched, byHand: amountByHand }, {
      where: and(eq(auditLogs.objectType, "order"), or(inArray(auditLogs.action, ["order.create", KEEP]), amountTouched), only && inArray(auditLogs.objectId, [...only, ...[...into.values()].flatMap((m) => m.ids)])),
    }),
  ]);
  const rows = only ? heads.filter((o) => only.includes(o.id)) : heads;
  const kept = new Set(logs.filter((l) => l.action === KEEP).map((l) => l.id));
  const byMail = new Set(logs.filter((l) => l.action === "order.create" && l.actor === "mail_job").map((l) => l.id));
  const touched = new Set(logs.filter((l) => l.touched).map((l) => l.id));
  const byHand = new Set(logs.filter((l) => l.byHand).map((l) => l.id));
  // 合并过的单，件数、金额各照的是谁，就看谁：是不是邮件建的、点没点过「不用改」、金额人改没改过
  const may = new Map(rows.map((o) => {
    const m = into.get(o.id) ?? alone(o.id);
    const free = (ids: string[]) => !ids.some((id) => kept.has(id));
    const byLetter = byMail.has(m.amount.at(-1)!) && !m.amount.some((id) => touched.has(id));
    return [o.id, { lines: byMail.has(m.items.at(-1)!) && free(m.items), amount: (o.amount == null || byLetter) && free(amountOwners(m, o.amount == null)), more: o.amount != null && !m.amount.some((id) => byHand.has(id)) && free(m.amount) }];
  }));
  const apart = await keptApart(db, heads);
  const wanted = rows.filter((o) => !apart.has(o.id) && !/取消/.test(o.status ?? "") && Object.values(may.get(o.id)!).some(Boolean));
  if (!wanted.length) return [];
  const ids = wanted.map((o) => o.id);
  const [mails, split, items] = await Promise.all([readMails(db, ids, heads), splitOrders(db, ids, heads), db.select().from(orderItems).where(inArray(orderItems.orderId, ids)).orderBy(orderItems.id).then((l) => withBoxes(db, l))]);
  const itemsOf = groupMap(items.filter((i) => !i.cancelled), (i) => i.orderId);
  const droppedOf = groupMap(items.filter((i) => i.cancelled), (i) => i.orderId);
  const looked = wanted.map((o) => {
    const reads = mails.get(o.id) ?? [];
    const own = foldRepeats(itemsOf.get(o.id) ?? []);
    const all = wholeOrder(split.countable(o.id, reads));
    // 已经取消的那几样，确认信里还列着，不是漏记
    const [live, dropped] = [own, foldRepeats((droppedOf.get(o.id) ?? []).map((i) => ({ ...i, cancelled: false })))].map((rows) => countLines(rows, all, false));
    const listed = all.filter((l) => live!.get(l) || !dropped!.get(l));
    const { lines, amount, more } = may.get(o.id)!;
    // 旧版本自动建的单，有的只记了商品价，漏了税和运费；有的漏记了几样，金额也只有记下的那几样的
    const low = o.amount != null && [goodsTotal(reads), ownTotal(reads, listed, own)].includes(cents(Number(o.amount)));
    const asks = !asFieldLocks(o.locks).amount?.locked && ((amount && (o.amount == null || low)) || (more && boxed(reads)));
    return { o, listed, own, asks, more, lines: lines ? linesOff(listed, own, Boolean(asFieldLocks(o.locks).itemName?.locked)) : [], looks: lines ? looksOff(listed, own) : [] };
  });
  // 金额按件数改好以后的样子看：只有发货信时，信里的件数够整单才当整单实付。不然改完件数，同一单又冒出来要再点一次
  const pieces = new Map(looked.filter((x) => x.lines.length).map(({ o, own, lines }) => [o.id, own.reduce((n, i) => n + i.quantity, 0) + lines.reduce((n, l) => n + l.to - (l.from ?? 0), 0)]));
  const paid = await mailAmounts(db, looked.filter((x) => x.asks).map((x) => x.o), pieces);
  const out: MailFix[] = [];
  for (const { o, listed, own, lines, looks, more } of looked) {
    const said = paid.get(o.id);
    const sure = said?.paid;
    // 比登记的少，多半是用了优惠或积分，不是漏记
    const short = o.amount != null && sure?.confirmed && sure.currency === o.currency && sure.amount > Number(o.amount);
    const from = o.amount == null ? null : String(Number(o.amount));
    const sum = more && said?.parcels && someOf(Number(o.amount), said.parcels) && said.maybe[0]!.currency === o.currency ? said.maybe[0]! : null;
    const amount = sure && (o.amount == null || short) ? { amount: String(sure.amount), currency: sure.currency, from } : sum && { amount: String(sum.amount), currency: sum.currency, from, what: sum.what };
    if (lines.length || amount || looks.length) out.push({ orderId: o.id, orderNo: o.orderNo, platform: o.platform, name: (lines.length || amount ? own[0]?.name : looks[0]?.name) ?? listed[0]?.name ?? "", lines, ...(looks.length ? { looks } : {}), amount });
  }
  return out;
}

const idList = (raw: unknown) => [...new Set(Array.isArray(raw) ? raw : [])].filter((x): x is string => typeof x === "string");

/** 按邮件改这几单。改之前重新算一遍，页面打开后别人改过的不会被盖掉。 */
export async function applyMailFixes(db: AppDb, rawIds: unknown, now = new Date()): Promise<Done | StockFail> {
  const ids = idList(rawIds);
  if (!ids.length) return fail(400, "没有选订单");
  const listed = (await mailFixes(db)).filter((f) => ids.includes(f.orderId) && canFix(f)).map((f) => f.orderId);
  const gone = fail(409, "这几单已经改好了，刷新看看。");
  if (!listed.length) return gone;
  const actor = currentActor();
  const changed = await db.transaction(async (raw) => {
    const tx = raw as unknown as AppDb;
    // 先锁住再核一遍：列出来以后别人改过、锁定了的，不能盖掉
    await tx.select({ id: orders.id }).from(orders).where(inArray(orders.id, listed)).for("update");
    const fixes = (await findFixes(tx, listed)).filter(canFix);
    for (const f of fixes) {
      const [o] = await tx.select({ v: orders.rowVersion, currency: orders.currency }).from(orders).where(eq(orders.id, f.orderId));
      if (!o) continue;
      for (const l of f.lines) {
        if (l.itemId) {
          await tx.update(orderItems).set({ quantity: l.to - (l.besides ?? 0) }).where(inArray(orderItems.id, [l.itemId, ...(l.repeats ?? [])]));
          // 同名的几行只有一行有标价，才是同一样
          await tx.update(orderItems).set({ unitPrice: sql`coalesce(${orderItems.unitPrice}, ${l.unitPrice}::numeric)` }).where(inArray(orderItems.id, l.priceRows ?? [l.itemId]));
        }
        else {
          const [last] = await tx.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.orderId, f.orderId)).orderBy(desc(orderItems.id)).limit(1);
          await tx.insert(orderItems).values({ id: idsAfter(last?.id, 1)[0], orderId: f.orderId, name: l.name, quantity: l.to, unitPrice: l.unitPrice });
        }
      }
      await tx.update(orders).set({ ...(f.amount ? { amount: f.amount.amount, currency: f.amount.currency } : {}), rowVersion: o.v + 1, updatedAt: now }).where(eq(orders.id, f.orderId));
      await tx.insert(auditLogs).values({ actor, action: "order.mail_fix", objectType: "order", objectId: f.orderId, summary: "按邮件改了件数或金额", diff: { lines: f.lines, amount: f.amount, ...(f.amount ? { money: { was: { amount: f.amount.from, currency: o.currency }, now: { amount: f.amount.amount, currency: f.amount.currency } } satisfies MoneyMove } : {}) } });
      // 件数变了，到齐没有也跟着变
      if (f.lines.length) await refreshOrderStatus(tx, f.orderId);
      // 信里写着新加的在哪个包裹，跟着分好；人分过的不动
      if (f.lines.length) await packFromMails(tx, f.orderId);
    }
    return fixes.length;
  });
  return changed ? { ok: true, changed } : gone;
}

/** 「不用改」「就是这样」：以后不再提示这一单。 */
export async function keepAsIs(db: AppDb, rawIds: unknown): Promise<Done | StockFail> {
  const ids = idList(rawIds);
  const fixes = (await mailFixes(db)).filter((f) => ids.includes(f.orderId));
  if (!fixes.length) return fail(400, "没有选订单");
  await db.insert(auditLogs).values(fixes.map((f) => ({ actor: currentActor(), action: KEEP, objectType: "order", objectId: f.orderId, summary: "核对过邮件，不用改", diff: {} })));
  return { ok: true, changed: fixes.length };
}
