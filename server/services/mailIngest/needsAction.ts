/**
 * 「要你办的」（首页第一组）：
 * - 核实队列里还开着的信，哪些是要人去办事的（上传资料、补凭证、补税）；
 * - 包裹轨迹明说了在等收件人办的：交证件、去申报、去缴税。
 *
 * 看的时候现认，不加表、不加列，所以以前就在队列里的旧信也认得出。同一个编号、同一个包裹的并成一行。
 * 信对得上包裹、来信之后轨迹写着办好了的，不列，核实项由 settleNeeds 收掉。
 * 「办好了」只收页面上列出来的那几封：点的时候刚好又来一封新的，那封照样留着。
 */
import { and, asc, eq, gte, inArray, isNotNull, ne, sql } from "drizzle-orm";
import type { TodoItem } from "../../../shared/contracts/stock.ts";
import { carrierName } from "../../../shared/domain/names.ts";
import { hideLinks, needsText, ownRef, senderWarning, type Errand, type MailRef } from "../../../shared/domain/needsAction.ts";
import { OWES_HINT, PAPERS_HINT } from "../../../shared/domain/packageLight.ts";
import { doneByTrack, waitingFor, type TrackLine, type Waiting } from "../../../shared/domain/needsTrack.ts";
import { normalizeReviewProposed } from "../../../src/lib/reviewProposed.ts";
import type { AppDb } from "../../db/client.ts";
import { auditLogs, orderPackages, orders, packages, reviewItems, sourceRecords, tasks } from "../../db/schema.ts";
import { shanghaiDay } from "../fxRates.ts";
import { ownTracks, type OwnTrack } from "../lastTrack.ts";
import { trackingOwners, trackingText } from "../orders.ts";
import { closeReviewItem } from "../reviewItems.ts";
import { isUuid } from "../trash.ts";
import { NEEDS_ACTION, needsOfSources, type StoredNeeds } from "./needsRead.ts";

type Letter = { id: string; mailId: string; rowVersion: number; at: Date; closedAt: Date | null; subject: string; needs: StoredNeeds; ref: MailRef | null; trackingNo: string; /** 归到了哪张单 */ orderIds: string[]; /** 只知道买东西的订单号 */ orderNo: string };

async function lettersOf(db: AppDb, where: ReturnType<typeof and>): Promise<Letter[]> {
  const rows = await db
    .select({ id: reviewItems.id, rowVersion: reviewItems.rowVersion, reason: reviewItems.reason, candidates: reviewItems.candidates, closedAt: reviewItems.resolvedAt, sourceId: reviewItems.sourceRecordId, proposed: reviewItems.proposed, at: sourceRecords.receivedAt, subject: sourceRecords.subject })
    .from(reviewItems)
    .innerJoin(sourceRecords, eq(sourceRecords.id, reviewItems.sourceRecordId))
    .where(where)
    .orderBy(asc(sourceRecords.receivedAt), asc(reviewItems.id));
  const needs = await needsOfSources(db, rows.map((r) => r.sourceId));
  return rows.flatMap((r): Letter[] => {
    const n = needs.get(r.sourceId!);
    if (!n) return [];
    const { orderNo, trackingNo } = normalizeReviewProposed(r.proposed);
    const ref = n.ref ?? ownRef(orderNo ? { label: "订单", no: orderNo } : trackingNo ? { label: "运单", no: trackingNo } : null, n.from);
    // 别的原因进来的，候选只是「可能是」
    const linked = r.reason === NEEDS_ACTION && Array.isArray(r.candidates) ? (r.candidates as { id?: unknown }[]).map((c) => String(c?.id ?? "")).filter(isUuid) : [];
    return [{ id: r.id, mailId: r.sourceId!, rowVersion: r.rowVersion, at: r.at, closedAt: r.closedAt, subject: r.subject ?? "", needs: n, ref, trackingNo: trackingNo ?? "", orderIds: linked, orderNo: ref?.label === "订单" ? ref.no : "" }];
  });
}
const openLetters = (db: AppDb) => lettersOf(db, and(eq(reviewItems.status, "open"), isNotNull(reviewItems.sourceRecordId)));

/** 一箱几个包裹是同一个单号，算一票 */
const shipmentOf = (p: Pick<OwnTrack, "packageId" | "trackingNo">) => trackingText(p.trackingNo) || p.packageId;

type Placed = Letter & { /** 说的是哪几票；对不上是空的 */ shipments: string[]; packages: OwnTrack[]; /** 轨迹写着办好了的那一条 */ done: TrackLine | null };

/**
 * 信说的是看板里哪个包裹：先看信里的单号，再看正文里提到的，最后看归到了哪张单。
 * 对上几个包裹的，都办好了才算办好：信里没说清是哪个，宁可多留着。
 */
async function place(db: AppDb, letters: Letter[]): Promise<Placed[]> {
  if (!letters.length) return [];
  const owners = await trackingOwners(db);
  const orderNos = [...new Set(letters.filter((l) => l.orderNo && !l.orderIds.length).map((l) => trackingText(l.orderNo)))];
  const named = orderNos.length ? await db.select({ id: orders.id, no: orders.orderNo }).from(orders).where(inArray(sql`upper(regexp_replace(${orders.orderNo}, '[^A-Za-z0-9]', '', 'g'))`, orderNos)) : [];
  const ordersOf = (l: Letter) => (l.orderIds.length ? l.orderIds : l.orderNo ? named.filter((o) => trackingText(o.no) === trackingText(l.orderNo)).map((o) => o.id) : []);
  const orderIds = [...new Set(letters.flatMap(ordersOf))];
  const boxes = orderIds.length ? await db.select({ orderId: orderPackages.orderId, packageId: orderPackages.packageId }).from(orderPackages).innerJoin(packages, eq(packages.id, orderPackages.packageId)).where(and(inArray(orderPackages.orderId, orderIds), ne(packages.stage, "cancelled"))) : [];
  const found = letters.map((l) => {
    const own = [l.ref?.no, l.trackingNo].flatMap((no) => owners.get(trackingText(no)) ?? []);
    const hits = own.length ? own : l.needs.words.flatMap((w) => owners.get(trackingText(w)) ?? []);
    const ids = hits.length ? hits.map((h) => h.packageId) : boxes.filter((b) => ordersOf(l).includes(b.orderId)).map((b) => b.packageId);
    return { ids: [...new Set(ids)], sure: own.length > 0 && own.every((h) => h.current) };
  });
  const ids = [...new Set(found.flatMap((f) => f.ids))];
  const byId = new Map(ids.length ? (await ownTracks(db, sql`p.id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`)).map((p) => [p.packageId, p]) : []);
  return letters.map((l, i): Placed => {
    const mine = found[i]!.ids.flatMap((id) => byId.get(id) ?? []);
    const otherLeg = l.needs.from.kind === "forwarder" && !found[i]!.sure;
    const lines = mine.map((p) => doneByTrack(l.needs.needs, { track: p.track, delivered: p.stage === "delivered" }, l.at.getTime(), otherLeg));
    const done = lines.length && lines.every(Boolean) ? (lines as TrackLine[]).reduce((a, b) => (b.at > a.at ? b : a)) : null;
    return { ...l, packages: mine, shipments: [...new Set(mine.map(shipmentOf))], done };
  });
}

type Stuck = OwnTrack & { shipment: string; waits: Waiting[] };
const sinceOf = (waits: readonly Waiting[]) => shanghaiDay(new Date(Math.min(...waits.map((w) => w.since))));
/** 轨迹写着在等收件人办事的包裹；一票只列一个。库里先粗筛，是不是在等、等什么由 waitingFor 定 */
async function stuckPackages(db: AppDb): Promise<Map<string, Stuck>> {
  const some = await ownTracks(db, sql`p.stage NOT IN ('awaiting_pickup', 'delivered', 'cancelled') AND EXISTS (SELECT 1 FROM events h WHERE h.object_type = 'package' AND h.object_id = p.id AND h.summary ~* ${`${PAPERS_HINT}|${OWES_HINT}`})`);
  const out = new Map<string, Stuck>();
  for (const p of some) {
    const shipment = shipmentOf(p);
    const waits = out.has(shipment) ? [] : waitingFor(p.track);
    if (waits.length) out.set(shipment, { ...p, shipment, waits });
  }
  if (!out.size) return out;
  // 人已经说办好了的（在首页点了「办好了」，或者在核实队列里处理了），快递还没更新，也不再列；轨迹再催一次才列。
  // 只收同一种事：信要的是证件，轨迹催的税照样列
  const from = new Date(Math.min(...[...out.values()].flatMap((s) => s.waits.map((w) => w.last))));
  const closed = await place(db, await lettersOf(db, and(ne(reviewItems.status, "open"), gte(reviewItems.resolvedAt, from), sql`coalesce(${reviewItems.resolution}->>'action', '') NOT LIKE 'auto%'`)));
  for (const l of closed) {
    for (const id of l.shipments) {
      const waits = out.get(id)?.waits.filter((w) => w.last > l.closedAt!.getTime() || !(l.needs.needs as Errand[]).includes(w.need));
      if (waits?.length) out.get(id)!.waits = waits;
      else out.delete(id);
    }
  }
  return out;
}

/** 首页的一组：一个编号、一个包裹一行，最近的在前。没写编号的信一封一行，附上标题好认。 */
export async function needsTodos(db: AppDb): Promise<TodoItem[]> {
  const [letters, stuck] = await Promise.all([openLetters(db).then((l) => place(db, l)), stuckPackages(db)]);
  const groups = new Map<string, Placed[]>();
  for (const l of letters) {
    if (l.done) continue;
    const key = l.shipments.length === 1 ? l.shipments[0]! : l.ref ? trackingText(l.ref.no) : l.id;
    groups.set(key, [l, ...(groups.get(key) ?? [])]); // 最近的在前
  }
  const rows = [...groups.values()].map((list) => {
    const [last] = list as [Placed];
    const company = list.find((l) => l.needs.from.kind === "forwarder")?.needs.from.company ?? list.find((l) => l.needs.from.company)?.needs.from.company;
    const subject = hideLinks(last.subject).replaceAll("（网址）", "").trim().slice(0, 60);
    const asked: Errand[] = list.flatMap((l) => l.needs.needs);
    const boxes = [...new Set(list.flatMap((l) => l.shipments))].flatMap((s) => stuck.get(s) ?? []);
    const same = boxes.flatMap((b) => b.waits.filter((w) => asked.includes(w.need)));
    // 信里没说、轨迹另外写着要办的：写明是哪一样；一封信说了几个包裹、信里写的是别的号，还要写明是哪个
    const more = boxes.map((b) => ({ ...b, waits: b.waits.filter((w) => !asked.includes(w.need)) })).filter((b) => b.waits.length);
    const what = (b: Stuck) => needsText(b.waits.map((w) => w.need));
    const item: TodoItem = {
      kind: "needs",
      title: needsText([...asked, ...more.flatMap((b) => b.waits.map((w) => w.need))]),
      detail: [
        company ?? "没认出是哪家",
        last.ref ? `${last.ref.label} ${last.ref.no}` : `没写编号${subject ? `：${subject}` : ""}`,
        `最近一封 ${shanghaiDay(last.at)}`,
        `来过 ${list.length} 封`,
        ...(same.length ? [`轨迹也写着在等，从 ${sinceOf(same)} 开始`] : []),
        ...more.map((b) => `${trackingText(last.ref?.no) === b.shipment || !b.trackingNo ? "" : `运单 ${b.trackingNo} `}轨迹写着还要${what(b)}，从 ${sinceOf(b.waits)} 开始等`),
      ].join(" · "),
      thumb: null,
      mail: { reviewIds: list.map((l) => l.id), mailId: last.mailId, warning: senderWarning(list.map((l) => l.needs)), ...(more.length ? { left: needsText(more.flatMap((b) => b.waits.map((w) => w.need))) } : {}) },
      ...(more.length ? { orderId: more[0]!.orderId, packageId: more[0]!.packageId } : {}),
    };
    return { at: last.at.getTime(), item };
  });
  const told = new Set([...groups.values()].flat().flatMap((l) => l.shipments));
  for (const s of stuck.values()) {
    if (told.has(s.shipment)) continue;
    const detail = [carrierName(s.carrier) || "没记是哪家快递", s.trackingNo ? `运单 ${s.trackingNo}` : "", `从 ${sinceOf(s.waits)} 开始等`].filter(Boolean).join(" · ");
    rows.push({ at: Math.max(...s.waits.map((w) => w.last)), item: { kind: "needs", title: needsText(s.waits.map((w) => w.need)), detail, thumb: null, orderId: s.orderId, packageId: s.packageId } });
  }
  return rows.sort((a, b) => b.at - a.at).map((r) => r.item);
}

/** 首页那几封要办的，不算「拿不准，等你看」。 */
export const needsCount = async (db: AppDb): Promise<number> => (await openLetters(db)).length;

/** 来信之后轨迹写着办好了的，核实项一起收掉，写明是照哪一条收的。查到新轨迹、收完信、启动时叫。 */
export async function settleNeeds(db: AppDb): Promise<number> {
  const ready = (await place(db, await openLetters(db))).filter((l) => l.done);
  let done = 0;
  for (const l of ready) {
    const { at, text } = l.done!;
    const box = l.packages[0]!;
    done += await db.transaction(async (raw) => {
      const tx = raw as unknown as AppDb;
      // 等着的时候可能已经被人处理了
      const [still] = await tx.select({ status: reviewItems.status, rowVersion: reviewItems.rowVersion }).from(reviewItems).where(eq(reviewItems.id, l.id)).for("update");
      if (still?.status !== "open") return 0;
      await closeReviewItem(tx, { id: l.id, rowVersion: still.rowVersion }, {
        action: "auto_done", note: `按轨迹收的：${shanghaiDay(new Date(at))}「${text.slice(0, 200)}」`, sideEffect: { orderId: box.orderId, packageId: box.packageId }, actor: "track_job", resolvedBy: "track_job",
      });
      return 1;
    });
  }
  if (done) await db.insert(auditLogs).values({ actor: "track_job", action: "review.needs_done", objectType: "review_item", summary: `要你办的：轨迹写着已经办好，按轨迹收起 ${done} 封信`, diff: { ids: ready.map((l) => l.id) } });
  return done;
}

function idsOf(input: unknown): string[] | null {
  const ids = [...new Set((Array.isArray(input) ? input : []).filter((x): x is string => typeof x === "string" && isUuid(x)))];
  return ids.length && ids.length <= 500 ? ids : null;
}

/** 「办好了」：把列出来的几封一起收掉。别的核实项混进来的不动。 */
export async function finishNeeds(db: AppDb, input: unknown, actor: string): Promise<{ ok: true; done: number; ids: string[] } | { ok: false; message: string }> {
  const ids = idsOf(input);
  if (!ids) return { ok: false, message: "没说是哪几封信" };
  const done = await db.transaction(async (raw) => {
    const tx = raw as unknown as AppDb;
    const rows = await tx.select({ id: reviewItems.id, rowVersion: reviewItems.rowVersion, sourceId: reviewItems.sourceRecordId }).from(reviewItems).where(and(inArray(reviewItems.id, ids), eq(reviewItems.status, "open"))).orderBy(asc(reviewItems.id)).for("update");
    const needs = await needsOfSources(tx, rows.map((r) => r.sourceId));
    const mine = rows.filter((r) => needs.has(r.sourceId ?? ""));
    for (const r of mine) await closeReviewItem(tx, r, { action: "handled", note: "点了「办好了」", actor, resolvedBy: actor });
    if (mine.length) await tx.insert(auditLogs).values({ actor, action: "review.needs_done", objectType: "review_item", summary: `要你办的：办好了，收起 ${mine.length} 封信`, diff: { ids: mine.map((r) => r.id) } });
    return mine.map((r) => r.id);
  });
  return { ok: true, done: done.length, ids: done };
}

/** 「撤销」：点「办好了」收掉的那几封放回来，跟着关掉的待办也放回来。按轨迹收的、在核实队列里处理过的不动。 */
export async function reopenNeeds(db: AppDb, input: unknown, actor: string): Promise<{ ok: true; done: number } | { ok: false; message: string }> {
  const ids = idsOf(input);
  if (!ids) return { ok: false, message: "没说是哪几封信" };
  const done = await db.transaction(async (raw) => {
    const tx = raw as unknown as AppDb;
    const rows = await tx
      .select({ id: reviewItems.id, rowVersion: reviewItems.rowVersion, at: reviewItems.resolvedAt })
      .from(reviewItems)
      .where(and(inArray(reviewItems.id, ids), eq(reviewItems.status, "resolved"), sql`${reviewItems.resolution}->>'action' = 'handled'`))
      .orderBy(asc(reviewItems.id))
      .for("update");
    for (const r of rows) {
      await tx.update(reviewItems).set({ status: "open", resolution: null, resolvedBy: null, resolvedAt: null, rowVersion: r.rowVersion + 1 }).where(eq(reviewItems.id, r.id));
      // 只放回那一下一起关的；更早自己勾掉的待办不动
      if (r.at) await tx.update(tasks).set({ status: "open", completedAt: null }).where(and(eq(tasks.objectType, "review_item"), eq(tasks.objectId, r.id), eq(tasks.status, "done"), eq(tasks.completedAt, r.at)));
    }
    if (rows.length) await tx.insert(auditLogs).values({ actor, action: "review.needs_undo", objectType: "review_item", summary: `要你办的：撤销「办好了」，放回 ${rows.length} 封信`, diff: { ids: rows.map((r) => r.id) } });
    return rows.length;
  });
  return { ok: true, done };
}
