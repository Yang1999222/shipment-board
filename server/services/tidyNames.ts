/**
 * v3.7 旧数据统一写法。只在用户点了才改，全部在一个事务里，改了什么写进操作记录。
 *
 * - 平台、承运商：认得出的改成统一写法；认不出、只差大小写空格的，改成用得最多的那种。
 * - 承运商一格里写成了运单号的（v3.9.1 以前页面会这么存）：按单号认出来的改成它，认不出就清空。
 * - 「本地录入」「邮件导入」不是平台：订单号看得出站点的给建议，选了才改。
 * - 改完会和另一单撞成同一个键的不改，列出来让人先合并。说过「不是重复的」，和「重复的订单」里
 *   现在看不到、没法先合并的，照改，合并键先不换（后一种改完就会列到「重复的订单」里）。
 * - 手动锁定的字段也改写法（意思没变），锁还在。
 */
import { eq, sql } from "drizzle-orm";
import type { NameConflict, TidyNames, TidyNamesResult } from "../../shared/contracts/tidyNames.ts";
import { AMAZON_SITES, siteFromOrderNo } from "../../shared/domain/amazonSite.ts";
import { isPlaceholderPlatform, nameLabels, realCarrier } from "../../shared/domain/names.ts";
import { cleanOrderNo } from "../../shared/domain/orderNo.ts";
import { sameOrderKey } from "../../shared/domain/sameOrder.ts";
import { guessCarrier } from "../../shared/domain/tracking.ts";
import { shownNote } from "../../shared/domain/orderNote.ts";
import { lockFields } from "../../src/domain/fields.ts";
import { buildMergeKey, buildTrackingKey } from "../../src/domain/mergeKey.ts";
import type { AppDb } from "../db/client.ts";
import { jsonRows } from "../db/jsonRows.ts";
import { keep } from "../db/keep.ts";
import { auditLogs, consolidations, orders, packageLegs, packages, productPresets } from "../db/schema.ts";
import { currentActor } from "../identity.ts";
import { backfillMailAmounts } from "./mailIngest/amounts.ts";
import { apartGroups, apartIn } from "./orders/apart.ts";
import { asFieldLocks } from "./orders/writes.ts";
import { savedPlatform } from "./savedNames.ts";
import { itemRows, packageRows } from "./stock/rows.ts";
import { enqueueNotionMirrorJob } from "./syncJobs.ts";

type OrderRow = Awaited<ReturnType<typeof readOrders>>[number];
type OrderEdit = { row: OrderRow; platform: string; orderNo: string | null; mergeKey: string | null; picked: boolean };

const readOrders = (db: AppDb) =>
  jsonRows(db, orders, { id: orders.id, platform: orders.platform, orderNo: orders.orderNo, accountKey: orders.accountKey, mergeKey: orders.mergeKey, notes: orders.notes, fieldLocks: orders.fieldLocks, v: orders.rowVersion }, { orderBy: sql`${orders.createdAt}, ${orders.id}` });

/** 算出要改什么，不写库。picks：用户给占位单选的平台。 */
async function plan(db: AppDb, picks: Map<string, string>, groups: readonly string[][]) {
  const rows = await readOrders(db);
  const items = await itemRows(db);
  const itemOf = new Map<string, string>();
  for (const i of items) if (!itemOf.has(i.orderId)) itemOf.set(i.orderId, i.name);
  const titleOf = (o: OrderRow) => (itemOf.get(o.id) || shownNote(o.notes) || "没有商品名").slice(0, 120);

  const apart = apartIn(groups);
  const platformOf = nameLabels("platform", rows.map((o) => o.platform));
  const holders = new Map<string, Set<string>>();
  const hold = (key: string | null, id: string) => {
    if (key) holders.set(key, (holders.get(key) ?? new Set()).add(id));
  };
  for (const o of rows) hold(o.mergeKey ?? buildMergeKey(o), o.id);

  const edits: OrderEdit[] = [];
  const conflicts: NameConflict[] = [];
  const unknown: TidyNames["unknown"] = [];
  for (const row of rows) {
    const placeholder = isPlaceholderPlatform(row.platform);
    const pick = placeholder ? picks.get(row.id) : undefined;
    const orderNo = row.orderNo == null ? null : cleanOrderNo(row.orderNo) || null;
    const platform = pick ?? (placeholder ? row.platform : platformOf(row.platform));
    if (placeholder && !pick) {
      const site = siteFromOrderNo(orderNo);
      unknown.push({ orderId: row.id, orderNo: row.orderNo, name: titleOf(row), platform: row.platform, suggest: site ? AMAZON_SITES[site].platform : null });
    }
    if (platform === row.platform && orderNo === row.orderNo) continue;
    let mergeKey = buildMergeKey({ platform, orderNo, accountKey: row.accountKey });
    const others = mergeKey ? [...(holders.get(mergeKey) ?? [])].filter((id) => id !== row.id) : [];
    const listed = sameOrderKey(row) !== "" && sameOrderKey(row) === sameOrderKey({ platform, orderNo, accountKey: row.accountKey });
    if (others.length && (!listed || others.every((id) => apart(row.id, id)))) mergeKey = row.mergeKey;
    else if (others.length) {
      conflicts.push({ orderId: row.id, orderNo: row.orderNo, name: titleOf(row), platform: row.platform, to: platform });
      continue;
    }
    hold(mergeKey, row.id);
    edits.push({ row, platform, orderNo, mergeKey, picked: pick !== undefined });
  }

  const pkgs = (await packageRows(db)).map((p) => ({ id: p.id, carrier: p.carrier, no: p.trackingNo }));
  const legs = await jsonRows(db, packageLegs, { id: packageLegs.id, packageId: packageLegs.packageId, carrier: packageLegs.carrier, no: packageLegs.trackingNo });
  const boxes = await db.select({ id: consolidations.id, carrier: consolidations.carrier, no: consolidations.trackingNo }).from(consolidations);
  const carrierOf = nameLabels("carrier", [...pkgs, ...legs].map((r) => r.carrier));
  const respell = <T extends { carrier: string | null; no: string | null }>(list: T[]) =>
    list.flatMap((r) => {
      if (r.carrier == null) return [];
      const to = carrierOf(r.carrier && !realCarrier(r.carrier, r.no) ? guessCarrier(r.no ?? "")?.name : r.carrier);
      return to !== r.carrier ? [{ ...r, from: r.carrier, to: to || null }] : [];
    });
  return { edits, conflicts, unknown, platformOf, pkgs: respell(pkgs), legs: respell(legs), boxes: respell(boxes) };
}

type Plan = Awaited<ReturnType<typeof plan>>;

function changesOf(p: Plan): TidyNames["changes"] {
  const seen = new Map<string, { kind: TidyNames["changes"][number]["kind"]; from: string; to: string; ids: Set<string> }>();
  const add = (kind: TidyNames["changes"][number]["kind"], from: string, to: string | null, id: string) => {
    if (from === (to ?? "")) return;
    const k = JSON.stringify([kind, from, to]);
    const c = seen.get(k) ?? { kind, from, to: to ?? "", ids: new Set<string>() };
    c.ids.add(id);
    seen.set(k, c);
  };
  for (const e of p.edits) {
    add("platform", e.row.platform, e.platform, e.row.id);
    if (e.row.orderNo != null) add("orderNo", e.row.orderNo, e.orderNo, e.row.id);
  }
  for (const r of p.pkgs) add("carrier", r.from, r.to, r.id);
  for (const r of p.legs) add("carrier", r.from, r.to, r.packageId);
  for (const r of p.boxes) add("carrier", r.from, r.to, `box:${r.id}`);
  const rank = { platform: 0, carrier: 1, orderNo: 2 };
  return [...seen.values()]
    .map(({ ids, ...c }) => ({ ...c, count: ids.size }))
    .sort((a, b) => rank[a.kind] - rank[b.kind] || b.count - a.count || (a.from < b.from ? -1 : 1));
}

/** 除了「分开留着」的几组（操作记录里的，另外比）看的表。多读了一张就要加进来。 */
export const TIDY_NAME_TABLES = ["orders", "order_items", "packages", "package_legs", "consolidations"];

export async function previewTidyNames(db: AppDb): Promise<TidyNames> {
  const groups = await apartGroups(db);
  return keep(db, "tidy_names", TIDY_NAME_TABLES, async () => {
    const p = await plan(db, new Map(), groups);
    return { ok: true, changes: changesOf(p), unknown: p.unknown, conflicts: p.conflicts, orders: p.edits.length };
  }, JSON.stringify(groups));
}

export type TidyFail = { ok: false; status: number; message: string };
const fail = (message: string): TidyFail => ({ ok: false, status: 400, message });

export async function applyTidyNames(db: AppDb, raw: unknown): Promise<TidyNamesResult | TidyFail> {
  const body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  if (body.apply !== true) return fail("没有确认，什么都没改");
  const given = body.platforms ?? {};
  if (typeof given !== "object" || Array.isArray(given)) return fail("选的平台读不懂");
  const wanted = Object.entries(given as Record<string, unknown>);
  for (const [, name] of wanted) {
    if (typeof name !== "string" || !name.trim() || name.length > 80) return fail("平台名称要填 1 到 80 个字");
    if (isPlaceholderPlatform(name)) return fail(`「${name.trim()}」不是平台，换一个`);
  }

  const done = await db.transaction(async (t) => {
    const tx = t as unknown as AppDb;
    const picks = new Map<string, string>();
    for (const [id, name] of wanted) picks.set(id, await savedPlatform(tx, name as string));
    const p = await plan(tx, picks, await apartGroups(tx));
    const now = new Date();
    const actor = currentActor();

    for (const e of p.edits) {
      await tx
        .update(orders)
        .set({
          platform: e.platform,
          orderNo: e.orderNo,
          mergeKey: e.mergeKey,
          rowVersion: e.row.v + 1,
          // 人选的平台：和在详情里改一样，以后邮件不再动它。只改写法的不动 updatedAt，清单顺序不乱
          ...(e.picked ? { siteSource: "manual", fieldLocks: lockFields(asFieldLocks(e.row.fieldLocks), ["platform"], { lockedBy: actor, reason: "human_patch" }), updatedAt: now } : {}),
        })
        .where(eq(orders.id, e.row.id));
      await enqueueNotionMirrorJob(tx, e.row.id, { targetVersion: e.row.v + 1 });
    }
    for (const r of p.pkgs) await tx.update(packages).set({ carrier: r.to, carrierTrackingKey: buildTrackingKey(r.to, r.no) }).where(eq(packages.id, r.id));
    for (const r of p.legs) await tx.update(packageLegs).set({ carrier: r.to, carrierTrackingKey: buildTrackingKey(r.to, r.no) }).where(eq(packageLegs.id, r.id));
    for (const r of p.boxes) await tx.update(consolidations).set({ carrier: r.to }).where(eq(consolidations.id, r.id));
    // 常用商品记的平台跟着改
    const presets: { id: string; from: string; to: string }[] = [];
    for (const preset of await tx.select({ id: productPresets.id, platform: productPresets.platform }).from(productPresets)) {
      if (!preset.platform || isPlaceholderPlatform(preset.platform)) continue;
      const to = p.platformOf(preset.platform);
      if (to === preset.platform) continue;
      await tx.update(productPresets).set({ platform: to }).where(eq(productPresets.id, preset.id));
      presets.push({ id: preset.id, from: preset.platform, to });
    }

    const changedPackages = new Set([...p.pkgs.map((r) => r.id), ...p.legs.map((r) => r.packageId)]).size;
    if (p.edits.length || changedPackages || p.boxes.length || presets.length) {
      await tx.insert(auditLogs).values({
        actor,
        action: "names.tidy",
        objectType: "system",
        summary: `统一写法：${p.edits.length} 单、${changedPackages} 个包裹${presets.length ? `、${presets.length} 个常用商品` : ""}`,
        diff: {
          orders: p.edits.map((e) => ({ id: e.row.id, from: { platform: e.row.platform, orderNo: e.row.orderNo }, to: { platform: e.platform, orderNo: e.orderNo }, picked: e.picked })),
          packages: p.pkgs.map((r) => ({ id: r.id, from: r.from, to: r.to })),
          legs: p.legs.map((r) => ({ id: r.id, from: r.from, to: r.to })),
          boxes: p.boxes.map((r) => ({ id: r.id, from: r.from, to: r.to })),
          presets,
          skipped: p.conflicts.map((c) => c.orderId),
        },
      });
    }
    return { orders: p.edits.length, packages: changedPackages, skipped: p.conflicts, moved: p.edits.some((e) => e.platform !== e.row.platform) };
  });
  const { moved, ...result } = done;
  // 平台对了，信里的价格才认得准：马上补，不用等明天。没补上也不算改写法失败，每日同步还会再补
  const priced = moved
    ? await backfillMailAmounts(db).then((r) => r.filled, (err) => {
        console.error(`[统一写法] 价格没补上：${(err as Error).message}`);
        return 0;
      })
    : 0;
  return { ok: true, ...result, priced };
}
