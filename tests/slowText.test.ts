import { readFileSync } from "node:fs";
import vm from "node:vm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as carrierCodes from "../scripts/providers/carrierCodes.mjs";
import { scrubName, escapeUntrustedTags } from "../server/services/ai/untrusted.ts";
import { isDeadEnd } from "../server/services/mailIngest/deadEnd.ts";
import { explainMailError } from "../server/services/mailIngest/imapSync.ts";
import { linkHostsOf } from "../server/services/mailIngest/linkHosts.ts";
import { mailErrorKind } from "../server/services/mailIngest/liveState.ts";
import { isTrustedSender } from "../server/services/mailIngest/senders.ts";
import { findPageImage } from "../server/services/remoteImage.ts";
import { cleanTitle } from "../server/services/taskSync/types.ts";
import { detectAmazonSite, looksAmazon, mentionsSiteCurrency } from "../shared/domain/amazonSite.ts";
import { brandIndex, brandNameProblem, guessBrand } from "../shared/domain/brand.ts";
import { mailBody } from "../shared/domain/mailBody.ts";
import { mailNoise } from "../shared/domain/mailNoise.ts";
import { germanAmazonMail, germanItem, germanKind, germanParcel, isGermanText } from "../shared/domain/mailGerman.ts";
import { trackZh } from "../src/domain/trackWords.ts";
import { readRefundMail, refundedGoods } from "../shared/domain/refundMail.ts";
import { isDeliveredMail, isShippedMail } from "../shared/domain/mailParcels.ts";
import { buildMailSample } from "../shared/domain/mailSample.ts";
import { listsAll } from "../shared/domain/mailItems.ts";
import { subjectFrame } from "../shared/domain/mailSubject.ts";
import { shopParcelIn } from "../shared/domain/shopParcel.ts";
import { cleanMarketUrl } from "../shared/domain/marketSearch.ts";
import { senderDomains } from "../shared/domain/mailCompanies.ts";
import { carrierName, platformName } from "../shared/domain/names.ts";
import { hideLinks, readNeedsAction } from "../shared/domain/needsAction.ts";
import { cleanOrderNo } from "../shared/domain/orderNo.ts";
import { readAmount, readOrderDays, readOrderPaste } from "../shared/domain/orderPaste.ts";
import { packagePhase, papersState, trackNeeds } from "../shared/domain/packageLight.ts";
import { isCarrierFacilityText } from "../shared/domain/packageRoute.ts";
import * as sales from "../shared/domain/salesImport.ts";
import { stripTags } from "../shared/domain/stripTags.ts";
import { guessCarrier, normalizeTrackingNo } from "../shared/domain/tracking.ts";
import { categoryNameProblem, categoryPicker, planPresets } from "../src/domain/categories.ts";
import { classifyMail, subjectNeedsAction } from "../src/domain/classify.ts";
import { parseEventTime } from "../src/domain/eventTime.ts";
import { readArrivalDay } from "../src/domain/mailArrival.ts";
import { parseSnapshotAmount, parseSnapshotCarrier } from "../src/domain/notionMirror.ts";
import { parseAmountText, parseLooseDay, parseOrderedAt } from "../src/domain/orderInput.ts";
import { eventPlace, placeIn } from "../src/domain/places.ts";
import { candidateWords } from "../src/domain/placeWords.ts";
import { findMilestones } from "../src/domain/segments.ts";
import { matchKeyword, parseKeywords } from "../src/domain/shippingTags.ts";
import { mapProviderStatusToStage } from "../src/domain/status.ts";
import { findUspsImpb } from "../src/domain/uspsImpb.ts";
import { extractJson, parseExplain, stripInlineRefs } from "../src/lib/aiExplain.ts";
import { redactText } from "../src/lib/aiCatalog.ts";
import { filterShipmentsByQuery, splitByOwnFields } from "../src/lib/boardSearch.ts";
import { carrierFamily } from "../src/lib/carrierCheck.ts";
import { dataUrlToFile, extractImages, imgSources, linksIn, looksLikeOfficeTable } from "../src/lib/clipboardImages.ts";
import { isPlausibleItemName, sanitizeDisplayName } from "../src/lib/displayName.ts";
import { eventFingerprint } from "../src/lib/eventDedupe.ts";
import * as fx from "../src/lib/fxCalc.ts";
import { globalSearch, markParts } from "../src/lib/globalSearch.ts";
import { cleanOcrText, extractOcrFields } from "../src/lib/ocrFields.ts";
import { isPointsPlatform } from "../src/lib/orderPoints.ts";
import { collectOrderNos, collectTrackingNos, detectCurrency, parsePasteHeuristic, redactForModel } from "../src/lib/pasteParse.ts";
import { recentEventTitle } from "../src/lib/recentUpdates.ts";
import { parseMailHintsFromNotes } from "../src/lib/reviewCard.ts";
import { hasMismatch, plainLinks, senderParts } from "../shared/domain/mailLinks.ts";
import { originalText, readableMailBody } from "../src/lib/sourceOriginal.ts";
import * as table from "../src/lib/tableImport.ts";
import { extractProductName } from "../src/lib/ticketTitle.ts";

/** 外来的文字（邮件、粘贴、表格、接口）再长也不能卡住看板。 */
const LONG = 20_000;
const LIMIT_MS = 200;

const at = new Date("2026-12-05T00:00:00Z");
const tree = planPresets([], true).list;
const pick = categoryPicker(tree);
const brands = brandIndex([{ id: "b", name: "DEMO 牌", aliases: ["デモ"] }]);
// 只喂文字，用不到的字段不填
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const part = (v: unknown) => v as any;
const events = (s: string) => part([{ at, summary: s, location: s, raw: s }]);
const ship = (s: string) =>
  part({ id: "x", name: s, item: s, latest: s, note: s, remark: s, trackingNo: "JD9300000003", orderNo: "250-0000001-0000001", status: "运输中", filterTag: "active", steps: [] });
const quiet = (f: () => unknown) => {
  try {
    return f();
  } catch {
    return null; // 看不懂的文字可以报错，只是不能慢
  }
};

const ENTRIES: Record<string, (s: string) => unknown> = {
  // 收信
  "邮件分类（标题）": (s) => classifyMail({ subject: s, from: "", bodyText: "" }),
  "邮件分类（正文）": (s) => classifyMail({ subject: "", from: s, bodyText: s }),
  "德文信（标题）": (s) => ["", "Versandt: „", "Ihre Amazon.de Bestellung von ", "Ihre Bestellung "].map((p) => [germanKind(p + s), germanItem(p + s), germanAmazonMail({ subject: p + s, body: "", sender: "a@amazon.de" })]),
  "德文信（正文）": (s) => ["", "Sendungsnummer: ", "Versand durch "].map((p) => [germanParcel("Versandt: „DEMO“", p + s), isGermanText("", p + s), readArrivalDay({ subject: "", body: `Ihr Paket wird ${s} am 2. Januar ${s} zugestellt`, receivedAt: at, site: "de" })]),
  像不像广告: (s) => ["", "your ", "order #", "thanks for your "].map((p) => [mailNoise({ subject: p + s, text: "" }), mailNoise({ subject: "Your receipt", text: `${p + s} unsubscribe` })]),
  要人处理吗: (s) => [subjectNeedsAction(s), isDeadEnd({ subject: s })],
  轨迹的中文: (s) => ["", "Arrived at ", "The shipment has departed from 【", "Shipment loaded at "].map((p) => trackZh(p + s.slice(0, 380))),
  退款信: (s) => [readRefundMail({ subject: "退款通知", body: s }), readRefundMail({ subject: "Refund issued", body: `refund ${s} €5` }), refundedGoods(s, ["DEMO 杯子", s.slice(0, 300)])],
  "要人去办的信（标题）": (s) => readNeedsAction({ subject: s, body: "", sender: s }),
  "要人去办的信（正文）": (s) => [readNeedsAction({ subject: "", body: s }), readNeedsAction({ subject: "回复：请上传清关资料", body: s })],
  发件域名: (s) => senderDomains(s),
  "到货日（正文）": (s) => readArrivalDay({ subject: "", body: s, receivedAt: at, site: "jp" }),
  "到货日（带日期）": (s) => readArrivalDay({ subject: "", body: `${s} 12月15日 ${s}`, receivedAt: at, site: "jp" }),
  发件人: (s) => isTrustedSender(s),
  链接域名: (s) => linkHostsOf(s),
  邮件去标签: (s) => stripTags(s),
  邮件出错提示: (s) => [explainMailError(new Error(s), "demo-secret", "demo@example.com", "imap.example.com"), mailErrorKind(s)],
  标题去商品名: (s) => [subjectFrame(s), isDeliveredMail(s), isDeliveredMail(`已送达：${s}`), isShippedMail(`Versandt: ${s}`)],
  认亚马逊站: (s) => [detectAmazonSite({ from: s, linkHosts: s, text: s, currency: s }), looksAmazon(s), mentionsSiteCurrency(s, "jp")],
  "脱敏样本（正文）": (s) =>
    buildMailSample(part({ subject: "DEMO", sender: "a@example.com", text: s }), { extra: ["演示 词"], addresses: ["演示 地址 一号"], phones: ["000-000"] }),
  "脱敏样本（发件人）": (s) => buildMailSample(part({ subject: s, sender: s, text: "", linkHosts: s })),
  看邮件原文: (s) => [hideLinks(s), readableMailBody(s), plainLinks(s), plainLinks(s, "shop.example"), hasMismatch(s), senderParts(s)],
  "看邮件原文（网页）": (s) => [readableMailBody(`<p>x</p>${s}`), originalText(`<p>x</p>${s}`), originalText(`<a href="https://x.example">${s}</a>`), originalText(`<a ${s}>x</a>`)],
  信的正文: (s) => [mailBody(s), mailBody(`<div>x</div>${s}`), mailBody(`<style>${s}`), mailBody(`body{a:b}${s}`), mailBody(`<div><!--${s}`), mailBody(`<div><a href="${s}`)],
  亚马逊的包裹编号: (s) => ["", "https://www.amazon.de/x?shipmentId=", "https://www.amazon.co.jp/gp/r.html?U=%2Fx%3FshipmentId%3DDEMOa1%26orderId%3D", "shipmentId https://", "shipmentId %25"].map((p) => shopParcelIn(p + s, "250-0000001-0000001")),
  发货信的标题: (s) => ["", "已发货：“", "已发货 1 ", "Shipped: 1 ", "已发货：“DEMO” 和另外 "].map((p) => [isShippedMail(p + s), listsAll(p + s, [])]),
  轨迹说的证件: (s) => [papersState(s), papersState(`身份证${s}`), papersState(`additional ${s} information`)],
  轨迹说的申报和税费: (s) => [trackNeeds(s), trackNeeds(`请补缴税款${s}`), trackNeeds(`收件人${s}未申报`), trackNeeds(`awaiting payment of duties ${s} recipient`)],
  核实提示: (s) => parseMailHintsFromNotes(s),
  // 归类
  自动标签: (s) => [matchKeyword([s], ["演示词", "demo"]), parseKeywords(s)],
  自动归类: (s) => pick([s]),
  人填的分类关键词: (s) =>
    categoryPicker(part([...tree, { id: "z", parentId: tree[0]!.id, name: "z", color: "red", keywords: [s], auto: true, sortOrder: 99 }]))(["DEMO 保温杯"]),
  分类名: (s) => categoryNameProblem(s),
  认品牌: (s) => guessBrand(s, brands),
  人填的品牌: (s) => [brandNameProblem(s), brandIndex([{ id: "q", name: s, aliases: [s] }])],
  商品名整理: (s) => [isPlausibleItemName(s), sanitizeDisplayName(s, s), extractProductName(part(s))],
  // 粘贴、手填、导入
  粘贴认单: (s) => parsePasteHeuristic(s),
  粘贴找单号: (s) => [collectOrderNos(s), collectTrackingNos(s), detectCurrency(s), findUspsImpb(s)],
  粘贴去隐私: (s) => redactForModel(s),
  粘贴补价格: (s) => readOrderPaste(s),
  粘贴认下单日期: (s) => readOrderDays(s),
  读金额: (s) => [readAmount(s, "EUR"), readAmount(s, "JPY")],
  手填金额: (s) => parseAmountText(s),
  手填日期: (s) => [parseLooseDay(s), parseOrderedAt(s)],
  订单号: (s) => cleanOrderNo(s),
  销售表: (s) => [
    sales.cleanCell(s),
    sales.readOrderNo(s),
    sales.readMoney(s),
    sales.readTime(s),
    sales.classifyStatus(s),
    sales.isPrivateHeader(s),
    sales.guessMapping([s]),
    sales.readSalesSheet([["订单号", "商品", "金额", "时间", s], [s, s, s, s, s]], {}, ""),
  ],
  "表格 CSV": (s) => table.toRows(table.parseCsv(s)),
  表格单元格: (s) => [table.detectColumns([s]), table.parseMoney(s), table.excelDay(s), table.toRows([["订单号", "商品名", "金额", "日期", "币种", "运单号"], [s, s, s, s, s, s]])],
  图片识字: (s) => [cleanOcrText(s), extractOcrFields(part([{ text: s, conf: 90, box: [0, 0, 1, 1] }]))],
  汇率输入: (s) => [
    fx.detectCurrency(s),
    fx.splitCurrencyInput(s),
    fx.cleanPastedAmount(s),
    fx.evaluateAmount(s),
    fx.feeRate(s),
    fx.computeFx(part({ expr: s, from: "JPY", targets: ["CNY"], adjustments: [], snapshot: { base: "CNY", rates: { JPY: "20", CNY: "1" } } })),
  ],
  粘贴图片里的网页: (s) => [imgSources(s), looksLikeOfficeTable(s), linksIn(s), extractImages(part({ files: [], items: [], types: ["text/html", "text/plain"], getData: () => s }))],
  粘贴的图片数据: (s) => dataUrlToFile(`data:image/png;base64,${s}`, "a.png"),
  搜索: (s) => [filterShipmentsByQuery([ship("DEMO")], s), splitByOwnFields([ship(s)], "demo"), globalSearch(s, [ship("DEMO")]), markParts(s, "demo x")],
  // 外面接口回来的
  轨迹里的地名: (s) => [candidateWords(s), eventPlace(s, s), placeIn(s)],
  轨迹分段: (s) => [findMilestones(events(s), { delivered: false }), mapProviderStatusToStage(s), isCarrierFacilityText(s)],
  轨迹走到哪一步: (s) => packagePhase({ stage: "in_transit", latest: s }),
  轨迹时间: (s) => parseEventTime(s),
  轨迹标题: (s) => [recentEventTitle(part({ latest: s, status: s, item: s, name: s })), eventFingerprint(part({ summary: s, occurredAt: at.toISOString() }))],
  承运商名: (s) => [
    carrierFamily(s),
    carrierName(s),
    platformName(s),
    guessCarrier(s),
    normalizeTrackingNo(s),
    ...Object.values(carrierCodes).map((f) => typeof f === "function" && quiet(() => part(f)(s, s))),
  ],
  网页里找图: (s) => findPageImage(s, "https://example.com/"),
  "网页里找图（一个标签）": (s) => findPageImage(`<meta ${s}><link ${s}>`, "https://example.com/"),
  行情链接: (s) => cleanMarketUrl(part("mercari"), s),
  待办标题: (s) => cleanTitle(s),
  快照金额和承运商: (s) => [parseSnapshotAmount(s), parseSnapshotCarrier(`${s}JD9300000003`, "JD9300000003")],
  积分平台: (s) => isPointsPlatform(s),
  // AI
  "发给 AI 前去隐私": (s) => [scrubName(s), escapeUntrustedTags(s), redactText(s, part({ hideRecipient: true }))],
  "AI 回话": (s) => [stripInlineRefs(s), parseExplain(s, 3), extractJson(s)],
};

const fill = (piece: (i: number) => string) => {
  let s = "";
  for (let i = 0; s.length < LONG; i++) s += piece(i);
  return s.slice(0, LONG);
};
const no = (i: number, len: number) => String(i).padStart(len, "0");

/** 空白、数字、符号、括号、标签词：重复到两万字，前后再各接一点别的。 */
const PIECES = [
  ..." \n\t　01a中.,:-+/*#@=·'\"`<([【「『《}])】",
  ...["\n ", ": ", "- ", "1,", "1.", "1/", "0 ", "<a ", "<p>", "<br>\n", "<meta ", "<meta", "{} ", "a@", "@a.", "@中", "中 ", "a-1", "``` "],
  ...["Order ", "Order # ", "订单 ", "Tracking ", "Total ", "合計 ", "合計: ¥1 ", "Your e ", "Dear Demo,\n", "您好 ", "收货地址:\n", "1% ", "¥1 ", "省市", "市中", "国内", "UPS ", "耳机", "sony ", "iphone 用 ", "対応 ", "今天 ", "12月15日 "],
  // 德文信里的词
  ...["„", "“", "»", "wird ", "wurde ", "nicht ", "Ihre Bestellung ", "Ihre Amazon.de Bestellung von ", "Ihr Paket ", "Zustellung ", "Sendungsnummer ", "JJD 1234 ", "1234 ", "versandt mit ", "DHL ", "am 2. Januar ", "statt ", "Danke für "],
];
const EDGES: [string, string][] = [["", "\u0001"], ["1", "x"], ["Order", "x"], ["订单", "x"], ["Tracking", "x"], ["Total", "x"], ["您好", "1"], ["Dear", "\n"], ["¥", "-"], ["a-", "x"]];
const TEXTS: string[] = [
  ...PIECES.flatMap((p) => (p.trim() ? EDGES.slice(0, 1) : EDGES).map(([a, b]) => a + fill(() => p) + b)),
  // 每个都不一样的号码、链接、名字
  fill((i) => `250-${no(9_300_000 + i, 7)}-${no(1_000_000 + i, 7)} `),
  fill((i) => `注文番号: 250-${no(9_300_000 + i, 7)}-${no(1_000_000 + i, 7)} 合計 ¥${i + 1}\n`),
  fill((i) => `运单号: JD93${no(i, 8)} `),
  fill((i) => `https://a${i}.example.com/${i} `),
  fill((i) => `a${i}@example.com `),
  fill((i) => `<img src="https://example.com/${i}.png">`),
  fill((i) => `w${i},${i}\n`),
  // 小数点后面、链接后面拖着一长串
  `1.${fill(() => "0")}1`,
  `https://example.com/${fill(() => ")")}x`,
];

const context = vm.createContext({ go: null });
const script = new vm.Script("go()");
/** 跑一次用掉多少 CPU（毫秒）：不量钟表时间，几份测试一起跑、别的程序在抢机器时才不会误报。太慢的到时间就停。 */
function timed(fn: (s: string) => unknown, s: string): number {
  context.go = () => void quiet(() => fn(s));
  const start = process.cpuUsage();
  try {
    script.runInContext(context, { timeout: 5000 });
  } catch (err) {
    if ((err as { code?: string }).code === "ERR_SCRIPT_EXECUTION_TIMEOUT") return Infinity;
  }
  const { user, system } = process.cpuUsage(start);
  return (user + system) / 1000;
}

describe("长文字也不慢", () => {
  beforeAll(() => void vi.stubEnv("MAIL_TRUSTED_SENDERS", "demo.example.com"));
  afterAll(() => void vi.unstubAllEnvs());

  it.each(Object.entries(ENTRIES))("%s", (_name, fn) => {
    fn("DEMO 1");
    let worst = 0;
    for (const s of TEXTS) {
      let ms = timed(fn, s);
      // 机器正忙时偶尔会慢一下：再试两次，取最快的
      for (let i = 0; i < 2 && ms > LIMIT_MS; i++) ms = Math.min(ms, timed(fn, s));
      worst = Math.max(worst, ms);
      if (worst > LIMIT_MS) break;
    }
    expect(worst).toBeLessThan(LIMIT_MS);
  });

  it("轨迹走到哪一步：清关、派送的词自己重复", () => {
    const words = ["清关", "完成", "放行", "等待", "已", "出口", "海关", "国际", "【东京", "派送", "安检", "，", " ", "customs", "clearance", "not", "released", "export", "zollabfertigung", "nicht", "verzollt", "通関", "完了", "輸出"];
    for (const a of words) for (const b of words) {
      const s = fill(() => a + b);
      const run = () => timed((x) => packagePhase({ stage: "in_transit", latest: x }), s);
      let ms = run();
      for (let i = 0; i < 2 && ms > LIMIT_MS; i++) ms = Math.min(ms, run());
      expect(ms, a + b).toBeLessThan(LIMIT_MS);
    }
  });

  it("去标签的结果和逐个替换一样", () => {
    for (const s of ["", "a", "<p>a</p>", "a < b", "a <b> c < d", "<<a>>", "<>", "<\n>x", "a > b", "<a", "x<br/>y<i"]) expect(stripTags(s)).toBe(s.replace(/<[^>]+>/g, " "));
  });

  it("收信那一步用的是同一个去标签", () => {
    expect(readFileSync(new URL("../server/services/mailIngest/imapSync.ts", import.meta.url), "utf8")).toContain("stripTags(parsed.html)");
  });
});
