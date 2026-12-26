/**
 * v3 品牌（M8，需求 R4.2–R4.4）：从商品名认品牌、手动定品牌、管理品牌。
 *
 * - assignBrands 在库存对账后面跑：每件货按「手动定过的商品 → 自动认」填 stock_units.brand_id，只写有变化的。
 * - 手动定的记在 product_brands（按商品名），同名商品以后都沿用；所以改一件就是改这个商品。
 * - 改名、合并时旧名字留作别名，下次才认得回来；「这不是品牌」记在 brands.ignored。
 */
import { asc, eq, inArray } from "drizzle-orm";
import type { BrandPatch, BrandsData, SetBrandBody, SetBrandResult } from "../../shared/contracts/brands.ts";
import {
  BRAND_ALIAS_MAX, BRAND_NAME_MAX, brandIndex, brandKey, brandNameProblem, guessBrand, normalizeBrandName, parseUnsoldDays, UNSOLD_DAYS_MAX, type BrandGuess, type BrandIndex,
} from "../../shared/domain/brand.ts";
import { nameKey } from "../../shared/domain/stock.ts";
import type { AppDb } from "../db/client.ts";
import { auditLogs, brands, orderItems, productBrands, stockSettings, stockUnits } from "../db/schema.ts";
import { currentActor } from "../identity.ts";
import { itemRows, unitRows } from "./stock/rows.ts";

export type BrandFail = { ok: false; status: number; message: string; field?: string };
const fail = (status: number, message: string, field?: string): BrandFail => ({ ok: false, status, message, ...(field ? { field } : {}) });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHUNK = 500;
type Row = typeof brands.$inferSelect;

async function audit(db: AppDb, action: string, objectId: string | null, summary: string, diff?: unknown) {
  await db.insert(auditLogs).values({ actor: currentActor(), action, objectType: "brand", objectId, summary, diff: diff ?? null });
}

/** 认过的商品名先记着：品牌没变时不用每次重认。 */
const memo = new WeakMap<object, { sig: string; index: BrandIndex; guesses: Map<string, BrandGuess | null> }>();
function guesser(db: AppDb, rows: readonly Row[]) {
  const sig = JSON.stringify(rows.map((r) => [r.id, r.name, r.aliases, r.source, r.ignored]));
  let m = memo.get(db);
  if (m?.sig !== sig) {
    m = { sig, index: brandIndex(rows.map((r) => ({ id: r.id, name: r.name, aliases: r.aliases, ignored: r.ignored, guessed: r.source === "guessed" }))), guesses: new Map() };
    memo.set(db, m);
  }
  const { index, guesses } = m;
  return (key: string, name: string) => {
    if (!guesses.has(key)) guesses.set(key, guessBrand(name, index));
    return guesses.get(key)!;
  };
}

/** 同一个品牌几种大小写都出现时用哪个：大小写混排的最好，其次全大写，最后全小写；一样的按字母序，免得每次不同。 */
function nicer(a: string, b: string): boolean {
  const rank = (v: string) => (v !== v.toUpperCase() && v !== v.toLowerCase() ? 0 : v !== v.toLowerCase() ? 1 : 2);
  return rank(a) !== rank(b) ? rank(a) < rank(b) : a < b;
}

/** 给每件货填品牌；写过库返回 true。 */
export async function assignBrands(db: AppDb): Promise<boolean> {
  const [all, items, brandRows, fixed] = await Promise.all([
    unitRows(db),
    itemRows(db),
    db.select().from(brands).orderBy(asc(brands.createdAt), asc(brands.id)),
    db.select({ key: productBrands.nameKey, brandId: productBrands.brandId }).from(productBrands),
  ]);
  const nameOf = new Map(items.map((i) => [i.id, i.name]));
  const units = all.flatMap((u) => (nameOf.has(u.orderItemId) ? [{ id: u.id, brandId: u.brandId, source: u.brandSource, name: nameOf.get(u.orderItemId)! }] : []));
  if (!units.length) return false;
  const guess = guesser(db, brandRows);
  const manual = new Map(fixed.map((f) => [f.key, f.brandId]));
  const usable = new Set(brandRows.filter((b) => !b.ignored).map((b) => b.id));
  const names = new Map<string, string>();
  for (const u of units) {
    const k = nameKey(u.name);
    if (!names.has(k)) names.set(k, u.name);
  }
  const target = new Map<string, { brandId: string | null; source: string | null }>();
  const fresh = new Map<string, { guess: BrandGuess; keys: string[] }>();
  for (const [k, name] of names) {
    if (manual.has(k)) {
      const id = manual.get(k) ?? null;
      target.set(k, { brandId: id && usable.has(id) ? id : null, source: "manual" });
      continue;
    }
    const g = guess(k, name);
    if (!g) target.set(k, { brandId: null, source: null });
    else if (g.id) target.set(k, { brandId: g.id, source: "auto" });
    else {
      const bk = brandKey(g.name);
      const f = fresh.get(bk) ?? fresh.set(bk, { guess: g, keys: [] }).get(bk)!;
      if (nicer(g.name, f.guess.name)) f.guess = g;
      f.keys.push(k);
    }
  }
  if (fresh.size) {
    // 同一个品牌的几种写法（ANKER / Anker）按 name_key 合成一个
    await db
      .insert(brands)
      .values([...fresh].map(([key, f]) => ({ name: f.guess.name.slice(0, BRAND_NAME_MAX), nameKey: key, aliases: f.guess.aliases, source: f.guess.by === "common" ? "common" : "guessed" })))
      .onConflictDoNothing();
    const made = await db.select({ id: brands.id, key: brands.nameKey, ignored: brands.ignored }).from(brands).where(inArray(brands.nameKey, [...fresh.keys()]));
    for (const b of made) for (const k of fresh.get(b.key)!.keys) target.set(k, b.ignored ? { brandId: null, source: null } : { brandId: b.id, source: "auto" });
  }
  const groups = new Map<string, { brandId: string | null; source: string | null; ids: string[] }>();
  for (const u of units) {
    const t = target.get(nameKey(u.name));
    if (!t || (t.brandId === u.brandId && t.source === u.source)) continue;
    const g = `${t.brandId}|${t.source}`;
    (groups.get(g) ?? groups.set(g, { ...t, ids: [] }).get(g)!).ids.push(u.id);
  }
  for (const g of groups.values()) {
    for (let i = 0; i < g.ids.length; i += CHUNK) await db.update(stockUnits).set({ brandId: g.brandId, brandSource: g.source }).where(inArray(stockUnits.id, g.ids.slice(i, i + CHUNK)));
  }
  return fresh.size > 0 || groups.size > 0;
}

export async function listBrands(db: AppDb): Promise<BrandsData> {
  const [rows, units, [settings]] = await Promise.all([
    db.select().from(brands).orderBy(asc(brands.name)),
    unitRows(db),
    db.select({ unsoldDays: stockSettings.unsoldDays }).from(stockSettings),
  ]);
  const count = new Map<string | null, number>();
  for (const u of units) if (!u.surplus) count.set(u.brandId, (count.get(u.brandId) ?? 0) + 1);
  return {
    ok: true,
    brands: rows
      .filter((r) => !r.ignored)
      .map((r) => ({ id: r.id, name: r.name, aliases: r.aliases, unsoldDays: r.unsoldDays, units: count.get(r.id) ?? 0, auto: r.source !== "manual" }))
      .sort((a, b) => b.units - a.units || a.name.localeCompare(b.name, "zh")),
    ignored: rows.filter((r) => r.ignored).map((r) => ({ id: r.id, name: r.name })),
    unbranded: count.get(null) ?? 0,
    unsoldDays: settings?.unsoldDays ?? 30,
  };
}

async function byId(db: AppDb, id: unknown): Promise<Row | null> {
  if (typeof id !== "string" || !UUID.test(id)) return null;
  return (await db.select().from(brands).where(eq(brands.id, id)))[0] ?? null;
}

/** 别名：逗号、顿号、换行隔开；和自己的名字重复的去掉。 */
function parseAliases(raw: unknown, name: string): string[] | string {
  const list = Array.isArray(raw) ? raw.map(String) : String(raw ?? "").split(/[,，、;；\n]+/);
  const out = new Map<string, string>();
  for (const a of list.map(normalizeBrandName).filter(Boolean)) {
    const problem = brandNameProblem(a);
    if (problem) return `别名「${a.slice(0, 20)}」不能用：${problem}`;
    const k = brandKey(a);
    if (k !== brandKey(name) && !out.has(k)) out.set(k, a);
  }
  return out.size > BRAND_ALIAS_MAX ? `别名最多 ${BRAND_ALIAS_MAX} 个` : [...out.values()];
}

/** 名字或别名已经是别的品牌的了：返回那个品牌。 */
async function clash(db: AppDb, texts: readonly string[], exceptId?: string): Promise<Row | null> {
  const keys = new Set(texts.map(brandKey));
  const rows = await db.select().from(brands);
  return rows.find((r) => r.id !== exceptId && [r.name, ...r.aliases].some((t) => keys.has(brandKey(t)))) ?? null;
}

export async function createBrand(db: AppDb, body: BrandPatch): Promise<{ ok: true; id: string } | BrandFail> {
  const problem = brandNameProblem(body.name);
  if (problem) return fail(400, problem, "name");
  const name = normalizeBrandName(body.name!);
  const aliases = parseAliases(body.aliases, name);
  if (typeof aliases === "string") return fail(400, aliases, "aliases");
  const unsoldDays = parseUnsoldDays(body.unsoldDays ?? null);
  if (unsoldDays === undefined) return fail(400, `天数要是 1 到 ${UNSOLD_DAYS_MAX} 的整数，或者留空`, "unsoldDays");
  const other = await clash(db, [name, ...aliases]);
  if (other && !(other.ignored && brandKey(other.name) === brandKey(name))) {
    return fail(409, other.ignored ? `「${other.name}」标成了「不是品牌」，先恢复它。` : `已经有「${other.name}」了`, "name");
  }
  const values = { name, nameKey: brandKey(name), aliases, unsoldDays, source: "manual", ignored: false };
  const [row] = other
    ? await db.update(brands).set(values).where(eq(brands.id, other.id)).returning({ id: brands.id })
    : await db.insert(brands).values(values).returning({ id: brands.id });
  await audit(db, "brand.create", row!.id, `新建品牌「${name}」`, { aliases, unsoldDays });
  return { ok: true, id: row!.id };
}

export async function updateBrand(db: AppDb, id: string, body: BrandPatch): Promise<{ ok: true } | BrandFail> {
  const cur = await byId(db, id);
  if (!cur || cur.ignored) return fail(404, "没有这个品牌，可能刚被合并或删掉了");
  const patch: Partial<typeof brands.$inferInsert> = {};
  let name = cur.name;
  if (body.name !== undefined) {
    const problem = brandNameProblem(body.name);
    if (problem) return fail(400, problem, "name");
    name = normalizeBrandName(body.name);
    Object.assign(patch, { name, nameKey: brandKey(name) });
  }
  if (body.aliases !== undefined || patch.name) {
    const raw = body.aliases === undefined ? cur.aliases : body.aliases;
    const list = Array.isArray(raw) ? raw : String(raw ?? "").split(/[,，、;；\n]+/);
    // 改名后旧名字留作别名，不然下次又会按旧名字认出一个新品牌
    const aliases = parseAliases(brandKey(name) === cur.nameKey ? list : [...list, cur.name], name);
    if (typeof aliases === "string") return fail(400, aliases, "aliases");
    patch.aliases = aliases;
  }
  if (body.unsoldDays !== undefined) {
    const days = parseUnsoldDays(body.unsoldDays);
    if (days === undefined) return fail(400, `天数要是 1 到 ${UNSOLD_DAYS_MAX} 的整数，或者留空`, "unsoldDays");
    patch.unsoldDays = days;
  }
  if (!Object.keys(patch).length) return fail(400, "没有要改的");
  if (patch.name || patch.aliases) {
    const other = await clash(db, [name, ...(patch.aliases ?? cur.aliases)], id);
    if (other) return fail(409, other.ignored ? `「${other.name}」标成了「不是品牌」，先恢复它。` : `「${other.name}」已经用了这个名字或别名，可以把两个合并。`, "name");
    patch.source = "manual";
  }
  await db.update(brands).set(patch).where(eq(brands.id, id));
  await audit(db, "brand.update", id, `修改品牌「${name}」`, { before: { name: cur.name, aliases: cur.aliases, unsoldDays: cur.unsoldDays }, patch });
  return { ok: true };
}

/** 把 id 并进 into：名字和别名都留作别名，货和手动定过的商品跟着过去。 */
export async function mergeBrand(db: AppDb, id: string, into: unknown): Promise<{ ok: true; units: number } | BrandFail> {
  const [from, to] = [await byId(db, id), await byId(db, into)];
  if (!from || from.ignored) return fail(404, "没有这个品牌，可能刚被合并或删掉了");
  if (!to || to.ignored || to.id === from.id) return fail(400, "选一个要并进去的品牌", "into");
  const aliases = parseAliases([...to.aliases, from.name, ...from.aliases], to.name);
  if (typeof aliases === "string") return fail(400, aliases);
  const units = await db.transaction(async (t) => {
    const tx = t as unknown as AppDb;
    await tx.update(productBrands).set({ brandId: to.id, updatedAt: new Date() }).where(eq(productBrands.brandId, from.id));
    const moved = await tx.update(stockUnits).set({ brandId: to.id }).where(eq(stockUnits.brandId, from.id)).returning({ id: stockUnits.id });
    await tx.delete(brands).where(eq(brands.id, from.id));
    await tx.update(brands).set({ aliases, unsoldDays: to.unsoldDays ?? from.unsoldDays, source: "manual" }).where(eq(brands.id, to.id));
    await audit(tx, "brand.merge", to.id, `把品牌「${from.name}」合并到「${to.name}」（${moved.length} 件）`, { from: { name: from.name, aliases: from.aliases, unsoldDays: from.unsoldDays } });
    return moved.length;
  });
  return { ok: true, units };
}

/** 「这不是品牌」和恢复。标了以后，下次对账把这些货的品牌清掉。 */
export async function setBrandIgnored(db: AppDb, id: string, ignored: boolean): Promise<{ ok: true } | BrandFail> {
  const cur = await byId(db, id);
  if (!cur) return fail(404, "没有这个品牌，可能刚被合并或删掉了");
  if (cur.ignored === ignored) return { ok: true };
  await db.transaction(async (t) => {
    const tx = t as unknown as AppDb;
    if (ignored) await tx.delete(productBrands).where(eq(productBrands.brandId, id));
    await tx.update(brands).set({ ignored }).where(eq(brands.id, id));
    await audit(tx, ignored ? "brand.ignore" : "brand.restore", id, ignored ? `「${cur.name}」不是品牌，不再识别` : `恢复品牌「${cur.name}」`);
  });
  return { ok: true };
}

/** 手动定品牌：按商品名记住，同名商品（包括以后买的）都跟着变。 */
export async function setProductBrand(db: AppDb, body: SetBrandBody): Promise<SetBrandResult | BrandFail> {
  const ids = [...new Set(Array.isArray(body.unitIds) ? body.unitIds : [])];
  if (!ids.length || ids.some((id) => typeof id !== "string" || !UUID.test(id))) return fail(400, "先选要改的货");
  if (ids.length > CHUNK) return fail(400, `一次最多 ${CHUNK} 件`);
  const rows = await db.select({ name: orderItems.name }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId)).where(inArray(stockUnits.id, ids));
  if (rows.length !== ids.length) return fail(404, "有件已经不在库存里了，刷新后再选。");
  const products = new Map(rows.map((r) => [nameKey(r.name), r.name]));
  let brand: { id: string; name: string } | null = null;
  if (body.auto) {
    await db.delete(productBrands).where(inArray(productBrands.nameKey, [...products.keys()]));
  } else {
    if (typeof body.name === "string") {
      const problem = brandNameProblem(body.name);
      if (problem) return fail(400, problem, "name");
      const same = await clash(db, [body.name]);
      if (same?.ignored) await setBrandIgnored(db, same.id, false);
      const id = same?.id ?? (await createBrand(db, { name: body.name }));
      if (typeof id === "object" && !id.ok) return id;
      brand = await byId(db, typeof id === "string" ? id : id.id);
    } else if (body.brandId) {
      const row = await byId(db, body.brandId);
      if (!row || row.ignored) return fail(404, "没有这个品牌，可能刚被合并或删掉了");
      brand = row;
    } else if (body.brandId !== null) return fail(400, "选一个品牌");
    const now = new Date();
    const brandId = brand?.id ?? null;
    for (const [key, name] of products) {
      await db.insert(productBrands).values({ nameKey: key, name, brandId, updatedAt: now }).onConflictDoUpdate({ target: productBrands.nameKey, set: { brandId, name, updatedAt: now } });
    }
  }
  await audit(db, "brand.set", brand?.id ?? null, body.auto ? `${products.size} 个商品改回自动认品牌` : `${products.size} 个商品的品牌定为「${brand?.name ?? "不标品牌"}」`, { names: [...products.values()].slice(0, 20) });
  await assignBrands(db);
  const units = await db.select({ name: orderItems.name }).from(stockUnits).innerJoin(orderItems, eq(orderItems.id, stockUnits.orderItemId));
  return { ok: true, units: units.filter((u) => products.has(nameKey(u.name))).length, brand: brand ? { id: brand.id, name: brand.name } : null };
}
