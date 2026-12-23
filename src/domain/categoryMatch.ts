/**
 * 按商品名认货物分类（中、英、日、德四种语言）。页面和服务端共用。
 *
 * 1. 「for / für / 対応 / 用 / 适用」跟着的是适用机型，「with / mit / 付き / 内置」跟着的是附带的东西，都不是这件货，先去掉。
 * 2. 商品名按标点切成几段，从前往后找，第一段有关键词的算；括号里的放到最后看。
 * 3. 几个关键词紧挨着时看最后一个：「耳机收纳盒」是收纳，不是耳机。
 * 4. 关键词后面紧跟「支架 / stand / ケース」这类配件词，而配件词自己不是关键词：说不准，空着。
 */

const LATIN = /[a-z0-9]/;

/** 比较用：全角半角、大小写、德文变音符号不同都算一样。 */
export function matchText(v: string): string {
  return v
    .normalize("NFKC")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/[’‘`´]/g, "'")
    .replace(/[‐‑‒−]/g, "-")
    .normalize("NFD")
    .replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
    .normalize("NFC")
    .replace(/\s+/g, " ");
}

const SEP = "|";
const NOT_CUT = String.raw`[^|,，、;:!?()\[\]【】「」『』<>《》]`;
/** 英文、德文：这个词到下一个标点都不看 */
const AFTER_WORD = new RegExp(String.raw`(?<![a-z0-9])(?:for|fur|fits?|compatible with|compatible|kompatibel mit|kompatibel|passend|works with|with|without|mit|ohne|including|includes?|incl\.?|inkl\.?|built[- ]in)(?![a-z0-9])(?:(?! [-–—] )${NOT_CUT})*`, "g");
/** 中文：适用于 XX 的 …… / 适用 iPhone 15 …… */
const ZH_FIT = /(?:适用于?|適用於?|兼容|适配|專用於|专用于)(?:[^|,，、的]{1,20}的| ?[a-z0-9][a-z0-9 .+/-]*)/g;
const ZH_WITH = /(?<=^|[\s|])(?:内置|自带|附带|附|带|含)[^\s|,，、]*/g;
/** 日文、中文：标记前面的那个词不看 */
const BEFORE_MARK = /対応|適用|适用|兼容|互換|専用|专用|付属|付き|付|内蔵|(?<![使日利両两万兼])用(?![品具途意法量心])/g;
/** 「家用、通用」说的是用法，不是适用机型，前面的词不能跟着去掉（保温杯家用） */
const USAGE = /(?:家庭|業務|业务|[家商通多实常])用(?![品具途])/g;
const STORE_ONLY = /amazon(?:\.co\.jp|\.co\.uk|\.com|\.de)?\s*(?:限定|専用|exclusive)/g;
const BRACKETS = /【([^】]*)】|\[([^\]]*)\]|\(([^)]*)\)|「([^」]*)」|『([^』]*)』|《([^》]*)》/g;
const SPLIT = /[|,，、。;:!?/()[\]【】「」『』<>《》・]| [-–—] /;

/** 去掉「XX 対応 / XX 用 / XX 付き」里的 XX：往前退一个词；是英文机型时多退几个（iPhone 15 Pro 対応）。 */
function dropBefore(s: string): string {
  let out = "";
  let last = 0;
  for (const m of s.matchAll(BEFORE_MARK)) {
    if (m.index < last) continue;
    let head = s.slice(last, m.index).trimEnd();
    const word = /[^\s|,，、()[\]【】「」]+$/.exec(head)?.[0] ?? "";
    head = head.slice(0, head.length - word.length);
    if (/^[a-z0-9]/.test(word)) {
      for (let i = 0; i < 4; i++) {
        const more = /(?:^|\s)[a-z0-9][a-z0-9.+/-]* $/.exec(head);
        if (!more) break;
        head = head.slice(0, more.index);
      }
    }
    out += head + SEP;
    last = m.index + m[0].length;
  }
  return out + s.slice(last);
}

/** 商品名 → 从前往后的几段，已去掉适用机型和附带的东西。 */
export function categoryChunks(name: string): string[] {
  let s = matchText(name).replace(STORE_ONLY, SEP);
  const inside: string[] = [];
  s = s.replace(BRACKETS, (_m, ...g: unknown[]) => {
    const t = g.slice(0, 6).find((x) => typeof x === "string");
    if (t) inside.push(t as string);
    return SEP;
  });
  s = [s, ...inside].join(SEP);
  s = s.replace(USAGE, " ").replace(ZH_FIT, SEP).replace(ZH_WITH, SEP).replace(AFTER_WORD, SEP);
  return dropBefore(s)
    .split(SPLIT)
    .map((x) => x.trim())
    .filter(Boolean);
}

const ACCESSORY =
  /^(?:[ -]?(?:case|cover|stand|holder|mount|bracket|strap|sleeve|pouch|sticker|skin|protector|pad|mat|adapter|parts?|accessor(?:y|ies)|replacement|hulle|tasche|stander|halter|halterung|beutel|zubehor|ersatz)s?(?![a-z0-9])|(?:の|的)?(?:ケース|カバー|スタンド|ホルダー|フィルム|シート|ストラップ|バッグ|ポーチ|パーツ|部品|アクセサリー|支架|保护|保護|贴|套|包|盒|配件|挂绳|底座|垫|架))/;

type Word<T> = { key: string; latin: boolean; owner: T };
type Hit<T> = { start: number; end: number; owner: T };

function hitsIn<T>(chunk: string, words: readonly Word<T>[]): Hit<T>[] {
  const out: Hit<T>[] = [];
  for (const w of words) {
    for (let at = chunk.indexOf(w.key); at >= 0; at = chunk.indexOf(w.key, at + 1)) {
      let end = at + w.key.length;
      if (w.latin) {
        // 英文、德文按整词比：pan 不能认出 panasonic；6 个字母起可以是德文复合词的后半截（sportkopfhörer）；
        // 带空格的词组不行，不然 phone stand 会从 headphone stand 里认出来
        if (at > 0 && LATIN.test(chunk[at - 1]!) && (w.key.length < 6 || w.key.includes(" "))) continue;
        const tail = /^(?:s|es|n|en|e)?(?![a-z0-9])/.exec(chunk.slice(end));
        if (tail) end += tail[0].length;
        else if (!ACCESSORY.test(chunk.slice(end))) continue;
      }
      out.push({ start: at, end, owner: w.owner });
    }
  }
  return out;
}

/** 两个词算不算紧挨着：英文隔一个空格或连字号，中日文直接相连或隔「の / 的」。 */
function touches(chunk: string, a: number, b: number): boolean {
  if (b <= a) return true;
  const gap = chunk.slice(a, b);
  if (gap === "の" || gap === "的") return true;
  return (gap === " " || gap === "-") && LATIN.test(chunk[a - 1]!) && LATIN.test(chunk[b]!);
}

function pickInChunk<T>(chunk: string, words: readonly Word<T>[]): { owner: T | null } | null {
  const hits = hitsIn(chunk, words);
  if (!hits.length) return null;
  const longer = (a: Hit<T>, b: Hit<T>) => a.start - b.start || b.end - a.end;
  let cur = [...hits].sort(longer)[0]!;
  for (;;) {
    const next = hits.filter((h) => h.end > cur.end && h.start > cur.start && touches(chunk, cur.end, h.start)).sort((a, b) => b.end - a.end || a.start - b.start)[0];
    if (!next) break;
    cur = next;
  }
  return { owner: ACCESSORY.test(chunk.slice(cur.end)) ? null : cur.owner };
}

/**
 * 先建一次，再拿去认很多单。owners 要按分类树的顺序给（一样长的关键词，排前面的算）。
 * 一单里几件货认出来的分类不一样就空着，不猜。
 */
export function categoryMatcher<T>(owners: readonly { owner: T; keywords: readonly string[] }[]): (names: readonly string[]) => T | null {
  const words: Word<T>[] = owners.flatMap(({ owner, keywords }) =>
    keywords.flatMap((k) => {
      const key = matchText(k).trim();
      return key ? [{ key, latin: LATIN.test(key[0]!) && LATIN.test(key.at(-1)!), owner }] : [];
    }),
  );
  const one = (name: string): T | null => {
    for (const chunk of categoryChunks(name)) {
      const r = pickInChunk(chunk, words);
      if (r) return r.owner;
    }
    return null;
  };
  return (names) => {
    let found: T | null = null;
    for (const n of names) {
      const hit = one(n);
      if (hit === null || hit === found) continue;
      if (found !== null) return null;
      found = hit;
    }
    return found;
  };
}
