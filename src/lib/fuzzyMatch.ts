/**
 * v2.36.0 容错搜索：在「直接包含」「拼音 / 首字母」之外，再多找几种：
 *
 * 1. 全角 / 半角、大小写都当成一样（「ＳＦ１２３」= 「sf123」，NFKC）。
 * 2. 几个词用空格隔开，不分先后、分在不同字段都算（「耳机 日本」「acme 键盘」）。
 *    每个词可以直接包含，也可以是拼音 / 首字母。
 * 3. 打错字：差一两个字也算「相近」（「降噪耳鸡」→「降噪耳机」、「keybaord」→「keyboard」、
 *    单号错一位或两位相邻数字颠倒、O / 0、I / l / 1 看错）。只在别的方式都找不到（或很少）时才用，
 *    结果标「相近」。太短的词不做（两个汉字、三个字母以内很容易误中）。
 */
import { isPinyinQuery, pinyinMatches } from "./pinyinMatch.ts";

const normCache = new Map<string, string>();
const NORM_CACHE_MAX = 50_000;
// 纯 ASCII 可见字符（大多数单号、英文）不用 NFKC
const ASCII = /^[\x20-\x7e]*$/;

/** 全角转半角、小写、连续空白合成一个。每段文字只算一次（每次按键都要比几千个字段）。 */
export function normText(s: string | null | undefined): string {
  if (!s) return "";
  let v = normCache.get(s);
  if (v === undefined) {
    v = (ASCII.test(s) ? s : s.normalize("NFKC")).toLowerCase().replace(/\s+/g, " ");
    if (normCache.size >= NORM_CACHE_MAX) normCache.clear();
    normCache.set(s, v);
  }
  return v;
}

/** 单号比较用：再去掉空格、横线。 */
export function normNumber(s: string | null | undefined): string {
  return normText(s).replace(/[\s\-_/.]+/g, "");
}

/** 搜索词里的几个词（去重）；只有一个词时返回空数组（那种情况普通包含已经覆盖）。 */
export function queryWords(query: string): string[] {
  const words = [...new Set(normText(query).trim().split(" ").filter(Boolean))];
  return words.length >= 2 ? words : [];
}

/** 每个词都在这些文字里（直接包含，或拼音 / 首字母对得上）。 */
export function allWordsMatch(texts: (string | null | undefined)[], query: string): boolean {
  const words = queryWords(query);
  if (!words.length) return false;
  const hay = texts.map(normText).join("\n");
  const hayNo = normNumber(hay);
  return words.every(
    (w) => hay.includes(w) || (/\d/.test(w) && w.length >= 4 && hayNo.includes(normNumber(w))) || (isPinyinQuery(w) && pinyinMatches(texts, w)),
  );
}

const HAN = /[㐀-鿿]/g;

/** 像单号：去掉空格横线后只有字母数字、带数字、至少 8 位。 */
export function isNumberLike(query: string): boolean {
  const q = normNumber(query);
  return q.length >= 8 && /^[a-z0-9]+$/.test(q) && /\d/.test(q);
}

/** 这个搜索词最多容几处错；0 = 不做容错。 */
export function typoBudget(query: string): number {
  const q = normText(query).trim();
  if (!q || queryWords(q).length) return 0;
  if (isNumberLike(q)) return normNumber(q).length >= 16 ? 2 : 1;
  const han = (q.match(HAN) || []).length;
  if (han) {
    if (han < 3) return 0;
    return han >= 7 ? 2 : 1;
  }
  const letters = q.replace(/[^a-z]/g, "").length;
  if (letters < 5 || /\d/.test(q)) return 0;
  return letters >= 8 ? 2 : 1;
}

/** 看错的字：O→0、I / L→1。单号两边都换一下再比。 */
function unconfuse(s: string): string {
  return s.replace(/o/g, "0").replace(/[il]/g, "1");
}

/**
 * pattern 和 text 里某一段最少差几处（插入、删除、替换、相邻两字颠倒都算一处）。
 * 超过 max 就提前停，返回 max + 1。
 */
export function substringDistance(pattern: string, text: string, max: number): number {
  const p = Array.from(pattern);
  const t = Array.from(text);
  const m = p.length;
  const n = t.length;
  if (!m) return 0;
  if (n < m - max) return max + 1;
  // 行 = pattern 的前 i 个字，列 = 文本到第 j 个字；第 0 行全是 0（从哪里开始都行）
  let prev2: number[] = new Array(n + 1).fill(0);
  let prev: number[] = new Array(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    const cur: number[] = new Array(n + 1);
    cur[0] = i;
    let rowMin = cur[0];
    for (let j = 1; j <= n; j++) {
      const cost = p[i - 1] === t[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && p[i - 1] === t[j - 2] && p[i - 2] === t[j - 1]) v = Math.min(v, prev2[j - 2]! + 1);
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  let best = max + 1;
  for (let j = 0; j <= n; j++) if (prev[j]! < best) best = prev[j]!;
  return best;
}

/** 快速排除：搜索词里有超过 budget 个不同的字在文字里根本没有，就不可能只差 budget 处。 */
function charsMissing(q: string, text: string, budget: number): boolean {
  let missing = 0;
  for (const ch of new Set(q)) {
    if (ch !== " " && !text.includes(ch) && ++missing > budget) return true;
  }
  return false;
}

/** 文字字段里有没有和搜索词「差一点」的一段。 */
export function typoMatches(texts: (string | null | undefined)[], query: string): boolean {
  const budget = typoBudget(query);
  if (!budget || isNumberLike(query)) return false;
  const q = normText(query).trim();
  return texts.some((t) => {
    const h = normText(t);
    return h.length > 0 && !charsMissing(q, h, budget) && substringDistance(q, h, budget) <= budget;
  });
}

/** 单号字段（运单号、订单号、国内段单号）里有没有和搜索词差一两位的。 */
export function typoNumberMatches(numbers: (string | null | undefined)[], query: string): boolean {
  if (!isNumberLike(query)) return false;
  const budget = typoBudget(query);
  const q = unconfuse(normNumber(query));
  return numbers.some((n) => {
    const h = unconfuse(normNumber(n));
    return h.length >= 6 && !charsMissing(q, h, budget) && substringDistance(q, h, budget) <= budget;
  });
}
