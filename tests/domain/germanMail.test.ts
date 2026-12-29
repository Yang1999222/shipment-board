/** 德国亚马逊的德文信，从整封信读出分类、订单号、单号、承运商、商品、金额、到货日和状态。信全是编的，见 tests/helpers/germanMails.ts。 */
import { describe, expect, it } from "vitest";
import { readMailLines } from "../../shared/domain/mailItems.ts";
import { readMailMoney } from "../../shared/domain/money.ts";
import { classifyMail } from "../../src/domain/classify.ts";
import { extractMail } from "../../src/domain/extract.ts";
import { CUP, LAMP, NEW, OLD, ORDER_A, SENT_AT } from "../helpers/germanMails.ts";

const FROM = "versandbestaetigung@amazon.de";
const read = (subject: string, body: string, from = FROM, at = SENT_AT) => {
  const e = extractMail({ subject, from, bodyText: body, receivedAt: at });
  return { kind: classifyMail({ subject, bodyText: body, sender: from }), orderNo: e.orderNo, trackingNo: e.trackingNo, carrier: e.carrier, itemName: e.itemName, status: e.statusHint, eta: e.eta, amount: e.amount, currency: e.currency, site: e.platform };
};
const TOTAL = "Zwischensumme: 1.249,80 €\nVerpackung und Versand: 5,99 €\nGesamtbetrag der Bestellung: 1.255,79 €";

describe("一单从下单到签收", () => {
  it("下单确认：订单号、商品、件数、实付、预计到货日，没有单号", () => {
    const body = NEW({ lead: "vielen Dank für Ihre Bestellung.", when: "Zustellung: Samstag, 2. Januar", lines: [[CUP, 2, "24,90 €"], [LAMP, 1, "1.200,00 €"]], total: TOTAL });
    expect(read(`Bestellt: „${CUP}“ und 1 weiterer Artikel`, body)).toEqual({ kind: "order", orderNo: ORDER_A, trackingNo: undefined, carrier: undefined, itemName: CUP, status: "待发货", eta: "2027-01-02", amount: 1255.79, currency: "EUR", site: "Amazon.de" });
    expect(readMailLines(body).map((l) => [l.name, l.quantity, l.unitPrice])).toEqual([[CUP, 2, 24.9], [LAMP, 1, 1200]]);
  });
  it("已发货：新版的排法", () => {
    const body = NEW({ lead: "Ihr Paket wurde versandt.", when: "Zustellung zwischen 2. und 5. Januar", lines: [[CUP, 1, "24,90 €"]], parcel: "Versand durch DHL\nSendungsnummer: 00340000000000000017", box: "DEMOa1B2c" });
    expect(read(`Versandt: „${CUP}“`, body)).toMatchObject({ kind: "shipment", orderNo: ORDER_A, trackingNo: "00340000000000000017", carrier: "DHL", itemName: CUP, status: "运输中", eta: "2027-01-05" });
  });
  it("没写单号、只有「追踪包裹」链接的：链接里的编号、订单号都不当快递单号，也不猜承运商", () => {
    for (const [subject, kind, status] of [["Versandt", "shipment", "运输中"], ["In Zustellung", "tracking", "运输中"], ["Zugestellt", "tracking", "已签收"]] as const) {
      const body = NEW({ lead: "Ihr Paket ist unterwegs.", when: "Zustellung: Samstag, 2. Januar", lines: [[CUP, 1, "24,90 €"]], box: "DEMOa1B2c" });
      expect(read(`${subject}: „${CUP}“`, body), subject).toEqual({ kind, orderNo: ORDER_A, trackingNo: undefined, carrier: undefined, itemName: CUP, status, eta: "2027-01-02", amount: undefined, currency: "EUR", site: "Amazon.de" });
    }
  });
  it("已发货：2020 年公开登过的那种排法", () => {
    const body = OLD({ when: "Samstag, 2 Januar", by: "Amazon Logistics", no: "DE9600000001" });
    expect(read(`Ihre Amazon.de-Bestellung ${ORDER_A} (24,90 €) wurde versandt`, body)).toMatchObject({ kind: "shipment", orderNo: ORDER_A, trackingNo: "DE9600000001", carrier: "Amazon Logistics", status: "运输中", eta: "2027-01-02" });
  });
  it.each<[string, string, string, string | undefined]>([
    [`In Zustellung: „${CUP}“`, "Ihr Paket wird heute zugestellt.", "tracking", "运输中"],
    [`Zugestellt: „${CUP}“`, "Ihr Paket wurde zugestellt.", "tracking", "已签收"],
    ["Ihr Paket liegt zur Abholung bereit", "Ihr Paket wurde an Ihren Abholort geliefert.", "action_required", "待取件"],
    ["Versuchte Zustellung: Ihr Paket", "Ihr Paket konnte heute nicht zugestellt werden.", "tracking", undefined],
    ["Ihre Lieferung verspätet sich", "Ihr Paket wurde noch nicht zugestellt.", "tracking", undefined],
    ["Ihre Bestellung wurde noch nicht versandt", "Wir haben Ihre Bestellung noch nicht versandt.", "order", undefined],
    ["Ihre Rückerstattung", "Wir haben Ihnen 24,90 € erstattet.", "order", undefined],
    [`Storniert: „${CUP}“`, "Ihre Bestellung wurde storniert.", "order", "已取消"],
  ])("%s", (subject, lead, kind, status) => {
    expect(read(subject, NEW({ lead, lines: [[CUP, 1, "24,90 €"]] }))).toMatchObject({ kind, status, orderNo: ORDER_A });
  });
  it("标题是德文、正文不是的：单号照正文那种语言读；「2 Artikel」、订单号不当单号", () => {
    const track = (body: string, subject = "Zustellung morgen") => { const g = read(subject, `Bestellung ${ORDER_A}\n${body}`); return [g.trackingNo, g.carrier]; };
    expect(track("运单号: JD9600000001\n承运商：京东")).toEqual(["JD9600000001", "京东"]);
    expect(track("Tracking number 1Z9600000000000001")).toEqual(["1Z9600000000000001", "UPS"]);
    expect(track("运单号: JD9600000001", "Ihre Rückerstattung")).toEqual([undefined, undefined]);
    for (const none of ["Tracking 2 Artikel via DHL", `Tracking ${ORDER_A}`, "Die Trackinginformationen finden Sie in Ihrem Konto."]) expect(track(none), none).toEqual([undefined, undefined]);
  });
  it("取消信、退款信不带单号和金额", () => {
    for (const subject of ["Ihre Bestellung wurde storniert", "Ihre Rückerstattung", "Wir haben Ihre Rücksendung erhalten"]) {
      const got = read(subject, NEW({ lead: "Guten Tag", parcel: "Versand durch DHL\nSendungsnummer: 00340000000000000017", total: "Gesamtbetrag der Erstattung: 24,90 €" }));
      expect(got, subject).toMatchObject({ trackingNo: undefined, carrier: undefined, amount: undefined });
    }
  });
});

describe("预计到货日", () => {
  const eta = (line: string, subject = `Versandt: „${CUP}“`, at = SENT_AT) => read(subject, NEW({ lead: "Guten Tag", when: line }), FROM, at).eta;
  it.each<[string, string | undefined]>([
    ["Zustellung: Samstag, 2. Januar", "2027-01-02"],
    ["Zustellung:\n    Samstag, 2 Januar", "2027-01-02"],
    ["Zustellung zwischen 2. und 5. Januar", "2027-01-05"],
    ["Zustellung zwischen dem 2. und dem 5. Januar", "2027-01-05"],
    ["Zustellung: 30. Dezember - 3. Januar", "2027-01-03"],
    ["Voraussichtliche Lieferung bis 4. Januar", "2027-01-04"],
    ["Ihr Paket wird am 2. Januar zugestellt.", "2027-01-02"],
    ["Ihr Paket kommt am Samstag, 2. Januar", "2027-01-02"],
    ["Neues Lieferdatum: 6. Januar", "2027-01-06"],
    ["Nächster Zustellversuch: Dienstag, 29. Dezember", "2026-12-29"],
    ["Zustellung: 6. Januar statt am 2. Januar", "2027-01-06"],
    ["Zustellung: 2. März", "2027-03-02"],
    // 说的是别的事的日子
    ["Versuchte Zustellung: Montag, 28. Dezember", undefined],
    ["Ihre Bestellung wurde am 27. Dezember versandt.", undefined],
    ["Ihr Paket wird am 2. Januar nicht zugestellt.", undefined],
    ["Rückgabe bis 31. Januar", undefined],
  ])("%s", (line, want) => expect(eta(line)).toBe(want));
  it("12 月说的 1 月是明年，1 月说的 12 月不往后推一年", () => {
    expect(eta("Zustellung: 2. Januar", undefined, "2026-12-31T22:00:00Z")).toBe("2027-01-02");
    expect(eta("Zustellung: 2. Januar", undefined, "2027-01-01T08:00:00Z")).toBe("2027-01-02");
  });
});

describe("实付金额", () => {
  const paid = (total: string) => read(`Bestellt: „${CUP}“`, NEW({ lead: "Vielen Dank für Ihre Bestellung.", lines: [[CUP, 1, "24,90 €"]], total })).amount;
  it.each([
    ["Gesamtbetrag: 1.234,56 €", 1234.56],
    ["Gesamtbetrag der Bestellung: EUR 1.234,56", 1234.56],
    ["Summe der Artikel: 24,90 €\nVersand: 3,99 €\nGesamt: 28,89 €", 28.89],
    ["Gesamtpreis: 24,90 €", 24.9],
  ])("%s", (total, want) => expect(paid(total)).toBe(want));
  it("用了礼品卡：和别的语言一样不自动定，两个数都给人选", () => {
    for (const total of ["Zwischensumme: 24,90 €\nGeschenkgutschein: -10,00 €\nGesamtbetrag: 14,90 €", "Zwischensumme: EUR 24,90\nGeschenkgutschein: EUR -10,00\nGesamtbetrag: EUR 14,90"]) {
      expect(paid(total), total).toBeUndefined();
      expect([...readMailMoney({ subject: "Bestellt: „DEMO“", body: total }).values()].flatMap((r) => r.maybe.map((m) => m.amount)), total).toEqual([24.9, 14.9]);
    }
  });
});

describe("不能认错的", () => {
  const AD = "Entdecken Sie Angebote. Versand durch DHL. Zustellung heute. Ihre Bestellung";
  it.each([
    "Bewerten Sie Ihren Einkauf bei Amazon.de", "Wie war Ihre Lieferung?", "Haben Sie Ihr Paket erhalten?", `Ihre Rechnung zur Bestellung ${ORDER_A}`,
    "Ihre Prime-Mitgliedschaft wird verlängert", "Angebote der Woche: Jetzt bestellen", "20 % Rabatt auf Ihre nächste Bestellung",
    "Heute bestellt, morgen geliefert: Angebote für Sie", "Ihre Bestellung könnte Ihnen gefallen", "Problem mit der Zahlung für Ihre Bestellung",
  ])("%s", (subject) => expect(classifyMail({ subject, bodyText: `${AD}\nBestellnummer ${ORDER_A}`, sender: "store-news@amazon.de" })).toBe("non_logistics"));
  it("标题只写了「Ihre Bestellung」，正文是催评价", () => {
    expect(classifyMail({ subject: `Ihre Amazon.de-Bestellung ${ORDER_A}`, bodyText: "Sind Sie zufrieden? Bitte bewerten Sie den Verkäufer.", sender: "demo@marketplace.amazon.de" })).toBe("non_logistics");
  });
  it("别家商店的德文信、没有订单号的亚马逊信，照旧不管", () => {
    const body = "Vielen Dank für Ihre Bestellung.\nBestellnummer 9600001\nSendungsnummer: 00340000000000000017";
    for (const subject of ["Ihre Bestellung wurde versandt", "Versandt: „DEMO“", "Bestellbestätigung"]) expect(classifyMail({ subject, bodyText: body, sender: "service@shop.example" }), subject).toBe("non_logistics");
    expect(classifyMail({ subject: "Ihre Bestellung ist unterwegs", bodyText: "Guten Tag", sender: FROM })).toBe("non_logistics");
  });
  it("转发、粘贴进来的亚马逊信也认", () => {
    expect(classifyMail({ subject: `WG: Versandt: „${CUP}“`, bodyText: NEW({ lead: "Ihr Paket wurde versandt." }), sender: "demo@example.com" })).toBe("shipment");
  });
  it("进度条里的「Zugestellt」、页脚里的「noch nicht versandt」「Rückgabe」不影响状态", () => {
    expect(read(`Versandt: „${CUP}“`, NEW({ lead: "Ihr Paket ist unterwegs." })).status).toBe("运输中");
    expect(read(`Bestellt: „${CUP}“`, NEW({ lead: "Vielen Dank." })).status).toBe("待发货");
  });
});
