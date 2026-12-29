/**
 * 标题里顺口提到的退货、换货、取消：「Order confirmed | Free returns」「ご注文の確認（返品について）」「订单已确认，取消需提前3天」。
 * 这些是正常的下单、发货信，不能当成退货信、取消信。
 *
 * 一段一段看。整段只是政策的不看；有一段在说订单、付款、包裹怎么样了，退货那段又没写办到哪一步的，也不看。
 * 光提一下是哪一单的（「关于您的订单 77，退款」）、送不到丢了没货的（「包裹丢失，退款说明」），说的就是退款，照旧看。
 */

/** 下单、开票、发货、派送、送达这几种正常的信会说的话 */
export const USUAL = new RegExp([
  "\\bconfirm(?:ed|ation)\\b|\\bthank(?:s| you)\\b|\\b(?:ship(?:ped|ping|ment)|dispatched|ordered|delivered|arriv(?:ing|ed|es?))\\b|\\bout for delivery\\b|\\bon (?:its|the) way\\b|\\border (?:received|placed|accepted)\\b|\\btracking\\b|\\b(?:got|received|processing|preparing|packing) your (?:[\\w.&'-]+ ){0,2}order\\b|\\b(?:receipt|invoice)\\b",
  "注文(?:内容)?の?ご?確認|注文(?:確定|済み)|ありがとう|発送|出荷|配達|配送|お届け|到着|請求書|領収書",
  "订单确认|确认订单|下单|下單|感谢|谢谢|已订购|已付款|已支付|付款成功|支付成功|发货|發貨|寄出|派送|派件|送达|送達|签收|簽收|到货|出库|发票",
  "(?:bestell|versand|auftrags)bestätigung|danke? .{0,20}bestellung|bestellung (?:ist |wurde )?(?:eingegangen|erhalten|aufgegeben|bestätigt)|bestellt|versandt|versendet|verschickt|unterwegs|zugestellt|geliefert|in zustellung|(?<!\\p{L})rechnung(?!\\p{L})",
].join("|"), "iu");

/** 说的是订单、包裹、付款这些事 */
const THING = new RegExp([
  "\\b(?:(?:pre-?)?orders?|parcels?|packages?|shipments?|deliver(?:y|ies)|purchases?|items?|pick-?ups?|payments?|card|invoice|receipt)\\b",
  "注文|商品|荷物|購入|買い?物|支払|入金|決済|予約|請求書|領収書|订单|訂單|包裹|宝贝|货|快递|预订|预定|支付|付款|购买|发票",
  "bestell|paket|päckchen|lieferung|sendung|artikel|einkauf|zahlung|rechnung",
].join("|"), "iu");
/** 光是提一下哪一单的字：「About your order 77」「关于您的订单」「ご注文について」「Ihre Bestellung 77」 */
const MERELY = new RegExp([
  "[\\w#./-]*\\d[\\w./-]*",
  "\\b(?:your|the|this|an?|our|about|regarding|re|fwd?|for|on|of|to|from|with|in|by|update|important|reminder|notice|notification|message|info(?:rmation)?|action|required|hello|hi|dear|customer|amazon(?:\\.\\w+)*|numbers?|no|nr|(?:pre-?)?orders?|parcels?|packages?|shipments?|deliver(?:y|ies)|purchases?|items?)\\b",
  "注文|商品|荷物|について|に関して|に関する|お知らせ|ご?連絡|ご?案内|番号|重要|お客様?|様|店|[ごおのにをがはもでとや]",
  "关于|有关|订单|訂單|包裹|商品|购买|通知|提醒|消息|信息|更新|编号|号码?|重要|尊敬|客户|顾客|亚马逊|旗舰|官方|自营|商城|[您你的有在所]",
  "(?<!\\p{L})(?:ihre?[rnms]?|deine?[rnms]?|unsere?[rnms]?|zur?|zum|über|von|für|bei|aus|die|der|das|wichtig|betreff|info(?:rmation(?:en)?)?|nachricht|hinweis|erinnerung|nummer|bestellung(?:en)?|pakete?|lieferung(?:en)?|sendung(?:en)?|artikel)(?!\\p{L})",
].join("|"), "giu");
/** 去掉那些字还剩下话的。英文、德文要有小写开头的字：只剩店名、商品名的不算；「Bestelleingang」这种连着写的算 */
const SAYS_MORE = /(?<![\p{L}\p{N}])\p{Ll}|(?:[Bb]estell|[Zz]ahlung|[Ll]iefer|[Pp]aket|[Rr]echnung)s?\p{Ll}{4}|[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}]/u;
/** 送不到、丢了、坏了、没货的不是正常的信：后面跟着的退款、取消就是在说这件事 */
const WENT_WRONG = /undeliver|out of stock|sold out|unavailable|缺货|断货|售罄|无货|库存不足|欠品|在庫切れ|品切れ|売り切れ|ausverkauft|\b(?:could|can|did|was|were|is|has)(?:\s?not|n['’]?t)\b|\bunable\b|\blost\b|\bmissing\b|damaged|\bproblem|\bissue\s+with|无法|未能|没能|失败|丢失|遗失|损坏|破损|できません|できない|できなかった|破損|紛失|(?<!\p{L})nicht(?!\p{L})|verloren|beschädigt/iu;
/** 「没有扣款」「no payment was taken」「お支払いは発生しません」：跟在取消、退款后面的，不是在说正常进展 */
const SAYS_NO = /\bnot?\b(?!\.?\s*\d)|n['’]t\b|(?<!\p{L})keine?[rnms]?(?!\p{L})|ません|不会|没有|未/iu;
/** 这一段说的是正常的下单、付款、发货 */
const fine = (part: string): boolean => !WENT_WRONG.test(part) && !SAYS_NO.test(part) && (USUAL.test(part) || (THING.test(part) && SAYS_MORE.test(part.replace(MERELY, " "))));

const EN = "(?:returns?|refunds?|exchanges?|cancell?ations?)";
const ENS = `${EN}(?:(?:\\s*[&/+]\\s*|,?\\s+(?:and|or)\\s+)${EN}){0,3}`;
const EASY = "(?:free|easy|simple|hassle[- ]free|extended|\\d+[- ]?days?)";
const DAYS = "\\s+(?:within|for|up to|until|in)\\s+\\d+\\s+(?:days?|weeks?|months?)";
const JA = "(?:返品|返金|交換|キャンセル)";
const JAS = `${JA}(?:[・/／&＆、や]{0,2}${JA}){0,3}`;
const ZH = "(?:退换货|退換貨|退换|退換|退货|退貨|退款|换货|換貨|取消)";
const ZHS = `${ZH}(?:[、/和及或]?${ZH}){0,2}`;
const ZH_DAYS = "(?:\\d+|[一二三五七十]+)\\s*天内?";
const ZH_CAN = "(?:极速|急速|快速|闪电|秒|支持|享受?|提供|免费|包|可以?|随时|无理由|放心|轻松|不可|不支持|均可)";
/** 后面跟着这些，是真的在退：「7天无理由退货申请已通过」 */
const ZH_REAL = "(?!申请|申請|单|單|已|成功|了|您|你)";
const DE = "(?:Rücksendung(?:en)?|Rückgaben?|Retouren?|Umtausch|Erstattung|Stornierung)";
/**
 * 顺口提到的退换货、取消政策：「Free returns within 30 days」「返品・交換は30日以内」「支持7天无理由退货」「30 Tage Rückgaberecht」。
 * 说的是以后能不能退，不是已经在退了。
 */
const POLICY = new RegExp([
  `(?<!\\b(?:your|the)\\s)\\b${EASY}(?:\\s+(?:${EASY}|and|&|shipping|delivery)){0,4}\\s+${ENS}(?!\\s+(?:label|request|code|instruction|confirm|ha[sv]e?|is|are|was|were)\\b)(?:\\s+(?:policy|window|period|guarantee|shipping))?(?:${DAYS})?`,
  `(?<!\\byour\\s)\\b${ENS}(?:\\s+(?:is|are))?(?:\\s+(?:accepted|allowed|available|possible))?${DAYS}`,
  `\\b${ENS}\\s+polic(?:y|ies)\\b|\\b(?:full\\s+)?refund\\s+guaranteed?\\b|\\bnon[- ]?(?:refundable|returnable)\\b|\\bno\\s+${ENS}\\b|\\bcancel\\s+any\\s?time\\b`,
  "\\b(?:you\\s+can|can(?:\\s+still)?\\s+be|may\\s+be|eligible\\s+for)\\s+(?:a\\s+|free\\s+)?(?:return(?:ed)?|refund(?:ed)?|exchanged?|cancell?(?:ed)?)\\b",
  `${JAS}(?:は|が|も)?\\s*(?:送料)?(?:無料|不可|可能|可(?!決)|OK|ＯＫ|保証|自由|いつでも)`,
  `${JAS}(?:の|に関する|についての)?(?:ポリシー|特約|規約|規定|条件)`,
  `\\d+\\s*日(?:以内|間)(?:に|の|で|は|なら|であれば)?(?:全額)?${JAS}(?:可能?|無料|保証|OK|ＯＫ)?|${JAS}は?(?:(?:商品)?到着後|お届け後|お?受取後)?\\s*\\d+\\s*日(?:以内|間|まで)`,
  `${ZH_CAN}{1,4}\\s*(?:${ZH_DAYS})?${ZH_CAN}{0,4}${ZHS}${ZH_REAL}|${ZH_DAYS}${ZH_CAN}{0,4}${ZHS}${ZH_REAL}|${ZHS}(?:无忧|保障|保证|政策|说明|须知|规则|包邮|包?运费险)`,
  `(?<!(?:ihre|deine|für|die|der)\\s)(?:kostenlose?[rnsm]?|kostenfreie?[rnsm]?|gratis|einfache?[rnsm]?|\\d+\\s*Tagen?(?:\\s+lang)?)\\s+(?:(?:und|&)\\s+\\p{L}+\\s+)?${DE}(?:recht|garantie|frist)?|(?:Rückgabe|Umtausch|Widerrufs)(?:recht|garantie|frist)`,
  `${DE}\\s+(?:ist\\s+)?(?:(?:innerhalb|binnen|bis(?:\\s+zu)?)\\s+(?:von\\s+)?\\d+\\s+Tagen?(?:\\s+möglich)?|(?:jederzeit\\s+)?möglich|leicht\\s+gemacht)`,
].join("|"), "giu");

/** 去掉顺口提到的退货政策。去掉以后要还剩着下单、发货这些话才算顺口，不然整封说的就是它：「返品可能期間が終了します」。 */
export function dropPolicy(text: string): string {
  const rest = text.replace(POLICY, " ");
  return rest !== text && fine(rest) ? rest : text;
}
/** 标题里的一段一段；「ご注文の確認と返品について」「order confirmation and returns」用「和」连着的也分开 */
export const BREAK = /[()（）[\]［］【】《》〈〉|｜!！?？;；。／♪☆★◆◇■□●○※→…~〜～]|(?<!\b(?:nr|no))\.(?=\s)|—|\s[-–•·/&+]\s|[,，](?!\d)|\s(?:and|und|sowie|plus)\s|と(?=返品|返金|交換|キャンセル)|(?<!返品|返金|交換|キャンセル)・|・(?!返品|返金|交換|キャンセル)|(?:和|与|與|及|以及)(?=退|换|換)/iu;
/** 「item(s)」「Artikel(n)」的括号不是分段 */
const PLURAL = /(?<=\p{L})\((?:s|n|e|en|er)\)/giu;
const WORDS = /[\p{L}\p{N}]/u;
/** 整段就是一句政策：「| hassle-free returns」「| 退款规则」 */
const onlyPolicy = (part: string): boolean => WORDS.test(part) && !WORDS.test(part.replace(POLICY, " "));
/**
 * 有一段是正常的下单、发货，别的段只是顺口提了一句退货（取消）、没说办到哪一步的，去掉那几段；整段只是政策的也去掉。
 * says：这一段说的是不是退货（取消）；done：说了办到哪一步没有
 */
export function dropAsides(text: string, says: (part: string) => boolean, done: RegExp): string[] {
  const all = text.replace(PLURAL, "").split(BREAK);
  const told = all.some((p) => WENT_WRONG.test(p)) ? all : all.filter((p) => !onlyPolicy(p));
  const parts = told.some((p) => WORDS.test(p)) ? told : all;
  const usual = parts.some((p) => fine(p) && !says(p));
  return usual ? parts.filter((p) => !says(p) || done.test(p)) : parts;
}
/** 不管还剩什么都去掉：「キャンセル不可」「free cancellation」怎么说都不是取消了 */
export const withoutPolicy = (text: string): string => text.replace(POLICY, " ");
