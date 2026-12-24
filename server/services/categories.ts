/**
 * v2.47.0 货物分类两级树（Stitch v1.7.1 `78.md` 第三、四节）：
 * 建 / 改 / 排序 / 合并 / 删除分类，给订单归类（单个、批量），按关键词自动归类，一键加常用分类。
 * 订单列表只带 categoryId（buildOrderList），名字和颜色从 GET /api/categories 取。每次改动都写审计。
 */
import { and, asc, count, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { AppDb } from "../db/client.ts";
import { auditLogs, categories, orderCategories, orderItems, orders } from "../db/schema.ts";
import { currentActor } from "../identity.ts";
import { orderGone } from "./orders/lock.ts";
import {
  CATEGORY_APPLY_MAX,
  CATEGORY_CHILD_MAX,
  CATEGORY_KEYWORD_MAX,
  CATEGORY_TOP_MAX,
  categoryNameKey,
  categoryNameProblem,
  normalizeCategoryName,
  categoryPicker,
  categoryTree,
  planPresets,
  waitsForCategory,
  type CategoryLike,
} from "../../src/domain/categories.ts";
import { parseUnsoldDays, UNSOLD_DAYS_MAX } from "../../shared/domain/brand.ts";
import { parseKeywords } from "../../src/domain/shippingTags.ts";
import { isTagColor, nextTagColor } from "../../src/domain/tags.ts";

export type CategoryView = {
  id: string;
  parentId: string | null;
  name: string;
  /** 一级自己的颜色；二级跟一级 */
  color: string;
  sortOrder: number;
  keywords: string[];
  auto: boolean;
  /** 归在这里的单数；一级 = 下面所有二级加起来 */
  count: number;
  /** v3.1 上架几天没卖出算压货；null = 用上一级的（二级看一级，一级看全局） */
  unsoldDays: number | null;
};

/** uncategorized：还等着归类的单数，已取消的、人设成未分类的不算；leftOut：人设成未分类的订单 id，清单筛「待分类」时要扣掉 */
export type CategoriesView = { ok: true; categories: CategoryView[]; uncategorized: number; leftOut: string[]; total: number };

export type CategoryFail = { ok: false; status: number; code: string; message: string; field?: string; count?: number };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail = (status: number, code: string, message: string, extra?: { field?: string; count?: number }): CategoryFail => ({
  ok: false,
  status,
  code,
  message,
  ...extra,
});

async function audit(db: AppDb, action: string, objectId: string | null, summary: string, diff?: unknown) {
  await db.insert(auditLogs).values({ actor: currentActor(), action, objectType: "category", objectId, summary, diff: diff ?? null });
}

type Row = typeof categories.$inferSelect;

export async function listCategories(db: AppDb): Promise<CategoriesView> {
  const rows = await db.select().from(categories).orderBy(asc(categories.sortOrder), asc(categories.createdAt));
  const counts = await db
    .select({ id: orderCategories.categoryId, n: count() })
    .from(orderCategories)
    .where(isNotNull(orderCategories.categoryId))
    .groupBy(orderCategories.categoryId);
  const byId = new Map(counts.map((c) => [c.id!, Number(c.n)]));
  const color = new Map(rows.filter((r) => !r.parentId).map((r) => [r.id, r.color]));
  const list: CategoryView[] = rows.map((r) => ({
    id: r.id,
    parentId: r.parentId ?? null,
    name: r.name,
    color: r.parentId ? color.get(r.parentId) || "slate" : r.color,
    sortOrder: r.sortOrder,
    keywords: r.keywords ?? [],
    auto: Boolean(r.autoClassify),
    count: byId.get(r.id) || 0,
    unsoldDays: r.unsoldDays ?? null,
  }));
  for (const top of list.filter((c) => !c.parentId)) {
    top.count = list.filter((c) => c.parentId === top.id).reduce((n, c) => n + c.count, 0) + (byId.get(top.id) || 0);
  }
  const [{ n: total } = { n: 0 }] = await db.select({ n: count() }).from(orders);
  const { waiting, leftOut } = await withoutCategory(db);
  return { ok: true, categories: list, uncategorized: waiting.size, leftOut: [...leftOut], total: Number(total) };
}

/** 没有分类的单分两种：waiting 还等着归类；leftOut 人设成未分类的（归类表里有一行空的）。 */
async function withoutCategory(db: AppDb): Promise<{ waiting: Set<string>; leftOut: Set<string> }> {
  const rows = await db
    .select({ id: orders.id, status: orders.status, row: orderCategories.orderId })
    .from(orders)
    .leftJoin(orderCategories, eq(orderCategories.orderId, orders.id))
    .where(isNull(orderCategories.categoryId));
  const leftOut = new Set(rows.filter((r) => r.row).map((r) => r.id));
  return { waiting: new Set(rows.filter((r) => waitsForCategory(r, leftOut)).map((r) => r.id)), leftOut };
}

/** 订单 → 分类 id（没归类的不在里面）。给订单列表 / 订单详情用。 */
export async function categoryIdByOrder(db: AppDb, orderIds: string[] | "all"): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (orderIds !== "all" && !orderIds.length) return out;
  const live = isNotNull(orderCategories.categoryId);
  const rows = await db
    .select({ orderId: orderCategories.orderId, categoryId: orderCategories.categoryId })
    .from(orderCategories)
    .where(orderIds === "all" ? live : and(live, inArray(orderCategories.orderId, orderIds)));
  for (const r of rows) out.set(r.orderId, r.categoryId!);
  return out;
}

async function byId(db: AppDb, id: unknown): Promise<Row | null> {
  if (typeof id !== "string" || !UUID.test(id)) return null;
  const [row] = await db.select().from(categories).where(eq(categories.id, id));
  return row || null;
}

async function nameTaken(db: AppDb, parentId: string | null, name: string, exceptId?: string): Promise<boolean> {
  const rows = await db
    .select({ id: categories.id })
    .from(categories)
    .where(and(parentId ? eq(categories.parentId, parentId) : isNull(categories.parentId), eq(categories.nameKey, categoryNameKey(name))));
  return rows.some((r) => r.id !== exceptId);
}

async function siblings(db: AppDb, parentId: string | null): Promise<Row[]> {
  return db
    .select()
    .from(categories)
    .where(parentId ? eq(categories.parentId, parentId) : isNull(categories.parentId))
    .orderBy(asc(categories.sortOrder), asc(categories.createdAt));
}

export async function createCategory(db: AppDb, body: Record<string, unknown>): Promise<{ ok: true; category: CategoryView; classified: number } | CategoryFail> {
  const problem = categoryNameProblem(body.name);
  if (problem) return fail(400, "invalid_field", problem, { field: "name" });
  const name = normalizeCategoryName(body.name as string);
  let parentId: string | null = null;
  if (body.parentId != null && body.parentId !== "") {
    const parent = await byId(db, body.parentId);
    if (!parent) return fail(404, "not_found", "没有这个一级分类", { field: "parentId" });
    if (parent.parentId) return fail(400, "invalid_field", "只有两层：二级分类下面不能再建", { field: "parentId" });
    parentId = parent.id;
  }
  if (body.color != null && !isTagColor(body.color)) return fail(400, "invalid_field", "不认识这个颜色", { field: "color" });
  const sibs = await siblings(db, parentId);
  if (!parentId && sibs.length >= CATEGORY_TOP_MAX) return fail(400, "too_many", `一级分类最多 ${CATEGORY_TOP_MAX} 个`);
  if (parentId && sibs.length >= CATEGORY_CHILD_MAX) return fail(400, "too_many", `每个一级分类下面最多 ${CATEGORY_CHILD_MAX} 个二级`);
  if (await nameTaken(db, parentId, name)) return fail(409, "duplicate", `这一层已经有「${name}」了`, { field: "name" });
  const color = parentId ? "slate" : isTagColor(body.color) ? body.color : nextTagColor(sibs.map((s) => s.color));
  const keywords = parentId ? parseKeywords(body.keywords, CATEGORY_KEYWORD_MAX) : [];
  const autoClassify = Boolean(parentId) && body.auto !== false && keywords.length > 0;
  const sortOrder = (sibs.at(-1)?.sortOrder ?? 0) + 1;
  const [row] = await db
    .insert(categories)
    .values({ parentId, name, nameKey: categoryNameKey(name), color, sortOrder, keywords, autoClassify })
    .returning();
  await audit(db, "category.create", row!.id, `新建${parentId ? "二级" : "一级"}分类「${name}」`, { parentId, color, keywords });
  const classified = autoClassify ? (await autoClassifyOrders(db, "all")).classified : 0;
  const category = (await listCategories(db)).categories.find((c) => c.id === row!.id)!;
  return { ok: true, category, classified };
}

export async function updateCategory(
  db: AppDb,
  id: string,
  body: Record<string, unknown>,
): Promise<{ ok: true; category: CategoryView; classified: number } | CategoryFail> {
  const cur = await byId(db, id);
  if (!cur) return fail(404, "not_found", "没有这个分类");
  const patch: Partial<typeof categories.$inferInsert> = {};
  if (body.name !== undefined) {
    const problem = categoryNameProblem(body.name);
    if (problem) return fail(400, "invalid_field", problem, { field: "name" });
    const name = normalizeCategoryName(body.name as string);
    if (await nameTaken(db, cur.parentId ?? null, name, cur.id)) return fail(409, "duplicate", `这一层已经有「${name}」了`, { field: "name" });
    patch.name = name;
    patch.nameKey = categoryNameKey(name);
  }
  if (body.color !== undefined) {
    if (cur.parentId) return fail(400, "invalid_field", "二级分类的颜色跟着一级，改一级的颜色", { field: "color" });
    if (!isTagColor(body.color)) return fail(400, "invalid_field", "不认识这个颜色", { field: "color" });
    patch.color = body.color;
  }
  if (body.keywords !== undefined || body.auto !== undefined) {
    if (!cur.parentId) return fail(400, "invalid_field", "关键词设在二级分类上", { field: "keywords" });
    const keywords = body.keywords !== undefined ? parseKeywords(body.keywords, CATEGORY_KEYWORD_MAX) : cur.keywords ?? [];
    patch.keywords = keywords;
    patch.autoClassify = (body.auto !== undefined ? body.auto === true : cur.autoClassify) && keywords.length > 0;
  }
  if (body.unsoldDays !== undefined) {
    const days = parseUnsoldDays(body.unsoldDays);
    if (days === undefined) return fail(400, "invalid_field", `天数要是 1 到 ${UNSOLD_DAYS_MAX} 的整数，或者留空`, { field: "unsoldDays" });
    patch.unsoldDays = days;
  }
  if (!Object.keys(patch).length) return fail(400, "invalid_body", "没有要改的");
  await db.update(categories).set({ ...patch, updatedAt: new Date() }).where(eq(categories.id, id));
  await audit(db, "category.update", id, `修改分类「${patch.name || cur.name}」`, { before: { name: cur.name, color: cur.color, keywords: cur.keywords, unsoldDays: cur.unsoldDays }, patch });
  const classified = patch.autoClassify ? (await autoClassifyOrders(db, "all")).classified : 0;
  const category = (await listCategories(db)).categories.find((c) => c.id === id)!;
  return { ok: true, category, classified };
}

/** 同一层的新顺序（ids 必须正好是这一层的全部）。 */
export async function reorderCategories(db: AppDb, parentId: unknown, ids: unknown): Promise<{ ok: true } | CategoryFail> {
  const pid = parentId == null || parentId === "" ? null : String(parentId);
  if (pid && !(await byId(db, pid))) return fail(404, "not_found", "没有这个一级分类");
  const sibs = await siblings(db, pid);
  if (!Array.isArray(ids) || ids.length !== sibs.length || new Set(ids).size !== ids.length || !ids.every((x) => sibs.some((s) => s.id === x))) {
    return fail(400, "invalid_field", "排序要列出这一层的全部分类", { field: "ids" });
  }
  for (let i = 0; i < ids.length; i++) await db.update(categories).set({ sortOrder: i + 1 }).where(eq(categories.id, ids[i] as string));
  await audit(db, "category.reorder", pid, "调整分类顺序", { ids });
  return { ok: true };
}

/**
 * 删除：一级下面还有二级的不能删；二级里还有单时要给 moveTo（另一个二级的 id，或 null = 放回未分类）。
 */
export async function deleteCategory(db: AppDb, id: string, moveTo: unknown): Promise<{ ok: true; moved: number } | CategoryFail> {
  const cur = await byId(db, id);
  if (!cur) return fail(404, "not_found", "没有这个分类");
  if (!cur.parentId) {
    const kids = await siblings(db, cur.id);
    if (kids.length) return fail(409, "has_children", `「${cur.name}」下面还有 ${kids.length} 个二级分类，先删掉或合并到别的一级`, { count: kids.length });
  }
  const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(orderCategories).where(eq(orderCategories.categoryId, id));
  const used = Number(n);
  let target: Row | null = null;
  if (used) {
    if (moveTo === undefined) return fail(409, "has_orders", `「${cur.name}」里还有 ${used} 单，先选好移到哪个分类或「未分类」`, { count: used });
    if (moveTo !== null) {
      target = await byId(db, moveTo);
      if (!target || !target.parentId || target.id === id) return fail(400, "invalid_field", "只能移到另一个二级分类", { field: "moveTo" });
    }
  }
  await db.transaction(async (tx) => {
    if (used) {
      if (target) await tx.update(orderCategories).set({ categoryId: target.id, updatedAt: new Date() }).where(eq(orderCategories.categoryId, id));
      // 放回未分类：删掉这些行，自动归类以后还会试
      else await tx.delete(orderCategories).where(eq(orderCategories.categoryId, id));
    }
    await tx.delete(categories).where(eq(categories.id, id));
  });
  await audit(db, "category.delete", id, `删除分类「${cur.name}」${used ? `，${used} 单移到${target ? `「${target.name}」` : "未分类"}` : ""}`, { moveTo: target?.id ?? null });
  return { ok: true, moved: used };
}

/**
 * 合并：二级 → 二级（单和关键词都并过去）；一级 → 一级（下面的二级挪过去，同名的二级再合并）。合并完删掉原来的。
 */
export async function mergeCategory(db: AppDb, id: string, into: unknown): Promise<{ ok: true; moved: number } | CategoryFail> {
  const cur = await byId(db, id);
  const dst = await byId(db, into);
  if (!cur) return fail(404, "not_found", "没有这个分类");
  if (!dst || dst.id === cur.id) return fail(400, "invalid_field", "选一个要合并进去的分类", { field: "into" });
  if (Boolean(cur.parentId) !== Boolean(dst.parentId)) return fail(400, "invalid_field", "只能合并到同一层的分类（一级并一级、二级并二级）", { field: "into" });
  let moved = 0;
  const mergeLeaf = async (tx: AppDb, from: Row, to: Row) => {
    const r = await tx.update(orderCategories).set({ categoryId: to.id, updatedAt: new Date() }).where(eq(orderCategories.categoryId, from.id)).returning({ id: orderCategories.orderId });
    moved += r.length;
    const keywords = parseKeywords([...(to.keywords ?? []), ...(from.keywords ?? [])], CATEGORY_KEYWORD_MAX);
    await tx.update(categories).set({ keywords, autoClassify: to.autoClassify || from.autoClassify, updatedAt: new Date() }).where(eq(categories.id, to.id));
    await tx.delete(categories).where(eq(categories.id, from.id));
  };
  if (cur.parentId) {
    await db.transaction(async (tx) => mergeLeaf(tx as unknown as AppDb, cur, dst));
  } else {
    const kids = await siblings(db, cur.id);
    const there = await siblings(db, dst.id);
    const fresh = kids.filter((k) => !there.some((t) => t.nameKey === k.nameKey));
    if (there.length + fresh.length > CATEGORY_CHILD_MAX) return fail(400, "too_many", `合并后「${dst.name}」下面会超过 ${CATEGORY_CHILD_MAX} 个二级`);
    await db.transaction(async (tx) => {
      let sort = there.at(-1)?.sortOrder ?? 0;
      for (const k of kids) {
        const same = there.find((t) => t.nameKey === k.nameKey);
        if (same) await mergeLeaf(tx as unknown as AppDb, k, same);
        else {
          sort += 1;
          await tx.update(categories).set({ parentId: dst.id, sortOrder: sort, updatedAt: new Date() }).where(eq(categories.id, k.id));
          const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(orderCategories).where(eq(orderCategories.categoryId, k.id));
          moved += Number(n);
        }
      }
      await tx.delete(categories).where(eq(categories.id, cur.id));
    });
  }
  await audit(db, "category.merge", dst.id, `把「${cur.name}」合并到「${dst.name}」（${moved} 单）`, { from: cur.id });
  return { ok: true, moved };
}

/** 给几单设分类（手动）：categoryId = 二级 id，或 null = 设成未分类（以后不再自动归类）。 */
export async function applyCategory(db: AppDb, orderIds: unknown, categoryId: unknown): Promise<{ ok: true; changed: number } | CategoryFail> {
  if (!Array.isArray(orderIds) || !orderIds.length || !orderIds.every((x) => typeof x === "string" && UUID.test(x))) {
    return fail(400, "invalid_field", "请选择订单", { field: "orderIds" });
  }
  const ids = [...new Set(orderIds as string[])];
  if (ids.length > CATEGORY_APPLY_MAX) return fail(400, "too_many", `一次最多 ${CATEGORY_APPLY_MAX} 单`);
  let target: Row | null = null;
  if (categoryId !== null) {
    target = await byId(db, categoryId);
    if (!target) return fail(404, "not_found", "没有这个分类", { field: "categoryId" });
    if (!target.parentId) return fail(400, "invalid_field", "只能归到二级分类", { field: "categoryId" });
  }
  return db.transaction((tx) => writeCategory(tx as unknown as AppDb, ids, target));
}

async function writeCategory(db: AppDb, ids: string[], target: Row | null): Promise<{ ok: true; changed: number } | CategoryFail> {
  const found = (await db.select({ id: orders.id }).from(orders).where(inArray(orders.id, ids)).orderBy(orders.id).for("update")).map((r) => r.id);
  if (!found.length) return fail(404, "not_found", (await orderGone(db, ids[0]!)).message);
  const now = new Date();
  await db
    .insert(orderCategories)
    .values(found.map((orderId) => ({ orderId, categoryId: target?.id ?? null, source: "manual", updatedAt: now })))
    .onConflictDoUpdate({ target: orderCategories.orderId, set: { categoryId: target?.id ?? null, source: "manual", updatedAt: now } });
  await audit(db, "category.apply", target?.id ?? null, `${found.length} 单归到${target ? `「${target.name}」` : "未分类"}`, { orderIds: found });
  return { ok: true, changed: found.length };
}

type AnyDb = Pick<AppDb, "select" | "insert" | "update">;

async function categoryRules(db: AnyDb): Promise<(CategoryLike & { auto: boolean; keywords: string[] })[]> {
  return (await db.select().from(categories)).map((r) => ({
    id: r.id,
    parentId: r.parentId ?? null,
    name: r.name,
    color: r.color,
    sortOrder: r.sortOrder,
    keywords: r.keywords ?? [],
    auto: r.autoClassify,
  }));
}

/** 还没归过类的单 → 商品名。手动设过的（含手动设成未分类）、已经归好的都不在里面。 */
async function namesToClassify(db: AnyDb, orderIds: string[] | "all"): Promise<Map<string, string[]>> {
  const items = await db
    .select({ orderId: orderItems.orderId, name: orderItems.name })
    .from(orderItems)
    .leftJoin(orderCategories, eq(orderCategories.orderId, orderItems.orderId))
    .where(
      and(
        eq(orderItems.cancelled, false),
        isNull(orderCategories.orderId),
        orderIds === "all" ? sql`true` : inArray(orderItems.orderId, orderIds),
      ),
    );
  const names = new Map<string, string[]>();
  for (const it of items) {
    const arr = names.get(it.orderId);
    if (arr) arr.push(it.name);
    else names.set(it.orderId, [it.name]);
  }
  return names;
}

/** 按关键词自动归类：只看还没归过类的单；认不准的空着。 */
export async function autoClassifyOrders(db: AppDb, orderIds: string[] | "all"): Promise<{ classified: number }> {
  if (orderIds !== "all" && !orderIds.length) return { classified: 0 };
  const list = await categoryRules(db);
  if (!list.some((c) => c.parentId && c.auto && c.keywords.length)) return { classified: 0 };
  const pick = categoryPicker(list);
  const add: { orderId: string; categoryId: string; source: string }[] = [];
  for (const [orderId, texts] of await namesToClassify(db, orderIds)) {
    const hit = pick(texts);
    if (hit) add.push({ orderId, categoryId: hit.id, source: "auto" });
  }
  for (let i = 0; i < add.length; i += 500) await db.insert(orderCategories).values(add.slice(i, i + 500)).onConflictDoNothing();
  if (add.length) await audit(db, "category.auto", null, `按关键词自动归类 ${add.length} 单`, { count: add.length });
  return { classified: add.length };
}

export type PresetPreview = {
  ok: true;
  /** 有变化或会归进单的一级；orders = 大概会归进来的单数 */
  tops: { name: string; color: string; isNew: boolean; orders: number; children: { name: string; isNew: boolean; newKeywords: number; orders: number }[] }[];
  added: number;
  skipped: number;
  /** 同名分类里还缺的预设关键词 */
  keywords: number;
  classified: number;
  /** 加完还会剩几单未分类 */
  left: number;
};

/** 加常用分类之前先看：会加哪几类、大概归上多少单。只读，不改数据。 */
export async function previewCategoryPresets(db: AppDb, withKeywords = false): Promise<PresetPreview> {
  const plan = planPresets(await categoryRules(db), withKeywords);
  const pick = categoryPicker(plan.list);
  const hits = new Map<string, number>();
  const { waiting } = await withoutCategory(db);
  let classified = 0;
  for (const [orderId, texts] of await namesToClassify(db, "all")) {
    const hit = pick(texts);
    if (!hit) continue;
    waiting.delete(orderId);
    hits.set(hit.id, (hits.get(hit.id) ?? 0) + 1);
    classified += 1;
  }
  const tops = categoryTree(plan.list).flatMap(({ node, children }) => {
    const shown = children
      .map((c) => ({ name: c.name, isNew: c.isNew, newKeywords: c.newKeywords.length, orders: hits.get(c.id) ?? 0 }))
      .filter((c) => c.isNew || c.newKeywords || c.orders);
    return node.isNew || shown.length ? [{ name: node.name, color: node.color, isNew: node.isNew, orders: shown.reduce((n, c) => n + c.orders, 0), children: shown }] : [];
  });
  return { ok: true, tops, added: plan.added, skipped: plan.skipped, keywords: plan.keywords, classified, left: waiting.size };
}

/**
 * 加常用分类：同名的一级 / 二级已经有就跳过（不改颜色和自动开关）；一级满 8 个就停。
 * withKeywords 时给同名的二级补上预设里新增的关键词，原来的词都留着。加完自动归类一遍。
 */
export async function addCategoryPresets(
  db: AppDb,
  withKeywords = false,
): Promise<{ ok: true; added: number; skipped: number; keywords: number; classified: number }> {
  const { added, skipped, keywords } = await db.transaction(async (tx) => {
    const plan = planPresets(await categoryRules(tx), withKeywords);
    const real = new Map<string, string>();
    // 同一个事务里 now() 都一样：各给一个先后时间，列表顺序才稳定
    const t0 = Date.now();
    for (const c of plan.list) {
      if (c.isNew) {
        const [row] = await tx
          .insert(categories)
          .values({
            parentId: c.parentId ? real.get(c.parentId) ?? c.parentId : null,
            name: c.name,
            nameKey: categoryNameKey(c.name),
            color: c.color,
            sortOrder: c.sortOrder,
            keywords: c.keywords,
            autoClassify: c.auto,
            createdAt: new Date(t0 + real.size),
          })
          .returning({ id: categories.id });
        real.set(c.id, row!.id);
      } else if (c.newKeywords.length) {
        await tx.update(categories).set({ keywords: c.keywords, updatedAt: new Date() }).where(eq(categories.id, c.id));
      }
    }
    return { added: plan.added, skipped: plan.skipped, keywords: withKeywords ? plan.keywords : 0 };
  });
  if (added || keywords) await audit(db, "category.presets", null, `加常用分类 ${added} 个${keywords ? `，补关键词 ${keywords} 个` : ""}`);
  const { classified } = await autoClassifyOrders(db, "all");
  return { ok: true, added, skipped, keywords, classified };
}
