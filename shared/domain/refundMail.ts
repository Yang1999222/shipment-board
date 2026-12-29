/** 退货、退款的信里写着退了多少（v3.14.0）。只读，记不记由人点。 */
import { MONEY, moneyIn, type ParsedMoney } from "./money.ts";
import { isReturnMail } from "./returnMail.ts";

export type RefundMail = ParsedMoney & {
  /** 只写了 ¥ 或 $ */
  loose: boolean;
  /** 钱已经退了；false = 说收到货以后会退多少，还没到账 */
  done: boolean;
  /** 信里写的原因 */
  reason: string | null;
  /** 退的是税费、运费、差价：货还在手上 */
  kept: boolean;
};

/** 名目和金额之间：冒号、星号、空格 */
const TO = "[\\s:*]{0,20}";
/** 数写在前面的，从一个数的头上开始看：一长串数字里不从中间反复试 */
const SUM = "(?<![\\d.,])MONEY";
const re = (list: readonly string[], flags = "giu") => new RegExp(list.map((s) => s.replace("MONEY", () => MONEY)).join("|"), flags);
/** 一句话说退了多少：「已为您 X 办理退款」 */
const SPOKEN = re([
  "(?:为|為|给|給|向)您(?:的账户|的帳戶)?\\s?MONEY\\s?(?:的)?(?:成功)?(?:办理|辦理|处理|處理|发放|發放|进行|進行)?了?\\s?退款",
  "(?:refund(?:ed)? (?:you )?(?:of |for |in the amount of )|refunded (?:you )?)MONEY",
  `${SUM} (?:has been |have been |was |will be )?refunded`,
  `${SUM}\\s?(?:の|を)\\s?ご?返金(?!手数料)`,
  "Erstattung (?:von |über |in Höhe von )MONEY",
  `${SUM} (?:wurden? )?(?:zurück)?erstattet`,
]);
/** 写着「合计」的 */
const TOTAL = re([
  `(?<!\\p{L})(?:total (?:estimated )?refund|refund total|total refunded)(?: amount)?${TO}MONEY`,
  `(?:退款(?:总额|總額|合计|合計|总计|總計)|返金(?:合計|総額|合計額))${TO}MONEY`,
  `(?:Gesamterstattung|Erstattungssumme|Gesamtbetrag der Erstattung)${TO}MONEY`,
]);
/** 单独一行「退款：X」 */
const LINE = re([`(?:refund(?: amount)?|退款(?:金额|金額)?|返金(?:額|金額|予定額)?|(?:Rück)?erstattung(?:sbetrag)?)${TO}MONEY`]);
/** 「退款」前面只能是这些。「税费退款」「Item refund」「ギフトカードへの返金」是其中一部分 */
const OWN = /(?:^|[\n\t.。!！])[^\p{L}\p{N}\n\t]*(?:(?:your|the|estimated|expected|full|您的|本次|预计|預計|ご|今回の|ihre?|die|der|voraussichtliche[rn]?)\s?){0,3}$/iu;
/** 同一格里说到退款、后面有个数的：和认出来的不一样，就还有别的部分 */
const OTHER = re(["(?:refund|退款|返金|erstattung)[^\\n\\t\\d]{0,40}?MONEY"]);
/** 从全额里扣掉一笔的 */
const LESS = re(["(?<![\\p{L}\\p{N}])[-−]MONEY", "(?<!\\p{L})(?:minus|less|deduct\\w*|withheld|abzüglich|abgezogen|扣除|扣掉|差し引\\S?|控除)[^\\n\\t\\d]{0,30}MONEY"], "iu");
/** 紧接着又是单独一行金额：名目排一列、金额排一列的表 */
const NEXT = re(["^[ \\t]*\\n\\s*[-−]?MONEY[ \\t]*(?:\\n|$)"], "iu");
/** 说的是退到礼品卡、积分里的，或者单说商品的：多半只是一份 */
const CARD = /for the item|für den Artikel|gift ?card|geschenk|guthaben|ギフト|ポイント|礼品卡|禮品卡|余额|餘額|积分|points?\b/i;
/** 扣了多少，没写减号的 */
const HELD = re(["(?:\\bfee|gebühr|手数料|手续费|手續費|扣|deduct\\w*|withheld|return shipping|rücksendekosten|返送料|退货运费)[^\\n\\t\\d−-]{0,30}MONEY"], "iu");
/** 数前面写着减号、「减掉」「手续费」的 */
const MINUS = /(?:[-−]|(?:(?<!\p{L})(?:minus|less|deduct\w*|withheld)|abzüglich|abgezogen|扣除|扣掉|差し引\S?|控除|\bfee|gebühr|手数料|手续费|手續費|return shipping|rücksendekosten|返送料|退货运费)[^\n\t\d]{0,30})$/iu;
/** 「$20.00 for the item and $1.60 for tax」 */
const PLUS = re(["^[^\\n\\d.。]{0,60}(?:\\band|\\bplus|\\bund|\\bsowie|以及|和|と|\\+)\\s?(?:a |another )?MONEY"], "iu");
/** 退到哪里：两句一样多、退到两处的，是两份 */
const WHERE = /^\s?(?:to|on|auf|至|到)\s(?:your |the |ihr\w* )?([^\n.。]{3,12})/iu;
/** 退不成的、要收回的 */
const REFUSED = /declin|denied|reject|unable to (?:refund|issue|process|approve|accept)|abgelehnt|拒绝|拒絕|驳回|駁回|却下|お断り/i;
const NOT_BEFORE = /(?:\b(?:unable|cannot|can['’]?t|(?:do|did|have|has|could|will|is|are)(?:n['’]?t| not)|won['’]?t|never|declined?|nicht|keine)\b|无法|無法|不能|未能|拒绝|拒絕)(?![^\n]*\b(?:and|but|so|und|we['’]ve|we have)\b)[^,;–—]{0,60}$/iu;
const NOT_AFTER = /^[^\n.。]{0,20}\b(?:revers|declin|denied|cancel|charged)/iu;

/** 说收到货以后才退的 */
const LATER = /\bestimated refund\b|\bonce (?:we(?:'ve|’ve| have)?|your return is) receiv|\bwe(?:'ll|’ll| will) (?:issue|process|send) (?:you )?(?:a |the |your )?refund\b|预计退款|預計退款|收到(?:您|你)?(?:退回)?的?(?:商品|退货|包裹)(?:后|後)|返金予定|(?:将|將|会|會)(?:为|為|给|給|向)您[^\n。\p{L}]{0,6}\d|(?:到着|確認|受領|受け取り)(?:後|次第)|sobald wir|nach (?:Erhalt|Eingang) (?:der|ihrer|des)\b|\bwird\b[^\n]{0,80}\berstattet\b|voraussichtliche/iu;
const DONE = /(?:已(?!通过|通過|批准|提交|收到|受理|申请|申請)|成功)[^\n。]{0,40}退款|退款(?:已|成功)|\brefund (?:has been |was |is )?(?:issued|processed|completed?|sent)\b|\b(?:issued|processed|sent) (?:you )?(?:a |the |your )?refund\b|\b(?:has been|have been|was|we(?:'ve|’ve| have)?) refunded\b|返金(?:の?(?:処理|手続き?))?(?:が|を|は)?(?:完了|いた?しました|しました|されました|行いました|済)|erstattet\b|Erstattung[^\n]{0,40}(?:veranlasst|vorgenommen|durchgeführt)/i;
const REASON = /(?:退款原因|返金理由|refund reason|reason for (?:the )?refund|原因|理由|reason|grund)[ \t]?[:：][ \t]{0,4}([^\s:：][^\n]{0,60})/iu;
/** 退的是税费、运费、差价。「Better price available」「Damaged in shipping」是退货的原因，不算 */
const FEE = /出口|进口|進口|輸入|关税|關稅|関税|税|(?<![免消])[費费]|送料|差价|差價|差額|(?:价格|價格)(?:调整|調整|保护|保護)|\b(?:import|customs|duty|duties|tax|vat|fees?|postage|deposit)\b|\bprice (?:adjustment|difference|match)|\bshipping (?:cost|charge)|Einfuhr|Zoll|Steuer|Versandkosten|Preisanpassung/i;

/** 读到第几个字为止：退款信都不长，后面是脚注 */
const MAX = 20_000;
const tidy = (text: string) => text.slice(0, MAX * 2).normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/https?:\/\/\S+/gi, " ").replace(/[^\S\n]+/g, (gap) => (gap.length > 2 ? "\t" : " ")).slice(0, MAX);

type Said = ParsedMoney & { loose: boolean; from: number; to: number };
function saidIn(text: string, says: RegExp): Said[] {
  return [...text.matchAll(says)].flatMap((m) => {
    const at = m.slice(1).findIndex((g) => g !== undefined);
    const money = moneyIn(m.slice(1 + at - (at % 4), 5 + at - (at % 4)));
    return money && money.amount > 0 ? [{ ...money, from: m.index, to: m.index + m[0].length }] : [];
  });
}
const same = (a: ParsedMoney, b: ParsedMoney) => a.amount === b.amount && a.currency === b.currency;
const ANY = re([SUM]);
/** 信里列着的几项，接连几项加（扣）起来正好是这个数 */
function addsUp(text: string, one: Said): boolean {
  const list = saidIn(text, ANY).map((s) => Math.round(s.amount * 100) * (MINUS.test(text.slice(Math.max(0, s.from - 60), s.from)) ? -1 : 1)).slice(0, 40);
  const mine = Math.round(one.amount * 100);
  return list.some((_, start) => {
    let sum = list[start]!;
    for (let end = start + 1; end < list.length; end++) if ((sum += list[end]!) === mine) return true;
    return false;
  });
}
/** 一句话里的数：另外列着几项、扣过钱，怎么加都不是它的，只是其中一份 */
function isShare(text: string, one: Said): boolean {
  const parts = saidIn(text, CARD.test(text.slice(Math.max(0, one.from - 40), one.to + 40)) ? ANY : OTHER);
  return (parts.some((s) => !same(s, one)) || LESS.test(text)) && !addsUp(text, one);
}
/** 从这个数开始接连几个加起来，正好是再下一个：它只是其中一项。只看附近的 */
function isPart(text: string, one: Said): boolean {
  const list = saidIn(text.slice(Math.max(0, one.from - 400), one.to + 400), ANY).map((s) => Math.round(s.amount * 100)).slice(0, 40);
  const mine = Math.round(one.amount * 100);
  return list.some((_, start) => {
    let sum = list[start]!;
    for (let end = start + 1; end + 1 < list.length; end++) {
      sum += list[end]!;
      if (sum === list[end + 1] && list.slice(start, end + 1).includes(mine)) return true;
    }
    return false;
  });
}

/** 整笔退了多少；只写了其中几部分、几个数对不上、数没读全的，返回 null。 */
function wholeRefund(text: string): Said | null {
  const around = (s: Said) => [text.slice(Math.max(0, s.from - 80), s.from), text.slice(s.to, s.to + 90)] as const;
  const spoken = saidIn(text, SPOKEN).filter((s) => {
    const [before, after] = around(s);
    return !NOT_BEFORE.test(before.split(/[\n\t。]|[.!?] /).at(-1)!) && !NOT_AFTER.test(after);
  });
  const sure = [...spoken, ...saidIn(text, TOTAL)];
  const all = sure.length ? [] : saidIn(text, LINE);
  const lines = all.filter((l) => OWN.test(around(l)[0]));
  const found = sure.length ? sure : lines;
  const [one] = found;
  if (!one || found.some((f) => !same(f, one))) return null;
  // 「1 234,56 €」只读到一截；名目一列、金额一列的，分不清哪个是哪个的
  if (found.some((f) => /\d $/.test(around(f)[0]) || /^ \d{3}(?!\d)/.test(around(f)[1]) || (/\n/.test(text.slice(f.from, f.to)) && NEXT.test(text.slice(f.to))))) return null;
  if (spoken.some((s) => PLUS.test(around(s)[1]))) return null;
  const places = new Set(spoken.flatMap((s) => WHERE.exec(around(s)[1])?.[1]!.toLowerCase() ?? []));
  if (spoken.length && sure.length === spoken.length && (places.size > 1 || isShare(text, one))) return null;
  // 只有单独一行的：几项加起来正好是它最好，不然不能另外还有别的退款、扣款
  if (lines.length && !addsUp(text, one) && (all.length > lines.length || saidIn(text, OTHER).some((o) => !same(o, one)) || LESS.test(text) || HELD.test(text) || isPart(text, one))) return null;
  return one;
}

/** 不是退货退款的信、没写金额、读不准的，返回 null。 */
export function readRefundMail(mail: { subject: string | null; body: string | null }): RefundMail | null {
  if (!mail.body || !isReturnMail(mail.subject) || REFUSED.test(mail.subject ?? "")) return null;
  const text = tidy(mail.body);
  const one = wholeRefund(text);
  if (!one) return null;
  // 到制表符为止：信转成文字以后，几栏排在一行里，中间隔着一大段空格
  const reason = REASON.exec(text)?.[1]!.split("\t")[0]!.trim() || null;
  const whole = `${mail.subject ?? ""}\n${text}`;
  return { amount: one.amount, currency: one.currency, loose: one.loose, done: DONE.test(whole) && !LATER.test(whole), reason, kept: reason !== null && FEE.test(reason) };
}

const letters = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const COUNT = /(?:数量|數量|個数|quantity|qty|menge|anzahl)\s{0,3}[:：]?\s{0,6}(\d{1,3})(?!\d)/i;
/** 名字太长的信里会截断，有开头这么多字一样就算提到了 */
const HEAD = 16;
/** 名字换了种语言的，开头至少一样这么多字才算像 */
const LIKE = 8;
/** 名字最多比这么多字 */
const LONG = 200;
const WORD = /[a-z0-9\u00df-\u024f]/;

/** 只留字和数字；at = 原文第几个字，head = 是不是一个词的开头（「team」里的 tea 不算） */
function flatten(text: string) {
  let flat = "";
  const at: number[] = [];
  const head: boolean[] = [];
  let gap = true;
  let pos = 0;
  for (const ch of text) {
    const low = letters(ch);
    for (const c of low) {
      const cut = gap || !WORD.test(c) || !WORD.test(flat.at(-1) ?? "");
      flat += c;
      for (let i = 0; i < c.length; i++) { at.push(pos); head.push(cut); }
      gap = false;
    }
    if (!low) gap = true;
    pos += ch.length;
  }
  return { flat, at, head };
}

/** 信里说的是单上的哪几样、各几件：给几个商品名，返回每一样的件数；没提到的、分不出是哪一样的是 0，没写几件的是 null。 */
export function refundedGoods(body: string, names: readonly string[]): (number | null)[] {
  const text = tidy(body);
  const { flat, at, head } = flatten(text);
  const full = names.map((n) => letters(n).slice(0, LONG));
  const alike = (name: string, from: number) => { let n = 0; while (n < name.length && name[n] === flat[from + n]) n++; return n; };
  /** 信里的每一处说的是哪一样：对得上最长的那个；一样长的，名字正好写完的那个；还分不出的是 -1 */
  const spots = (need: number[]) => {
    const found = new Map<number, { item: number; from: number; to: number }>();
    for (const key of new Set(full.flatMap((n, i) => (need[i]! > 1 ? [n.slice(0, need[i])] : []))))
      for (let p = flat.indexOf(key); p >= 0; p = flat.indexOf(key, p + 1)) {
        if (!head[p] || found.has(p)) continue;
        const long = full.map((n, i) => {
          const size = need[i]! > 1 ? alike(n, p) : 0;
          const cutWord = size === n.length && n.length < HEAD && p + size < flat.length && !head[p + size];
          return size < need[i]! || cutWord ? 0 : size;
        });
        const best = Math.max(...long);
        if (!best) continue;
        const top = long.flatMap((n, i) => (n === best ? [i] : []));
        const whole = top.filter((i) => full[i]!.length === best);
        const [item = -1, second] = whole.length ? whole : top;
        found.set(p, { item: second === undefined ? item : -1, from: p, to: p + best });
      }
    // 短名字夹在长名字里的不算
    const kept: { item: number; from: number; to: number }[] = [];
    let end = 0;
    for (const s of [...found.values()].sort((a, b) => a.from - b.from || b.to - a.to)) if (s.from >= end) { kept.push(s); end = s.to; }
    return kept;
  };
  let hits = spots(full.map((n) => Math.min(n.length, HEAD)));
  if (!hits.length) {
    // 信是日文、单上是中文名：牌子、型号还一样。开头一样得最长、比别的都长出一截的，就是它
    const longest = full.map((n) => { let k = Math.min(n.length, HEAD); while (k && !flat.includes(n.slice(0, k))) k--; return k; });
    const [first = 0, second = 0] = [...longest].sort((a, b) => b - a);
    if (first < LIKE || first - second < LIKE / 2) return names.map(() => 0);
    hits = spots(longest.map((n) => (n === first ? n : 0)));
  }
  return names.map((_, i) => {
    const mine = hits.flatMap((h, n) => (h.item === i ? [text.slice(at[h.to - 1]! + 1, hits[n + 1] ? at[hits[n + 1]!.from] : undefined)] : []));
    if (!mine.length) return 0;
    const count = mine.map((rest) => COUNT.exec(rest.split(/[\n\t]/).slice(0, 7).join("\n"))?.[1]).find(Boolean);
    return count ? Math.max(1, Number(count)) : null;
  });
}
