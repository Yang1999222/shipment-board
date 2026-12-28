/**
 * 转运商信里写的费用 → 建议记成转运费，点了才记（R1.4 的录入仍归 services/costs.ts）。
 *
 * - 只看转运商发的信；早先存下的信没有发件人，正文里有转运商的网址、又正好是账单版式的也算。
 * - 信里写的单号要在看板里对得上包裹。
 * - 一个包裹记在包裹上；几个包裹正好是看板里的一箱，记在那一箱上，照原来的规则分摊。
 * - 同一个包裹（箱子）已经有一样金额、币种的费用，算记过了，不再列。
 * - 处理过的信在 source_records.process_result.forwarderFee 留记号；同一笔（包裹有重叠、金额一样）的另一封信也跟着不列。
 * - 同一个包裹两封信写的钱不一样，两封都列，旧的那封写明有更新的一封，默认不勾。
 */
import { and, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { ForwarderFee, ForwarderFeesDone } from "../../shared/contracts/forwarderFees.ts";
import type { CostScope } from "../../shared/domain/costs.ts";
import { readForwarderMail, type ForwarderMail } from "../../shared/domain/forwarderMail.ts";
import type { AppDb } from "../db/client.ts";
import { itemOrder } from "../db/itemOrder.ts";
import { auditLogs, consolidationPackages, costEntries, orderItems, sourceRecords } from "../db/schema.ts";
import { currentActor } from "../identity.ts";
import { fail, type StockFail } from "./actionResult.ts";
import { addCost } from "./costs.ts";
import { feeKey } from "./feeKey.ts";
import { detectForwarder, forwarderName } from "./forwarding.ts";
import { shanghaiDay } from "./fxRates.ts";
import { isTrustedSender } from "./mailIngest/senders.ts";
import { trackingOwners, trackingText } from "./orders.ts";

const done = sql<{ did: "add" | "skip"; key: string } | null>`${sourceRecords.processResult}->'forwarderFee'`;
/** 库里先粗筛，认不认由下面的 readMail 定 */
const HINT = "(my ?us|buy ?(&|and|＆) ?ship|buyandship|jchere|日本代购网|集运|转运|集運|轉運)";
const looksForwarder = or(sql`${sourceRecords.sender} ~* ${HINT}`, sql`${sourceRecords.subject} ~* ${HINT}`, sql`${sourceRecords.linkHosts} ~* ${HINT}`);

/** 正文里转运商的网址（邮箱地址不算） */
const SITE = /(?<![\w@.-])(?:[\w-]+\.)*(?:buyandship|myus|jchere)\.[a-z]{2,}/i;
const mentionsSite = sql`${sourceRecords.rawText} ~* '(buyandship|myus|jchere)[.][a-z]'`;

type Fee = ForwarderFee & { scope: { type: CostScope; id: string } | null; key: string };
type Read = ForwarderMail & { forwarder: string | null };
/** 邮件正文存下后不变，读过一次就记住。 */
const known = new WeakMap<object, Map<string, Read | null>>();

function readMail(m: { subject: string | null; sender: string | null; linkHosts: string | null; body: string | null }): Read | null {
  if (/@[a-z0-9.-]*amazon\./i.test(m.sender ?? "") || !isTrustedSender(m.sender)) return null;
  const named = detectForwarder(`${m.sender ?? ""}\n${m.subject ?? ""}\n${m.linkHosts ?? ""}`);
  const site = named ? null : SITE.exec(m.body ?? "")?.[0];
  const titled = /集运|转运|集運|轉運/.test(m.subject ?? "");
  if (!named && !titled && !site) return null;
  const read = readForwarderMail({ subject: m.subject, body: m.body });
  // 只在正文里提到转运商网址的，版式也要对得上：别的信也可能贴一个链接
  if (!named && !titled && !read?.bill) return null;
  const who = named ?? detectForwarder(site);
  // 没写钱的信（只说到仓了）不用列
  return read && (read.amount != null || read.problem) ? { ...read, forwarder: who ? forwarderName(who) : null } : null;
}

async function pending(db: AppDb): Promise<Fee[]> {
  const kept = and(inArray(sourceRecords.processStatus, ["processed", "ignored"]), isNotNull(sourceRecords.rawText));
  let memo = known.get(db);
  if (!memo) known.set(db, (memo = new Map()));
  const fresh = (await db.select({ id: sourceRecords.id }).from(sourceRecords).where(kept)).flatMap((m) => (memo.has(m.id) ? [] : [m.id]));
  for (let i = 0; i < fresh.length; i += 200) {
    const part = fresh.slice(i, i + 200);
    for (const m of await db.select({ id: sourceRecords.id, subject: sourceRecords.subject, sender: sourceRecords.sender, linkHosts: sourceRecords.linkHosts, body: sourceRecords.rawText }).from(sourceRecords).where(and(inArray(sourceRecords.id, part), or(looksForwarder, mentionsSite)))) memo.set(m.id, readMail(m));
    // 不相干的也记住，正文只扫一遍
    for (const id of part) if (!memo.has(id)) memo.set(id, null);
    // 第一次要扫几千封，让一让别的请求
    await new Promise((r) => setImmediate(r));
  }
  const useful = [...memo].flatMap(([id, read]) => (read ? [id] : []));
  if (!useful.length) return [];
  const mails = await db
    .select({ id: sourceRecords.id, subject: sourceRecords.subject, receivedAt: sourceRecords.receivedAt, done })
    .from(sourceRecords)
    .where(and(inArray(sourceRecords.id, useful), kept))
    .orderBy(desc(sourceRecords.receivedAt), sourceRecords.id);
  const open = mails.flatMap((m) => {
    const read = memo.get(m.id);
    return read && !m.done ? [{ ...m, read }] : [];
  });
  if (!open.length) return [];

  const [owners, boxRows, costs] = await Promise.all([
    trackingOwners(db),
    db.select({ box: consolidationPackages.consolidationId, pkg: consolidationPackages.packageId }).from(consolidationPackages).where(eq(consolidationPackages.role, "inbound")),
    db.select({ type: costEntries.scopeType, id: costEntries.scopeId, kind: costEntries.kind, amount: costEntries.amount, currency: costEntries.currency }).from(costEntries),
  ]);
  const boxes = new Map<string, string[]>();
  for (const b of boxRows) boxes.set(b.box, [...(boxes.get(b.box) ?? []), b.pkg]);
  const orderIds = [...new Set(open.flatMap((m) => m.read.trackingNos.flatMap((n) => (owners.get(trackingText(n)) ?? []).map((o) => o.orderId))))];
  const goods = orderIds.length ? await db.select({ orderId: orderItems.orderId, name: orderItems.name }).from(orderItems).where(and(inArray(orderItems.orderId, orderIds), eq(orderItems.cancelled, false))).orderBy(...itemOrder) : [];

  const handled = mails.flatMap((m) => (m.done ? [paidFor(m.done.key)] : []));
  const today = shanghaiDay();
  const out: Fee[] = [];
  for (const { read, ...m } of open) {
    const found = (nos: string[]) => nos.map((no) => ({ no, owners: owners.get(trackingText(no)) ?? [] })).filter((h) => h.owners.length);
    // 写明是包裹的优先：信里的派送单号可能也登记在看板上，那是合箱以后的，不是要分摊的货
    const inbound = found(read.parcels);
    const hits = inbound.length ? inbound : found(read.trackingNos);
    const packageIds = [...new Set(hits.flatMap((h) => h.owners.map((o) => o.packageId)))].sort();
    const inOrders = [...new Set(hits.flatMap((h) => h.owners.map((o) => o.orderId)))];
    const mine = [...boxes].filter(([, pkgs]) => pkgs.some((p) => packageIds.includes(p)));
    const box = packageIds.length > 1 ? mine.find(([, pkgs]) => pkgs.length === packageIds.length && packageIds.every((p) => pkgs.includes(p))) : undefined;
    const scope: Fee["scope"] = box ? { type: "consolidation", id: box[0] } : packageIds.length === 1 ? { type: "package", id: packageIds[0]! } : null;
    const reason = read.problem
      ?? (!read.trackingNos.length ? "信里没写单号，不知道是哪个包裹的"
        : !packageIds.length ? "信里的单号在看板里找不到包裹"
          : !scope ? `信里说到 ${packageIds.length} 个包裹，看板里不是正好一箱。先把它们合箱，再回来记` : null);
    const key = read.amount == null || !packageIds.length ? m.id : feeKey(packageIds, read.amount, read.currency);
    if (handled.some((h) => samePayment(h, paidFor(key)))) continue;
    // 记在包裹上、它在的箱子上，或箱里别的包裹上的，都算这里的费用
    const near = new Set([...packageIds, ...mine.map(([id]) => id)]);
    const booked = costs.filter((c) => near.has(c.id) && c.kind !== "deposit_refund");
    if (read.amount != null && booked.some((c) => Number(c.amount) === read.amount && c.currency === read.currency)) continue;
    const other = booked.find((c) => c.kind === "forwarding_fee");
    const strange = read.parcels.filter((no) => !hits.some((h) => h.no === no));
    const notes = [
      other && `这里已经记过一笔转运费 ${Number(other.amount)} ${other.currency}，确认不是同一笔再记`,
      strange.length && `信里还有看板里没有的包裹（${strange.slice(0, 3).join("、")}），确认这笔钱只是上面这些货的`,
    ].filter(Boolean);
    // 按信里单号的先后，每次打开显示的都一样
    const names = [...new Set(inOrders.flatMap((id) => goods.filter((g) => g.orderId === id).map((g) => g.name)))];
    out.push({
      mailId: m.id, day: [shanghaiDay(m.receivedAt), today].sort()[0]!, kind: read.kind, forwarder: read.forwarder, subject: m.subject ?? "",
      trackingNos: hits.length ? hits.map((h) => h.no) : read.trackingNos.slice(0, 5), weightText: read.weightText,
      amount: read.amount == null ? null : String(read.amount), currency: read.currency, orderIds: inOrders, packageIds,
      name: names.length > 1 ? `${names[0]} 等 ${names.length} 种` : (names[0] ?? ""), reason,
      note: !reason && notes.length ? notes.join("；") : null,
      scope, key,
    });
  }
  return oncePerPayment(out);
}

/** 记号里的「包裹|金额|币种」拆开；没有包裹或金额的信只认它自己。 */
const paidFor = (key: string) => {
  const [packages = "", amount, currency] = key.split("|");
  return { packages: packages.split(","), money: amount && currency ? `${Number(amount)} ${currency}` : null };
};
const overlap = (a: readonly string[], b: readonly string[]) => a.some((x) => b.includes(x));
/** 同一笔钱：包裹有重叠，金额和币种一样。到仓信说一个包裹、发出信说一整箱，也是这一笔。 */
const samePayment = (a: ReturnType<typeof paidFor>, b: ReturnType<typeof paidFor>) => a.money !== null && a.money === b.money && overlap(a.packages, b.packages);

/** 传进来是新信在前。同一笔只留一条：先留能记的，再留新的。同一个包裹几封信写的钱不一样，旧的加一句提醒。 */
function oncePerPayment(list: Fee[]): Fee[] {
  const kept = new Set<Fee>();
  for (const f of [...list.filter((x) => !x.reason), ...list.filter((x) => x.reason)])
    if (![...kept].some((k) => samePayment(paidFor(k.key), paidFor(f.key)))) kept.add(f);
  const shown = list.filter((f) => kept.has(f));
  return shown.map((f, i) => {
    const newer = f.reason || f.amount == null ? undefined : shown.slice(0, i).find((n) => n.amount != null && overlap(n.packageIds, f.packageIds));
    return newer ? { ...f, note: [`同一个包裹，${newer.day} 又来了一封写 ${Number(newer.amount)} ${newer.currency}，多半以新的为准，别记两笔`, f.note].filter(Boolean).join("；") } : f;
  });
}

export async function forwarderFees(db: AppDb): Promise<ForwarderFee[]> {
  return (await pending(db)).map(({ scope: _scope, key: _key, ...f }) => f);
}

const idList = (raw: unknown) => [...new Set(Array.isArray(raw) ? raw : [])].filter((x): x is string => typeof x === "string").slice(0, 500);

/** 记成转运费（apply），或以后不再提示（skip）。有一封记不了就整批不记。 */
export async function resolveForwarderFees(db: AppDb, raw: { apply?: unknown; skip?: unknown }): Promise<ForwarderFeesDone | StockFail> {
  const apply = idList(raw.apply);
  const skip = idList(raw.skip).filter((id) => !apply.includes(id));
  if (!apply.length && !skip.length) return fail(400, "没有选费用");
  const list = new Map((await pending(db)).map((f) => [f.mailId, f]));
  const chosen = [...apply, ...skip].map((id) => list.get(id));
  if (chosen.some((f) => !f)) return fail(409, "有的费用已经处理过了，刷新看看。");
  const stuck = apply.map((id) => list.get(id)!).find((f) => f.reason || !f.scope);
  if (stuck) return fail(400, `这笔还不能记：${stuck.reason}`);
  try {
    return await db.transaction(async (rawTx) => {
      const tx = rawTx as unknown as AppDb;
      for (const f of chosen as Fee[]) {
        const did = apply.includes(f.mailId) ? "add" : "skip";
        // 两个人同时点：后到的那次看到记号就整批退回
        const [row] = await tx.select({ done }).from(sourceRecords).where(eq(sourceRecords.id, f.mailId)).for("update");
        if (!row || row.done) throw new Refused(409, "有的费用刚被处理过，刷新看看。");
        if (did === "add") {
          const note = [`${f.forwarder ?? "转运商"}邮件`, f.weightText].filter(Boolean).join(" · ");
          const r = await addCost(tx, f.scope!.type, f.scope!.id, { kind: "forwarding_fee", amount: f.amount, currency: f.currency, paidDay: f.day, note });
          if (!r.ok) throw new Refused(r.status, r.message);
        }
        await tx.update(sourceRecords).set({ processResult: sql`coalesce(${sourceRecords.processResult}, '{}'::jsonb) || ${JSON.stringify({ forwarderFee: { did, key: f.key } })}::jsonb` }).where(eq(sourceRecords.id, f.mailId));
        if (did === "skip") await tx.insert(auditLogs).values({ actor: currentActor(), action: "forwarder_fee.skip", objectType: "source_record", objectId: f.mailId, summary: "转运商邮件里的费用：不用记", diff: { amount: f.amount, currency: f.currency } });
      }
      return { ok: true as const, added: apply.length, skipped: skip.length };
    });
  } catch (e) {
    if (e instanceof Refused) return fail(e.status, e.message);
    throw e;
  }
}

class Refused extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}
