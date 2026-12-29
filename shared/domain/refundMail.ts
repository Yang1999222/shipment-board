/** 退货、退款的信里写着退了多少（v3.13.1）。只读，记不记由人点。 */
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
const re = (list: readonly string[]) => new RegExp(list.map((s) => s.replace("MONEY", () => MONEY)).join("|"), "giu");
/** 整笔退多少，越靠前的越准：直接说「已为您 X 办理退款」，再是合计，最后是单独一项 */
const SAYS = [
  re([
    "(?:为|為|给|給|向)您(?:的账户|的帳戶)?\\s?MONEY\\s?(?:的)?(?:成功)?(?:办理|辦理|处理|處理|发放|發放|进行|進行)?了?\\s?退款",
    "refund(?:ed)? (?:you )?(?:of |for |in the amount of )?MONEY",
    `${SUM} (?:has been |have been |was |will be )?refunded`,
    `${SUM}\\s?(?:の|を)\\s?ご?返金`,
    "Erstattung (?:von |über |in Höhe von )MONEY",
    `${SUM} (?:wurden? )?(?:zurück)?erstattet`,
  ]),
  re([
    `(?:total (?:estimated )?refund|refund total|total refunded)(?: amount)?${TO}MONEY`,
    `(?:退款(?:总额|總額|合计|合計|总计|總計)|返金(?:合計|総額|合計額))${TO}MONEY`,
    `(?:Gesamterstattung|Erstattungssumme|Gesamtbetrag der Erstattung)${TO}MONEY`,
  ]),
  re([
    `(?<!sub)(?:refund(?: amount)?|退款(?:金额|金額)?|(?:ご)?返金(?:額|金額|予定額)?|(?:Rück)?erstattung(?:sbetrag)?)${TO}MONEY`,
  ]),
];

/** 说收到货以后才退的 */
const LATER = /\bestimated refund\b|\bonce (?:we(?:'ve|’ve| have)?|your return is) receiv|\bwe(?:'ll|’ll| will) (?:issue|process|send) (?:you )?(?:a |the |your )?refund\b|预计退款|預計退款|收到(?:您|你)?(?:退回)?的?(?:商品|退货|包裹)(?:后|後)|返金予定|(?:到着|確認|受領|受け取り)(?:後|次第)|sobald wir|voraussichtliche/i;
const DONE = /(?:已|成功)[^\n。]{0,40}退款|退款(?:已|成功)|\brefund (?:has been |was |is )?(?:issued|processed|completed?|sent)\b|\b(?:issued|processed|sent) (?:you )?(?:a |the |your )?refund\b|\b(?:has been|have been|was|we(?:'ve|’ve| have)?) refunded\b|返金(?:処理|手続き?)?(?:が|を|は)?(?:完了|いた?しました|しました|済)|erstattet\b|Erstattung[^\n]{0,40}(?:veranlasst|vorgenommen|durchgeführt)/i;
const REASON = /(?:退款原因|返金理由|refund reason|reason for (?:the )?refund|原因|理由|reason|grund)[ \t]?[:：][ \t]{0,4}([^\s:：][^\n]{0,60})/iu;
/** 退的是税费、运费、差价。「Better price available」「Damaged in shipping」是退货的原因，不算 */
const FEE = /出口|进口|進口|输入|輸入|关税|關稅|関税|税|費|费|送料|差价|差價|差額|(?:价格|價格)(?:调整|調整|保护|保護)|\b(?:import|customs|duty|duties|tax|vat|fees?|postage|deposit)\b|\bprice (?:adjustment|difference|match)|\bshipping (?:cost|charge)|Einfuhr|Zoll|Steuer|Versandkosten|Preisanpassung/i;

/** 读到第几个字为止：退款信都不长，后面是脚注 */
const MAX = 20_000;
const tidy = (text: string) => text.slice(0, MAX * 2).normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/https?:\/\/\S+/gi, " ").replace(/[^\S\n]+/g, (gap) => (gap.length > 2 ? "\t" : " ")).slice(0, MAX);

/** 不是退货退款的信、没写金额、几个数对不上的，返回 null。 */
export function readRefundMail(mail: { subject: string | null; body: string | null }): RefundMail | null {
  if (!mail.body || !isReturnMail(mail.subject)) return null;
  const text = tidy(mail.body);
  for (const says of SAYS) {
    const found = [...text.matchAll(says)].flatMap((m) => {
      const at = m.slice(1).findIndex((g) => g !== undefined);
      const money = moneyIn(m.slice(1 + at - (at % 4), 5 + at - (at % 4)));
      return money && money.amount > 0 ? [money] : [];
    });
    if (!found.length) continue;
    const [one] = found;
    if (found.some((f) => f.amount !== one!.amount || f.currency !== one!.currency)) return null;
    // 到制表符为止：信转成文字以后，几栏排在一行里，中间隔着一大段空格
    const reason = REASON.exec(text)?.[1]!.split("\t")[0]!.trim() || null;
    const whole = `${mail.subject ?? ""}\n${text}`;
    return { ...one!, done: DONE.test(whole) && !LATER.test(whole), reason, kept: reason !== null && FEE.test(reason) };
  }
  return null;
}

const letters = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const COUNT = /(?:数量|數量|個数|quantity|qty|menge|anzahl)\s{0,3}[:：]?\s{0,6}(\d{1,3})(?!\d)/i;
/** 名字太长的信里会截断，只比开头这么多字 */
const HEAD = 16;
/** 名字换了种语言的，开头至少一样这么多字才算像 */
const LIKE = 8;

/** 信里说的是单上的哪几样、各几件：给几个商品名，返回每一样的件数；没提到的是 0。 */
export function refundedGoods(body: string, names: readonly string[]): number[] {
  const text = tidy(body);
  const flat = letters(text);
  const full = names.map(letters);
  const keys = full.map((n) => n.slice(0, HEAD));
  if (!keys.some((k) => k.length > 1 && flat.includes(k))) {
    // 信是日文、单上是中文名：牌子、型号还一样。开头一样得最长、比别的都长出一截的，就是它
    const alike = keys.map((k) => { let n = k.length; while (n && !flat.includes(k.slice(0, n))) n--; return n; });
    const [first = 0, second = 0] = [...alike].sort((a, b) => b - a);
    if (first < LIKE || first - second < LIKE / 2) return names.map(() => 0);
    keys.splice(0, keys.length, ...keys.map((k, i) => (alike[i] === first ? k.slice(0, first) : "")));
  }
  return names.map((_, i) => {
    const key = keys[i]!;
    if (key.length < 2 || !flat.includes(key)) return 0;
    // 「DEMO 杯」和「DEMO 杯 大号」都对得上时，信里说的是长的那个
    if (full.some((other, j) => j !== i && other.length > full[i]!.length && other.startsWith(full[i]!) && flat.includes(keys[j]!))) return 0;
    const line = text.split(/[\n\t]/).findIndex((l) => letters(l).includes(key));
    const near = line < 0 ? "" : text.split(/[\n\t]/).slice(line, line + 6).join("\n");
    return Math.max(1, Number(COUNT.exec(near)?.[1] ?? 1));
  });
}
