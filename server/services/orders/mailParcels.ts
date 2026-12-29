/**
 * 收到发货、派送、签收信以后，记下信里说的每个包裹和「哪件在哪个包裹」（v3.11.0；v3.13.0 起认得亚马逊自己的包裹编号）。
 * 哪件在哪个包裹怎么分见 shared/domain/mailParcels.ts，信里的包裹是看板里的哪一个见 shared/domain/pairParcels.ts。
 *
 * - 每次都把这一单收到过的信合起来重新算：同一封读几遍、先来后到，结果一样；第二个包裹来了，第一个装了什么也一起补上。
 * - 信里的包裹看板里还没有的，先建一个待填单号的。里面的商品单里都认得才建；人删掉过的不再建，旧信、早收完了的单也不建（newsIn）。
 * - 只有一个包裹、信里写的就是整单的，不写分配，库存本来就当全在里面。写的只是一部分的，剩下的就还不知道在哪；
 *   几样、几件是人定的（countedByHand），照人的，都在里面。
 * - 人分过的不动：操作记录里有分配、有改包裹的；或者现在的分配不是照信写的（导表、恢复备份带来的）。
 * - 还并着别的单的不动：恢复的时候，照信写的那几行会留在别人的包裹里。旧做法合箱另建了出库包裹的也不动，货在哪要看出库那个。
 * - 核实队列里人关联、新建到这一单的信也算收到过；点了忽略的不算。
 * - 合箱、转运后面几段的单号不是商家发的货，只认第一段的单号；转运商的信不看。
 *
 * 一封信说的是看板里哪个包裹，记在它自己的 process_result.packageId：下次照旧，也知道人删掉过哪个。
 */
import { and, asc, eq, inArray, isNotNull, lte, ne, or, sql } from "drizzle-orm";
import { countLines, rowIds } from "../../../shared/domain/mailCounts.ts";
import { senderAddresses } from "../../../shared/domain/mailCompanies.ts";
import { isOrderConfirmation, isReturnMail, listsAll, orderLinesFromMails, parcelMarks, type MailLine } from "../../../shared/domain/mailItems.ts";
import { emptyBoxFor, isParcelMail, isShippedMail, parcelShares, type MailShare } from "../../../shared/domain/mailParcels.ts";
import { pairParcels, SLACK_MS, type MailedParcel } from "../../../shared/domain/pairParcels.ts";
import type { MailedBox } from "../../../shared/domain/parcels.ts";
import { groupMap } from "../../../shared/domain/groupMap.ts";
import { foldRepeats } from "../../../shared/domain/stock.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, consolidationPackages, costEntries, orderItemAllocations, orderItems, orderPackages, orders, packageLegs, packages, saleLines, sourceRecords, stockUnits } from "../../db/schema.ts";
import { detectForwarder } from "../forwarding.ts";
import { shanghaiDay } from "../fxRates.ts";
import { sentBefore } from "../lastTrack.ts";
import { storedMails } from "../mailIngest/amounts.ts";
import { receivedBy } from "../mailIngest/mailRefs.ts";
import { savedCarrier } from "../savedNames.ts";
import { markSplit, withBoxes } from "./boxes.ts";
import { emptyBoxes, parcelOnceNumbered, parcelsByCarrier } from "./emptyParcel.ts";
import { refreshOrderStatus } from "./lifecycle.ts";
import { withOrder } from "./lock.ts";
import { CANCELLED } from "./mailCancel.ts";
import { mergedInto } from "./mergedInto.ts";
import { trackingText } from "./roughMatch.ts";
import { splitOrders } from "./splitOrders.ts";
import { countedByHand } from "./touched.ts";

/** 照信分的，记在操作记录里；diff.shares 是当时分好的整份 */
export const MAIL_PARCELS = "order.mail_parcels";
/** 人分的：「商品分配」、导表；运单详情的「包裹和商品」，只改了价格、单号的不算 */
const REPLACED = "order.allocations_replace";
const PARCELS = "order.parcels";

/** 商家说「这个包裹发了、到了」的信。退货、下单确认、转运商的不是。 */
export const tellsParcel = (m: { subject?: string | null; sender?: string | null }): boolean =>
  isParcelMail(m.subject) && !isReturnMail(m.subject) && !isOrderConfirmation(m.subject) && !detectForwarder(`${m.sender ?? ""}\n${m.subject ?? ""}`);

const spot = (s: { itemId: string; packageId: string }) => `${s.itemId}|${s.packageId}`;
const sum = (list: readonly { quantity: number }[]) => list.reduce((n, x) => n + x.quantity, 0);
const DAY_MS = 24 * 3_600_000;
/** 这么久以前的信（补拉旧邮件、重新识别），说的包裹多半早到了，不替人建 */
const OLD_DAYS = 30;

/** 照这一单收到过的信重新分一遍；没有变化就什么都不写。可以随时调。 */
export async function packFromMails(db: AppDb, orderId: string): Promise<void> {
  await withOrder(db, orderId, async (tx) => pack(tx, orderId));
}

async function pack(db: AppDb, orderId: string): Promise<void> {
  const logs = await db
    .select({ action: auditLogs.action, shares: sql<MailShare[] | null>`${auditLogs.diff}->'shares'`, renamed: sql<boolean>`${auditLogs.diff}->'patch'->'itemName' IS NOT NULL`, assigned: sql<boolean>`coalesce(${auditLogs.diff}->'assigned' = 'true'::jsonb, false)` })
    .from(auditLogs)
    .where(and(eq(auditLogs.objectType, "order"), eq(auditLogs.objectId, orderId), inArray(auditLogs.action, [REPLACED, PARCELS, MAIL_PARCELS, "order.field_patch"])))
    .orderBy(asc(auditLogs.createdAt));
  if (logs.some((l) => l.action === REPLACED || (l.action === PARCELS && l.assigned))) return;
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(orderItems.id);
  if (!items.length) return;
  const byMail = logs.flatMap((l) => (l.action === MAIL_PARCELS ? [l.shares ?? []] : []));
  const written = new Set(byMail.flat().map(spot));
  const rows = await withBoxes(db, items);
  const before = rows.flatMap((r) => r.boxes.map((b) => ({ itemId: r.id, packageId: b.packageId, quantity: b.quantity })));
  if (before.some((s) => !written.has(spot(s))) || (await mergedInto(db, [orderId])).has(orderId)) return;

  const found = await parcels(db, orderId);
  if (!found) return;
  const { boxes, linked, cancelled } = found;
  const split = await splitOrders(db, [orderId]);
  const letters = await parcelMails(db, orderId, boxes, split);
  const pairs = await pair(db, boxes, letters);
  const own = foldRepeats(rows);
  const live = own.filter((r) => !r.cancelled && r.quantity > 0);

  // 还没认出来的几个也占着位子：里面的东西不能算到别的包裹里
  const markOf = new Map([...pairs.boxOf].map(([mark, id]) => [id, mark]));
  const apart = [...pairs.fresh, ...pairs.unsure, ...pairs.gone];
  const spare = (mark: string) => `mail:${mark}`;
  const known = {
    was: logs.some((l) => l.renamed) ? (byMail.at(-1) ?? []).filter((s) => !s.rest) : [],
    held: await heldUnits(db, items.map((i) => i.id)),
    apart: split.has(orderId),
  };
  const deal = (list: readonly Box[]) => parcelShares(own, new Map(items.map((i) => [i.id, i.quantity])), [
    ...list.map((b) => ({ id: b.id, no: markOf.get(b.id) ?? (pairs.unsure.length ? "" : b.no) })),
    ...apart.map((mark) => ({ id: spare(mark), no: mark })),
  ], letters.flatMap((l) => (l.items.length ? [{ no: l.mark, items: l.items }] : [])), known);
  // 取消了的那几行照原样留着
  const off = new Set(items.flatMap((i) => (i.cancelled ? [i.id] : [])));
  const old = before.filter((s) => !off.has(s.itemId));
  const text = (list: readonly MailShare[]) => list.map((s) => `${spot(s)}|${s.quantity}`).sort().join();
  let shares = deal(boxes);
  if (!shares.length && old.length) {
    // 多出来的是没有信说过里面是什么的包裹（比如人又加了一个），信说的还是那几个、还是那样：分好的不动
    const listed = new Set(letters.flatMap((l) => (l.items.length ? [l.mark] : [])));
    const same = deal(boxes.filter((b) => listed.has(markOf.get(b.id) ?? "")));
    if (text(same) === text(old)) shares = same;
  }
  /** 信里说这个包裹有几件；都对上了单里的哪一样 */
  const told = (mark: string) => sum(orderLinesFromMails(letters.filter((l) => l.mark === mark).map((l) => ({ confirmed: false, trackingNo: mark, items: l.items }))));
  const clear = (mark: string, id: string) => told(mark) > 0 && sum(shares.filter((s) => s.packageId === id)) === told(mark);

  // 看板里还没有的包裹：里面是什么都清楚的，先建好等人填单号
  const made = new Map<string, string>();
  const news = pairs.fresh.length && !cancelled ? await newsIn(db, orderId, linked, letters) : new Set<string>();
  for (const mark of pairs.fresh) if (news.has(mark) && clear(mark, spare(mark))) made.set(spare(mark), await addBare(db, orderId));

  const all = linked + made.size;
  const now = shares.flatMap((s) => (made.has(s.packageId) ? [{ ...s, packageId: made.get(s.packageId)! }] : s.packageId.startsWith("mail:") ? [] : [s]));
  // 就一个包裹：信里写的只是一部分、每样又都认得，才写。不然照旧当整单都在里面；几样、几件是人定的，也照人的
  if (all === 1 && now.length) {
    const mark = boxes[0] && markOf.get(boxes[0].id);
    const part = sum(now) < sum(live) && (made.size > 0 || (mark != null && clear(mark, boxes[0]!.id)));
    if (!part || (await countedByHand(db, orderId))) now.length = 0;
  }

  const seen = await remember(db, letters, new Map([...pairs.boxOf, ...[...made].map(([k, id]) => [k.slice(5), id] as const)]));
  const moved = await shipOut(db, boxes.filter((b) => seen.has(b.id) && b.stage === "pending_ship").map((b) => b.id));
  const changed = text(old) !== text(now);
  if (changed) {
    const stale = [...new Set(old.map((s) => s.itemId))];
    if (stale.length) await db.delete(orderItemAllocations).where(inArray(orderItemAllocations.orderItemId, stale));
    if (now.length) await db.insert(orderItemAllocations).values(now.map((s) => ({ orderItemId: s.itemId, packageId: s.packageId, quantity: s.quantity })));
    // 说不清了，全撤掉：记下分过，已经到手的留在原来的包裹里
    else if (all > 1) await markSplit(db, orderId);
  }
  if (changed || made.size) {
    const names = new Map(items.map((i) => [i.id, i.name]));
    const where = (id: string) => boxes.find((b) => b.id === id)?.no || "待填单号的包裹";
    await db.insert(auditLogs).values({
      actor: "mail_job", action: MAIL_PARCELS, objectType: "order", objectId: orderId,
      summary: [
        made.size ? `信里说发货了，先建好 ${made.size} 个包裹，等你填单号` : "",
        now.length ? `按发货信分好包裹：${now.map((s) => `「${names.get(s.itemId)!.slice(0, 40)}」${s.quantity} 件在 ${where(s.packageId)}${s.rest ? "（剩下的只可能在这里）" : ""}`).join("，")}` : "",
        changed && !now.length ? (all === 1 ? "整单都在这一个包裹里" : "几封信说的对不上，不再按信分包裹") : "",
      ].filter(Boolean).join("。"),
      diff: { shares: now, ...(made.size ? { made: [...made.values()] } : {}) },
    });
  }
  if (!changed && !made.size && !moved && !seen.size) return;
  // 正开着这一单在改的，存的时候要先看到新的分法
  if (changed || made.size || moved) await db.update(orders).set({ rowVersion: sql`${orders.rowVersion} + 1`, updatedAt: new Date() }).where(eq(orders.id, orderId));
  await refreshOrderStatus(db, orderId);
}

type Box = { id: string; no: string; stage: string; /** 别的单也挂着它 */ shared: boolean };

/** 这一单没取消的包裹，和商家发货时的单号（单号一样的只列一个，linked 是一共挂着几个）；旧做法合过箱的是 null。cancelled：有取消了的包裹；numbers：单上写着的单号，取消了的也算 */
async function parcels(db: AppDb, orderId: string): Promise<{ boxes: Box[]; linked: number; cancelled: boolean; numbers: Set<string> } | null> {
  const all = await db.select({ id: packages.id, no: packages.trackingNo, stage: packages.stage }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(eq(orderPackages.orderId, orderId)).orderBy(asc(orderPackages.createdAt), asc(packages.id));
  const mine = all.filter((p) => p.stage !== "cancelled");
  const cancelled = mine.length < all.length;
  const numbers = new Set(all.map((p) => trackingText(p.no)));
  const ids = mine.map((p) => p.id);
  if (!ids.length) return { boxes: [], linked: 0, cancelled, numbers };
  const [legs, out, links] = await Promise.all([
    db.select({ packageId: packageLegs.packageId, no: packageLegs.trackingNo }).from(packageLegs).where(inArray(packageLegs.packageId, ids)).orderBy(asc(packageLegs.seq)),
    db.select({ id: consolidationPackages.packageId }).from(consolidationPackages).where(and(inArray(consolidationPackages.packageId, ids), eq(consolidationPackages.role, "outbound"))).limit(1),
    db.select({ id: orderPackages.packageId }).from(orderPackages).where(and(inArray(orderPackages.packageId, ids), ne(orderPackages.orderId, orderId))),
  ]);
  if (out.length) return null;
  const legsOf = groupMap(legs, (l) => l.packageId);
  const seen = new Map<string, Box>();
  for (const p of mine) {
    const own = legsOf.get(p.id) ?? [];
    const no = trackingText(own.length > 1 ? own[0]!.no : p.no);
    // 换了后面几段的单号以后，商家又来一封写着旧单号的信，会多挂一个一样的：是同一箱，只认先有的那个
    if (!seen.has(no || p.id)) seen.set(no || p.id, { id: p.id, no, stage: p.stage, shared: links.some((l) => l.id === p.id) });
  }
  return { boxes: [...seen.values()], linked: mine.length, cancelled, numbers };
}

/** 一封信：mark 是哪个包裹（parcelMarks），shop 是信里有没有亚马逊自己的编号，packageId 是以前认出来的看板里的那个 */
type Letter = { id: string; mark: string; shop: boolean; no: string; at: number; /** 是「发货了」那封：那时候刚发出 */ shipped: boolean; /** 里面是什么；信里没列全的是空的 */ items: MailLine[]; packageId: string | null };

/** 这一单收到过的发货、派送、签收信，说的是哪个包裹、装了什么。 */
async function parcelMails(db: AppDb, orderId: string, boxes: readonly Box[], split: Awaited<ReturnType<typeof splitOrders>>): Promise<Letter[]> {
  const rows = (await db.select({ id: sourceRecords.id, subject: sourceRecords.subject, sender: sourceRecords.sender, text: sourceRecords.rawText, at: sourceRecords.receivedAt, source: sourceRecords.source, packageId: sql<string | null>`${sourceRecords.processResult}->>'packageId'` }).from(sourceRecords)
    .where(and(receivedBy(db, orderId), isNotNull(sourceRecords.rawText))).orderBy(sourceRecords.receivedAt, sourceRecords.id))
    .filter(tellsParcel);
  if (!rows.length) return [];
  const mails = await storedMails(db, rows.map((m) => m.id));
  // 拆开记的几张单，信里写的都是同一个订单号：光看编号不知道是哪一张的
  const byShop = !split.has(orderId);
  const read = rows.flatMap((r) => {
    const m = mails.get(r.id);
    if (!m) return [];
    const no = trackingText(m.trackingNo);
    const shop = byShop ? (m.shopParcel ?? null) : null;
    const items = listsAll(r.subject, m.items) ? m.items : [];
    // 没列全里面是什么的，只用来认包裹：信里的编号，说的就是填着这个单号的那个
    return items.length || (shop && no && boxes.some((b) => b.no === no)) ? [{ ...r, no, shop, orderKey: m.orderKey, items }] : [];
  });
  // 以前照编号认出来的包裹，现在填着什么单号：只写了单号的信，说的也是它
  const numbered = read.flatMap((r) => (r.shop && r.packageId ? [{ trackingNo: boxes.find((b) => b.id === r.packageId)?.no, shopParcel: r.shop }] : []));
  const marks = parcelMarks([...numbered, ...read.map((r) => ({ trackingNo: r.no, shopParcel: r.shop }))]).slice(numbered.length);
  return read.flatMap((r, n): Letter[] => {
    const box = r.no ? boxes.find((b) => b.no === r.no) : undefined;
    if (!marks[n] || (!box && !r.shop)) return [];
    // 几单合发的一箱，信里要写着订单号才知道说的是哪一单；拆开记的，那一箱也记在另一张上就分不清
    if ((box?.shared && !r.orderKey) || split.holds(orderId, r.no)) return [];
    // 一封信里写着几个包裹的单号：不知道哪样在哪个里面
    const text = trackingText(r.text);
    if (boxes.some((b) => b !== box && b.no.length >= 8 && text.includes(b.no))) return [];
    // 手动粘贴的，时间是粘贴那天
    return [{ id: r.id, mark: marks[n]!, shop: Boolean(r.shop), no: r.no, at: r.at.getTime(), shipped: r.source !== "manual" && isShippedMail(r.subject), items: r.items, packageId: r.packageId }];
  });
}

/** 信里的每个包裹是看板里的哪一个。 */
async function pair(db: AppDb, boxes: readonly Box[], letters: readonly Letter[]) {
  const told = [...groupMap(letters, (l) => l.mark)].map(([key, list]): MailedParcel => {
    const shipped = list.filter((l) => l.shipped).map((l) => l.at);
    return { key, no: list.find((l) => l.no)?.no ?? "", at: Math.min(...list.map((l) => l.at)), ...(shipped.length ? { shippedAt: Math.min(...shipped) } : {}) };
  });
  const known = new Map(letters.flatMap((l) => (l.packageId ? [[l.mark, l.packageId] as const] : [])));
  // 单号会重复用：很久以前的轨迹不是这一趟的
  const since = told.length ? await sentBefore(db, boxes.map((b) => b.id), new Date(Math.min(...told.map((t) => t.at)) - 30 * DAY_MS)) : new Map<string, number>();
  return pairParcels(boxes.map((b) => ({ id: b.id, no: b.no, ...(since.has(b.id) ? { since: since.get(b.id)! } : {}) })), told, known);
}

/**
 * 给「包裹和商品」那张卡片：信里说的包裹看板里还没有、或者还没选里面是什么，又说不准哪个是哪个的（说得准的 pack 已经写好了）。
 * 按发货先后列出每个包裹里是什么，人点「照信分好」只是先填进表里，核对过再存。
 */
export async function mailedBoxes(db: AppDb, orderId: string): Promise<MailedBox[] | null> {
  const [order] = await db.select({ status: orders.status, confirmed: orders.fulfillmentConfirmedAt }).from(orders).where(eq(orders.id, orderId));
  if (!order || order.confirmed || order.status === CANCELLED || order.status === "已签收") return null;
  const found = await parcels(db, orderId);
  const split = await splitOrders(db, [orderId]);
  const letters = found ? await parcelMails(db, orderId, found.boxes, split) : [];
  if (!found || new Set(letters.map((l) => l.mark)).size < 2 || (await mergedInto(db, [orderId])).has(orderId)) return null;
  const pairs = await pair(db, found.boxes, letters);
  const told = [...groupMap(letters.filter((l) => l.items.length && !pairs.gone.includes(l.mark)), (l) => l.mark)].map(([mark, list]) => ({ mark, at: Math.min(...list.map((l) => l.at)), items: list.map((l) => l.items) })).sort((a, b) => a.at - b.at || (a.mark < b.mark ? -1 : 1));

  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(orderItems.id);
  const rows = await withBoxes(db, items);
  const own = foldRepeats(rows);
  const live = own.filter((r) => !r.cancelled && r.quantity > 0);
  const inBox = sum(rows.filter((r) => !r.cancelled).flatMap((r) => r.boxes));
  if (told.length < 2 || (told.length <= found.linked && inBox >= sum(live))) return null;
  const shares = parcelShares(own, new Map(items.map((i) => [i.id, i.quantity])), told.map((t) => ({ id: t.mark, no: t.mark })), told.flatMap((t) => t.items.map((list) => ({ no: t.mark, items: list }))), { apart: split.has(orderId) });

  // 说不准的几个，照看板里的先后、发货的先后一个对一个：人会核对
  const free = found.boxes.filter((b) => ![...pairs.boxOf.values()].includes(b.id));
  const out = told.map((t): MailedBox & { said: number } => ({
    packageId: pairs.boxOf.get(t.mark) ?? (pairs.fresh.includes(t.mark) ? null : (free.shift()?.id ?? null)),
    day: shanghaiDay(new Date(t.at)),
    said: sum(orderLinesFromMails(t.items.map((list) => ({ confirmed: false, trackingNo: t.mark, items: list })))),
    // 卡片上同名并着的几行只列一样
    items: shares.filter((s) => s.packageId === t.mark).map((s) => ({ itemId: own.find((r) => r.id === s.itemId || r.repeats.includes(s.itemId))!.id, quantity: s.quantity })),
  }));
  return out.every((b) => b.said > 0 && sum(b.items) === b.said) ? out.map(({ said: _, ...b }) => b) : null;
}

/** 信里的快递单号往哪儿记 */
export type NumberSeat = { to: "usual" | "new" | "another" } | { to: "leave"; /** 为什么没填，写给人看的；信里本来就没有单号的不写 */ why?: string; /** 说不准是哪个：有几个包裹在等单号 */ unsure?: number };

/**
 * 一封信里写着快递单号，这一单又有照亚马逊的包裹编号认出来的包裹：这个单号是哪一个的（v3.13.0）。
 * 以前的信认出来是哪个包裹就填进哪个，别的信说的那几个不往里填；没有编号、头一回见的，看里面的商品（emptyBoxFor），这封没列商品就看同一个编号以前的信。
 *
 * - new：是还没登记的另一个包裹，照旧另建，不填进等着的那几个。
 * - leave：单号不记，一样都不动。说不准是哪个；或者那个包裹人删掉了、取消了、已经签收了、填着别的快递：再建一个就多出来了，到手的货也会跟着退回去。
 * - usual：和以前一样。没有信用编号说过这一单的包裹；或者单号已经在单上了，这次填好的也是。
 *
 * 有编号、只写了快递公司的，单上已经有包裹就是 leave：包裹照编号认、照编号建（pack），再添一个没单号的就多出来了。
 * 没有编号、只写了快递公司的，平常都当成单上已有的那个（usual）；看得出是又发了一箱的是 another（sentAgain），另建一个。
 */
export async function numberFromMail(db: AppDb, orderId: string, mail: { id: string; trackingNo?: string; carrier?: string; items?: readonly MailLine[] }): Promise<NumberSeat> {
  const { trackingNo, carrier, items = [] } = mail;
  const [source] = trackingNo || carrier ? await db.select({ ...LETTER, made: sql<string | null>`CASE WHEN ${sourceRecords.processResult}->>'orderId' = ${orderId} THEN ${sourceRecords.processResult}->>'packageId' END` }).from(sourceRecords).where(eq(sourceRecords.id, mail.id)) : [];
  if (!source || !tellsParcel(source)) return { to: "usual" };
  const read = (await storedMails(db, [mail.id])).get(mail.id);
  const seat = await withOrder(db, orderId, async (tx): Promise<NumberSeat> => {
    const found = await parcels(tx, orderId);
    if (!found) return { to: "usual" };
    const split = await splitOrders(tx, [orderId]);
    const letters = await parcelMails(tx, orderId, found.boxes, split);
    const { boxOf, gone } = await pair(tx, found.boxes, letters);
    const mark = parcelMarks([{ trackingNo: null, shopParcel: split.has(orderId) ? null : read?.shopParcel }])[0]!;
    const lost = gone.includes(mark);
    if (!trackingNo && mark) return { to: found.linked || lost ? "leave" : "usual" };
    if (!trackingNo) {
      if (read?.shopParcel) return { to: "usual" };
      // 以前读这封信的时候建过：还在就是它，人删掉了也不再建
      if (source.made) return { to: "leave" };
      return { to: !split.has(orderId) && (await sentAgain(tx, orderId, found.linked, source, { carrier: carrier!, items })) ? "another" : "usual" };
    }
    if (!letters.some((l) => l.shop) || found.numbers.has(trackingText(trackingNo)) || (await parcelOnceNumbered(tx, orderId, trackingNo))) return { to: "usual" };

    if (lost) return { to: "leave", why: "它说的包裹已经删掉或者取消了" };
    const known = mark ? boxOf.get(mark) : undefined;
    const { own, empties } = await emptyBoxes(tx, orderId, { trackingNo, carrier });
    const owned = new Set(boxOf.values());
    const open = empties.filter((b) => b.fits && (known ? b.id === known : !mark || !owned.has(b.id)));
    // 正文没列商品的，items 只是标题里的名字
    const inside = (read?.items.length ? null : letters.filter((l) => l.mark === mark && l.items.length).at(-1)?.items) ?? items;
    const could = known ? open : open.filter((b) => emptyBoxFor(own, [b], inside));
    // 里面都还没分东西、也没有信说过的，填哪个都一样
    const fill = (known || could.every((b) => !b.has(own) && !owned.has(b.id)) ? could[0]?.id : undefined) ?? emptyBoxFor(own, open, inside);
    if (fill) {
      const { linkPackage } = await import("./packageOps.ts");
      await linkPackage(tx, orderId, { carrier, trackingNo, stage: "in_transit", linkSource: "auto", fillEmpty: fill });
      return { to: "usual" };
    }
    if (known) return { to: "leave", why: "它说的包裹已经签收了，或者填着别的快递" };
    return could.length ? { to: "leave", why: "说不准是哪个包裹的", unsure: open.length } : { to: "new" };
  });
  return "to" in seat ? seat : { to: "usual" };
}

/** 照 sentAgain 另建的那一箱，写给人看的 */
export const ANOTHER_BOX = "又来了一封发货信，原来的包裹早就在路上了：先建好 1 个包裹，等你填单号";
const LETTER = { subject: sourceRecords.subject, sender: sourceRecords.sender, source: sourceRecords.source, at: sourceRecords.receivedAt };
type Sent = { subject: string | null; sender: string | null; source: string; at: Date };
/** 商家自己发来的「发货了」那封。粘贴进来的不算：时间是粘贴那天 */
const justSent = (m: Sent) => m.source !== "manual" && isShippedMail(m.subject) && tellsParcel(m);
const addressOf = (m: Sent) => senderAddresses(m.sender)[0]?.address ?? "";

/**
 * 信里只写了哪家在送，没写单号、也没有编号：是不是又发了一箱（v3.13.1）。
 * 平常都当成单上已有的那个（packageOps.ts）：每来一封就建一个，会多出一串空的。下面几条都对得上，才算又一箱：
 * - 是「发货了」那封，不是旧信。派送、签收信看不出说的是哪个。
 * - 这家的包裹，在这封信一天以前都已经在路上了（看轨迹，人标了已签收的也算），「刚发货」的不会是它们。没单号、没轨迹的说不准。
 * - 单上有几个包裹，这家店以前就来过几封发货信。发货信来得晚的店，头一封说的还是原来那个。
 * - 还有东西可能没发：件数比包裹多，也没有都分好；信里写了是哪样的，那样还没分完。
 * 收完了的、取消了的、还并着别的单的，不建。
 */
async function sentAgain(db: AppDb, orderId: string, linked: number, letter: Sent, { carrier, items: lines }: { carrier: string; items: readonly MailLine[] }): Promise<boolean> {
  if (!justSent(letter) || letter.at.getTime() < Date.now() - OLD_DAYS * DAY_MS) return false;
  const [order] = await db.select({ status: orders.status, confirmed: orders.fulfillmentConfirmedAt }).from(orders).where(eq(orders.id, orderId));
  if (!order || order.confirmed || order.status === CANCELLED || order.status === "已签收") return false;

  const before = letter.at.getTime() - SLACK_MS;
  const may = await parcelsByCarrier(db, orderId, { carrier: await savedCarrier(db, carrier), items: [] });
  // 单号会重复用：很久以前的轨迹不是这一趟的
  const since = may.length ? await sentBefore(db, may.map((p) => p.id), new Date(letter.at.getTime() - 30 * DAY_MS)) : new Map<string, number>();
  if (!may.length || may.some((p) => (since.get(p.id) ?? Infinity) >= before)) return false;

  const sent = (await db.select({ id: sourceRecords.id, ...LETTER }).from(sourceRecords).where(and(receivedBy(db, orderId), lte(sourceRecords.receivedAt, new Date(before))))).filter((m) => justSent(m) && addressOf(m) === addressOf(letter));
  const read = await storedMails(db, sent.map((m) => m.id));
  if (new Set(sent.map((m) => trackingText(read.get(m.id)?.trackingNo) || shanghaiDay(m.at))).size < linked) return false;

  const rows = (await withBoxes(db, await db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.id)))).filter((r) => !r.cancelled);
  const left = rows.filter((r) => r.quantity > sum(r.boxes));
  if (sum(rows) <= linked || !left.length || (await mergedInto(db, [orderId])).has(orderId)) return false;
  // 有一样认不准是哪行的，就不拿商品去分
  const hits = [...countLines(foldRepeats(rows), lines).values()];
  const said = new Set(hits.includes(null) ? [] : hits.flatMap((c) => rowIds(c!.rows)));
  return !said.size || left.some((r) => said.has(r.id));
}

/** 哪几个包裹是新消息：旧信说的、早收完了的单，不替人建包裹。 */
async function newsIn(db: AppDb, orderId: string, linked: number, letters: readonly Letter[]): Promise<Set<string>> {
  const [order] = await db.select({ status: orders.status, confirmed: orders.fulfillmentConfirmedAt }).from(orders).where(eq(orders.id, orderId));
  // 没有包裹、人写着「已签收」的旧单：早收完了
  if (order!.status === CANCELLED || (order!.status === "已签收" && !linked)) return new Set();
  // 人确认过「全到了」：那以后又发货的才算，派送、签收信说的是以前那些
  const done = order!.confirmed?.getTime();
  const from = Math.max(Date.now() - OLD_DAYS * DAY_MS, done ?? 0);
  return new Set(letters.flatMap((l) => (l.at > from && (done == null || l.shipped) ? [l.mark] : [])));
}

/** 建一个待填单号的包裹，排在原来的后面。 */
async function addBare(db: AppDb, orderId: string): Promise<string> {
  const { linkPackage, putLast } = await import("./packageOps.ts");
  const pkg = await linkPackage(db, orderId, { stage: "in_transit", linkSource: "auto" });
  await putLast(db, orderId, pkg!.id);
  return pkg!.id;
}

/** 记下每封信说的是看板里哪个包裹；返回这次才认出来的那几个包裹。 */
async function remember(db: AppDb, letters: readonly Letter[], boxOf: ReadonlyMap<string, string>): Promise<Set<string>> {
  const fresh = letters.filter((l) => boxOf.has(l.mark) && boxOf.get(l.mark) !== l.packageId);
  for (const [packageId, list] of groupMap(fresh, (l) => boxOf.get(l.mark)!)) await db.update(sourceRecords).set({ processResult: sql`coalesce(${sourceRecords.processResult}, '{}'::jsonb) || jsonb_build_object('packageId', ${packageId}::text)` }).where(inArray(sourceRecords.id, list.map((l) => l.id)));
  return new Set(fresh.map((l) => boxOf.get(l.mark)!));
}

/** 信说发货了，看板还写着待发货的：改成运输中。 */
async function shipOut(db: AppDb, ids: readonly string[]): Promise<boolean> {
  if (!ids.length) return false;
  const { mirrorPackageOntoOpenLeg } = await import("../packageLegs.ts");
  await db.update(packages).set({ stage: "in_transit", updatedAt: new Date() }).where(inArray(packages.id, [...ids]));
  for (const id of ids) await mirrorPackageOntoOpenLeg(db, id, { stage: "in_transit" });
  return true;
}

/** 动过的件现在在哪个包裹里：卖过、上架的比单独记过费用的要紧。 */
async function heldUnits(db: AppDb, itemIds: string[]) {
  const units = await db.selectDistinct({ id: stockUnits.id, itemId: stockUnits.orderItemId, packageId: stockUnits.packageId, moved: sql<boolean>`${stockUnits.saleState} <> 'unlisted' OR ${saleLines.stockUnitId} IS NOT NULL` })
    .from(stockUnits).leftJoin(saleLines, eq(saleLines.stockUnitId, stockUnits.id)).leftJoin(costEntries, and(eq(costEntries.scopeType, "unit"), eq(costEntries.scopeId, stockUnits.id)))
    .where(and(inArray(stockUnits.orderItemId, itemIds), or(ne(stockUnits.saleState, "unlisted"), isNotNull(saleLines.stockUnitId), isNotNull(costEntries.id))));
  return (row: { id: string; repeats: string[] }, packageId: string) => units.reduce((n, u) => n + (u.packageId === packageId && [row.id, ...row.repeats].includes(u.itemId) ? (u.moved ? 2 : 1) : 0), 0);
}
