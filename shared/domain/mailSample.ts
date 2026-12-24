/**
 * v3 邮件脱敏样本（需求 R1.2）：把一封邮件里能认出人的内容换成编造值，格式不变，
 * 这样别人拿到样本也能补识别规则，但看不到是谁、买家住哪、是哪一单。
 *
 * 换掉：收件人姓名、地址、电话、邮箱、订单号、运单号、其他长数字、卡尾号、链接路径。
 * 保留：标题和正文的写法、站点域名、订单号开头三位（分得出哪个站）、日期、金额、商品名。
 *
 * 姓名和地址靠称呼、标签和常见写法找，不可能全中：页面要让用户先看一遍，
 * 漏掉的词填进 extra 再换一次。
 */
export type SampleKind = "name" | "address" | "phone" | "email" | "order" | "tracking" | "number" | "link" | "custom";

export type MailSample = { text: string; counts: Partial<Record<SampleKind, number>> };

export type MailSampleInput = {
  subject?: string | null;
  sender?: string | null;
  linkHosts?: string | null;
  text?: string | null;
};

export type KnownPrivate = {
  /** 收件人、成员名 */
  names?: string[];
  /** 仓库地址、会员号这类整段的字 */
  addresses?: string[];
  phones?: string[];
  /** 用户自己补的词 */
  extra?: string[];
};

export const SAMPLE_KIND_LABEL: Record<SampleKind, string> = {
  name: "姓名",
  address: "地址",
  phone: "电话",
  email: "邮箱",
  order: "订单号",
  tracking: "运单号",
  number: "其他编号",
  link: "链接",
  custom: "你补充的词",
};

const NAME = "DEMO USER";
const ADDRESS = "［演示地址］";
const PHONE = "000-0000-0000";

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 称呼：Hello X, / Hallo X, / Guten Tag X, / X 様 / 尊敬的 X / X，您好 */
const GREETINGS: RegExp[] = [
  /(?:^|\n)[ \t]*(?:hello|hi|dear|hallo|hey|guten tag|guten morgen|liebe[rs]?|sehr geehrte[rs]?(?: herr| frau)?)[ \t]+(?![ \t])([^\n,，!！:：]{1,40}?)[ \t]*[,，!！:：\n]/gi,
  /(?:^|[\s　>])([^\s　,，。、:：\n]{1,20}(?:[ 　][^\s　,，。、:：\n]{1,20})?)[ 　]*(?:様|さま)(?![々\p{L}])/gu,
  /(?:尊敬的|亲爱的|親愛的)[ \t]*(?:(?:用户|客户|会员|顾客|[:：])[ \t:：]*)?([^\s,，!！:：\n]{1,20})/g,
  /(?:^|\n)[ \t]*([^\s,，!！:：\n]{1,20}(?:[ ][^\s,，!！:：\n]{1,20}){0,3})[ \t]*(?:[,，][ \t]*)?(?:您好|你好)/g,
  /(?:您好|你好)[ \t]*(?:[,，][ \t]*)?([^\s,，。!！:：\n]{1,20}(?:[ ][^\s,，。!！:：\n]{1,20}){0,3})[ \t]*[:：]/g,
  // 句子中间、HTML 标签后面的称呼：名字要大写开头
  /\b(?:Dear|Hello|Hi|Hallo|Hey)[ \t]+(\p{Lu}[\p{L}'’.-]*(?:[ ]\p{Lu}[\p{L}'’.-]*){0,3})[ \t]*[,，!！:：<]/gu,
];
/** 王女士 / 尊敬的王先生：只留称谓。 */
const HONORIFIC = /(^|[^\u4e00-\u9fff]|的)([\u4e00-\u9fff]{1,4})(先生|女士|小姐)|()([\u4e00-\u9fff]{1,2})(先生|女士|小姐)/g;
/** 称呼里的这些不是人名。 */
const NOT_NAME = /^(?:お客様?|皆|各位|用户|客户|会员|顾客|there|customer|kunde|kundin|member|user|sir|madam|team|all|您|你|amazon.*)$/i;

/** 后面跟着收件人和地址的标签（同一行剩下的内容，或接下来几行）。 */
const ADDRESS_LABEL =
  /^(?:<[^<>]*>|&nbsp;|[ \t>*])*(?:ship(?:ping)? to|shipping address|deliver(?:y|ed|ing)? to|delivery address|billing address|recipient|liefer(?:ung)?(?:adresse| an)|liefern an|versand(?:adresse| an)|wird geliefert an|rechnungsadresse|empfänger|お届け先(?:住所)?|配送先(?:住所)?|ご請求先(?:住所)?|送付先|宛先|住所|氏名|收货地址|收件地址|送货地址|配送地址|收货人|收件人|寄送至|送至)[ \t]*[:：]?[ \t]*/i;
/** 句子末尾的「……邮寄地址：」：地址在下面几行。 */
const LABEL_AT_END = /(?:地址|住所|address|adresse)[ \t]*[:：](?:<[^<>]*>|[ \t])*$/i;
/** 地址块到这里为止：另一个标签、金额、订单信息、按钮。 */
const BLOCK_END = /[:：]\s*\S|[¥￥$€£]|\b(?:JPY|EUR|GBP|USD|total|summe|quantity|menge|order|bestell|track|arriving|zustellung|lieferung)\b|合計|数量|注文|订单|运单|https?:|^\s*[-*_=—]{3,}/i;

/** 单独出现也认得出是地址的行。 */
const ADDRESS_LINE: RegExp[] = [
  /〒[ \t]*\d{3}-?\d{4}/,
  /(?:北海道|東京都|京都府|大阪府|[\u4e00-\u9fff]{2,3}県)[^\s\n]{0,12}(?:市|区|郡|町|村)/,
  /[\d一二三四五六七八九十](?:丁目|番地|番\d+号|号室)/,
  // 连着的一串汉字里，只从第一个「省 / 市」找起
  /[\u4e00-\u9fff]{2}(?<![\u4e00-\u9fff]{2}(?:省|自治区|市)[\u4e00-\u9fff]*?)(?:省|自治区|市)[\u4e00-\u9fff]+(?:区|县|市|镇)[^\n]{0,40}(?:路|街|道|巷|弄|号|栋|室)/,
  /(?:^|[\s,])[\p{L}.\- ]{2,40}(?:stra(?:ß|ss)e|str\.|weg|allee|platz|gasse)[ \t]+\d+[a-z]?\b/iu,
  /\b\d{1,6}[ \t]+[\p{L}0-9.\- ]{2,40}[ \t](?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|boulevard|blvd|close|court|ct|way|terrace|place|pl|crescent)\b\.?/iu,
  /\b[A-Z]{1,2}\d[A-Z\d]?[ \t]\d[A-Z]{2}\b/,
  /\b[A-Z]{2}[ \t]+\d{5}(?:-\d{4})?\b/,
  /^[ \t]*(?:D-)?\d{5}[ \t]+\p{Lu}[\p{L}.\- ]{2,30}[ \t]*$/mu,
];

/** 一串字整个吃掉，后面没有域名的（host 是空的）不是邮箱 */
const EMAIL = /[A-Za-z0-9._%+-]+(?:@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+))?/g;
/** 商家的系统发件地址，留着：靠它判断来源。 */
const SYSTEM_MAILBOX = /^(?:no-?reply|do-?not-?reply|auto-confirm|ship-confirm|shipment-tracking|order-update|order|orders|digital-no-reply|versandbestaetigung|bestellbestaetigung|service|support|info|notice|notification|notifications|system|admin|mail|news|cs)$/i;
const PRIVATE_MAIL_HOST = /^(?:qq|foxmail|163|126|yeah|sina|vip\.sina|139|189|aliyun|sohu|gmail|googlemail|outlook|hotmail|live|msn|icloud|me|mac|yahoo|ymail|rocketmail|gmx|web|zohomail|t-online|proton|protonmail)\./i;
const URL = /https?:\/\/([A-Za-z0-9.-]+)(?::\d+)?[^\s<>"'）)\]】」]*/g;
const AMAZON_ORDER = /(?<![\d-])(\d{3})-\d{7}-\d{7}(?![\d-])/g;
/** 国际电话、带分隔的电话、手机号。 */
const PHONE_RE = /(?<![\w-])(?:\+\d{1,3}[ \-.]?(?:\(0\))?[ \-.]?\d{1,4}(?:[ \-.]?\d{2,4}){2,4}|0\d{1,4}[ \-]\d{1,4}[ \-]\d{3,4}|\(0?\d{2,4}\)[ \-]?\d{3,4}[ \-]?\d{3,4}|1[3-9]\d{9}|0[789]0\d{8})(?![\w-])/g;
/** 分组写的长号（USPS 9400 1000 …）和字母数字混写的单号。 */
const GROUPED = /(?<![\w-])\d{4}(?:[ ]\d{4}){2,5}(?:[ ]\d{1,4})?(?![\w-])/g;
const TOKEN = /(?<![A-Za-z0-9])[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){6,39}(?![A-Za-z0-9])/g;
const CARD_TAIL = /((?:ending (?:in|with)|endend? (?:mit|auf)|endziffern?|末尾|尾号(?:为)?|下[4４]桁)[ \t:：]*)\d{4}\b/gi;
const DATE_LIKE = /^(?:19|20)\d{2}(?:-?(?:0?[1-9]|1[0-2])(?:-?(?:0?[1-9]|[12]\d|3[01]))?)?$/;

/** 把数字换成编造的：开头几位照旧（认承运商用），后面换成顺序数。同一个号每次换成同一个。 */
function fakeDigits(value: string, seq: number, keepHead: number): string {
  const digits = [...value].filter((c) => /\d/.test(c)).length;
  const fill = `${"1234567890".repeat(4).slice(0, Math.max(0, digits - keepHead - 3))}${String(seq % 1000).padStart(3, "0")}`;
  let i = 0;
  return [...value]
    .map((c) => {
      if (!/\d/.test(c)) return c;
      const n = i++;
      return n < keepHead ? c : (fill[n - keepHead] ?? "0");
    })
    .join("");
}

export function buildMailSample(input: MailSampleInput, known: KnownPrivate = {}): MailSample {
  const counts: MailSample["counts"] = {};
  const hit = (k: SampleKind, n = 1) => {
    if (n) counts[k] = (counts[k] ?? 0) + n;
  };
  const ids = new Map<string, string>();
  const fake = (value: string, keepHead: number, make?: (seq: number) => string) => {
    const key = value.toUpperCase().replace(/[ -]/g, "");
    let v = ids.get(key);
    if (!v) {
      v = make ? make(ids.size + 1) : fakeDigits(value, ids.size + 1, keepHead);
      ids.set(key, v);
    }
    return v;
  };

  // 自己转发的邮件：发件人就是本人，显示名也换掉
  const own = String(input.sender || "").replace(/\s+/g, " ").match(/^\s*"?([^"<]*?)"?\s*<[^@>]+@([^>]+)>/);
  const ownName = own && PRIVATE_MAIL_HOST.test(own[2]!) ? own[1]!.trim() : "";
  const head = [
    input.sender ? `发件人: ${input.sender}` : "",
    `标题: ${input.subject || ""}`,
    input.linkHosts?.trim() ? `链接域名: ${input.linkHosts.trim().split(/\s+/).map(safeHost).join(" ")}` : "",
  ].filter(Boolean);
  // 有的邮件存的是 HTML：在换行类标签后面断行，下面按行找地址才找得到
  const body = String(input.text || "")
    .replace(/\r\n?/g, "\n")
    .replace(/<(?:br|\/p|\/div|\/td|\/tr|\/li|\/h\d)\b[^<>]*>(?!\n)/gi, "$&\n");
  let text = `${head.join("\n")}\n\n${body}`;

  // 1. 用户补的词和看板里记着的（仓库收件人、地址、电话）：整段替换
  const replaceAll = (words: string[] | undefined, to: string, kind: SampleKind, min: number) => {
    const list = [...new Set((words || []).map((w) => w.trim()).filter((w) => [...w].length >= min))].sort((a, b) => b.length - a.length);
    for (const w of list) {
      // 拉丁字母的词要整词；空白长短不同也算同一个
      const body = esc(w).replace(/\s+/g, "\\s+");
      // 用户自己补的词不管前后连着什么都换（比如用户名后面跟着数字）
      const re = new RegExp(kind !== "custom" && /^[\x20-\x7e\u00c0-\u024f]+$/.test(w) ? `(?<![A-Za-z\\u00c0-\\u024f\\d])${body}(?![A-Za-z\\u00c0-\\u024f\\d])` : body, "giu");
      text = text.replace(re, () => {
        hit(kind);
        return to;
      });
    }
  };
  replaceAll(known.extra, "［已替换］", "custom", 1);
  replaceAll(known.addresses, ADDRESS, "address", 4);
  replaceAll(known.phones, PHONE, "phone", 6);

  // 2. 链接、邮箱：先于长数字，免得只换一半
  text = text.replace(URL, (_m, host: string) => {
    hit("link");
    return `https://${safeHost(host)}/…`;
  });
  text = text.replace(EMAIL, (m, host: string | undefined) => {
    if (!host) return m;
    const box = m.slice(0, m.indexOf("@"));
    if (SYSTEM_MAILBOX.test(box) && !PRIVATE_MAIL_HOST.test(host)) return m;
    hit("email");
    return PRIVATE_MAIL_HOST.test(host) ? "user@example.com" : `demo@${safeHost(host)}`;
  });

  // 3. 地址块：标签后面的几行整段换掉，第一行多半是收件人
  const names = new Set([...(known.names || []), ownName].map((n) => n.trim()).filter((n) => [...n].length >= 2));
  const lines = text.split("\n");
  const plain = (l: string) => l.replace(/<[^<>]*>|&nbsp;/g, " ").trim();
  for (let i = 0; i < lines.length; i++) {
    const label = lines[i]!.match(ADDRESS_LABEL);
    const atEnd = !label && LABEL_AT_END.test(lines[i]!);
    if (!label && !atEnd) continue;
    let used = 0;
    if (label) {
      const rest = plain(lines[i]!.slice(label[0].length));
      // 「Delivered to your door」这种句子不是标签
      if (rest && !/[:：]\s*$/.test(label[0]) && /^(?:your|you|the|a|an|ihre?[nrms]?|der|die|das)\b/i.test(rest)) continue;
      if (rest) {
        lines[i] = `${label[0].trimEnd()} ${ADDRESS}`;
        used++;
        if (looksLikeName(rest)) names.add(rest);
      }
    }
    let gap = 0;
    for (let j = i + 1; j < lines.length && used < 7; j++) {
      const l = plain(lines[j]!);
      if (!l) {
        // 地址开始以后遇到空行就结束；开始之前最多跳过几行空的（HTML 的标签行）
        if (used || ++gap > 6) break;
        continue;
      }
      if (BLOCK_END.test(l) || ADDRESS_LABEL.test(l)) break;
      if (!used && looksLikeName(l)) names.add(l);
      lines[j] = ADDRESS;
      used++;
    }
    hit("address", used ? 1 : 0);
  }
  text = lines
    .map((l) => {
      if (l.includes(ADDRESS) || !ADDRESS_LINE.some((re) => re.test(l))) return l;
      hit("address");
      return ADDRESS;
    })
    .join("\n");

  // 4. 称呼里的名字，找到后全文都换
  for (const re of GREETINGS) {
    for (const m of text.matchAll(re)) {
      const n = m[1]!.trim();
      if (n && !NOT_NAME.test(n) && !n.includes("［") && !/\d{3}/.test(n)) names.add(n);
    }
  }
  replaceAll([...names], NAME, "name", 1);
  text = text.replace(HONORIFIC, (_m, lead: string | undefined, _n, t1: string | undefined, _e, _n2, t2: string | undefined) => {
    hit("name");
    return `${lead ?? ""}某${t1 ?? t2}`;
  });

  // 5. 编号
  text = text.replace(CARD_TAIL, (_m, lead: string) => {
    hit("number");
    return `${lead}0000`;
  });
  text = text.replace(AMAZON_ORDER, (m, site: string) => {
    hit("order");
    return fake(m, 3, (n) => `${site}-1234567-${String(1_000_000 + n)}`);
  });
  text = text.replace(PHONE_RE, () => {
    hit("phone");
    return PHONE;
  });
  text = text.replace(GROUPED, (m) => {
    hit("tracking");
    return fake(m, 4);
  });
  const done = new Set(ids.values());
  text = text.replace(TOKEN, (m) => {
    const digits = m.replace(/\D/g, "").length;
    if (digits < 6 || done.has(m) || DATE_LIKE.test(m) || m === PHONE || /^\d{4}-\d{1,2}-\d{1,2}/.test(m)) return m;
    // 有字母开头的多半是运单号，纯数字的可能是订单号、会员号
    hit(/[A-Za-z]/.test(m) || digits >= 10 ? "tracking" : "number");
    return fake(m, digits >= 12 && !/[A-Za-z]/.test(m) ? 2 : 0);
  });

  return { text: text.replace(/(?:［演示地址］\n){2,}/g, `${ADDRESS}\n`).trimEnd(), counts };
}

/** 域名里带长编号的（跟踪链接）换掉那一段。 */
function safeHost(host: string): string {
  return host
    .toLowerCase()
    .split(".")
    .map((p) => (p.length >= 16 || (p.match(/\d/g)?.length ?? 0) >= 4 ? "x" : p))
    .join(".");
}

function looksLikeName(s: string): boolean {
  const t = s.trim();
  if ([...t].length < 2 || [...t].length > 40 || /\d|[@:：,，。]/.test(t) || NOT_NAME.test(t)) return false;
  return /^[\p{L}][\p{L}.'’\- 　]*$/u.test(t) && t.split(/[ 　]+/).length <= 5;
}
