/**
 * v2.37.0 标签与分类：建 / 改 / 删 / 排序标签，给订单打标签（单个、批量）。
 * 订单列表只带 tagIds（buildOrderList），名字和颜色从 GET /api/tags 取，
 * 所以改名、换颜色不用重读订单。每次改动都写审计。
 */
import { and, asc, count, eq, inArray, ne, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { auditLogs, orderItems, orders, orderTags, tags } from "../db/schema.ts";
import { matchKeyword, parseKeywords, presetOf, SHIPPING_PRESETS } from "../../src/domain/shippingTags.ts";
import { currentActor } from "../identity.ts";
import { lockOrder, orderGone } from "./orders/lock.ts";
import {
  isTagColor,
  nextTagColor,
  normalizeTagName,
  ORDER_TAG_MAX,
  TAG_APPLY_MAX,
  TAG_MAX,
  tagNameKey,
  tagNameProblem,
} from "../../src/domain/tags.ts";

export type TagView = {
  id: string;
  name: string;
  color: string;
  sortOrder: number;
  count: number;
  /** v2.44.0 转运标签 */
  preset: string | null;
  icon: string | null;
  keywords: string[];
  auto: boolean;
};

/** v2.44.0 「dismissed」那行不算这单的标签 */
const live = ne(orderTags.source, "dismissed");

export type TagFail = { ok: false; status: number; code: string; message: string; field?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (status: number, code: string, message: string, field?: string): TagFail => ({ ok: false, status, code, message, field });

export async function listTags(db: AppDb): Promise<TagView[]> {
  const rows = await db.select().from(tags).orderBy(asc(tags.sortOrder), asc(tags.createdAt));
  const counts = await db.select({ tagId: orderTags.tagId, n: count() }).from(orderTags).where(live).groupBy(orderTags.tagId);
  const byTag = new Map(counts.map((c) => [c.tagId, Number(c.n)]));
  return rows.map((t) => ({
    id: t.id,
    name: t.name,
    color: t.color,
    sortOrder: t.sortOrder,
    count: byTag.get(t.id) || 0,
    preset: t.preset ?? null,
    // 预设的图标以代码里的为准（以后换图标，旧标签跟着换）
    icon: presetOf(t.preset)?.icon ?? t.icon ?? null,
    keywords: t.keywords ?? [],
    auto: Boolean(t.autoTag),
  }));
}

/** 订单 → 标签 id（按标签的排序）。给订单列表 / 订单详情用。 */
export async function tagIdsByOrder(db: AppDb, orderIds: string[] | "all"): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (orderIds !== "all" && !orderIds.length) return out;
  const rows = await db
    .select({ orderId: orderTags.orderId, tagId: orderTags.tagId })
    .from(orderTags)
    .innerJoin(tags, eq(orderTags.tagId, tags.id))
    .where(orderIds === "all" ? live : and(live, inArray(orderTags.orderId, orderIds)))
    .orderBy(asc(tags.sortOrder), asc(tags.createdAt));
  for (const r of rows) {
    const list = out.get(r.orderId);
    if (list) list.push(r.tagId);
    else out.set(r.orderId, [r.tagId]);
  }
  return out;
}

async function audit(db: AppDb, action: string, objectType: string, objectId: string | null, summary: string, diff?: unknown) {
  await db.insert(auditLogs).values({ actor: currentActor(), action, objectType, objectId, summary, diff: diff ?? null });
}

async function viewOf(db: AppDb, id: string): Promise<TagView | null> {
  return (await listTags(db)).find((t) => t.id === id) || null;
}

async function nameTaken(db: AppDb, name: string, exceptId?: string): Promise<boolean> {
  const [row] = await db.select({ id: tags.id }).from(tags).where(eq(tags.nameKey, tagNameKey(name)));
  return Boolean(row && row.id !== exceptId);
}

export async function createTag(db: AppDb, body: Record<string, unknown>): Promise<{ ok: true; tag: TagView; tagged: number } | TagFail> {
  const problem = tagNameProblem(body.name);
  if (problem) return fail(400, "invalid_field", problem, "name");
  const name = normalizeTagName(body.name as string);
  if (body.color != null && !isTagColor(body.color)) return fail(400, "invalid_field", "不认识这个颜色", "color");
  const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(tags);
  if (Number(n) >= TAG_MAX) return fail(400, "too_many", `最多 ${TAG_MAX} 个标签，先删掉不用的`);
  if (await nameTaken(db, name)) return fail(409, "duplicate", `已经有「${name}」这个标签了`, "name");
  const [{ max } = { max: 0 }] = await db.select({ max: sql<number>`coalesce(max(${tags.sortOrder}), 0)` }).from(tags);
  const used = isTagColor(body.color) ? [] : (await db.select({ color: tags.color }).from(tags)).map((r) => r.color);
  const color = isTagColor(body.color) ? body.color : nextTagColor(used);
  const keywords = parseKeywords(body.keywords);
  const autoTag = body.auto === true && keywords.length > 0;
  const [row] = await db
    .insert(tags)
    .values({ name, nameKey: tagNameKey(name), color, sortOrder: Number(max) + 1, keywords, autoTag })
    .returning();
  await audit(db, "tag.create", "tag", row!.id, `新建标签「${name}」`, { color, keywords, autoTag });
  const tagged = autoTag ? (await autoTagOrders(db, "all", [row!.id])).tagged : 0;
  return { ok: true, tag: (await viewOf(db, row!.id))!, tagged };
}

export async function updateTag(
  db: AppDb,
  id: string,
  body: Record<string, unknown>,
): Promise<{ ok: true; tag: TagView; tagged: number } | TagFail> {
  if (!UUID.test(id)) return fail(404, "not_found", "没有这个标签");
  const [cur] = await db.select().from(tags).where(eq(tags.id, id));
  if (!cur) return fail(404, "not_found", "没有这个标签");
  const patch: Partial<typeof tags.$inferInsert> = {};
  const bits: string[] = [];
  if (body.name !== undefined) {
    const problem = tagNameProblem(body.name);
    if (problem) return fail(400, "invalid_field", problem, "name");
    const name = normalizeTagName(body.name as string);
    if (name !== cur.name) {
      if (await nameTaken(db, name, id)) return fail(409, "duplicate", `已经有「${name}」这个标签了`, "name");
      patch.name = name;
      patch.nameKey = tagNameKey(name);
      bits.push(`改名「${cur.name}」→「${name}」`);
    }
  }
  if (body.color !== undefined) {
    if (!isTagColor(body.color)) return fail(400, "invalid_field", "不认识这个颜色", "color");
    if (body.color !== cur.color) {
      patch.color = body.color;
      bits.push(`颜色 ${cur.color} → ${body.color}`);
    }
  }
  // v2.44.0 关键词和自动识别（没有关键词时自动识别没有意义，存成关）
  let rulesOn = false;
  if (body.keywords !== undefined || body.auto !== undefined) {
    const keywords = body.keywords !== undefined ? parseKeywords(body.keywords) : (cur.keywords ?? []);
    const autoTag = (body.auto !== undefined ? body.auto === true : cur.autoTag) && keywords.length > 0;
    const sameWords = keywords.join("\u0001") === (cur.keywords ?? []).join("\u0001");
    if (!sameWords) {
      patch.keywords = keywords;
      bits.push(keywords.length ? `关键词 ${keywords.join("、")}` : "清空关键词");
    }
    if (autoTag !== cur.autoTag) {
      patch.autoTag = autoTag;
      bits.push(autoTag ? "开启自动识别" : "关闭自动识别");
    }
    rulesOn = autoTag && (!sameWords || autoTag !== cur.autoTag);
  }
  if (bits.length) {
    await db
      .update(tags)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(tags.id, id));
    await audit(db, "tag.update", "tag", id, `标签「${patch.name || cur.name}」：${bits.join("，")}`, patch);
  }
  const tagged = rulesOn ? (await autoTagOrders(db, "all", [id])).tagged : 0;
  return { ok: true, tag: (await viewOf(db, id))!, tagged };
}

/** 按给出的顺序重新排（没列出的排在后面，顺序不变）。 */
export async function reorderTags(db: AppDb, ids: unknown): Promise<{ ok: true; tags: TagView[] } | TagFail> {
  if (!Array.isArray(ids) || !ids.every((x) => typeof x === "string")) return fail(400, "invalid_field", "ids 要是标签 id 列表", "ids");
  const all = await db.select({ id: tags.id }).from(tags).orderBy(asc(tags.sortOrder), asc(tags.createdAt));
  const known = new Set(all.map((t) => t.id));
  const wanted = [...new Set(ids as string[])].filter((x) => known.has(x));
  const order = [...wanted, ...all.map((t) => t.id).filter((x) => !wanted.includes(x))];
  await db.transaction(async (tx) => {
    for (let i = 0; i < order.length; i++) await tx.update(tags).set({ sortOrder: i + 1 }).where(eq(tags.id, order[i]!));
  });
  await audit(db, "tag.reorder", "tag", null, "调整标签顺序");
  return { ok: true, tags: await listTags(db) };
}

export async function deleteTag(db: AppDb, id: string): Promise<{ ok: true; removedFrom: number } | TagFail> {
  if (!UUID.test(id)) return fail(404, "not_found", "没有这个标签");
  const [cur] = await db.select().from(tags).where(eq(tags.id, id));
  if (!cur) return fail(404, "not_found", "没有这个标签");
  const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(orderTags).where(eq(orderTags.tagId, id));
  await db.delete(tags).where(eq(tags.id, id));
  await audit(db, "tag.delete", "tag", id, `删除标签「${cur.name}」（从 ${Number(n)} 单上去掉）`, { name: cur.name, color: cur.color });
  return { ok: true, removedFrom: Number(n) };
}

async function existingTagIds(db: AppDb, ids: string[]): Promise<Set<string>> {
  const clean = ids.filter((x) => UUID.test(x));
  if (!clean.length) return new Set();
  return new Set((await db.select({ id: tags.id }).from(tags).where(inArray(tags.id, clean))).map((r) => r.id));
}

/** 一单的标签整个换成这些（空数组 = 全去掉）。 */
export async function setOrderTags(db: AppDb, orderId: string, tagIds: unknown): Promise<{ ok: true; tagIds: string[] } | TagFail> {
  if (!UUID.test(orderId)) return fail(404, "not_found", "订单不存在");
  if (!Array.isArray(tagIds) || !tagIds.every((x) => typeof x === "string")) return fail(400, "invalid_field", "tagIds 要是标签 id 列表", "tagIds");
  const want = [...new Set(tagIds as string[])];
  if (want.length > ORDER_TAG_MAX) return fail(400, "too_many", `一单最多 ${ORDER_TAG_MAX} 个标签`, "tagIds");
  return db.transaction((tx) => writeTags(tx as unknown as AppDb, orderId, want));
}

async function writeTags(db: AppDb, orderId: string, want: string[]): Promise<{ ok: true; tagIds: string[] } | TagFail> {
  if (!(await lockOrder(db, orderId))) return fail(404, "not_found", (await orderGone(db, orderId)).message);
  const known = await existingTagIds(db, want);
  const missing = want.filter((x) => !known.has(x));
  if (missing.length) return fail(400, "unknown_tag", "有标签已经被删掉了，刷新后再选", "tagIds");
  const before = (await tagIdsByOrder(db, [orderId])).get(orderId) || [];
  const add = want.filter((x) => !before.includes(x));
  const remove = before.filter((x) => !want.includes(x));
  if (add.length || remove.length) {
    if (remove.length) await removeFromOrders(db, [orderId], remove);
    if (add.length) await addManual(db, [orderId], add);
    const names = new Map((await listTags(db)).map((t) => [t.id, t.name]));
    const summary = [add.length ? `加上 ${add.map((x) => `「${names.get(x)}」`).join("")}` : "", remove.length ? `去掉 ${remove.map((x) => `「${names.get(x) ?? "已删标签"}」`).join("")}` : ""]
      .filter(Boolean)
      .join("，");
    await audit(db, "order.tags_set", "order", orderId, `标签：${summary}`, { add, remove });
  }
  return { ok: true, tagIds: (await tagIdsByOrder(db, [orderId])).get(orderId) || [] };
}

/** 批量：给这些订单都加上（on = true）或都去掉（on = false）这个标签。 */
export async function applyTag(
  db: AppDb,
  tagId: string,
  body: Record<string, unknown>,
): Promise<{ ok: true; changed: number; skipped: number } | TagFail> {
  if (!UUID.test(tagId)) return fail(404, "not_found", "没有这个标签");
  const [tag] = await db.select().from(tags).where(eq(tags.id, tagId));
  if (!tag) return fail(404, "not_found", "没有这个标签");
  const ids = body.orderIds;
  if (!Array.isArray(ids) || !ids.length || !ids.every((x) => typeof x === "string")) return fail(400, "invalid_field", "orderIds 要是订单 id 列表", "orderIds");
  const want = [...new Set((ids as string[]).filter((x) => UUID.test(x)))];
  if (want.length > TAG_APPLY_MAX) return fail(400, "too_many", `一次最多 ${TAG_APPLY_MAX} 单`, "orderIds");
  return db.transaction((tx) => applyToOrders(tx as unknown as AppDb, tag, want, body.on !== false));
}

async function applyToOrders(db: AppDb, tag: { id: string; name: string }, want: string[], on: boolean): Promise<{ ok: true; changed: number; skipped: number }> {
  const tagId = tag.id;
  const real = want.length ? (await db.select({ id: orders.id }).from(orders).where(inArray(orders.id, want)).orderBy(orders.id).for("update")).map((r) => r.id) : [];
  let changed = 0;
  let skipped = 0;
  if (real.length) {
    const has = await tagIdsByOrder(db, real);
    if (on) {
      const add = real.filter((o) => !(has.get(o) || []).includes(tagId));
      // 一单标签已满的不加
      const room = add.filter((o) => (has.get(o) || []).length < ORDER_TAG_MAX);
      skipped = add.length - room.length;
      if (room.length) await addManual(db, room, [tagId]);
      changed = room.length;
    } else {
      const rm = real.filter((o) => (has.get(o) || []).includes(tagId));
      if (rm.length) await removeFromOrders(db, rm, [tagId]);
      changed = rm.length;
    }
  }
  if (changed) {
    await audit(db, "tag.apply", "tag", tagId, `${on ? "给" : "从"} ${changed} 单${on ? "打上" : "去掉"}标签「${tag.name}」`, { on, orderIds: real });
  }
  return { ok: true, changed, skipped };
}

/** 手动打：没有就加；原来是自动打的或被去掉过的，改记成手动。 */
async function addManual(db: AppDb, orderIds: string[], tagIds: string[]) {
  const values = orderIds.flatMap((orderId) => tagIds.map((tagId) => ({ orderId, tagId, source: "manual" })));
  if (!values.length) return;
  await db
    .insert(orderTags)
    .values(values)
    .onConflictDoUpdate({ target: [orderTags.orderId, orderTags.tagId], set: { source: "manual" } });
}

/**
 * 手动去掉：记成 dismissed（不算这单的标签），以后关键词再命中也不自动打回来。
 * 不管原来是手动还是自动打的都这样，免得「自动打 → 去掉 → 手动加 → 去掉」后又被自动打上。
 */
async function removeFromOrders(db: AppDb, orderIds: string[], tagIds: string[]) {
  await db
    .update(orderTags)
    .set({ source: "dismissed" })
    .where(and(inArray(orderTags.orderId, orderIds), inArray(orderTags.tagId, tagIds), live));
}

/**
 * v2.44.0 按关键词自动打转运标签：开了「自动识别」、有关键词的标签，商品名（订单明细，没取消的）命中就打上。
 * 已经有这个标签（手动或自动）、或者被手动去掉过的不动；一单标签满了（ORDER_TAG_MAX）不加。
 * onlyTags 给了就只跑这几个标签。返回新打了几个（单 × 标签）。
 */
export async function autoTagOrders(
  db: AppDb,
  orderIds: string[] | "all",
  onlyTags?: string[],
): Promise<{ tagged: number; orders: number }> {
  if (orderIds !== "all" && !orderIds.length) return { tagged: 0, orders: 0 };
  const rules = (await db.select().from(tags).where(eq(tags.autoTag, true))).filter(
    (t) => (t.keywords ?? []).length && (!onlyTags || onlyTags.includes(t.id)),
  );
  if (!rules.length) return { tagged: 0, orders: 0 };
  const items = await db
    .select({ orderId: orderItems.orderId, name: orderItems.name })
    .from(orderItems)
    .where(
      orderIds === "all"
        ? eq(orderItems.cancelled, false)
        : and(eq(orderItems.cancelled, false), inArray(orderItems.orderId, orderIds)),
    );
  const names = new Map<string, string[]>();
  for (const it of items) {
    const list = names.get(it.orderId);
    if (list) list.push(it.name);
    else names.set(it.orderId, [it.name]);
  }
  if (!names.size) return { tagged: 0, orders: 0 };
  const ids = [...names.keys()];
  // 所有行（含 dismissed）：有行就不动
  const existing = new Set<string>();
  const liveCount = new Map<string, number>();
  for (const part of chunks(ids, 500)) {
    const rows = await db
      .select({ orderId: orderTags.orderId, tagId: orderTags.tagId, source: orderTags.source })
      .from(orderTags)
      .where(inArray(orderTags.orderId, part));
    for (const r of rows) {
      existing.add(`${r.orderId}|${r.tagId}`);
      if (r.source !== "dismissed") liveCount.set(r.orderId, (liveCount.get(r.orderId) || 0) + 1);
    }
  }
  const add: { orderId: string; tagId: string; source: string }[] = [];
  const hitOrders = new Set<string>();
  for (const [orderId, texts] of names) {
    for (const t of rules) {
      if (existing.has(`${orderId}|${t.id}`)) continue;
      if ((liveCount.get(orderId) || 0) >= ORDER_TAG_MAX) break;
      if (!matchKeyword(texts, t.keywords ?? [])) continue;
      add.push({ orderId, tagId: t.id, source: "auto" });
      liveCount.set(orderId, (liveCount.get(orderId) || 0) + 1);
      hitOrders.add(orderId);
    }
  }
  for (const part of chunks(add, 500)) await db.insert(orderTags).values(part).onConflictDoNothing();
  if (add.length) {
    const byTag = new Map<string, number>();
    for (const a of add) byTag.set(a.tagId, (byTag.get(a.tagId) || 0) + 1);
    const label = rules
      .filter((t) => byTag.has(t.id))
      .map((t) => `「${t.name}」${byTag.get(t.id)} 单`)
      .join("、");
    await audit(db, "tag.auto", "tag", null, `按关键词自动打标签：${label}`, { count: add.length });
  }
  return { tagged: add.length, orders: hitOrders.size };
}

function chunks<T>(list: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
}

/**
 * v2.44.0 一键加常用转运标签（带电、易碎、需加固、液体、需合箱、已保价）。
 * 已经有同名标签的：给它挂上预设（图标；没关键词时补上默认关键词并开自动识别），颜色和名字不动。
 * 加完按规则把所有订单识别一遍。
 */
export async function addShippingPresets(db: AppDb): Promise<{ ok: true; added: number; linked: number; tagged: number } | TagFail> {
  const all = await db.select().from(tags);
  let added = 0;
  let linked = 0;
  const touched: string[] = [];
  let [{ max } = { max: 0 }] = await db.select({ max: sql<number>`coalesce(max(${tags.sortOrder}), 0)` }).from(tags);
  let total = all.length;
  for (const p of SHIPPING_PRESETS) {
    if (all.some((t) => t.preset === p.key)) continue;
    const same = all.find((t) => t.nameKey === tagNameKey(p.name));
    if (same) {
      if (same.preset) continue;
      const keywords = (same.keywords ?? []).length ? same.keywords : p.keywords;
      await db
        .update(tags)
        .set({ preset: p.key, icon: p.icon, keywords, autoTag: same.autoTag || (keywords ?? []).length > 0, updatedAt: new Date() })
        .where(eq(tags.id, same.id));
      touched.push(same.id);
      linked += 1;
      continue;
    }
    if (total >= TAG_MAX) return fail(400, "too_many", `最多 ${TAG_MAX} 个标签，先删掉不用的再加常用转运标签`);
    max = Number(max) + 1;
    const [row] = await db
      .insert(tags)
      .values({
        name: p.name,
        nameKey: tagNameKey(p.name),
        color: p.color,
        sortOrder: max,
        preset: p.key,
        icon: p.icon,
        keywords: p.keywords,
        autoTag: p.keywords.length > 0,
      })
      .returning({ id: tags.id });
    touched.push(row!.id);
    total += 1;
    added += 1;
  }
  if (added || linked) await audit(db, "tag.presets", "tag", null, `加常用转运标签：新建 ${added} 个，关联已有 ${linked} 个`);
  const tagged = touched.length ? (await autoTagOrders(db, "all", touched)).tagged : 0;
  return { ok: true, added, linked, tagged };
}

