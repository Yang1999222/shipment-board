/**
 * v3 品牌（需求 R4.2–R4.4）：从商品名认品牌，和压货天数取哪一个。
 *
 * 认的顺序：① 商品名开头就是已有品牌（你的品牌、别名，再是常见品牌表） ② 前半截里有已有品牌（「for / 対応」后面的是适用机型，不算）
 * ③ 第一个词是英文名，就当它是新品牌。认不准就空着，不乱填。
 */
import { COMMON_BRANDS, HOST_BRANDS, START_ONLY } from "./brandList.ts";

export const BRAND_NAME_MAX = 40;
export const BRAND_ALIAS_MAX = 20;
export const UNSOLD_DAYS_MAX = 365;

/** ignored：用户说过「这不是品牌」，以后看到它就空着。guessed：按第一个词自动加的，只在开头认，免得越认越错。 */
export type BrandWord = { id: string; name: string; aliases: readonly string[]; ignored?: boolean; guessed?: boolean };
export type BrandGuess = { /** 已有的品牌 */ id: string | null; name: string; aliases: string[]; by: "known" | "common" | "first-word" };

const TOKEN = /[\p{Script=Latin}\d][\p{Script=Latin}\p{M}\d&.'+-]*|[\p{Script=Katakana}ー・]+|\p{Script=Han}+|\p{Script=Hiragana}+/gu;
type Token = { key: string; raw: string; at: number; end: number };

function fold(v: string): string {
  return v.normalize("NFKC").replace(/[’‘`´]/g, "'").replace(/[‐-―−]/g, "-");
}

function tokens(folded: string): Token[] {
  const out: Token[] = [];
  for (const m of folded.matchAll(TOKEN)) {
    const raw = m[0].replace(/(?<![.'+&-])[.'+&-]+$/, "");
    const key = raw.toLowerCase().normalize("NFD").replace(/\p{Script=Latin}\p{M}+/gu, (c) => c[0]!).normalize("NFC").replace(/・/g, "");
    if (key) out.push({ key, raw, at: m.index, end: m.index + raw.length });
  }
  return out;
}

/** 比较用：大小写、全角半角、重音、空格写法不同都算同一个。 */
export function brandKey(name: string): string {
  return tokens(fold(name)).map((t) => t.key).join(" ");
}

export function normalizeBrandName(raw: string): string {
  return raw.normalize("NFKC").replace(/\s+/g, " ").trim();
}

export function brandNameProblem(raw: unknown): string | null {
  const name = typeof raw === "string" ? normalizeBrandName(raw) : "";
  if (!name || !brandKey(name)) return "请填写品牌名";
  if ([...name].length > BRAND_NAME_MAX) return `品牌名最多 ${BRAND_NAME_MAX} 个字`;
  if (/[<>›\p{Cc}]/u.test(name)) return "品牌名不能有尖括号、「›」或控制字符";
  return null;
}

/** 品牌 > 二级分类 > 一级分类 > 全局。 */
export function unsoldDaysFor(from: { brand?: number | null; category?: number | null; parent?: number | null; global: number }): number {
  return from.brand ?? from.category ?? from.parent ?? from.global;
}

/** 填的天数：空 = 不单独设（null），不对 = undefined。 */
export function parseUnsoldDays(raw: unknown): number | null | undefined {
  if (raw === null || raw === "") return null;
  const n = typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw) : raw;
  return typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= UNSOLD_DAYS_MAX ? n : undefined;
}

/** 「分类 › 品牌」：品牌出现在哪个分类下，由货的分类决定。 */
export function categoryBrandPath(category: { name: string; parentName: string | null } | null | undefined, brand: { name: string } | null | undefined): string {
  return [category?.parentName, category?.name, brand?.name].filter(Boolean).join(" › ");
}

type Entry = { word: BrandWord | null; name: string; aliases: readonly string[]; key: string; parts: string[]; cjk: boolean };
export type BrandIndex = { byFirst: Map<string, Entry[]>; cjk: Entry[] };

/** 先建一次，再拿去认很多商品名。 */
export function brandIndex(words: readonly BrandWord[]): BrandIndex {
  const index: BrandIndex = { byFirst: new Map(), cjk: [] };
  const seen = new Set<string>();
  const add = (word: BrandWord | null, name: string, aliases: readonly string[], text: string) => {
    const parts = tokens(fold(text)).map((t) => t.key);
    const key = parts.join(" ");
    if (!key || seen.has(key)) return;
    seen.add(key);
    const cjk = parts.length === 1 && !/[\p{Script=Latin}\d]/u.test(key);
    const e: Entry = { word, name, aliases, key, parts, cjk };
    if (cjk) index.cjk.push(e);
    else index.byFirst.set(parts[0]!, [...(index.byFirst.get(parts[0]!) ?? []), e]);
  };
  for (const w of words) for (const t of [w.name, ...w.aliases]) add(w, w.name, w.aliases, t);
  // 常见品牌：名字或别名和用户的品牌对上了，就算用户那个
  const mine = new Map(words.flatMap((w) => [w.name, ...w.aliases].map((t) => [brandKey(t), w] as const)));
  for (const [name, ...aliases] of COMMON_BRANDS) {
    const own = [name, ...aliases].map((t) => mine.get(brandKey(t))).find(Boolean) ?? null;
    for (const t of [name, ...aliases]) add(own, own?.name ?? name, own?.aliases ?? aliases, t);
  }
  for (const list of index.byFirst.values()) list.sort((a, b) => b.parts.length - a.parts.length);
  index.cjk.sort((a, b) => b.key.length - a.key.length);
  return index;
}

function entryAt(index: BrandIndex, list: readonly Token[], i: number): Entry | null {
  const t = list[i]!;
  for (const e of index.byFirst.get(t.key) ?? []) if (e.parts.every((p, k) => list[i + k]?.key === p)) return e;
  if (/[\p{Script=Latin}\d]/u.test(t.key)) return null;
  // 中文、假名不分词：整段对上，或以它开头（两个字的汉字起，假名四个字起）
  return index.cjk.find((e) => t.key === e.key || (e.key.length >= (/^\p{Script=Han}/u.test(e.key) ? 2 : 4) && t.key.startsWith(e.key))) ?? null;
}

/** 后面跟的是适用机型，不是这件货的品牌 */
const COMPAT = /対応|適用|适用|兼容|互換|専用|专用|用(?=[\s)）】\]])|\b(?:for|für|fur|fits?|compatible|kompatibel|passend|pour|works with)\b/iu;
/** 开头的促销括号：【Amazon.co.jp限定】【正規品】…… */
const PROMO = /^\s*(?:【[^】]*】|\([^)]*\)|「[^」]*」|《[^》]*》|★[^★]*★|[★☆◆●■♪!！*~～\s]+)/u;
/** 紧跟在机型后面的「用 / 対応」 */
const HOST_SUFFIX = /^[^,，、|/（(【[]{0,28}?(?:対応|適用|适用|兼容|互換|専用|专用|用(?![一-龥]))/u;
const NOT_BRAND = new Set(
  ("a an the new neu neue neuer neues and or of in on by with mit from my your for fur set sets pack packs pcs stuck piece pieces box bundle kit lot original originals official genuine authentic premium deluxe pro max plus ultra super mini micro nano slim big small large best hot sale gift gifts free limited edition special vintage retro classic modern luxury cheap portable foldable rechargeable cordless wireless wired bluetooth usb usb-c type-c hdmi led lcd smart digital electric electronic automatic universal magnetic waterproof adjustable multi multifunctional professional heavy duty high quality upgraded " +
    "men mens women womens man woman kids kid boys girls baby babies adult adults unisex damen herren kinder jungen madchen case cover hulle charger cable kabel adapter holder stand mount strap band watch phone iphone ipad ipod airpods macbook imac android galaxy pixel tablet laptop notebook computer pc mac gaming game games toy toys keyboard mouse headphones headphone earphones earbuds speaker speakers camera lens light lamp lampe battery batteries akku power bank bottle cup mug pan pot knife knives towel blanket pillow bag bags backpack rucksack tasche wallet belt shoes schuhe shirt t-shirt tshirt jacket jacke pants hose dress kleid socks socken hat cap gloves sunglasses ring necklace earrings bracelet " +
    "black white red blue green pink gray grey silver gold schwarz weiss rot blau grun stainless steel edelstahl cotton leather leder wood wooden holz glass plastic silicone paper organic natural vitamin vitamins protein coffee kaffee tea tee milk chocolate snack water wasser oil cream shampoo soap book buch dvd cd blu-ray bluray vol volume part no nr size color colour amazon.co.jp amazon.de amazon.co.uk amazon.com prime " +
    "compatible replacement spare refill new-in extra long short thick thin soft hard cute funny cool personalized personalised custom handmade elektrisch elektrische elektrischer tragbar tragbare wasserdicht wasserdichte kabellos kabellose hochwertig faltbar grosse kleine aufbewahrung ersatz geschenk geschenke hulle schutzhulle " +
    "demo test unknown item order product produkt artikel n/a na none").split(" "),
);

function firstWord(list: readonly Token[]): string | null {
  const t = list[0];
  // 整个名字就一个词的，多半是没认全的商品名
  if (!t || list.length < 2 || NOT_BRAND.has(t.key)) return null;
  if (!/^\p{Script=Latin}/u.test(t.key) || t.key.length > 24) return null;
  if ((t.key.match(/\p{Script=Latin}/gu) ?? []).length < 2 || /^[a-z]{1,3}-?\d+[a-z]?$/.test(t.key)) return null;
  return t.raw;
}

export function guessBrand(name: string, index: BrandIndex): BrandGuess | null {
  let s = fold(name).replace(/amazon(?:\.co\.jp|\.com|\.de)?\s*(?:限定|専用|exclusive)/giu, " ");
  const hit = (e: Entry): BrandGuess | null =>
    e.word?.ignored ? null : { id: e.word?.id ?? null, name: e.name, aliases: [...e.aliases], by: e.word ? "known" : "common" };
  // 日亚的服饰、鞋包把品牌放在开头的方括号里：[アディダス] スニーカー
  const square = /^\s*\[([^\]]{2,40})\]/.exec(s);
  if (square) {
    const inside = tokens(square[1]!);
    const e = inside.length ? entryAt(index, inside, 0) : null;
    if (e) return hit(e);
    if (inside.length && inside.length <= 3 && inside.every((t) => /^\p{Script=Latin}/u.test(t.key) && !NOT_BRAND.has(t.key))) {
      return { id: null, name: normalizeBrandName(square[1]!), aliases: [], by: "first-word" };
    }
    s = s.slice(square[0].length);
  }
  const promos: string[] = [];
  for (let m = PROMO.exec(s); m && m[0].length < s.length; m = PROMO.exec(s)) {
    promos.push(m[0]);
    s = s.slice(m[0].length);
  }
  const all = tokens(s);
  if (!all.length) return null;
  const start = entryAt(index, all, 0);
  const isHost = start && HOST_BRANDS.has(start.name) && HOST_SUFFIX.test(s.slice(all[start.parts.length - 1]!.end));
  if (start && !isHost) return hit(start);
  const stop = COMPAT.exec(s)?.index ?? s.length;
  for (let i = 1; i < all.length && all[i]!.at < stop; i++) {
    const e = entryAt(index, all, i);
    if (e && !e.word?.ignored && !e.word?.guessed && e.key.length >= 3 && !START_ONLY.has(e.key) && !HOST_BRANDS.has(e.name)) return hit(e);
  }
  if (isHost) return null;
  // 促销括号里写着品牌的：【ソニー公式】ワイヤレスヘッドホン
  for (const p of promos) {
    const inside = tokens(p);
    const e = inside.length && !COMPAT.test(p) ? entryAt(index, inside, 0) : null;
    if (e && !e.word?.ignored) return hit(e);
  }
  const word = firstWord(all);
  return word ? { id: null, name: word, aliases: [], by: "first-word" } : null;
}
