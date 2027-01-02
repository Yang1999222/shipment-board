/**
 * 从邮件正文读到货日（中、日、德、英），和没写年份的下单日期。
 *
 * 先找出正文里所有日期（范围取最后一天），再看它前后的字是不是在说「什么时候送到」；
 * 不是说送达的（下单日、退货期限、扣款日）不要。没写年份的、「明天」「周四」这类，
 * 按收信那天推，没有收信时间就不推。整封信说了几个不同的日子，或者哪里拿不准，都当没读到。
 */
import { AMAZON_SITES, type AmazonSite } from "../../shared/domain/amazonSite.ts";
import { NOT_PLACED, PLACED } from "../../shared/domain/orderPaste.ts";

const DAY = 86_400_000;
/** 比收信早一天以内还算（时差），再早就不是「将要送到」；太远的也不信。 */
const EARLIEST = -1;
const LATEST = 180;
/** 手动粘贴的信只知道哪天粘的，信可能更早，写的日子往回多认一段 */
const EARLIEST_PASTED = -60;

/** 下单日期只往回认这么多天 */
const ORDERED_WITHIN = -180;

/** 「今天」「明天」是写信人那边的日子 */
const SITE_ZONE: Record<AmazonSite | "cn", string> = { jp: "Asia/Tokyo", de: "Europe/Berlin", uk: "Europe/London", us: "America/Los_Angeles", cn: "Asia/Shanghai" };

const EN_MONTHS = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
const DE_MONTHS = "jan(?:uar)?|feb(?:ruar)?|m(?:ä|ae)rz|apr(?:il)?|mai|juni?|juli?|aug(?:ust)?|sept?(?:ember)?|okt(?:ober)?|nov(?:ember)?|dez(?:ember)?";
export const MONTHS = `(?:${EN_MONTHS}|${DE_MONTHS})`;
const MONTH_NO: [RegExp, number][] = [
  [/^jan/, 1], [/^feb/, 2], [/^m(?:ar|är|aer)/, 3], [/^apr/, 4], [/^ma[iy]/, 5], [/^jun/, 6],
  [/^jul/, 7], [/^aug/, 8], [/^sep/, 9], [/^o[ck]t/, 10], [/^nov/, 11], [/^de[cz]/, 12],
];
export const monthNo = (s: string) => MONTH_NO.find(([re]) => re.test(s.toLowerCase()))![1];

const EN_WEEK = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const DE_WEEK = ["sonntag", "montag", "dienstag", "mittwoch", "donnerstag", "freitag", "samstag"];
const EN_DAY = "(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?";
const DE_DAY = "(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag|mo|di|mi|do|fr|sa|so)";
/** 日期前后带的星期，跟着日期一起吃掉 */
const LEAD = `(?:\\b(?:${EN_DAY}|${DE_DAY})\\b\\.?,?\\s*(?:den\\s+)?)?`;
const TAIL = "(?:\\s*(?:\\(\\s*[日一二三四五六月火水木金土]\\s*\\)|[日月火水木金土]曜日?|(?:周|星期)[一二三四五六日天]))?";
/** 范围的连接 */
const TO = "\\s*(?:-|–|—|~|〜|～|至|到|から|bis|und|to|and|through)\\s*(?:(?:zum|dem|den)\\s+)?";

type Ymd = { y?: number; m?: number; d: number };
type Found = { at: number; end: number; day: string; /** 只写了相对的日子（明天、周四） */ relative: boolean };

const num = (s: string | undefined) => (s ? Number(s) : undefined);

/** 每种写法：一个日期的正则和怎么读。前面的先认，认过的位置后面的不再认。 */
const FORMS: { re: string; read: (g: (string | undefined)[]) => Ymd | null; groups: number }[] = [
  { re: "(\\d{4})\\s*[-/.年]\\s*(\\d{1,2})\\s*[-/.月]\\s*(\\d{1,2})(?!\\d)\\s*日?", groups: 3, read: ([y, m, d]) => ({ y: num(y), m: num(m), d: Number(d) }) },
  { re: `(\\d{1,2})\\s*月\\s*(?:\\d{1,2}${TO})?(\\d{1,2})\\s*日`, groups: 2, read: ([m, d]) => ({ m: num(m), d: Number(d) }) },
  { re: `\\b(${MONTHS})\\b\\.?\\s*(\\d{1,2})(?:st|nd|rd|th)?\\b(?!:)(?:,?\\s*(20\\d{2})\\b)?`, groups: 3, read: ([m, d, y]) => ({ y: num(y), m: monthNo(m!), d: Number(d) }) },
  { re: `(?:\\b\\d{1,2}\\.?${TO})?\\b(\\d{1,2})(?:st|nd|rd|th|\\.)?\\s*\\b(${MONTHS})\\b\\.?(?:,?\\s*(20\\d{2})\\b)?`, groups: 3, read: ([d, m, y]) => ({ y: num(y), m: monthNo(m!), d: Number(d) }) },
  { re: "(?<![\\d.])(\\d{1,2})\\.(\\d{1,2})\\.(?:(20\\d{2})\\b|(?!\\d))", groups: 3, read: ([d, m, y]) => ({ y: num(y), m: num(m), d: Number(d) }) },
  // 12/15 和 15/12 各国写法相反：只有一种读得通才要
  {
    re: "(?<![\\d/])(\\d{1,2})/(\\d{1,2})(?:/(20\\d{2}))?(?![\\d/])",
    groups: 3,
    read: ([a, b, y]) => (Number(a) > 12 ? { y: num(y), m: num(b), d: Number(a) } : Number(b) > 12 || a === b ? { y: num(y), m: num(a), d: Number(b) } : null),
  },
];
/** 范围的后半只写了日：「12月15日-18日」「December 15 - 18」（前半只写日的「15.–18. Dezember」在 FORMS 里） */
const ONLY_DAY_AFTER = new RegExp(`^${TO}(\\d{1,2})(?:\\s*日|(?:st|nd|rd|th)?\\b(?!\\s*(?:[:.]\\d|月|am\\b|pm\\b|uhr)))${TAIL}`, "i");
const NEXT_DATE = new RegExp(`^${TO}${LEAD}$`, "i");

const DE_WORD = new RegExp(`^(?:heute|morgen|übermorgen|${DE_WEEK.join("|")})$`, "i");
/** 中文也写「今日」「明日」：信里有假名才当日文 */
const JA_WORD = /^(?:今日|本日|明日|明後日|[日月火水木金土]曜日?)$/;
const RELATIVE: [RegExp, days: number][] = [
  [/后天|明後日|übermorgen|day after tomorrow/gi, 2],
  [/明天|明日|\bmorgen\b|\btomorrow\b/gi, 1],
  [/今天|今日|本日|\bheute\b|\btoday\b/gi, 0],
];

const utc = (y: number, m: number, d: number) => {
  const t = Date.UTC(y, m - 1, d);
  const back = new Date(t);
  return back.getUTCMonth() === m - 1 && back.getUTCDate() === d ? t : null;
};
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

type Received = Pick<ArrivalInput, "receivedAt" | "site">;
/**
 * 写信那边的「今天」。不是亚马逊的信看不出从哪国来：德文、日文写的「明天」是那边的明天
 * （柏林晚上七点，北京已经是第二天），别的照北京。word 是信里写的那个词，不给就是整封信的今天。
 */
function writerDay({ receivedAt, site }: Received, text: string): (word?: string) => number | null {
  const at = receivedAt ? new Date(receivedAt) : null;
  if (!at || !Number.isFinite(at.getTime())) return () => null;
  const kana = /[\p{sc=Hira}\p{sc=Kana}]/u.test(text);
  const days = new Map<string, number>();
  return (word = "") => {
    const zone = SITE_ZONE[site ?? (DE_WORD.test(word) ? "de" : kana && JA_WORD.test(word) ? "jp" : "cn")];
    if (!days.has(zone)) days.set(zone, Date.parse(`${at.toLocaleDateString("en-CA", { timeZone: zone })}T00:00:00Z`));
    return days.get(zone)!;
  };
}

/** 离「今天」几天到几天之间才信 */
type Span = readonly [from: number, to: number];
function resolve(v: Ymd, today: number | null, [from, to]: Span): number | null {
  if (!v.m) return null;
  if (v.y) {
    const t = utc(v.y, v.m, v.d);
    if (t == null || today == null) return t;
    return t >= today + from * DAY && t <= today + to * DAY ? t : null;
  }
  if (today == null) return null;
  const y = new Date(today).getUTCFullYear();
  for (const year of [y - 1, y, y + 1]) {
    const t = utc(year, v.m, v.d);
    if (t != null && t >= today + from * DAY && t <= today + to * DAY) return t;
  }
  return null;
}

/** 星期几：收信之后的第一个；和收信同一天的分不清是今天还是下周，不要。 */
function weekdayOffset(today: number, dow: number, nextWeek: boolean): number | null {
  const now = new Date(today).getUTCDay();
  if (nextWeek) return ((dow + 6) % 7) - ((now + 6) % 7) + 7;
  const gap = (dow - now + 7) % 7;
  return gap || null;
}

function findDates(text: string, dayOf: (word?: string) => number | null, span: Span, pasted = false): Found[] {
  const today = dayOf();
  const raw: { at: number; end: number; v: Ymd | null }[] = [];
  // 已经认作日期的位置，后面的不再认
  const taken = new Uint8Array(text.length);
  const free = (at: number, end: number) => !taken.subarray(at, end).includes(1);
  for (const f of FORMS) {
    for (const m of text.matchAll(new RegExp(LEAD + f.re + TAIL, "gi"))) {
      const at = m.index;
      const end = at + m[0].length;
      if (!free(at, end)) continue;
      raw.push({ at, end, v: f.read(m.slice(1, 1 + f.groups)) });
      taken.fill(1, at, end);
    }
  }
  raw.sort((a, b) => a.at - b.at);
  const out: Found[] = [];
  for (let i = 0; i < raw.length; i++) {
    const { at, v } = raw[i]!;
    let { end } = raw[i]!;
    let last = v;
    const next = raw[i + 1];
    if (next && NEXT_DATE.test(text.slice(end, next.at))) {
      last = next.v && { ...next.v, m: next.v.m ?? v?.m };
      end = next.end;
      i++;
    } else {
      const tail = ONLY_DAY_AFTER.exec(text.slice(end));
      if (tail && v) {
        last = { ...v, d: Number(tail[1]) };
        if (last.d < v.d) last = null;
        end += tail[0].length;
      }
    }
    const t = last && resolve(last, today, span);
    // 读不懂的也占住位置：信里明明写了，只是拿不准
    out.push({ at, end, day: t == null ? "" : iso(t), relative: false });
    taken.fill(1, at, end);
  }
  if (today == null) return out;
  const add = (m: RegExpExecArray, days: (today: number) => number | null) => {
    const [at, end, day] = [m.index, m.index + m[0].length, dayOf(m[0])!];
    if (!free(at, end)) return;
    const n = days(day);
    out.push({ at, end, day: n == null || pasted ? "" : iso(day + n * DAY), relative: true });
    taken.fill(1, at, end);
  };
  for (const [re, days] of RELATIVE) for (const m of text.matchAll(re)) add(m, () => days);
  for (const m of text.matchAll(/(下)?(?:周|星期)([一二三四五六日天])/g)) add(m, (day) => weekdayOffset(day, "日一二三四五六".indexOf(m[2] === "天" ? "日" : m[2]!), Boolean(m[1])));
  for (const m of text.matchAll(/([日月火水木金土])曜日?/g)) add(m, (day) => weekdayOffset(day, "日月火水木金土".indexOf(m[1]!), false));
  for (const names of [EN_WEEK, DE_WEEK]) for (const m of text.matchAll(new RegExp(`\\b(?:${names.join("|")})\\b`, "gi"))) add(m, (day) => weekdayOffset(day, names.indexOf(m[0].toLowerCase()), false));
  return out;
}

/** 日期前面紧挨着这些字 = 在说送达日 */
const BEFORE = [
  /(?:预计|预期|预估)(?:将?(?:于|在)|(?:的)?(?:送达|到达|抵达|送货|配送|到货)(?:日期|时间|日)?)?[\s:：]*$/,
  /(?:送达|到货|送货|配送)(?:日期|时间|日)[\s:：]*(?:为|是)?\s*$/,
  /(?:お届け|配達|到着|配送)(?:予定)?(?:日時?|予定日?)?(?:は|[\s:：])*$/,
  /\beta\b[\s:：]*$/i,
  /(?:zustellung|lieferung|ankunft|zustelldatum|zustelltermin|liefertermin|lieferdatum|(?:nächster|neuer|erneuter|weiterer) zustellversuch)(?:\s+(?:voraussichtlich|erwartet|ist|erfolgt|jetzt|nun))*[\s:]*(?:(?:am|bis|zwischen|vom|für)(?:\s+(?:zum|dem|den))?)?[\s:]*$/i,
  /(?:paket|sendung|bestellung|artikel|lieferung)\s+(?:kommt|trifft)(?:\s+(?:voraussichtlich|jetzt|nun|erst)){0,2}\s*(?:(?:am|bis|zwischen)(?:\s+(?:zum|dem|den))?)?\s*$/i,
  /\b(?:arriving|arrives|will arrive|expected to arrive|(?:estimated|expected|guaranteed) (?:delivery|arrival)(?: date)?|(?:delivery|arrival) (?:date|estimate)|will be delivered|delivery\s*:|expected\s*:)[\s:]*(?:(?:on|by|between|from)\b)?\s*$/i,
];
/** 日期后面是下一栏的名字：「送达日」「送达：」「送达日本仓库：」。没有冒号的「送达日本仓库」是送到日本，不是栏目名 */
const LABEL = String.raw`日(?!本(?!日))|(?:日本[^\s:,;()。、]{0,8})?\s*:`;
/** 日期后面紧挨着这些字 = 在说送达日 */
const AFTER = [
  new RegExp(String.raw`^\s*(?:日?(?:之前|以前|前))?\s*(?:送达|送到)(?!了|时间|失败|${LABEL})`),
  // 「注文日：12月29日⏎お届け予定日：1月4日」：后面是下一栏的名字，不是在说前面这个日期
  new RegExp(String.raw`^\s*(?:頃|ごろ|まで)?\s*に?\s*(?!(?:お届け|配達|到着)(?:予定)?(?:${LABEL}))(?:お届け(?:予定|します|いたします|する予定)?|配達予定|到着予定|到着します|到着する予定)(?!し?ました|済|完了|いたしました)`),
  /^\s*(?:zugestellt|geliefert)\s+werden/i,
];
/** 「将于 X 到达」：到达、抵达两个字轨迹里也常有，前面写了「将」才算 */
const WILL = /(?:将|会)(?:于|在)?\s*$/;
const AFTER_WILL = /^\s*(?:之?前)?\s*(?:送达|送到|到达|抵达|到货|配送|派送)/;
/** 德文「wird … am X zugestellt」：动词在日期后面，两头都要对上 */
const WILL_DE = /(?:wird|werden|soll|sollte)(?:\s+\S{1,40}){0,4}\s*$/i;
const AFTER_WILL_DE = /^(?![^.!?\n]{0,30}\bnicht\b)[^.!?\n]{0,30}?(?:zugestellt|geliefert|ankommen|eintreffen)/i;
/** 「nicht am X」「Zustellung am X war nicht möglich」：那天没送、不送；退货的日子也不是到货日 */
const NOT_THEN_DE = /(?:(?<!\p{L})(?:nicht|keine?[nmrs]?)(?!\p{L})[^.,!?;\n]{0,40}|(?:rücksend|retoure|rückgabe)[^.!?\n]{0,50})$/iu;
const FAILED_DE = /^[^.!?;\n]{0,30}?(?:(?<!\p{L})nicht(?!\p{L})|fehlgeschlagen|gescheitert|entfällt|storniert|abgesagt|verzögert|verspätet)/iu;
const NOT_NEW_DE = /(?:ursprünglich\w*|bisher\w*|versuchte zustellung|\b(?:an)?statt\b)[^.,;!\n]{0,30}\n?\s*$/i;
/** 说的是以前的安排，或者已经发生的事 */
const NOT_NEW = /(?:(?:原定|原计划|原本|原来|原先|此前|当初|変更前|ursprünglich\w*|bisher\w*|original(?:ly)?|previous(?:ly)?)[^。.，,;；!！\n]{0,24}|(?:已经?|曾)(?:于|在)?\s*)$/i;
/** 预计的是别的事 */
const OTHER_EVENT = /^\s*(?:之?前)?\s*(?:发货|出货|出库|发出|扣款|退款|开始|に?発送|に?出荷|versendet|verschickt|versandt|abgeschickt|to ship)/i;

/** 「am 15. Dezember. Nicht zu Hause?」：日期把句号一起认走了，后面是新的一句 */
const newSentence = (text: string, end: number): boolean => text[end - 1] === "." && /^\s\p{Lu}/u.test(text.slice(end, end + 2));

export type ArrivalInput = { subject?: string | null; body?: string | null; receivedAt?: Date | string | null; site?: AmazonSite; /** 手动粘贴的：receivedAt 是粘贴那天，「明天」「周四」不推 */ pasted?: boolean };

/** 全角半角统一、空白和换行收成一个空格：这句话常被排版拆成几行 */
const flat = (input: ArrivalInput) =>
  `${input.subject ?? ""}\n${input.body ?? ""}`.normalize("NFKC").replace(/https?:\/\/\S+/g, " ").replace(/[ \t\u00a0\u200b]+/g, " ").replace(/(?<!\s)\s*\n\s*/g, "\n");
const sole = (days: ReadonlySet<string>) => (days.size === 1 ? [...days][0] || undefined : undefined);

/** 邮件说的到货日（YYYY-MM-DD）；没说、拿不准都是 undefined。 */
export function readArrivalDay(input: ArrivalInput): string | undefined {
  const text = flat(input);
  const days = new Set<string>();
  for (const f of findDates(text, writerDay(input, text), [input.pasted ? EARLIEST_PASTED : EARLIEST, LATEST], input.pasted)) {
    const left = text.slice(Math.max(0, f.at - 60), f.at);
    const right = text.slice(f.end, f.end + 40);
    if (OTHER_EVENT.test(right) || NOT_NEW.test(left) || NOT_NEW_DE.test(left) || NOT_THEN_DE.test(left) || (!newSentence(text, f.end) && FAILED_DE.test(right))) continue;
    if (!BEFORE.some((re) => re.test(left)) && !AFTER.some((re) => re.test(right)) && !(WILL.test(left) && AFTER_WILL.test(right)) && !(WILL_DE.test(left) && AFTER_WILL_DE.test(right))) continue;
    days.add(f.day);
  }
  return sole(days);
}

const PLACED_BEFORE = new RegExp(`(?:${PLACED.source})[\\s:]*(?:(?:on|am) )?$`, "iu");
/**
 * 「注文日：12月30日」这种没写年份的下单日期（YYYY-MM-DD）：下单总在收信以前，1 月收到、说 12 月的是去年。
 * 写了两个不同的、半年以前的、不知道哪天收的，都是 undefined。
 */
export function readOrderedDay(input: ArrivalInput): string | undefined {
  const text = flat(input);
  if (text.search(PLACED) < 0) return undefined;
  const days = new Set<string>();
  for (const f of findDates(text, writerDay(input, text), [ORDERED_WITHIN, 0])) {
    const left = text.slice(Math.max(0, f.at - 60), f.at);
    const m = f.relative ? null : PLACED_BEFORE.exec(left);
    if (m && !NOT_PLACED.test(left.slice(0, m.index))) days.add(f.day);
  }
  return sole(days);
}

export function siteOfMerchant(merchant: string | undefined): AmazonSite | undefined {
  const site = /^amazon_(\w+)$/.exec(merchant ?? "")?.[1];
  return site && site in AMAZON_SITES ? (site as AmazonSite) : undefined;
}
