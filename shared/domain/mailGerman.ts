/**
 * 德国亚马逊的德文信（v3.13.0）：标题说的是哪一种信，正文里的快递单号、承运商怎么写。
 *
 * 写法从哪来：
 * - 有公开资料的：「Ihre Amazon.de-Bestellung … wurde versandt」、正文「Zustellung: Dienstag, 2 Juni」和
 *   「Die Sendung wurde mit … versandt … Paketverfolgungsnummern: …」（netzwelt.de 2020 年登过一封）；
 *   「Ihre Bestellung bei Amazon.de」（mimikama.org）；「Bestellt: / Versendet: / In Zustellung: / Zugestellt: / Geliefert:」、
 *   「verspätet sich」「Aktualisierung der Lieferung」「Bestellbestätigung」「storniert」「Rücksendung」「Gutschrift」
 *   （GitHub 上两个认包裹邮件的开源项目）；「Versuchte Zustellung」（simon42 论坛）。
 * - 别的都是推测，照同一句话的常见说法写的：「Versandt:」、取件、退款、「noch nicht versandt」、改日期的几种说法。
 *
 * 宁可少认：看不出是哪种的是 other，照没认出来处理；「还没发」「没送成」单列，不会当成已发货、已签收。
 */
import { dropAsides, dropPolicy } from "./mailAsides.ts";
import { subjectFrame } from "./mailSubject.ts";
import { calmSubject } from "./mailText.ts";

export type GermanKind =
  | "ordered" // 下单确认
  | "waiting" // 还没发、准备发
  | "shipped" // 已发货
  | "out" // 今天派送
  | "delivered" // 已送达
  | "pickup" // 到了取件点，等人去取
  | "missed" // 没送成
  | "eta" // 延误、改日期、说哪天到
  | "returned" // 退货、退款、换货
  | "cancel" // 取消：真取消了没有看 isCancelMail
  | "noise" // 催评价、发票、广告、会员
  | "other"; // 是德文，看不出是哪种

const WORDS = /bestell|versand|versend|verschick|zugestellt|zustell|geliefert|lieferung|lieferdatum|liefertermin|sendung|storniert|stornierung|erstatt|rückgabe|rücksend|retoure|abhol|ankunft|paket|(?<!\p{L})(?:ihre?|deine?)[nrms]?(?!\p{L})/iu;
/** 别的语言的信，商品名里可能带着德文字 */
const FOREIGN = /[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}]|(?<!\p{L})(?:your|orders?|ordered|shipped|shipment|dispatched|delivered|delivery|package|parcel|refund|arriving|arrived|cancell?ed|has|was|the)(?!\p{L})/iu;
const ORDER_NO = /(?<![\dA-Z-])(?:\d{3}|D\d{2})-\d{7}-\d{7}(?![\d-])/;
const ORDER_NOS = new RegExp(ORDER_NO, "g");
const REPLIES = /^(?:\s*(?:re|aw|wg|fwd?|fw)\s*:){1,5}\s*/i;

/** 「Versandt: …」这种：开头就写明了，后面是商品名 */
const LABELS: [GermanKind, string][] = [
  ["ordered", "bestellt"],
  ["shipped", "versandt|versendet|verschickt|unterwegs"],
  ["out", "in zustellung|(?:zustellung|lieferung|ankunft) heute"],
  ["delivered", "zugestellt|geliefert"],
  ["pickup", "abholbereit"],
  ["missed", "versuchte zustellung|zustellversuch"],
  ["eta", "verspätet|verzögert|(?:zustellung|lieferung|ankunft) morgen"],
  ["returned", "erstattet"],
  ["cancel", "storniert"],
];
const LABEL = LABELS.map(([kind, words]) => [kind, new RegExp(`^\\s*(?:${words})(?!\\p{L})\\s*(?:$|[:!|–-]|\\d)`, "iu")] as const);

const BOX = "(?:bestellung(?:en)?|pakete?|sendung(?:en)?|lieferung(?:en)?|artikel|produkte?)";
const SENT = "(?:versandt|versendet|verschickt|abgeschickt)";
const HANDED = "(?:zugestellt|geliefert|ausgeliefert|hinterlegt|abgelegt|abgestellt|abgegeben|nachbarn übergeben)";
/** 否定：后面说的事没有发生 */
const NOT = "(?<!\\p{L})(?:nicht|keine?[nmrs]?|nie)(?!\\p{L})";
/** 要人自己去取的地方 */
const PICKUP = "(?:packstation|paketshop|abholstation|abholpunkt|abholort|abholfach|filiale|locker)";
/** 「ist angekommen」中间只能隔着这些字；隔着地名的（in Deutschland、beim Zoll）不是到手 */
const HERE = "(?:(?:heute|gestern|gerade|soeben|eben|jetzt|nun|bereits|schon|sicher|gut|wohlbehalten|pünktlich|erfolgreich|bei (?:ihnen|dir)|an (?:ihrer|deiner) \\p{L}+)\\s){0,3}";
/** 退货、退款、换货本身的说法 */
export const GERMAN_RETURN = "rücksend|rückgabe(?:n|recht|frist|antrag|anfrage|bestätigung|code|etikett|label)?(?!-?\\p{L})|retouren?(?:schein|etikett|label|bestätigung|code)?(?!-?\\p{L})|erstatt|gutschrift|umtausch";
/** 排前面的先认：带「nicht」的在前，免得把没做成的当成做了 */
const SENTENCES: [GermanKind, RegExp][] = [
  ["noise", /bewert|rezension|feedback|umfrage|zufrieden|gefällt|gefallen|wie war|rechnung|newsletter|\?\s*$/i],
  // 「Ersatzfilter」「Austauschakku」「Rückgabebox」是商品名
  ["returned", new RegExp(`${GERMAN_RETURN}|(?<!\\p{L})(?:ersatz|austausch)-?(?:lieferung|sendung|paket|bestellung|artikel|produkt|gerät)?(?!-?\\p{L})|zurückge(?:sendet|schickt|sandt)|zurück(?:zu)?(?:senden|schicken)|(?:senden|schicken) sie .{0,60} zurück|zurück an (?:den |unseren )?absender`, "iu")],
  ["cancel", /stornier/i],
  ["missed", /zustellversuch|versuchte zustellung|(?:zustellung|lieferung).{0,40}(?:nicht möglich|fehlgeschlagen|gescheitert|nicht erfolgreich)|nicht (?:zugestellt|geliefert|ausgeliefert|übergeben|zustellen|ausliefern|liefern)|versucht.{0,60}zuzustellen|nicht zustellbar|unzustellbar|verpasst|nicht angetroffen/i],
  ["missed", new RegExp(`${NOT}.{0,60}(?:${HANDED}|angekommen|eingetroffen|zustellung)`, "iu")],
  ["pickup", new RegExp(`abholbereit|zur abholung|wartet auf (?:die |ihre |deine )?abholung|abgeholt werden|abholcode|an (?:ihren|deinen|den) abholort|${PICKUP}.{0,40}(?:${HANDED}|angekommen|eingetroffen|bereit)`, "i")],
  ["waiting", new RegExp(`(?:wird|werden)\\s.{0,60}${SENT}|${SENT} (?:wird|werden)|versand.{0,20}vorbereit|vorbereit.{0,20}versand|(?:${NOT}|(?<!\\p{L})(?:bald|demnächst|in kürze|fast)).{0,40}(?:${SENT}|unterwegs|auf dem weg|übergeben)`, "iu")],
  ["shipped", new RegExp(`${BOX}.{0,60}(?:zentrum|depot|zustellbasis|land|zoll|flughafen|versanddienstleister|transportdienstleister|zusteller|dhl|hermes|dpd|gls|ups|deutsche post) (?:eingetroffen|angekommen|übergeben|erreicht)`, "i")],
  ["delivered", new RegExp(`${BOX}.{0,60}\\s(?:wurden?|ist|sind)\\s(?:(?!.*(?:wird|werden|soll|unterwegs|auf dem weg|(?<!heute )morgen(?!\\p{L})|voraussichtlich)).{0,60}${HANDED}|${HERE}(?:angekommen|eingetroffen))|erfolgreich zugestellt|zustellung erfolgreich`, "iu")],
  ["eta", /verspät|verzöger/i],
  ["out", new RegExp(`in zustellung|${BOX}.{0,60}\\s(?:kommt|trifft|wird)\\s.{0,40}(?<!\\p{L})heute|(?:zustellung|lieferung|ankunft)(?: voraussichtlich)? heute`, "iu")],
  ["shipped", new RegExp(`${BOX}.{0,60}\\s(?:wurden?|ist|sind)\\s.{0,60}(?:${SENT}|unterwegs|auf dem weg)|${BOX} (?:unterwegs|auf dem weg)|versandbestätigung`, "i")],
  ["eta", new RegExp(`aktualisier.{0,40}(?:liefer|zustell|sendung)|(?:liefer|zustell)(?:ung|datum|termin).{0,40}(?:aktualisier|geändert|verschoben)|neue[rs]? .{0,20}(?:liefer|zustell)(?:ung|datum|termin)|(?:liefer|zustell)(?:datum|termin)|${BOX}.{0,60}\\s(?:kommt|trifft|wird|werden|soll)\\s.{0,60}(?:zugestellt|geliefert|eintreffen|später|früher|morgen|\\d)|(?:ankunft|lieferung|zustellung)(?: voraussichtlich)? (?:morgen|am|bis|zwischen)`, "i")],
  ["noise", /gutschein|rabatt|angebot|\bdeals?\b|%|sparen|schnäppchen|black\s?friday|cyber|\bprime\b|mitglied|empfehl|wunsch(?:liste|zettel)|einkaufswagen|warenkorb|passwort|anmeld|konto|\babo|gewinn/i],
  ["other", /zahlung|problem|erforderlich|adresse|änder|geändert|frage|nachricht|erinnerung|warnung|nicht/i],
  ["ordered", /bestellbestätigung|dank .{0,20}(?:ihre|deine) .{0,20}bestellung|bestellung (?:ist |wurde )?(?:eingegangen|aufgegeben|bestätigt|erhalten)|(?:ihre|deine) (?:amazon(?:\.de)?[- ])?bestellung\s*(?:$|[(#!.]|\d|(?:von|bei|mit|über|vom|nr|nummer)(?!\p{L}))/iu],
];

const RETURNING = new RegExp(GERMAN_RETURN, "iu");
/** 退货办到哪一步了，或者开门见山说的就是它；没写的，跟在正常的下单、发货后面，只是顺口一提 */
export const GERMAN_RETURN_DONE = "(?:ihre|deine) (?:rück|retoure|erstattung|umtausch)|bestätigt|eingegangen|erhalten|veranlasst|storniert|registriert|angemeldet|genehmigt|bearbeitet|abgeschlossen|gutgeschrieben|gutschrift|^\\P{L}*(?:teil|rück)?erstattung (?:für|zu|von|über|ihrer|deiner)(?!\\p{L})|^\\P{L}*erstattung\\P{L}*$";
const RETURN_DONE = new RegExp(GERMAN_RETURN_DONE, "iu");
function frameOf(subject: string | null | undefined): string {
  const frame = subjectFrame(calmSubject(subject).replace(REPLIES, "")).normalize("NFC");
  if (!RETURNING.test(frame)) return frame.replace(/\s+/g, " ").trim();
  return dropAsides(dropPolicy(frame), (p) => RETURNING.test(p), RETURN_DONE).join(" ").replace(/\s+/g, " ").trim();
}
const sentenceKind = (frame: string) => SENTENCES.find(([, re]) => re.test(frame))?.[0] ?? "other";

/** 「Zugestellt: Ihre Rücksendung」：冒号后面是一句话，不是商品名。说的是退货、没送成这几种，照那句话认 */
const LABEL_THEN = new RegExp(`^\\s*(?:${LABELS.map(([, words]) => words).join("|")})\\s*:\\s*((?:ihre?|deine?)[nrms]?\\s.*)$`, "iu");
const STRONGER: ReadonlySet<GermanKind> = new Set<GermanKind>(["returned", "missed", "pickup", "waiting"]);

/** 标题说的是哪一种德文信；不是德文的是 null。只看商品名以外的字。 */
export function germanKind(subject: string | null | undefined): GermanKind | null {
  const frame = frameOf(subject);
  if (FOREIGN.test(frame)) return null;
  const label = LABEL.find(([, re]) => re.test(frame))?.[0];
  if (!label) return WORDS.test(frame) ? sentenceKind(frame) : null;
  const then = LABEL_THEN.exec(calmSubject(subject).replace(REPLIES, ""))?.[1];
  const said = then && sentenceKind(frameOf(then));
  return said && STRONGER.has(said) ? said : label;
}

/**
 * 「Stornierung」一个词说不清成没成（申请、被拒、快要取消、怎么取消都这么写）：标题里只有下面这些词才算取消了，
 * 有不认得的一律不算，免得把还在的单收掉。
 * 「storniert」是已经取消了，但要看取消的是不是订单：付款、退款、退货被取消的，单子还在。
 */
const CANCELLATION = /^(?:teil|bestell|auftrags)?stornierung(?:sbestätigung)?$/;
const PLAIN = new Set((
  "ihre ihrer ihres ihren deine deiner deines deinen die der des dem den das ein eine einer eines einem einen einzelner wir haben hiermit von vom aus in für zu zur zum bei und n nr nummer " +
  "bestellung bestellungen bestellnummer auftrag auftrags artikel artikeln artikels produkt produkte produkten produkts produktes position positionen teil teile teilen teils amazon de marketplace " +
  "bestätigung hinweis erfolgreiche erfolgreich bestätigt abgeschlossen durchgeführt vorgenommen erledigt ist war wurde " +
  "januar februar märz april mai juni juli august september oktober november dezember"
).split(" "));
const onlyCancels = (frame: string): boolean => {
  const words = frame.replace(ORDER_NOS, "").toLowerCase().replace(/(?<!\p{L})wir bestätigen(?!\p{L})/gu, "").match(/\p{L}+/gu) ?? [];
  return words.some((w) => CANCELLATION.test(w)) && words.every((w) => CANCELLATION.test(w) || PLAIN.has(w));
};
/** 「Leider mussten wir Ihre Bestellung stornieren」：已经取消了 */
export const HAD_TO_CANCEL = /^(?=.*bestellung)(?!.*(?<!\p{L})(?:nicht|keine?)(?!\p{L})).*(?<!\p{L})mussten?(?!\p{L}).{0,80}(?:storniert werden|stornieren)(?!\p{L})/iu;
const NOT_THE_ORDER = /(?:zahlung|erstattung|gutschrift|gutschein|termin|reservierung)\p{L}*(?:\s[\p{L}\d]+){0,4}\sstorniert|(?<!\p{L})(?:sonst|andernfalls|falls|wenn|bevor|bald|demnächst)(?!\p{L}).{0,60}storniert/iu;
/** 德文的取消信，是不是真的取消了订单（或者其中的商品） */
export function germanCancelled(subject: string | null | undefined): boolean {
  const frame = frameOf(subject);
  if (germanKind(subject) === "returned" && LABEL.some(([, re]) => re.test(frame))) return false;
  return /storniert/i.test(frame) ? !NOT_THE_ORDER.test(frame) : HAD_TO_CANCEL.test(frame) || onlyCancels(frame);
}
/** 说的是订单的一部分，没说是哪样 */
export const isGermanPart = (subject: string): boolean => /(?<!\p{L})(?:teil(?:en?|s)?|einzelner?|einige)(?!\p{L})|teilstorn|teilweise|artikel|produkt|position/iu.test(subject);

const FROM_AMAZON = /[@.]amazon\.[a-z]/i;
const THANKS = /dank .{0,20}(?:ihre|deine) .{0,20}bestellung|bestellbestätigung|bestellung (?:erhalten|aufgegeben|eingegangen)/i;
const SURVEY = /bewert|rezension|feedback|zufrieden/i;

/**
 * 是亚马逊发的、和买的东西有关的德文信，返回是哪一种；别家商店、快递公司的，看不出来的，都是 null。
 * 发件人是亚马逊，或者（转发、粘贴的）写着亚马逊和它的订单号才算；只有「Versandt:」这种开头写明的，没有订单号也认。
 */
export function germanAmazonMail(mail: { subject?: string | null; body: string; sender?: string | null }): GermanKind | null {
  const kind = germanKind(mail.subject);
  if (!kind || kind === "other") return null;
  const text = `${mail.subject ?? ""}\n${mail.body}`;
  const numbered = ORDER_NO.test(text);
  if (!FROM_AMAZON.test(mail.sender ?? "") && !(numbered && /amazon/i.test(text))) return null;
  if (kind === "noise") return kind;
  const frame = frameOf(mail.subject);
  if (LABEL.some(([, re]) => re.test(frame))) return kind;
  if (!numbered) return null;
  // 卖家催评价的信，标题也只写「Ihre Bestellung 302-…」
  return kind === "ordered" && SURVEY.test(mail.body.slice(0, 3000)) && !THANKS.test(text) ? "noise" : kind;
}

/** 德文信说明的状态；延误、没送成、还没发、退款的不改状态 */
export const GERMAN_STATUS: Partial<Record<GermanKind, string>> = { ordered: "待发货", shipped: "运输中", out: "运输中", delivered: "已签收", pickup: "待取件", cancel: "已取消" };

/** 结尾先找「“」：商品名里的「"」可能是英寸 */
const QUOTED_NAME = /„([^“\n]{2,240})“|„([^”"\n]{2,240})|»([^«\n]{2,240})/;
const AFTER_LABEL = new RegExp(`^\\s*(?:${LABELS.map(([, words]) => words).join("|")})\\s*:\\s*(\\S[^\\n]{1,239})`, "iu");
const AND_MORE = /\s+und\s+\d+\s+weitere[rs]?\s.*$/i;
/** 标题里写的商品名 */
export function germanItem(subject: string): string | undefined {
  const quoted = QUOTED_NAME.exec(subject);
  if (quoted) return quoted[1] ?? quoted[2] ?? quoted[3];
  const name = AFTER_LABEL.exec(subject.replace(REPLIES, ""))?.[1]?.replace(AND_MORE, "");
  return name && !/^(?:ihre?|deine?)[nrms]?\s|^(?:\d+|eine?[nrs]?|einige|mehrere)\s+(?:artikel|produkte?|teile?|position(?:en)?)(?!\p{L})|\d{3}-\d{7}-\d{7}/iu.test(name) ? name : undefined;
}

/** 是不是德文的订单信；标题是别的语言的不算，正文里的德文可能是商品名 */
const BODY = /(?<!\p{L})(?:Bestellnummer|Bestellnr|Sendungsnummer|Paketverfolgungsnummern?|Sendungsverfolgung|Zustellung|Gesamtbetrag|Versanddetails)(?!\p{L})/u;
export const isGermanText = (subject: string, body: string): boolean => germanKind(subject) !== null || (BODY.test(body) && !FOREIGN.test(frameOf(subject)));

/** 分几段写的单号后面的一段要是纯数字，不能是日期、金额 */
const NUMBER = "((?:(?:JJD|JVGL|1Z|H) )?[A-Z0-9][A-Z0-9-]{3,39}(?: \\d{2,8}(?![\\d.,:/€]| €| EUR)){0,8})";
const LABELLED = new RegExp(`(?:(?:Paketverfolgungs|Sendungsverfolgungs|Sendungs|Paket|Trackings?|Verfolgungs)[- ]?(?:nummern?|nr\\.?|ID|code)(?!\\p{L}))(?: ?\\([^()\\n]{0,30}\\))?(?: (?:lautet|ist))?[\\s:#]{0,20}${NUMBER}`, "giu");
const SURE = /(?<![A-Z0-9])(1Z[0-9A-Z]{16}|JJD\d{10,20}|0034\d{16})(?![A-Z0-9])/i;
const digits = (s: string) => (s.match(/\d/g) ?? []).length;

const NAMES = "(Amazon Logistics|DHL|Deutsche Post|Hermes|DPD|GLS|UPS|FedEx|TNT)";
const MOVED = "(?:versandt|versendet|verschickt|geliefert|zugestellt|unterwegs)";
const BY = "(?:mit|durch|per|via|über|von)";
const CARRIERS = [
  new RegExp(`(?:Versanddienst(?:leister)?|Transportdienst(?:leister)?|Paketdienst|Zusteller|Zustelldienst|Lieferdienst|Versandpartner|Versandunternehmen)\\s{0,3}:?\\s{0,3}${NAMES}(?!\\p{L})`, "giu"),
  new RegExp(`${BY} ${NAMES}(?: Express| Paket)? ${MOVED}`, "giu"),
  new RegExp(`(?:${MOVED}|Zustellung|Versand|Lieferung) ${BY} ${NAMES}(?!\\p{L})`, "giu"),
  new RegExp(`(?<!\\p{L})${NAMES}[- ](?:Sendungs|Paket|Tracking)-?(?:nummer|ID)`, "giu"),
  new RegExp(`(?:Sendungs|Paket|Tracking)-?(?:nummer|ID) ?\\(${NAMES}\\)`, "giu"),
];
const SPELLED = ["Amazon Logistics", "DHL", "Deutsche Post", "Hermes", "DPD", "GLS", "UPS", "FedEx", "TNT"];

/** 信里说的包裹：只有这几种信里的单号是发给买家的那个包裹（退货信里的是寄回去的，换货寄来的那个除外） */
const WITH_PARCEL: ReadonlySet<GermanKind | null> = new Set<GermanKind | null>(["shipped", "out", "delivered", "pickup", "missed", "eta", "other", null]);
const SWAPPED = new RegExp(`(?:ersatz|austausch|umtausch).{0,60}\\s(?:wurden?|ist|sind)\\s.{0,40}(?:${SENT}|${HANDED}|unterwegs|auf dem weg)`, "i");
/** 换货寄来的新包裹 */
export const isGermanSwap = (subject: string): boolean => germanKind(subject) === "returned" && SWAPPED.test(frameOf(subject)) && !/rücksend|rückgabe|retoure/i.test(frameOf(subject));
export const tellsGermanParcel = (subject: string): boolean => WITH_PARCEL.has(germanKind(subject)) || isGermanSwap(subject);

/**
 * 快递单号和承运商。承运商照信里写的名字认：14 位数字的号 Hermes、DPD、GLS 都在用，光看号码分不出。
 * 写了两家的不猜；没写的，只有 UPS、DHL 专用的那几种号认得出。没有单号就不给承运商，免得多挂一个空包裹。
 */
export function germanParcel(subject: string, text: string): { trackingNo?: string; carrier?: string } {
  if (!tellsGermanParcel(subject)) return {};
  const labelled = [...text.matchAll(LABELLED)].map((m) => m[1]!).find((no) => digits(no) >= 6 && !ORDER_NO.test(no));
  const trackingNo = (labelled ?? SURE.exec(text)?.[1])?.replace(/-+$/, "");
  if (!trackingNo) return {};
  const named = new Set(CARRIERS.flatMap((re) => [...text.matchAll(re)].map((m) => m[1]!.toLowerCase())));
  const said = named.size === 1 ? SPELLED.find((n) => named.has(n.toLowerCase())) : undefined;
  const plain = trackingNo.replace(/\s/g, "");
  const known = /^1Z/i.test(plain) ? "UPS" : SURE.test(plain) ? "DHL" : undefined;
  return { trackingNo, carrier: said ?? (named.size ? undefined : known) };
}
