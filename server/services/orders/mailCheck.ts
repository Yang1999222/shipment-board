/**
 * v3.1 按邮件核对：订单记的件数、商品、金额和邮件里写的对不上时列出来，人点了才改。
 * 旧版本把网址里的「x7」当过件数，一单多件的只记了第一件，日亚中文邮件的「总价」没读到。
 *
 * - 件数、少记的商品：只查收邮件自动建的单；手动录入的件数以人填的为准。
 * - 金额空着的：拿得准的平时已经自动补了（mailIngest/amounts.ts），这里是剩下的。
 * - 金额少记的：邮件自动建的单，以前只记了商品价、漏了税和运费。没人碰过金额、登记的正好等于
 *   确认信里单价乘件数的合计、而信里写的实付更高，才列。人填的和信里不一样，不提示。
 * - 点过「不用改」的单不再列。
 */
import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { MailFix, MailFixLine } from "../../../shared/contracts/stock.ts";
import { isOrderConfirmation, sameItem, type MailLine } from "../../../shared/domain/mailItems.ts";
import { extractMail, preferFullerProductName } from "../../../src/domain/extract.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orderItems, orders, sourceRecords } from "../../db/schema.ts";
import { writeEpoch } from "../../db/writeEpoch.ts";
import { currentActor } from "../../identity.ts";
import { fail, type Done, type StockFail } from "../actionResult.ts";
import { MAIL_KEEP as KEEP, mailAmounts } from "../mailIngest/amounts.ts";
import { asFieldLocks } from "./writes.ts";

/** 人在页面上填过、改过金额的单（改完又解锁的也算） */
const amountTouched = sql<boolean>`${auditLogs.action} = 'order.fill_cost' OR (${auditLogs.action} = 'order.field_patch' AND ${auditLogs.diff}->'patch'->'amount' IS NOT NULL)`;
type Read = { confirmed: boolean; items: MailLine[] };
/** 邮件正文存下后不变，读过一次就记住。 */
const readOf = new WeakMap<object, Map<string, Read>>();
const cache = new WeakMap<object, { epoch: number; value: Promise<MailFix[]> }>();

export function mailFixes(db: AppDb): Promise<MailFix[]> {
  const epoch = writeEpoch(db);
  const hit = cache.get(db);
  if (hit && epoch !== null && hit.epoch === epoch) return hit.value;
  const value = findFixes(db);
  if (epoch !== null) {
    cache.set(db, { epoch, value });
    value.catch(() => cache.delete(db));
  }
  return value;
}

async function readMails(db: AppDb, orderIds: string[]): Promise<Map<string, Read[]>> {
  const linked = sql<string>`${sourceRecords.processResult}->>'orderId'`;
  const links = await db.select({ id: sourceRecords.id, orderId: linked }).from(sourceRecords).where(and(inArray(linked, orderIds), isNotNull(sourceRecords.rawText)));
  let known = readOf.get(db);
  if (!known) readOf.set(db, (known = new Map()));
  const fresh = links.filter((l) => !known.has(l.id)).map((l) => l.id);
  for (let i = 0; i < fresh.length; i += 100) {
    const rows = await db
      .select({ id: sourceRecords.id, subject: sourceRecords.subject, from: sourceRecords.sender, linkHosts: sourceRecords.linkHosts, bodyText: sourceRecords.rawText })
      .from(sourceRecords)
      .where(inArray(sourceRecords.id, fresh.slice(i, i + 100)));
    for (const r of rows) {
      const e = extractMail(r);
      known.set(r.id, { confirmed: isOrderConfirmation(r.subject), items: e.items ?? [] });
    }
  }
  const out = new Map<string, Read[]>();
  for (const l of links) out.set(l.orderId, [...(out.get(l.orderId) ?? []), known.get(l.id)!]);
  return out;
}

/** 下单邮件列的是整单，以它为准；只有发货邮件时把各包裹的合起来。 */
function wholeOrder(reads: Read[]): MailLine[] {
  const useful = reads.filter((r) => r.items.length);
  const confirmed = useful.filter((r) => r.confirmed);
  const from = confirmed.length ? confirmed : useful;
  const items: MailLine[] = [];
  for (const l of from.flatMap((r) => r.items)) {
    const had = items.find((x) => sameItem(x.name, l.name));
    if (!had) items.push({ ...l });
    else {
      had.name = preferFullerProductName(had.name, l.name) || had.name;
      had.quantity = Math.max(had.quantity, l.quantity);
      had.unitPrice ??= l.unitPrice;
    }
  }
  return items;
}

const cents = (n: number) => Math.round(n * 100);
/** 确认信里单价乘件数的合计；有一件没写单价就不知道。 */
function goodsTotal(reads: Read[]): number | null {
  const lines = reads.some((r) => r.confirmed) ? wholeOrder(reads) : [];
  return lines.length && lines.every((l) => l.unitPrice != null) ? cents(lines.reduce((n, l) => n + l.unitPrice! * l.quantity, 0)) : null;
}

/** 给了 `only` 就只看这几单。 */
async function findFixes(db: AppDb, only?: string[]): Promise<MailFix[]> {
  const [rows, logs] = await Promise.all([
    db.select({ id: orders.id, orderNo: orders.orderNo, platform: orders.platform, amount: orders.amount, currency: orders.currency, locks: orders.fieldLocks, status: orders.status }).from(orders).where(only && inArray(orders.id, only)),
    db.select({ id: auditLogs.objectId, action: auditLogs.action, actor: auditLogs.actor, touched: amountTouched }).from(auditLogs)
      .where(and(eq(auditLogs.objectType, "order"), or(inArray(auditLogs.action, ["order.create", KEEP]), amountTouched), only && inArray(auditLogs.objectId, only))),
  ]);
  const kept = new Set(logs.filter((l) => l.action === KEEP).map((l) => l.id));
  const byMail = new Set(logs.filter((l) => l.action === "order.create" && l.actor === "mail_job").map((l) => l.id));
  const touched = new Set(logs.filter((l) => l.touched).map((l) => l.id));
  const wanted = rows.filter((o) => !kept.has(o.id) && !/取消/.test(o.status ?? "") && (byMail.has(o.id) || o.amount == null));
  if (!wanted.length) return [];
  const ids = wanted.map((o) => o.id);
  const [mails, items] = await Promise.all([readMails(db, ids), db.select().from(orderItems).where(inArray(orderItems.orderId, ids)).orderBy(orderItems.id)]);
  const goodsOnly = new Set(wanted.filter((o) => o.amount != null && byMail.has(o.id) && !touched.has(o.id) && cents(Number(o.amount)) === goodsTotal(mails.get(o.id) ?? [])).map((o) => o.id));
  const paid = await mailAmounts(db, wanted.filter((o) => (o.amount == null || goodsOnly.has(o.id)) && !asFieldLocks(o.locks).amount?.locked));
  return wanted.flatMap((o): MailFix[] => {
    const listed = wholeOrder(mails.get(o.id) ?? []);
    const own = items.filter((i) => i.orderId === o.id && !i.cancelled);
    const locks = asFieldLocks(o.locks);
    const lines: MailFixLine[] = [];
    if (byMail.has(o.id)) {
      const used = new Set<string>();
      for (const l of listed) {
        const hit = own.find((i) => !used.has(i.id) && sameItem(i.name, l.name)) ?? (own.length === 1 && listed.length === 1 ? own[0] : undefined);
        if (hit) used.add(hit.id);
        if (hit ? hit.quantity === l.quantity : locks.itemName?.locked) continue;
        lines.push({ itemId: hit?.id ?? null, name: hit?.name ?? l.name, from: hit?.quantity ?? null, to: l.quantity, unitPrice: l.unitPrice == null ? null : String(l.unitPrice) });
      }
    }
    const sure = paid.get(o.id)?.paid;
    // 比登记的少，多半是用了优惠或积分，不是漏记
    const short = o.amount != null && sure?.confirmed && sure.currency === o.currency && sure.amount > Number(o.amount);
    const amount = sure && (o.amount == null || short) ? { amount: String(sure.amount), currency: sure.currency, from: o.amount == null ? null : String(Number(o.amount)) } : null;
    return lines.length || amount ? [{ orderId: o.id, orderNo: o.orderNo, platform: o.platform, name: own[0]?.name ?? listed[0]?.name ?? "", lines, amount }] : [];
  });
}

const idList = (raw: unknown) => [...new Set(Array.isArray(raw) ? raw : [])].filter((x): x is string => typeof x === "string");

/** 按邮件改这几单。改之前重新算一遍，页面打开后别人改过的不会被盖掉。 */
export async function applyMailFixes(db: AppDb, rawIds: unknown, now = new Date()): Promise<Done | StockFail> {
  const ids = idList(rawIds);
  if (!ids.length) return fail(400, "没有选订单");
  const listed = (await mailFixes(db)).filter((f) => ids.includes(f.orderId)).map((f) => f.orderId);
  const gone = fail(409, "这几单已经改好了，刷新看看。");
  if (!listed.length) return gone;
  const actor = currentActor();
  const changed = await db.transaction(async (raw) => {
    const tx = raw as unknown as AppDb;
    // 先锁住再核一遍：列出来以后别人改过、锁定了的，不能盖掉
    await tx.select({ id: orders.id }).from(orders).where(inArray(orders.id, listed)).for("update");
    const fixes = await findFixes(tx, listed);
    for (const f of fixes) {
      const [o] = await tx.select({ v: orders.rowVersion }).from(orders).where(eq(orders.id, f.orderId));
      if (!o) continue;
      for (const l of f.lines) {
        if (l.itemId) await tx.update(orderItems).set({ quantity: l.to, unitPrice: sql`coalesce(${orderItems.unitPrice}, ${l.unitPrice}::numeric)` }).where(eq(orderItems.id, l.itemId));
        else await tx.insert(orderItems).values({ orderId: f.orderId, name: l.name, quantity: l.to, unitPrice: l.unitPrice });
      }
      await tx.update(orders).set({ ...(f.amount ? { amount: f.amount.amount, currency: f.amount.currency } : {}), rowVersion: o.v + 1, updatedAt: now }).where(eq(orders.id, f.orderId));
      await tx.insert(auditLogs).values({ actor, action: "order.mail_fix", objectType: "order", objectId: f.orderId, summary: "按邮件改了件数或金额", diff: { lines: f.lines, amount: f.amount } });
    }
    return fixes.length;
  });
  return changed ? { ok: true, changed } : gone;
}

/** 「不用改」：以后不再提示这一单。 */
export async function keepAsIs(db: AppDb, rawIds: unknown): Promise<Done | StockFail> {
  const ids = idList(rawIds);
  const fixes = (await mailFixes(db)).filter((f) => ids.includes(f.orderId));
  if (!fixes.length) return fail(400, "没有选订单");
  await db.insert(auditLogs).values(fixes.map((f) => ({ actor: currentActor(), action: KEEP, objectType: "order", objectId: f.orderId, summary: "核对过邮件，不用改", diff: {} })));
  return { ok: true, changed: fixes.length };
}
